"""A Hunter user's own Amazon Bedrock API keys (ADR-030).

A user may save up to `MAX_KEYS` keys, each with a label, a region from
`REGIONS` and a model id they name, and make one of them active; none active
is the System key (the instance role and `HUNTER_MODEL_ID`), exactly as before.
While a key is active, every Hunter AI call runs on it (`budget.run_metered`
asks `active_target`), skips the daily AI budget, and counts its usage on the
key's row. A failure fails with an `ai_key_*` code: nothing falls back to the
System key.

The key is write-only. It is registered with the log redactor before anything
else touches it, sealed under the `model` KMS purpose with a context bound to
the user, the row, its version and its region, and never returned, logged,
exported or put in an audit row. A save-time probe (`probe_key`) proves the
key, region and model can do Hunter's work before anything is stored.

This module must not import `budget`: `budget` imports it.
"""

import asyncio
import re
import uuid
from datetime import timedelta
from typing import Optional

import structlog
from fastapi import Request
from fastapi.exceptions import RequestValidationError
from sqlalchemy import func, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from server.config import settings
from server.config.bedrock import try_acquire_background_slot
from server.models.audit_event import AuditEvent
from server.models.hunter import HunterAIKey
from server.models.user import User
from server.schemas.hunter_ai import AIKeyIn, AIKeyOut, AIKeysOut
from server.services import bedrock_service as bedrock_module
from server.services.bedrock_service import BedrockKeyError, BedrockTarget
from server.services.hunter.common import (
    AI_BUSY,
    AI_KEY_LABEL_TAKEN,
    AI_KEY_LIMIT,
    AI_KEY_RATE_LIMITED,
    AI_KEY_THROTTLED,
    AI_KEY_UNREADABLE,
    AI_KEYS_NOT_CONFIGURED,
    as_utc,
    conflict,
    not_found,
    too_many,
    unavailable,
    unprocessable,
    utcnow,
    write_audit,
)
from server.services.hunter.vault_crypto import (
    SealedBlob,
    SealError,
    SealerUnavailable,
    build_context,
    sealer_for,
)
from server.utils.logging_config import register_secret

logger = structlog.get_logger(__name__)

PURPOSE = "model"
MAX_KEYS = 10
PROBES_PER_HOUR = 10
MODEL_ID_PATTERN = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:-]{2,127}$")
# Printable ASCII without the space: 0x21-0x7E.
API_KEY_PATTERN = re.compile(r"^[\x21-\x7e]{20,4096}$")
REGIONS = (
    "us-east-1", "us-east-2", "us-west-2", "ca-central-1", "eu-central-1", "eu-west-1", "eu-west-2",
    "eu-west-3", "eu-north-1", "ap-south-1", "ap-northeast-1", "ap-northeast-2",
    "ap-southeast-1", "ap-southeast-2", "sa-east-1",
)
# Suggestions only (a <datalist>): the probe, not this list, decides what is accepted.
MODEL_SUGGESTIONS = (
    "us.anthropic.claude-sonnet-4-5-20250929-v1:0", "us.anthropic.claude-opus-4-5-20251101-v1:0",
    "us.anthropic.claude-haiku-4-5-20251001-v1:0", "us.amazon.nova-pro-v1:0",
    "openai.gpt-oss-120b-1:0",
)

CREATED_EVENT = "hunter.ai_key.created"
ACTIVATED_EVENT = "hunter.ai_key.activated"
DELETED_EVENT = "hunter.ai_key.deleted"
PROBED_EVENT = "hunter.ai_key.probed"

# One per user: the probe-rate check, the probe and its audit row run under it,
# so concurrent saves or tests cannot all read a count below the limit. In
# process, like every other limit here (ADR-012).
_probe_locks: dict[str, asyncio.Lock] = {}


def _probe_lock(user_id) -> asyncio.Lock:
    return _probe_locks.setdefault(str(user_id), asyncio.Lock())


class AIKeyFailed(Exception):
    """A Hunter AI call on the user's own key could not run; `.code` is the
    `ai_key_*` reason. Never retried on the System key."""

    def __init__(self, code: str):
        super().__init__(code)
        self.code = code


def _context(row: HunterAIKey) -> dict[str, str]:
    return build_context(
        purpose=PURPOSE,
        user_id=row.user_id,
        owner_id=row.id,
        secret_id=row.id,
        version=row.version,
        tenant=row.region,
    )


