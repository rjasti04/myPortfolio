"""The secrets broker the browser worker talks to (R51, R52, R53).

The `hunter-broker` lifespan task, started only when `HUNTER_BROKER_SOCKET` is
set and skipped under TESTING. It serves a Unix stream socket - directory
`0750`, socket `0660`, both in `HUNTER_BROKER_GROUP` - and closes every
connection whose peer uid (`SO_PEERCRED`) is not `HUNTER_BROKER_WORKER_UID`.
It speaks `broker_protocol`'s frames and answers the closed set of operations
in `broker_protocol.OPS`.

Every operation but `ping` names a subject (`{kind, id}`) and its lease token
and is checked, in this order (R52): the token (constant-time), the lease not
expired, the status the operation expects, the user active and still holding Hunter,
the profile neither paused nor suspended. A failure is `lease_invalid`,
`paused` or `not_staff`, and the worker stops. A reply never carries a value
for another subject, never a sealed blob, and never a special-category answer
whose mode is not `saved`.

The broker logs the op, the subject id, the code and the duration - never
`args` or `result`, which carry answers, codes and links.

The five `portal_*` operations serve every registry vendor (R70-R72, R96,
R99; `portal_vendors.py`). While the operator's
`HUNTER_PORTAL_AUTOMATION_ENABLED` is off they all answer `not_available`.
Otherwise the ones that **release** something for an account - credentials,
`profile_fields` and `mail_code` - also need the rest of R69 for the
account's own vendor (the profile's opt-in with a current consent to that
vendor's text, `not_available`) and the account's `bot_access_enabled`
(`bot_access_disabled`). The ones that **report** what already happened on
the portal (`portal_account_created`, `_verified`, `portal_login_result`,
`portal_status_rows`) need only the lease: a consent withdrawn mid-job must
not leave the vault disagreeing with the portal.
"""

import asyncio
import grp
import hmac
import json
import os
import re
import socket
import stat
import struct
import sys
import time
import unicodedata
import uuid
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from typing import Any, Callable, Optional
from urllib.parse import parse_qsl, urlsplit

import structlog
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from server.config import settings
from server.hunter_worker import portal_status
from server.models.hunter import (
    HunterAnswer,
    HunterApplication,
    HunterDocument,
    HunterMailCode,
    HunterPortalAccount,
    HunterPosting,
    HunterProfile,
    HunterStatusSuggestion,
)
from server.models.user import User
from server.services.hunter import answers as answers_service
from server.services.hunter import broker_protocol as protocol
from server.services.hunter import (
    executors,
    followups,
    links,
    pipeline,
    portal_accounts,
    portal_gate,
    portal_vendors,
    suggestions,
    tailor,
)
from server.services.hunter.common import as_utc, utcnow, write_audit
from server.services.hunter.vault_crypto import SealedBlob, build_context, sealer_for

logger = structlog.get_logger(__name__)

LIVENESS_WINDOW = timedelta(seconds=60)
MAX_FIELDS = 120
MAX_TEXT = 1000
MAX_OPTIONS = 200
SPECIAL_TYPES = frozenset({"eeo", "special"})
CONSENT_TYPES = frozenset({"consent", "attestation"})
ACCOUNT_CODE_STATES = frozenset({"pending_creation", "awaiting_verification"})
LINK_KINDS = frozenset({"verify_link", "magic_link"})
PROOF_TEXT_LIMIT = 200
# How long an email-code sign-in attempt may take its one code (R98): the
# unreported-login sweep's window (`autopilot.UNREPORTED_LOGIN_GRACE`), after
# which the attempt counts as failed anyway.
SIGN_IN_WINDOW = timedelta(minutes=15)
PORTAL_OPS = frozenset({
    "portal_credentials", "portal_account_created", "portal_account_verified", "portal_login_result",
    "portal_status_rows",
})
# Account states a lease may be held in; anything else is `lease_invalid`.
PORTAL_LIVE_STATES = frozenset({"pending_creation", "awaiting_verification", "active", "needs_attention", "locked_out"})
CREDENTIALS_AUDIT = "hunter.portal.credentials_released"
DETAILS_KEYS = frozenset({"consent_text_sha256", "fields_used"})
SHA256_HEX = re.compile(r"[0-9a-f]{64}")
MAX_FIELD_NAME = 120


class Refused(Exception):
    """An operation's refusal, answered as `{ok: false, error: {code}}`."""

    def __init__(self, code: str):
        super().__init__(code)
        self.code = code


# --- liveness (`GET /automation/status`) ---------------------------------------------------

_liveness: dict[str, Any] = {"last_ping_at": None, "worker_id": None, "version": None}


def worker_status() -> dict[str, Any]:
    """The worker's liveness as the last `ping` recorded it: online when it
    pinged within the last 60 seconds."""
    last = _liveness["last_ping_at"]
    return {
        "online": last is not None and utcnow() - last <= LIVENESS_WINDOW,
        "last_ping_at": last,
        "worker_id": _liveness["worker_id"],
        "version": _liveness["version"],
    }


def reset_for_tests() -> None:
    _liveness.update(last_ping_at=None, worker_id=None, version=None)
    _resolved.clear()


# --- per-lease resolved values -------------------------------------------------------------


@dataclass
class _Resolved:
    """What `resolve_fields` released under one lease, kept in this process
    only, for the sealed snapshot.

    Its lifetime is the lease's, keyed by the lease token: kept while that
    token still holds a live lease on the row (the worker's heartbeats extend
    it), dropped at completion, `report_needs_input`, a `lease_invalid`
    refusal of the token, or once the row no longer holds the token live.
    Never by the entry's own age: a long job's early answers must survive to
    the sealed "answers as sent" record (review #13, #24)."""

    application_id: uuid.UUID
    values: dict[str, dict[str, Any]] = field(default_factory=dict)


_resolved: dict[str, _Resolved] = {}


async def _prune(db: AsyncSession, now: datetime) -> None:
    """Drop every entry whose token no longer holds a live lease on its row."""
    if not _resolved:
        return
    ids = {entry.application_id for entry in _resolved.values()}
    live = {
        row.id: (row.lease_token, as_utc(row.lease_expires_at))
        for row in (
            await db.execute(
                select(HunterApplication.id, HunterApplication.lease_token, HunterApplication.lease_expires_at).where(
                    HunterApplication.id.in_(ids)
                )
            )
        ).all()
    }
    for token, entry in list(_resolved.items()):
        lease = live.get(entry.application_id)
        if lease is None or lease[0] != token or lease[1] is None or lease[1] <= now:
            _resolved.pop(token, None)


