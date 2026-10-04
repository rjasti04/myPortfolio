"""Hunter Answer Bank service (R11)."""
import json
import uuid
from typing import Any, Dict, List, Optional
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from server.config.settings import HUNTER_ANSWERS_KMS_KEY_ID
from server.models.hunter.answer import Answer
from server.services.hunter.vault_crypto import (
    Sealer,
    build_encryption_context,
    get_sealer,
    seal_secret,
    unseal_secret,
)


VALID_ANSWER_MODES = {"saved", "ask", "decline"}
VALID_SENSITIVITIES = {"normal", "special"}


def _validate_scope(scope: str) -> None:
    if scope == "global":
        return
    if scope.startswith("company:") and len(scope) > len("company:"):
        return
    raise ValueError(f"Invalid scope '{scope}': must be 'global' or 'company:<key>'")


async def list_answers(
    session: AsyncSession,
    user_id: uuid.UUID,
    scope: Optional[str] = None,
    decrypt_specials: bool = False,
    sealer: Optional[Sealer] = None,
) -> List[Dict[str, Any]]:
    """List answers for a user, optionally filtering by scope.

    Special category answers have their values masked unless decrypt_specials is True.
    """
    stmt = select(Answer).where(Answer.user_id == user_id)
    if scope is not None:
        stmt = stmt.where(Answer.scope == scope)
    stmt = stmt.order_by(Answer.question_key)

    result = await session.execute(stmt)
    rows = result.scalars().all()

    active_sealer = sealer or get_sealer()
    out = []
    for a in rows:
        item: Dict[str, Any] = {
            "id": str(a.id),
            "question_key": a.question_key,
            "scope": a.scope,
            "answer_mode": a.answer_mode,
            "sensitivity": a.sensitivity,
            "value_kind": a.value_kind,
            "question_text": a.question_text,
            "question_options": a.question_options,
            "source": a.source,
            "use_count": a.use_count,
            "last_used_at": a.last_used_at.isoformat() if a.last_used_at else None,
        }
        if a.sensitivity == "normal":
            item["value"] = a.value_json
        else:
            if decrypt_specials:
                enc_context = build_encryption_context(
                    app="hunter",
                    purpose="answer",
                    user_id=str(user_id),
                    owner_id=str(user_id),
                    secret_id=str(a.id),
                    version=1,
                    tenant_hash="default",
                )
                plaintext_str = unseal_secret(a, enc_context, sealer=active_sealer)
                item["value"] = json.loads(plaintext_str)
            else:
                item["value"] = None
                item["masked"] = True
        out.append(item)
    return out


async def get_answer(
    session: AsyncSession,
    user_id: uuid.UUID,
    question_key: str,
    scope: str = "global",
    decrypt_special: bool = True,
    sealer: Optional[Sealer] = None,
) -> Optional[Dict[str, Any]]:
    """Retrieve a single answer by key and scope."""
    stmt = select(Answer).where(
        Answer.user_id == user_id,
        Answer.question_key == question_key,
        Answer.scope == scope,
    )
    result = await session.execute(stmt)
    a = result.scalar_one_or_none()
    if not a:
        return None

    active_sealer = sealer or get_sealer()
    item: Dict[str, Any] = {
        "id": str(a.id),
        "question_key": a.question_key,
        "scope": a.scope,
        "answer_mode": a.answer_mode,
        "sensitivity": a.sensitivity,
        "value_kind": a.value_kind,
        "question_text": a.question_text,
        "question_options": a.question_options,
        "source": a.source,
        "use_count": a.use_count,
        "last_used_at": a.last_used_at.isoformat() if a.last_used_at else None,
    }
    if a.sensitivity == "normal":
        item["value"] = a.value_json
    else:
        if decrypt_special:
            enc_context = build_encryption_context(
                app="hunter",
                purpose="answer",
                user_id=str(user_id),
                owner_id=str(user_id),
                secret_id=str(a.id),
                version=1,
                tenant_hash="default",
            )
            plaintext_str = unseal_secret(a, enc_context, sealer=active_sealer)
            item["value"] = json.loads(plaintext_str)
        else:
            item["value"] = None
            item["masked"] = True
    return item