def configured() -> bool:
    try:
        sealer_for(PURPOSE)
    except SealerUnavailable:
        return False
    return True


def _sealer():
    try:
        return sealer_for(PURPOSE)
    except SealerUnavailable:
        raise unavailable(AI_KEYS_NOT_CONFIGURED) from None


def _out(row: HunterAIKey) -> AIKeyOut:
    return AIKeyOut(
        id=row.id,
        label=row.label,
        region=row.region,
        model_id=row.model_id,
        key_hint=row.key_hint,
        reads_documents=bool(row.reads_documents),
        active=row.active_since is not None,
        created_at=as_utc(row.created_at),
        last_used_at=as_utc(row.last_used_at),
        last_checked_at=as_utc(row.last_checked_at),
        last_error=row.last_error,
        calls=row.calls or 0,
        input_tokens=row.input_tokens or 0,
        output_tokens=row.output_tokens or 0,
    )


def _details(row_id, label: str, model_id: str, region: str, result: Optional[str] = None) -> dict:
    """An audit row's `details`: the key's id, label, model and region, and a
    result - never the key, its hint or its ciphertext (R16)."""
    details = {"key_id": str(row_id), "label": label, "model_id": model_id, "region": region}
    if result is not None:
        details["result"] = result
    return details


def _invalid(field: str, message: str) -> RequestValidationError:
    """FastAPI's own 422 shape, with no `input`: the request may hold the key."""
    return RequestValidationError([{"type": "value_error", "loc": ("body", field), "msg": message}])


def _validate(data: AIKeyIn, api_key: str) -> tuple[str, str, str]:
    """R9's syntax rules, after the key is registered with the redactor."""
    label = data.label.strip()
    if not label or len(label) > 60:
        raise _invalid("label", "label must be 1-60 characters")
    region = data.region.strip()
    if region not in REGIONS:
        raise _invalid("region", "region is not one Hunter supports")
    model_id = data.model_id.strip()
    if not MODEL_ID_PATTERN.fullmatch(model_id):
        raise _invalid("model_id", "model_id is not a Bedrock model or inference profile id")
    if not API_KEY_PATTERN.fullmatch(api_key):
        raise _invalid("api_key", "api_key must be 20-4096 printable characters with no spaces")
    return label, region, model_id


async def _rows(db: AsyncSession, user_id) -> list[HunterAIKey]:
    return list(
        (
            await db.execute(
                select(HunterAIKey)
                .where(HunterAIKey.user_id == user_id)
                .order_by(HunterAIKey.created_at, HunterAIKey.id)
            )
        ).scalars()
    )


async def _owned(db: AsyncSession, user: User, key_id) -> HunterAIKey:
    row = (
        await db.execute(select(HunterAIKey).where(HunterAIKey.id == key_id, HunterAIKey.user_id == user.id))
    ).scalar_one_or_none()
    if row is None:
        raise not_found()
    return row


async def _probes_in_last_hour(db: AsyncSession, user_id) -> int:
    since = utcnow() - timedelta(hours=1)
    return (
        await db.execute(
            select(func.count())
            .select_from(AuditEvent)
            .where(
                AuditEvent.subject_user_id == user_id,
                AuditEvent.event_type == PROBED_EVENT,
                AuditEvent.created_at >= since,
            )
        )
    ).scalar_one()


async def _probe(target: BedrockTarget) -> tuple[Optional[bool], Optional[str]]:
    """(reads_documents, None) on success, (None, code) on a refusal. A
    transport failure (timeout, unreachable endpoint) is reported as
    `ai_key_throttled`: transient, try again. Takes a background slot like any
    other Hunter call, so probes never crowd out visitor chat: none free is a
    429 `ai_busy`, before Bedrock and before the probe is counted."""
    slot = await try_acquire_background_slot(min_free=2)
    if slot is None:
        raise too_many(AI_BUSY)
    try:
        return await bedrock_module.bedrock_service.probe_key(target), None
    except BedrockKeyError as exc:
        return None, exc.code
    except Exception as exc:  # noqa: BLE001 - timeouts, connection errors
        logger.warning("hunter_ai_key_probe_failed", key_id=str(target.key_id), error=type(exc).__name__)
        return None, AI_KEY_THROTTLED
    finally:
        await slot.release()