# --- the checks every operation runs (R52) -------------------------------------------------


@dataclass
class Subject:
    kind: str
    row: Any
    user: User
    profile: HunterProfile
    token: str


def _subject_args(args: dict[str, Any]) -> tuple[str, uuid.UUID, Optional[str]]:
    subject = args.get("subject")
    if not isinstance(subject, dict) or subject.get("kind") not in ("application", "account"):
        raise Refused(protocol.BAD_ARGS)
    try:
        subject_id = uuid.UUID(str(subject.get("id")))
    except (TypeError, ValueError):
        raise Refused(protocol.BAD_ARGS) from None
    token = args.get("lease_token")
    if not isinstance(token, str) or not token or len(token) > 64:
        token = None
    return subject["kind"], subject_id, token


def is_staff(user: Optional[User]) -> bool:
    """Active, not deleted, and holding Hunter - the same check
    `require_permission(Permission.HUNTER)` makes, read from the live row.
    The name and the `not_staff` reply code predate ADR-037 and are kept: the
    worker matches on the code."""
    from server.auth.dependencies import has_permission
    from server.auth.permissions import Permission

    return (
        user is not None
        and bool(user.is_active)
        and user.deleted_at is None
        and has_permission(user, Permission.HUNTER)
    )


def is_paused(profile: Optional[HunterProfile]) -> bool:
    return (
        profile is None
        or profile.apply_mode == "paused"
        or profile.paused_at is not None
        or profile.admin_suspended_at is not None
    )


def _drop_resolved(token: Optional[str]) -> None:
    """A token refused as `lease_invalid` releases what it resolved."""
    if token:
        _resolved.pop(token, None)


async def _verify(
    db: AsyncSession, args: dict[str, Any], expected: frozenset[str], now: datetime, *, also: frozenset = frozenset()
) -> Subject:
    """The R52 checks, in order. `also` are statuses accepted for an
    idempotent replay (the caller decides what to return)."""
    kind, subject_id, token = _subject_args(args)
    model = HunterApplication if kind == "application" else HunterPortalAccount
    row = await db.get(model, subject_id, populate_existing=True)
    if row is None or token is None or not hmac.compare_digest(
        (row.lease_token or "").encode("utf-8"), token.encode("utf-8")
    ):
        _drop_resolved(token)
        raise Refused(protocol.LEASE_INVALID)
    expires = as_utc(row.lease_expires_at)
    if expires is None or expires <= now:
        _drop_resolved(token)
        raise Refused(protocol.LEASE_INVALID)
    status = row.status if kind == "application" else row.state
    if status not in expected and status not in also:
        _drop_resolved(token)
        raise Refused(protocol.LEASE_INVALID)
    user = await db.get(User, row.user_id, populate_existing=True)
    if not is_staff(user):
        raise Refused(protocol.NOT_STAFF)
    profile = (
        await db.execute(select(HunterProfile).where(HunterProfile.user_id == row.user_id))
    ).scalar_one_or_none()
    if is_paused(profile):
        raise Refused(protocol.PAUSED)
    return Subject(kind, row, user, profile, token)


def _text(value: Any, limit: int = MAX_TEXT) -> Optional[str]:
    return value[:limit] if isinstance(value, str) and value.strip() else None


def _options(value: Any) -> Optional[list[str]]:
    if not isinstance(value, list):
        return None
    return [option[:MAX_TEXT] for option in value[:MAX_OPTIONS] if isinstance(option, str)] or None


# --- operations ---------------------------------------------------------------------------


async def op_ping(db: AsyncSession, args: dict[str, Any], now: datetime) -> dict[str, Any]:
    _liveness.update(
        last_ping_at=now,
        worker_id=_text(args.get("worker_id"), 64),
        version=_text(args.get("version"), 32),
    )
    return {"ok": True}


def _contact_email(profile: HunterProfile) -> Optional[str]:
    email = profile.contact_email
    if not email or not profile.use_plus_alias or "@" not in email:
        return email
    local, domain = email.rsplit("@", 1)
    return email if "+" in local else f"{local}+hunter@{domain}"


def _kind(args: dict[str, Any]) -> Optional[str]:
    subject = args.get("subject")
    return subject.get("kind") if isinstance(subject, dict) else None


def _application_only(args: dict[str, Any]) -> None:
    if _kind(args) != "application":
        raise Refused(protocol.BAD_ARGS)


async def _answers_by(db: AsyncSession, user_id, company_key: Optional[str]) -> tuple[dict, dict]:
    rows = (await db.execute(select(HunterAnswer).where(HunterAnswer.user_id == user_id))).scalars().all()
    by_key = {(row.question_key, row.scope): row for row in rows}
    # By wording, only the answers that may speak for this application's company (answers.hash_index).
    return by_key, answers_service.hash_index(rows, company_key)


def _answer_for(by_key: dict, key: str, company_key: Optional[str]) -> Optional[HunterAnswer]:
    if company_key and (key, f"company:{company_key}") in by_key:
        return by_key[(key, f"company:{company_key}")]
    return by_key.get((key, "global"))


def _declined(options: Optional[list[str]]) -> dict[str, Any]:
    option = answers_service.decline_option(options)
    return {"status": "decline", "value": option} if option is not None else {"status": "decline"}