async def upsert_answer(
    session: AsyncSession,
    user_id: uuid.UUID,
    question_key: str,
    scope: str = "global",
    answer_mode: str = "saved",
    sensitivity: str = "normal",
    value: Any = None,
    value_kind: Optional[str] = None,
    question_text: Optional[str] = None,
    question_options: Optional[Any] = None,
    source: Optional[str] = None,
    sealer: Optional[Sealer] = None,
) -> Answer:
    """Create or update an answer in the user's answer bank (R11)."""
    if answer_mode not in VALID_ANSWER_MODES:
        raise ValueError(f"Invalid answer_mode '{answer_mode}': must be one of {VALID_ANSWER_MODES}")
    if sensitivity not in VALID_SENSITIVITIES:
        raise ValueError(f"Invalid sensitivity '{sensitivity}': must be one of {VALID_SENSITIVITIES}")
    _validate_scope(scope)

    stmt = select(Answer).where(
        Answer.user_id == user_id,
        Answer.question_key == question_key,
        Answer.scope == scope,
    )
    result = await session.execute(stmt)
    existing = result.scalar_one_or_none()

    answer_id = existing.id if existing else uuid.uuid4()
    active_sealer = sealer or get_sealer()

    if sensitivity == "special":
        # Must be encrypted; value_json MUST be NULL per ck_hunter_answers_sensitivity_storage
        payload = json.dumps(value if value is not None else {}).encode("utf-8")
        enc_context = build_encryption_context(
            app="hunter",
            purpose="answer",
            user_id=str(user_id),
            owner_id=str(user_id),
            secret_id=str(answer_id),
            version=1,
            tenant_hash="default",
        )
        sealed = seal_secret(
            payload,
            enc_context,
            sealer=active_sealer,
            kms_key_id=HUNTER_ANSWERS_KMS_KEY_ID,
        )
        ciphertext = sealed["ciphertext"]
        nonce = sealed["nonce"]
        wrapped_dek = sealed["wrapped_dek"]
        kms_key_arn = sealed["kms_key_arn"]
        alg = sealed["alg"]
        stored_enc_context = sealed["enc_context"]
        value_json = None

    else:
        # Normal sensitivity: value_json MUST be NOT NULL, ciphertext MUST be NULL
        ciphertext = None
        nonce = None
        wrapped_dek = None
        kms_key_arn = None
        alg = None
        stored_enc_context = None
        value_json = value if value is not None else {}

    if existing:
        existing.answer_mode = answer_mode
        existing.sensitivity = sensitivity
        existing.value_kind = value_kind
        existing.value_json = value_json
        existing.ciphertext = ciphertext
        existing.nonce = nonce
        existing.wrapped_dek = wrapped_dek
        existing.kms_key_arn = kms_key_arn
        existing.alg = alg
        existing.enc_context = stored_enc_context
        if question_text is not None:
            existing.question_text = question_text
        if question_options is not None:
            existing.question_options = question_options
        if source is not None:
            existing.source = source
        row = existing
    else:
        row = Answer(
            id=answer_id,
            user_id=user_id,
            question_key=question_key,
            scope=scope,
            answer_mode=answer_mode,
            sensitivity=sensitivity,
            value_kind=value_kind,
            value_json=value_json,
            ciphertext=ciphertext,
            nonce=nonce,
            wrapped_dek=wrapped_dek,
            kms_key_arn=kms_key_arn,
            alg=alg,
            enc_context=stored_enc_context,
            question_text=question_text,
            question_options=question_options,
            source=source,
        )
        session.add(row)

    await session.flush()
    return row


async def delete_answer(
    session: AsyncSession,
    user_id: uuid.UUID,
    question_key: str,
    scope: str = "global",
) -> bool:
    """Delete an answer from the bank."""
    stmt = select(Answer).where(
        Answer.user_id == user_id,
        Answer.question_key == question_key,
        Answer.scope == scope,
    )
    result = await session.execute(stmt)
    existing = result.scalar_one_or_none()
    if not existing:
        return False
    await session.delete(existing)
    await session.flush()
    return True