async def _open(row: HunterAIKey) -> str:
    """The key in the clear, registered with the redactor. SealError or
    SealerUnavailable when it will not open."""
    plaintext = await sealer_for(PURPOSE).open(SealedBlob.from_row(row), _context(row))
    try:
        value = plaintext.decode("utf-8")
    except UnicodeDecodeError:
        raise SealError("sealed key is not text") from None
    register_secret(value)
    return value


async def list_keys(db: AsyncSession, user: User) -> AIKeysOut:
    rows = await _rows(db, user.id)
    active = next((row.id for row in rows if row.active_since is not None), None)
    return AIKeysOut(
        configured=configured(),
        active_key_id=active,
        system_model_id=settings.HUNTER_MODEL_ID,
        max_keys=MAX_KEYS,
        regions=list(REGIONS),
        model_suggestions=list(MODEL_SUGGESTIONS),
        keys=[_out(row) for row in rows],
    )


async def create(db: AsyncSession, user: User, data: AIKeyIn, request: Optional[Request] = None) -> AIKeyOut:
    """Probe, seal and save a key (R4-R10). Everything that can refuse without
    Bedrock runs before the probe; a refused probe stores nothing."""
    api_key = data.api_key.get_secret_value()
    label, region, model_id = _validate(data, api_key)
    # Only a well-formed key joins the redactor: it is process-wide and bounded,
    # and `_validate` never echoes what it refuses.
    register_secret(api_key)

    count = (
        await db.execute(select(func.count()).select_from(HunterAIKey).where(HunterAIKey.user_id == user.id))
    ).scalar_one()
    if count >= MAX_KEYS:
        raise conflict(AI_KEY_LIMIT)
    taken = (
        await db.execute(
            select(HunterAIKey.id).where(HunterAIKey.user_id == user.id, HunterAIKey.label == label)
        )
    ).first()
    if taken is not None:
        raise conflict(AI_KEY_LABEL_TAKEN)
    sealer = _sealer()

    row_id = uuid.uuid4()
    async with _probe_lock(user.id):
        if await _probes_in_last_hour(db, user.id) >= PROBES_PER_HOUR:
            raise too_many(AI_KEY_RATE_LIMITED)
        reads_documents, code = await _probe(
            BedrockTarget(key_id=row_id, api_key=api_key, region=region, model_id=model_id, reads_documents=False)
        )
        # Committed on its own, so the probe counts against the hourly limit
        # whatever happens to the save below.
        write_audit(db, user.id, PROBED_EVENT, request, _details(row_id, label, model_id, region, code or "ok"))
        await db.commit()
    if code is not None:
        logger.info("hunter_ai_key_refused", user_id=str(user.id), code=code)
        raise unprocessable(code)

    now = utcnow()
    row = HunterAIKey(
        id=row_id,
        user_id=user.id,
        label=label,
        region=region,
        model_id=model_id,
        key_hint=api_key[-4:],
        reads_documents=bool(reads_documents),
        version=1,
        last_checked_at=now,
        created_at=now,
    )
    blob = await sealer.seal(api_key.encode("utf-8"), _context(row))
    for column, value in blob.columns().items():
        setattr(row, column, value)
    db.add(row)
    write_audit(db, user.id, CREATED_EVENT, request, _details(row.id, label, model_id, region, "ok"))
    try:
        await db.commit()
    except IntegrityError:
        # Two saves racing on one label: the database's unique key decides.
        await db.rollback()
        raise conflict(AI_KEY_LABEL_TAKEN) from None
    logger.info("hunter_ai_key_created", user_id=str(user.id), key_id=str(row.id))
    if data.activate:
        await _activate(db, user, row, request)
    return _out(row)


async def _activate(db: AsyncSession, user: User, row: Optional[HunterAIKey], request: Optional[Request]) -> None:
    """Swap the active key in one transaction: clear, flush, set, commit (as
    `documents._activate`). `row=None` leaves the System key active."""
    clear = update(HunterAIKey).where(HunterAIKey.user_id == user.id, HunterAIKey.active_since.is_not(None))
    if row is not None:
        clear = clear.where(HunterAIKey.id != row.id)
    await db.execute(clear.values(active_since=None).execution_options(synchronize_session=False))
    await db.flush()
    if row is None:
        details = {"key_id": "system"}
    else:
        if row.active_since is None:
            row.active_since = utcnow()
        details = _details(row.id, row.label, row.model_id, row.region)
    write_audit(db, user.id, ACTIVATED_EVENT, request, details)
    await db.commit()