async def _resolve_one(
    item: dict[str, Any], plan_by_key: dict, plan_by_hash: dict, by_key: dict, by_hash: dict, company_key
) -> tuple[dict[str, Any], Optional[dict[str, Any]]]:
    """`(reply, snapshot entry)` for one form field."""
    label = _text(item.get("label")) or ""
    options = _options(item.get("options"))
    field_type = item.get("type") if isinstance(item.get("type"), str) else ""
    required = item.get("required") is True
    label_hash = answers_service.match_hash(label) if label else None

    if field_type in CONSENT_TYPES:
        # Only a saved answer the user gave to this exact wording (R52).
        answer = by_hash.get(label_hash) if label_hash else None
        if answer is None or answer.answer_mode != "saved" or answer.sensitivity != "normal":
            return {"status": "consent_unseen"}, None
        value = answers_service.canonical_option((answer.value_json or {}).get("value"), options)
        entry = {"question_key": answer.question_key, "question_text": label, "answer_mode": "saved",
                 "source": "saved", "value": value}
        return {"status": "value", "value": value}, entry

    key = item.get("key") if isinstance(item.get("key"), str) else None
    planned = (plan_by_key.get(key) if key else None) or (plan_by_hash.get(label_hash) if label_hash else None)
    special = field_type in SPECIAL_TYPES or bool(planned and (planned.get("masked") or planned.get("sensitivity") == "special"))

    if special:
        # Read live; released only when its mode is `saved` (R52, R53).
        question_key = (planned or {}).get("question_key") or key
        answer = _answer_for(by_key, question_key, company_key) if question_key else None
        if answer is None and label_hash:
            answer = by_hash.get(label_hash)
        if answer is not None and answer.answer_mode == "saved":
            value = answers_service.canonical_option(await answers_service.read_value(answer), options)
            entry = {"question_key": answer.question_key, "question_text": label, "answer_mode": "saved",
                     "source": (planned or {}).get("source") or "saved", "value": value}
            return {"status": "value", "value": value}, entry
        reply = _declined(options)
        entry = {"question_key": question_key or f"form:{(label_hash or '')[:16]}", "question_text": label,
                 "answer_mode": "decline", "source": (planned or {}).get("source") or "decline",
                 "value": reply.get("value")}
        return reply, entry

    if planned is None:
        return {"status": "missing"} if required else {"status": "missing", "optional": True}, None
    mode = planned.get("answer_mode")
    if mode == "decline":
        reply = _declined(options)
        entry = {**_entry(planned, label), "value": reply.get("value")}
        return reply, entry
    if mode != "saved" or planned.get("value") is None:
        return ({"status": "missing"} if required else {"status": "missing", "optional": True}), None
    value = answers_service.canonical_option(planned.get("value"), options)
    return {"status": "value", "value": value}, {**_entry(planned, label), "value": value}


def _entry(planned: dict[str, Any], label: str) -> dict[str, Any]:
    return {
        "question_key": planned.get("question_key"),
        "question_text": planned.get("question_text") or label,
        "answer_mode": planned.get("answer_mode"),
        "source": planned.get("source"),
    }


async def op_resolve_fields(db: AsyncSession, args: dict[str, Any], now: datetime) -> dict[str, Any]:
    _application_only(args)
    subject = await _verify(db, args, frozenset({"submitting"}), now)
    fields = args.get("fields")
    if not isinstance(fields, list) or len(fields) > MAX_FIELDS or not all(isinstance(f, dict) for f in fields):
        raise Refused(protocol.BAD_ARGS)
    application = subject.row
    plan = [item for item in (application.answers_plan or []) if isinstance(item, dict)]
    plan_by_key = {item.get("question_key"): item for item in plan if item.get("question_key")}
    plan_by_hash = {
        answers_service.match_hash(item["question_text"]): item for item in plan if item.get("question_text")
    }
    by_key, by_hash = await _answers_by(db, application.user_id, application.company_key)
    await _prune(db, now)
    entry = _resolved.get(subject.token)
    if entry is None or entry.application_id != application.id:
        entry = _resolved[subject.token] = _Resolved(application.id)
    replies = []
    for index, item in enumerate(fields):
        ref = item.get("ref")
        ref = ref[:200] if isinstance(ref, str) else str(index)
        reply, snapshot_entry = await _resolve_one(
            item, plan_by_key, plan_by_hash, by_key, by_hash, application.company_key
        )
        if snapshot_entry is not None:
            entry.values[snapshot_entry["question_key"] or ref] = snapshot_entry
        replies.append({"ref": ref, **reply})
    return {"fields": replies}


def _question_key(question: dict[str, Any], label: str) -> str:
    from server.services.hunter import catalog

    key = question.get("key")
    if isinstance(key, str) and catalog.question(key) is not None:
        return key
    return f"{answers_service.CUSTOM_PREFIX}{answers_service.match_hash(label)[:16]}"


async def op_report_needs_input(db: AsyncSession, args: dict[str, Any], now: datetime) -> dict[str, Any]:
    _application_only(args)
    subject = await _verify(db, args, frozenset({"submitting"}), now)
    questions = args.get("questions")
    if not isinstance(questions, list) or not questions or len(questions) > MAX_FIELDS:
        raise Refused(protocol.BAD_ARGS)
    application = subject.row
    if application.submit_clicked_at is not None:
        # The click may have reached the employer: from there only `submit_uncertain` follows (R67). A
        # question after the click would send the user back through an approval and a second click.
        raise Refused(protocol.BAD_ARGS)
    plan = [dict(item) for item in (application.answers_plan or []) if isinstance(item, dict)]
    planned_keys = {item.get("question_key") for item in plan}
    existing = {
        row.question_key: row
        for row in (
            await db.execute(select(HunterAnswer).where(HunterAnswer.user_id == application.user_id))
        ).scalars().all()
        if row.scope == "global"
    }
    added = 0
    for question in questions:
        if not isinstance(question, dict):
            raise Refused(protocol.BAD_ARGS)
        label = _text(question.get("label"))
        if label is None:
            continue
        key = _question_key(question, label)
        if key not in existing:
            row = HunterAnswer(
                id=uuid.uuid4(), user_id=application.user_id, question_key=key, scope="global",
                answer_mode="ask", sensitivity="normal", value_kind="text", value_json={"value": None},
                question_text=label, question_options=_options(question.get("options")),
                match_hash=answers_service.match_hash(label), source="form",
            )
            db.add(row)
            existing[key] = row
        if key not in planned_keys:
            plan.append({
                "question_key": key, "question_text": label, "source": "ask", "answer_mode": "ask",
                "sensitivity": "normal", "value": None, "masked": False,
                "required": question.get("required") is not False,
            })
            planned_keys.add(key)
            added += 1
    document = await db.get(HunterDocument, application.document_id) if application.document_id else None
    package = tailor.package_sha256(
        document.sha256 if document else "", application.rewrite_level or 0, application.unverified_claims or [], plan
    )
    await pipeline.transition(
        db, application, "needs_input", actor="system", block_reason="form_question_unanswered",
        details={"package_sha256": package},
        values={
            "answers_plan": plan, "package_sha256": package, "approved_snapshot_sha256": None,
            "approved_at": None, "approved_by": None,
            "lease_owner": None, "lease_token": None, "lease_expires_at": None,
        },
    )
    await db.commit()
    _resolved.pop(subject.token, None)
    return {"status": "needs_input", "added": added}


async def op_pre_click(db: AsyncSession, args: dict[str, Any], now: datetime) -> dict[str, Any]:
    _application_only(args)
    subject = await _verify(db, args, frozenset({"submitting"}), now)
    application = subject.row
    document = await db.get(HunterDocument, application.document_id) if application.document_id else None
    if document is None or document.locked_at is None:
        return {"ok": False, "reason": "document_not_locked"}
    claimed = args.get("document_sha256")
    if claimed is not None and claimed != document.sha256:
        return {"ok": False, "reason": "document_changed"}
    package = tailor.package_sha256(
        document.sha256, application.rewrite_level or 0, application.unverified_claims or [],
        [item for item in (application.answers_plan or []) if isinstance(item, dict)],
    )
    if not application.approved_snapshot_sha256 or not hmac.compare_digest(
        package, application.approved_snapshot_sha256
    ):
        return {"ok": False, "reason": "package_changed"}
    return {"ok": True}


def _proof(value: Any) -> dict[str, Any]:
    if not isinstance(value, dict) or set(value) - {
        "method", "adapter", "final_url_host", "final_url_path", "confirmation_sha256", "clicked_at",
        "resume_sha256", "form_schema_sha256", "answers_count",
    }:
        raise Refused(protocol.BAD_ARGS)
    proof: dict[str, Any] = {}
    for key, item in value.items():
        if key == "answers_count":
            if item is not None and (isinstance(item, bool) or not isinstance(item, int)):
                raise Refused(protocol.BAD_ARGS)
            proof[key] = item
        elif item is None or isinstance(item, str):
            text = item[:PROOF_TEXT_LIMIT] if item else item
            if key == "final_url_path" and text:
                text = text.split("?", 1)[0].split("#", 1)[0]
            proof[key] = text
        else:
            raise Refused(protocol.BAD_ARGS)
    proof.setdefault("method", "auto")
    return proof


def _snapshot(plan: list[dict], resolved: Optional[_Resolved]) -> bytes:
    """The answers as sent: the plan, with what `resolve_fields` released
    merged over it (special values included - this is sealed)."""
    released = dict(resolved.values) if resolved is not None else {}
    entries = []
    for item in plan:
        key = item.get("question_key")
        sent = released.pop(key, None) if key else None
        base = {
            "question_key": key, "question_text": item.get("question_text"),
            "answer_mode": item.get("answer_mode"), "source": item.get("source"), "value": item.get("value"),
        }
        entries.append({**base, **sent} if sent else base)
    entries.extend(released.values())
    return json.dumps({"answers": entries}, sort_keys=True, default=str).encode("utf-8")


async def op_complete_submission(db: AsyncSession, args: dict[str, Any], now: datetime) -> dict[str, Any]:
    _application_only(args)
    subject = await _verify(db, args, frozenset({"submitting"}), now, also=frozenset({"submitted"}))
    application = subject.row
    if application.status == "submitted":
        # The same token again: already done (the worker retried a lost reply).
        return {"status": "submitted"}
    proof = _proof(args.get("proof"))
    document = await db.get(HunterDocument, application.document_id) if application.document_id else None
    if document is None or document.locked_at is None:
        raise Refused(protocol.BAD_ARGS)
    plan = [item for item in (application.answers_plan or []) if isinstance(item, dict)]
    sealer = sealer_for(answers_service.PURPOSE)
    context = build_context(
        purpose=answers_service.PURPOSE, user_id=application.user_id, owner_id=application.id,
        secret_id=application.id, version=1, tenant=application.company_key,
    )
    entry = _resolved.get(subject.token)
    if entry is not None and entry.application_id != application.id:
        entry = None  # another row's answers are never sealed under this one
    blob = await sealer.seal(_snapshot(plan, entry), context)
    if executors.form_vendor(application.apply_url):
        executor, adapter = executors.FORM_BOT, executors.form_vendor(application.apply_url)
    elif executors.portal_vendor(application.apply_url):
        executor, adapter = executors.PORTAL_BOT, executors.portal_vendor(application.apply_url)
    else:
        executor, adapter = application.executor, proof.get("adapter")
    proof["adapter"] = proof.get("adapter") or adapter
    profile = subject.profile
    await pipeline.transition(
        db, application, "submitted", actor="system",
        details={
            "executor": executor, "adapter": proof.get("adapter"), "document_id": document.id,
            "attempt": application.attempt_count, "confirmation_sha256": proof.get("confirmation_sha256"),
            "apply_mode": application.apply_mode_at_decision, "rewrite_level": application.rewrite_level,
        },
        values={
            "submitted_at": now,
            "submitted_via": "auto",
            "executor": executor,
            "submitted_document_id": document.id,
            "submitted_document_sha256": document.sha256,
            "submission_proof": proof,
            **blob.columns(prefix="submitted_answers_"),
            **followups.due_values(profile.follow_up_after_days or 7, now),
        },
    )
    # The warm-up is spent when the user approves (`applications.approve`), so
    # completing a submission does not spend it a second time.
    await db.commit()
    _resolved.pop(subject.token, None)
    return {"status": "submitted"}


def _link_host(value: str) -> Optional[str]:
    try:
        parts = urlsplit(value.strip())
    except ValueError:
        return None
    if parts.scheme.lower() != "https" or parts.username is not None or parts.password is not None:
        return None
    return (parts.hostname or "").lower().rstrip(".") or None


def _sign_in_open(account: Optional[HunterPortalAccount], now: datetime) -> bool:
    """An email-code vendor's account mid sign-in (R98): `active`, its one
    attempt spent by `portal_credentials('login')`, not yet reported, and
    started no longer than `SIGN_IN_WINDOW` ago. The start is the broker's
    own stamp (`sign_in_started_at`), never `last_login_at`, which the
    worker's role may write."""
    started = as_utc(account.sign_in_started_at) if account is not None else None
    return (
        account is not None
        and portal_vendors.signs_in_by_mail(account.vendor)
        and account.state == "active"
        and (account.consecutive_login_failures or 0) >= 1
        and started is not None
        and now - SIGN_IN_WINDOW <= started <= now
    )


async def _take_sign_in_code(db: AsyncSession, account: HunterPortalAccount, now: datetime) -> None:
    """Stamp the attempt's one code as taken (R98), in the transaction that
    consumes it: exactly one caller per attempt gets the row, so two
    concurrent `mail_code` calls cannot both release a code. The caller
    commits; any refusal rolls the stamp back with the consume."""
    taken = await db.execute(
        update(HunterPortalAccount)
        .where(
            HunterPortalAccount.id == account.id,
            HunterPortalAccount.state == "active",
            HunterPortalAccount.consecutive_login_failures >= 1,
            HunterPortalAccount.sign_in_started_at == account.sign_in_started_at,
            HunterPortalAccount.sign_in_code_taken_at.is_(None),
        )
        .values(sign_in_code_taken_at=now)
        .execution_options(synchronize_session=False)
    )
    if taken.rowcount != 1:
        await db.rollback()
        raise Refused(protocol.LOGIN_BLOCKED)