async def activate(db: AsyncSession, user: User, key_id: Optional[uuid.UUID], request: Optional[Request] = None) -> AIKeysOut:
    row = await _owned(db, user, key_id) if key_id is not None else None
    await _activate(db, user, row, request)
    return await list_keys(db, user)


async def delete(db: AsyncSession, user: User, key_id: uuid.UUID, request: Optional[Request] = None) -> None:
    """Delete a key. Deleting the active one leaves the System key active."""
    row = await _owned(db, user, key_id)
    write_audit(db, user.id, DELETED_EVENT, request, _details(row.id, row.label, row.model_id, row.region))
    await db.delete(row)
    await db.commit()
    logger.info("hunter_ai_key_deleted", user_id=str(user.id), key_id=str(key_id))


async def test(db: AsyncSession, user: User, key_id: uuid.UUID, request: Optional[Request] = None) -> AIKeyOut:
    """Re-probe a stored key (R12). A failed probe is a 200 whose `last_error`
    is set; only the probe rate limit, a busy Bedrock and an unconfigured
    sealer refuse."""
    row = await _owned(db, user, key_id)
    _sealer()
    async with _probe_lock(user.id):
        if await _probes_in_last_hour(db, user.id) >= PROBES_PER_HOUR:
            raise too_many(AI_KEY_RATE_LIMITED)
        now = utcnow()
        try:
            api_key = await _open(row)
        except (SealError, SealerUnavailable):
            reads_documents, code = None, AI_KEY_UNREADABLE
        else:
            reads_documents, code = await _probe(
                BedrockTarget(
                    key_id=row.id, api_key=api_key, region=row.region, model_id=row.model_id,
                    reads_documents=bool(row.reads_documents),
                )
            )
        if code is None:
            row.reads_documents = bool(reads_documents)
        row.last_error = code
        row.last_checked_at = now
        write_audit(
            db, user.id, PROBED_EVENT, request, _details(row.id, row.label, row.model_id, row.region, code or "ok")
        )
        await db.commit()
    return _out(row)


async def has_active_key(db: AsyncSession, user_id) -> bool:
    """Whether the user has a key active, without opening it: autopilot's
    budget gate, which a call on the user's own key never spends."""
    return (
        await db.execute(
            select(HunterAIKey.id).where(HunterAIKey.user_id == user_id, HunterAIKey.active_since.is_not(None))
        )
    ).first() is not None


async def active_target(db: AsyncSession, user_id) -> Optional[BedrockTarget]:
    """The user's active key, opened, or None for the System key.
    AIKeyFailed(`ai_key_unreadable`) when its seal will not open."""
    row = (
        await db.execute(
            select(HunterAIKey).where(HunterAIKey.user_id == user_id, HunterAIKey.active_since.is_not(None))
        )
    ).scalar_one_or_none()
    if row is None:
        return None
    try:
        api_key = await _open(row)
    except (SealError, SealerUnavailable):
        logger.warning("hunter_ai_key_unreadable", user_id=str(user_id), key_id=str(row.id))
        await record_error(db, row.id, AI_KEY_UNREADABLE)
        raise AIKeyFailed(AI_KEY_UNREADABLE) from None
    return BedrockTarget(
        key_id=row.id,
        api_key=api_key,
        region=row.region,
        model_id=row.model_id,
        reads_documents=bool(row.reads_documents),
    )


async def record_use(db: AsyncSession, key_id, input_tokens: int, output_tokens: int) -> None:
    """Count a successful call on the key's row and clear its last error."""
    await db.execute(
        update(HunterAIKey)
        .where(HunterAIKey.id == key_id)
        .values(
            calls=HunterAIKey.calls + 1,
            input_tokens=HunterAIKey.input_tokens + max(int(input_tokens or 0), 0),
            output_tokens=HunterAIKey.output_tokens + max(int(output_tokens or 0), 0),
            last_used_at=utcnow(),
            last_error=None,
        )
        .execution_options(synchronize_session=False)
    )
    await db.commit()


async def record_error(db: AsyncSession, key_id, code: str) -> None:
    await db.execute(
        update(HunterAIKey)
        .where(HunterAIKey.id == key_id)
        .values(last_error=code[:48])
        .execution_options(synchronize_session=False)
    )
    await db.commit()