async def op_mail_code(db: AsyncSession, args: dict[str, Any], now: datetime) -> dict[str, Any]:
    """A mailed code or link for the subject, consumed as it is returned.

    An application's own codes are its post-submit form codes (R67). An
    account's are its verification mail while it is being created (R71), or,
    for an email-code vendor (Oracle, MyGreenhouse), the one-time sign-in code
    of the attempt in progress (`otp` only, one per attempt, R96, R98) - asked
    for under the account's lease or under the lease of an application
    approved for that account. Every host is the account's tenant host or the
    application's apply host, exactly. A sign-in code is one received since
    the attempt started, and taking it stamps the attempt in the same
    transaction; polling before it arrives stamps nothing."""
    kind = _kind(args)
    wanted = args.get("kind")
    # The email-code account whose sign-in attempt this request reads.
    signing_in: Optional[HunterPortalAccount] = None
    if kind == "application":
        subject = await _verify(db, args, frozenset({"submitting"}), now)
        owner = HunterMailCode.application_id == subject.row.id
        expected_host = executors.apply_host(subject.row.apply_url)
        account_id = subject.row.portal_account_id
        account = (
            await db.get(HunterPortalAccount, account_id, populate_existing=True)
            if account_id is not None and wanted == "otp" else None
        )
        if account is not None and account.user_id == subject.row.user_id and _sign_in_open(account, now):
            _portal_gate(subject, account, now)
            if account.sign_in_code_taken_at is not None:
                raise Refused(protocol.LOGIN_BLOCKED)
            tenant_host = (account.tenant_host or "").lower().rstrip(".") or None
            if tenant_host != expected_host:
                raise Refused(protocol.CODE_HOST_MISMATCH)
            owner = HunterMailCode.portal_account_id == account.id
            signing_in = account
    else:
        subject = await _verify(db, args, ACCOUNT_CODE_STATES | {"active"}, now)
        if subject.row.state == "active" and not (wanted == "otp" and _sign_in_open(subject.row, now)):
            # An active account has no verification mail left to read: only
            # an email-code sign-in in progress may ask for its code.
            raise Refused(protocol.LEASE_INVALID)
        _portal_gate(subject, subject.row, now)
        if subject.row.state == "active":
            if subject.row.sign_in_code_taken_at is not None:
                raise Refused(protocol.LOGIN_BLOCKED)
            signing_in = subject.row
        owner = HunterMailCode.portal_account_id == subject.row.id
        expected_host = (subject.row.tenant_host or "").lower().rstrip(".") or None
    origin_host = args.get("origin_host")
    if origin_host is not None and (
        not isinstance(origin_host, str) or origin_host.lower().rstrip(".") != (expected_host or "")
    ):
        raise Refused(protocol.CODE_HOST_MISMATCH)
    statement = select(HunterMailCode).where(
        owner,
        HunterMailCode.user_id == subject.row.user_id,
        HunterMailCode.consumed_at.is_(None),
        HunterMailCode.expires_at > now,
    )
    if wanted == "otp":
        statement = statement.where(HunterMailCode.kind == "otp")
    elif wanted == "link":
        statement = statement.where(HunterMailCode.kind.in_(LINK_KINDS))
    elif wanted is not None:
        raise Refused(protocol.BAD_ARGS)
    if signing_in is not None:
        # Only a code mailed for this attempt: one received before it began
        # belongs to an earlier attempt (or to nobody) and is never released.
        statement = statement.where(HunterMailCode.received_at >= signing_in.sign_in_started_at)
    code = (
        await db.execute(statement.order_by(HunterMailCode.received_at.desc()).limit(1))
    ).scalar_one_or_none()
    if code is None:
        return {"found": False}
    if signing_in is not None:
        await _take_sign_in_code(db, signing_in, now)
    consumed = await db.execute(
        update(HunterMailCode)
        .where(HunterMailCode.id == code.id, HunterMailCode.consumed_at.is_(None))
        .values(consumed_at=now)
        .execution_options(synchronize_session=False)
    )
    if consumed.rowcount != 1:
        await db.rollback()
        return {"found": False}
    context = build_context(
        purpose="mail", user_id=code.user_id, owner_id=code.portal_account_id or code.application_id,
        secret_id=code.id, version=1, tenant=code.sender_domain,
    )
    value = (await sealer_for("mail").open(SealedBlob.from_row(code), context)).decode("utf-8")
    if code.kind in LINK_KINDS:
        host = _link_host(value)
        if host is None or expected_host is None or host != expected_host:
            # Consumed either way: a link for the wrong host is never offered again.
            await db.commit()
            raise Refused(protocol.CODE_HOST_MISMATCH)
    await db.commit()
    return {"found": True, "kind": code.kind, "value": value}


async def op_profile_fields(db: AsyncSession, args: dict[str, Any], now: datetime) -> dict[str, Any]:
    expected = frozenset({"submitting"}) if _kind(args) == "application" else ACCOUNT_CODE_STATES
    subject = await _verify(db, args, expected, now)
    if subject.kind == "account":
        _portal_gate(subject, subject.row, now)
    profile = subject.profile
    return {
        "first_name": profile.legal_first_name,
        "middle_name": profile.legal_middle_name,
        "last_name": profile.legal_last_name,
        "preferred_name": profile.preferred_name,
        "email": _contact_email(profile),
        "phone": profile.phone_e164,
        "city": profile.city,
        "region": profile.region,
        "postal_code": profile.postal_code,
        "country": profile.country,
        "links": profile.links or [],
        "current_employer": profile.current_employer,
        "current_title": profile.current_title,
    }


# --- portal vendors (R69-R72, R96, R99) -----------------------------------------------------


def _portal_gate(subject: Subject, account: HunterPortalAccount, now: datetime) -> None:
    """R69, R96 for an operation that releases something: the user's opt-in
    and current consent for the account's own vendor, then the account's own
    `bot_access_enabled`."""
    if account.vendor not in portal_vendors.VENDORS or not portal_gate.available(subject.profile, account.vendor, now):
        raise Refused(protocol.NOT_AVAILABLE)
    if not account.bot_access_enabled:
        raise Refused(protocol.BOT_ACCESS_DISABLED)


async def _portal_subject(
    db: AsyncSession, args: dict[str, Any], now: datetime, states: frozenset, *,
    also: frozenset = frozenset(), application_ok: bool = False,
) -> tuple[Subject, HunterPortalAccount]:
    """The R52 checks on the subject's own lease, and the account it names.

    An `account` subject is the account itself, in one of `states` (or `also`
    for a replay). An `application` subject, where `application_ok`, holds the
    lease while `submitting`, and the account is the one it was approved for
    (`portal_account_id`) - never one it merely names."""
    kind = _kind(args)
    if kind == "application":
        if not application_ok:
            raise Refused(protocol.BAD_ARGS)
        subject = await _verify(db, args, frozenset({"submitting"}), now)
        account_id = subject.row.portal_account_id
        account = (
            await db.get(HunterPortalAccount, account_id, populate_existing=True) if account_id is not None else None
        )
        if account is None or account.user_id != subject.row.user_id or account.state not in states | also:
            raise Refused(protocol.LEASE_INVALID)
        return subject, account
    if kind != "account":
        raise Refused(protocol.BAD_ARGS)
    subject = await _verify(db, args, states, now, also=also)
    return subject, subject.row


async def op_portal_credentials(db: AsyncSession, args: dict[str, Any], now: datetime) -> dict[str, Any]:
    """R70, R72, R96: the login for the tenant's own origin. `create`
    releases the pending password of an account still to be created; `login`
    spends the account's one attempt - the counter, `last_login_at` and the
    attempt's broker-only start (`sign_in_started_at`, with no code taken
    yet) are committed before the reply, so a crash cannot produce a second
    attempt unseen. An email-code vendor's login is the email alone
    (`password` None): the code it then needs comes from `mail_code`."""
    purpose = args.get("purpose")
    if purpose == "create":
        if _kind(args) != "account":
            raise Refused(protocol.BAD_ARGS)
        subject, account = await _portal_subject(db, args, now, frozenset({"pending_creation"}))
    elif purpose == "login":
        subject, account = await _portal_subject(db, args, now, PORTAL_LIVE_STATES, application_ok=True)
    else:
        raise Refused(protocol.BAD_ARGS)
    _portal_gate(subject, account, now)
    if not portal_accounts.origin_matches(args.get("origin"), account.tenant_host):
        raise Refused(protocol.ORIGIN_MISMATCH)

    entry = portal_vendors.VENDORS[account.vendor]
    by_mail = entry.auth == portal_vendors.EMAIL_CODE
    if purpose == "create":
        secret = await portal_accounts.pending_password(db, account) if entry.creates_accounts else None
        if secret is None:
            raise Refused(protocol.NOT_AVAILABLE)
        password = await portal_accounts.open_password(account, secret)
    else:
        locked_until = as_utc(account.locked_until)
        if (
            account.state != "active"
            or (account.consecutive_login_failures or 0) != 0
            or (locked_until is not None and locked_until > now)
        ):
            raise Refused(protocol.LOGIN_BLOCKED)
        password = None
        if not by_mail:
            secret = await portal_accounts.current_password(db, account)
            if secret is None:
                raise Refused(protocol.LOGIN_BLOCKED)
            password = await portal_accounts.open_password(account, secret)
        spent = await db.execute(
            update(HunterPortalAccount)
            .where(
                HunterPortalAccount.id == account.id,
                HunterPortalAccount.state == "active",
                HunterPortalAccount.bot_access_enabled.is_(True),
                HunterPortalAccount.consecutive_login_failures == 0,
            )
            .values(
                consecutive_login_failures=HunterPortalAccount.consecutive_login_failures + 1, last_login_at=now,
                sign_in_started_at=now, sign_in_code_taken_at=None,
            )
            .execution_options(synchronize_session=False)
        )
        if spent.rowcount != 1:
            # Another request spent the attempt first.
            await db.rollback()
            raise Refused(protocol.LOGIN_BLOCKED)
    write_audit(
        db, account.user_id, CREDENTIALS_AUDIT, None, {"account_id": str(account.id), "purpose": purpose},
    )
    await db.commit()
    return {"login_email": account.login_email, "username": account.username, "password": password}


def _details_used(value: Any) -> dict[str, Any]:
    """`{consent_text_sha256, fields_used[]}`: the hash of the consent text the
    worker recognised and ticked (or None when there was none), and the form
    fields it filled - names only, never values."""
    if not isinstance(value, dict) or set(value) - DETAILS_KEYS:
        raise Refused(protocol.BAD_ARGS)
    digest = value.get("consent_text_sha256")
    if digest is not None and not (isinstance(digest, str) and SHA256_HEX.fullmatch(digest)):
        raise Refused(protocol.BAD_ARGS)
    fields = value.get("fields_used", [])
    if not isinstance(fields, list) or len(fields) > MAX_FIELDS or not all(
        isinstance(name, str) and 0 < len(name) <= MAX_FIELD_NAME for name in fields
    ):
        raise Refused(protocol.BAD_ARGS)
    return {"consent_text_sha256": digest, "fields_used": fields}


async def op_portal_account_created(db: AsyncSession, args: dict[str, Any], now: datetime) -> dict[str, Any]:
    """R70, R96: the account exists on the portal. The pending password
    becomes current and the account waits for its verification mail, or is
    `active` at once when its vendor does not confirm by mail. Idempotent."""
    subject, account = await _portal_subject(
        db, args, now, frozenset({"pending_creation"}), also=frozenset({"awaiting_verification", "active"})
    )
    entry = portal_vendors.VENDORS.get(account.vendor)
    verifies = entry is None or entry.verify_by_mail
    if account.state != "pending_creation":
        if account.state != ("awaiting_verification" if verifies else "active"):
            raise Refused(protocol.LEASE_INVALID)
        return {"state": account.state}
    details = _details_used(args.get("details_used"))
    if not await portal_accounts.mark_created(db, account, details, now):
        raise Refused(protocol.BAD_ARGS)
    await db.commit()
    return {"state": account.state}


async def op_portal_account_verified(db: AsyncSession, args: dict[str, Any], now: datetime) -> dict[str, Any]:
    """R71: the verification link worked. `awaiting_verification -> active`;
    the autopilot then schedules the applications waiting on it. Idempotent."""
    subject, account = await _portal_subject(
        db, args, now, frozenset({"awaiting_verification"}), also=frozenset({"active"})
    )
    if account.state == "awaiting_verification":
        account.state = "active"
        await db.commit()
    return {"state": account.state}


async def op_portal_login_result(db: AsyncSession, args: dict[str, Any], now: datetime) -> dict[str, Any]:
    """R72: `true` gives the account its attempt back; `false` - a failure, an
    MFA prompt or a CAPTCHA - disables the bot on it and hands every
    application waiting on it back to the user."""
    ok = args.get("ok")
    if not isinstance(ok, bool):
        raise Refused(protocol.BAD_ARGS)
    subject, account = await _portal_subject(db, args, now, PORTAL_LIVE_STATES, application_ok=True)
    if not ok:
        moved = await portal_accounts.record_login_failure(db, account)
        return {"state": account.state, "applications_returned": moved}
    if account.state == "active":
        account.consecutive_login_failures = 0
        account.last_login_at = now
        await db.commit()
    return {"state": account.state}


# --- MyGreenhouse status rows (R99) ---------------------------------------------------------

# The four states a portal status can mean; never `submitted` (as `autopilot`).
STATUS_ROW_STATES = frozenset({"interviewing", "offer", "rejected", "withdrawn"})
EXACT_CONFIDENCE = 1.00
FUZZY_CONFIDENCE = 0.60
MYGREENHOUSE_RULE = "mygreenhouse"
_GREENHOUSE_JOB = re.compile(r"/jobs/(\d{1,20})(?:/|$)")
_TITLE_NOISE = re.compile(r"[^\w]+")


def _status_rows(value: Any) -> list[dict[str, Optional[str]]]:
    """`rows[<=100]` of `{company, title, status, url?}`, every text within
    `broker_protocol`'s limits; anything else is `bad_args`."""
    if not isinstance(value, list) or len(value) > protocol.MAX_STATUS_ROWS:
        raise Refused(protocol.BAD_ARGS)
    rows = []
    for row in value:
        if not isinstance(row, dict) or set(row) - protocol.STATUS_ROW_KEYS:
            raise Refused(protocol.BAD_ARGS)
        out: dict[str, Optional[str]] = {}
        for key in protocol.STATUS_ROW_KEYS:
            text = row.get(key)
            limit = protocol.MAX_STATUS_URL if key == "url" else protocol.MAX_STATUS_TEXT
            if text is not None and not (isinstance(text, str) and len(text) <= limit):
                raise Refused(protocol.BAD_ARGS)
            out[key] = text.strip() if isinstance(text, str) and text.strip() else None
        if out["status"] is None:
            raise Refused(protocol.BAD_ARGS)
        rows.append(out)
    return rows


def _greenhouse_job_id(url: Optional[str]) -> Optional[str]:
    """The Greenhouse job id an https URL on a Greenhouse host names: a job
    board link (`/{board}/jobs/{id}`, the embed form), a `gh_jid`, or a
    MyGreenhouse `/jobs/{id}` path."""
    host = executors.apply_host(url)
    if host is None or not (host == "greenhouse.io" or host.endswith(".greenhouse.io")):
        return None
    parsed = links.classify(url)
    if parsed.target == "greenhouse" and parsed.external_id:
        return parsed.external_id
    parts = urlsplit(url.strip())
    for key, value in parse_qsl(parts.query):
        if key.lower() in ("gh_jid", "job_id") and value.isdigit() and len(value) <= 20:
            return value
    match = _GREENHOUSE_JOB.search(parts.path)
    return match.group(1) if match else None


def _title_key(title: Optional[str]) -> str:
    folded = unicodedata.normalize("NFKC", title or "").casefold()
    return " ".join(_TITLE_NOISE.sub(" ", folded).split())


async def _greenhouse_candidates(db: AsyncSession, user_id) -> list[tuple[HunterApplication, Optional[str], str]]:
    """The user's Greenhouse applications as `(application, job id, title
    key)`: the job id from the apply URL, else the posting's `external_id`."""
    rows = (
        await db.execute(
            select(HunterApplication, HunterPosting)
            .outerjoin(
                HunterPosting,
                (HunterPosting.id == HunterApplication.posting_id) & (HunterPosting.user_id == user_id),
            )
            .where(HunterApplication.user_id == user_id, HunterApplication.target == "greenhouse")
        )
    ).all()
    out = []
    for application, posting in rows:
        job_id = _greenhouse_job_id(application.apply_url)
        if job_id is None and posting is not None and (posting.external_id or "").isdigit():
            job_id = posting.external_id
        out.append((application, job_id, _title_key(posting.title if posting is not None else None)))
    return out


def _match_row(row: dict, candidates: list) -> tuple[Optional[HunterApplication], float]:
    """Exactly one application by the row URL's job id (1.00), else exactly
    one by company key plus normalised title (0.60), else none."""
    job_id = _greenhouse_job_id(row.get("url"))
    if job_id is not None:
        exact = [application for application, candidate_id, _ in candidates if candidate_id == job_id]
        if len(exact) == 1:
            return exact[0], EXACT_CONFIDENCE
        if exact:
            return None, 0.0
    company, title = links.company_key(row.get("company")), _title_key(row.get("title"))
    if not company or not title:
        return None, 0.0
    fuzzy = [
        application for application, _, candidate_title in candidates
        if application.company_key == company and candidate_title == title
    ]
    return (fuzzy[0], FUZZY_CONFIDENCE) if len(fuzzy) == 1 else (None, 0.0)


async def op_portal_status_rows(db: AsyncSession, args: dict[str, Any], now: datetime) -> dict[str, Any]:
    """R99: MyGreenhouse's "My applications" rows, matched API-side to the
    account owner's own Greenhouse applications - which have no portal
    account, so the worker's suggestion trigger would refuse them. Each
    matched row whose status means one of the four portal states, for an
    application `TRANSITIONS` lets move there, becomes a `pending` suggestion
    (`source='portal'`, `rule_id='mygreenhouse'`); one already pending for
    that application and state is not written twice. Never applied here, and
    never by the autopilot (it applies only applications with a portal
    account). A report: the lease alone, like `portal_login_result`."""
    if _kind(args) != "account":
        raise Refused(protocol.BAD_ARGS)
    subject = await _verify(db, args, frozenset({"active"}), now)
    account = subject.row
    if account.vendor != portal_vendors.MYGREENHOUSE:
        raise Refused(protocol.NOT_AVAILABLE)
    # R94, R96: the user's opt-in and current consent, and the account's bot
    # access, before anything is matched or written.
    _portal_gate(subject, account, now)
    rows = _status_rows(args.get("rows"))
    candidates = await _greenhouse_candidates(db, account.user_id)
    matched = suggested = 0
    for row in rows:
        application, confidence = _match_row(row, candidates)
        if application is None:
            continue
        matched += 1
        to_state = portal_status.to_state(row["status"])
        if (
            to_state not in STATUS_ROW_STATES
            or to_state == application.status
            or to_state not in pipeline.TRANSITIONS.get(application.status, frozenset())
        ):
            continue
        pending = await db.scalar(
            select(HunterStatusSuggestion.id).where(
                HunterStatusSuggestion.user_id == account.user_id,
                HunterStatusSuggestion.application_id == application.id,
                HunterStatusSuggestion.status == "pending",
                HunterStatusSuggestion.to_state == to_state,
            ).limit(1)
        )
        if pending is not None:
            continue
        await suggestions.create(
            db, application, source="portal", to_state=to_state, source_ref=str(account.id),
            confidence=confidence, rule_id=MYGREENHOUSE_RULE,
        )
        await db.flush()
        suggested += 1
    await db.commit()
    return {"rows": len(rows), "matched": matched, "suggested": suggested}


OPERATIONS: dict[str, Callable] = {
    "ping": op_ping,
    "profile_fields": op_profile_fields,
    "resolve_fields": op_resolve_fields,
    "report_needs_input": op_report_needs_input,
    "pre_click": op_pre_click,
    "complete_submission": op_complete_submission,
    "portal_credentials": op_portal_credentials,
    "portal_account_created": op_portal_account_created,
    "portal_account_verified": op_portal_account_verified,
    "portal_login_result": op_portal_login_result,
    "mail_code": op_mail_code,
    "portal_status_rows": op_portal_status_rows,
}


def _subject_ref(args: dict[str, Any]) -> Optional[str]:
    subject = args.get("subject") if isinstance(args, dict) else None
    value = subject.get("id") if isinstance(subject, dict) else None
    return str(value)[:40] if value is not None else None


async def dispatch(session_factory: Callable, op: str, args: dict[str, Any]) -> tuple[bool, Any]:
    """`(True, result)` or `(False, code)` for one request."""
    started = time.monotonic()
    code = "ok"
    try:
        if op in PORTAL_OPS and not settings.HUNTER_PORTAL_AUTOMATION_ENABLED:
            # The operator's switch (R69): with it off no portal vendor runs.
            raise Refused(protocol.NOT_AVAILABLE)
        handler = OPERATIONS.get(op)
        if handler is None:
            raise Refused(protocol.UNKNOWN_OP)
        async with session_factory() as db:
            try:
                return True, await handler(db, args, utcnow())
            except BaseException:
                await db.rollback()
                raise
    except Refused as exc:
        code = exc.code
        return False, exc.code
    except Exception as exc:  # noqa: BLE001 - answered, never raised into the connection
        code = protocol.INTERNAL_ERROR
        logger.error("hunter_broker_op_failed", op=op, error=type(exc).__name__)
        return False, protocol.INTERNAL_ERROR
    finally:
        logger.info(
            "hunter_broker_op", op=op[:64], subject=_subject_ref(args), code=code,
            duration_ms=round((time.monotonic() - started) * 1000, 1),
        )


# --- transport (R51) ----------------------------------------------------------------------


def peer_uid(sock: Optional[socket.socket]) -> Optional[int]:
    """The connecting process's uid from `SO_PEERCRED`, or None."""
    if sock is None:
        return None
    if hasattr(socket, "SO_PEERCRED"):
        try:
            creds = sock.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, struct.calcsize("3i"))
        except OSError:
            return None
        _pid, uid, _gid = struct.unpack("3i", creds)
        return uid
    if sys.platform == "darwin":
        try:
            creds = sock.getsockopt(0, 1, 128)
            _version, uid = struct.unpack("II", creds[:8])
            return uid
        except OSError:
            return None
    return None


class BrokerServer:
    def __init__(self, session_factory: Callable, worker_uid: int, read_timeout: float = protocol.READ_TIMEOUT_SECONDS):
        self.session_factory = session_factory
        self.worker_uid = worker_uid
        self.read_timeout = read_timeout

    async def handle(self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        try:
            uid = peer_uid(writer.get_extra_info("socket"))
            if uid is None or uid != self.worker_uid:
                logger.warning("hunter_broker_peer_refused", uid=uid)
                return
            while True:
                try:
                    message = await protocol.read_frame(reader, timeout=self.read_timeout)
                    if message is None:
                        return
                    request_id, op, args = protocol.parse_request(message)
                except protocol.FrameError:
                    logger.info("hunter_broker_connection_closed", reason="frame")
                    return
                ok, value = await dispatch(self.session_factory, op, args)
                reply = protocol.reply_ok(request_id, value) if ok else protocol.reply_error(request_id, value)
                try:
                    await protocol.write_frame(writer, reply)
                except protocol.FrameError:
                    await protocol.write_frame(writer, protocol.reply_error(request_id, protocol.INTERNAL_ERROR))
        except (ConnectionError, OSError):
            return
        finally:
            writer.close()
            try:
                await writer.wait_closed()
            except (ConnectionError, OSError):
                pass


def _prepare_directory(path: str, group: Optional[int]) -> None:
    directory = os.path.dirname(os.path.abspath(path))
    os.makedirs(directory, mode=0o750, exist_ok=True)
    os.chmod(directory, 0o750)
    if group is not None:
        os.chown(directory, -1, group)
    try:
        if stat.S_ISSOCK(os.lstat(path).st_mode):
            os.unlink(path)
    except FileNotFoundError:
        pass


def _group_id(name: Optional[str]) -> Optional[int]:
    if not name:
        return None
    try:
        return grp.getgrnam(name).gr_gid
    except KeyError:
        logger.warning("hunter_broker_group_missing", group=name)
        return None


async def start_server(
    path: str, session_factory: Callable, *, worker_uid: int, group: Optional[str] = None,
    read_timeout: float = protocol.READ_TIMEOUT_SECONDS,
) -> asyncio.AbstractServer:
    """Bind the socket with R51's modes and start accepting."""
    gid = _group_id(group)
    _prepare_directory(path, gid)
    server = BrokerServer(session_factory, worker_uid, read_timeout)
    listener = await asyncio.start_unix_server(server.handle, path=path, limit=protocol.MAX_FRAME_BYTES + 8)
    os.chmod(path, 0o660)
    if gid is not None:
        os.chown(path, -1, gid)
    return listener


async def serve(session_factory: Optional[Callable] = None) -> None:
    """Started from the lifespan when `HUNTER_BROKER_SOCKET` is set."""
    from server.db.database import AsyncSessionLocal

    path = settings.HUNTER_BROKER_SOCKET
    listener = await start_server(
        path, session_factory or AsyncSessionLocal,
        worker_uid=settings.HUNTER_BROKER_WORKER_UID, group=settings.HUNTER_BROKER_GROUP,
    )
    logger.info("hunter_broker_listening")
    try:
        async with listener:
            await listener.serve_forever()
    finally:
        try:
            os.unlink(path)
        except OSError:
            pass
