"""Hunter Application Pipeline State Machine and Lifecycle Service (R16, R17)."""
from datetime import datetime, timezone
import hashlib
from typing import Any, Dict, List, Optional
import uuid

from fastapi import HTTPException
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from server.models.hunter.application import Application, ApplicationEvent
from server.models.hunter.document import Document
from server.models.hunter.profile import Profile
from server.services.hunter.vault_crypto import get_sealer

# Valid state transition graph (§2.4)
VALID_TRANSITIONS: Dict[str, set[str]] = {
    "discovered": {"queued", "needs_input", "skipped", "filtered_out"},
    "filtered_out": {"queued", "skipped"},
    "queued": {"tailoring", "needs_input", "skipped"},
    "tailoring": {"ready_for_review", "needs_input", "failed"},
    "ready_for_review": {"awaiting_submission", "needs_input", "queued", "skipped"},
    "needs_input": {"queued", "ready_for_review", "awaiting_submission", "skipped"},
    "awaiting_submission": {"submitted", "ready_for_review", "skipped"},
    "submitted": {"responded", "interviewing", "offer", "rejected", "withdrawn"},
    "responded": {"interviewing", "offer", "rejected", "withdrawn"},
    "interviewing": {"offer", "rejected", "withdrawn"},
    "offer": {"withdrawn", "rejected"},
    "failed": {"queued", "skipped"},
}

PHASE2_TARGET_STATES = {"scheduled", "submitting", "submit_uncertain", "awaiting_verification"}


async def transition_application(
    session: AsyncSession,
    *,
    application_id: uuid.UUID,
    user_id: uuid.UUID,
    from_status: str,
    to_status: str,
    expected_version: int,
    actor: str = "user",
    actor_ref: Optional[str] = None,
    reason_code: Optional[str] = None,
    details: Optional[Dict[str, Any]] = None,
    extra_values: Optional[Dict[str, Any]] = None,
) -> Application:
    """Execute atomic CAS transition on (status, version) and write an event row (R16)."""
    # 1. Phase-1 guard: reject Phase-2 states (R17)
    if to_status in PHASE2_TARGET_STATES:
        raise HTTPException(status_code=409, detail="phase_unavailable")

    # 2. State machine graph validation
    allowed = VALID_TRANSITIONS.get(from_status, set())
    if to_status not in allowed:
        raise HTTPException(
            status_code=409,
            detail=f"Invalid transition from '{from_status}' to '{to_status}'",
        )

    now = datetime.now(timezone.utc)
    values: Dict[str, Any] = {
        "status": to_status,
        "status_changed_at": now,
        "version": expected_version + 1,
    }
    if reason_code is not None:
        values["block_reason"] = reason_code
    if extra_values:
        values.update(extra_values)

    # 3. Compare-And-Swap update
    stmt = (
        update(Application)
        .where(
            Application.id == application_id,
            Application.user_id == user_id,
            Application.status == from_status,
            Application.version == expected_version,
        )
        .values(**values)
    )
    result = await session.execute(stmt)
    if result.rowcount == 0:
        raise HTTPException(
            status_code=409,
            detail="CAS conflict: Application status or version has changed concurrently",
        )

    # 4. Write immutable application_events audit row (R16)
    event = ApplicationEvent(
        application_id=application_id,
        user_id=user_id,
        event_type=to_status,
        from_status=from_status,
        to_status=to_status,
        actor=actor,
        actor_ref=actor_ref,
        reason_code=reason_code,
        details=details or {},
    )
    session.add(event)
    await session.flush()

    # Re-fetch updated application
    app_stmt = select(Application).where(Application.id == application_id)
    app_res = await session.execute(app_stmt)
    return app_res.scalar_one()


async def approve_application(
    session: AsyncSession,
    user_id: uuid.UUID,
    application_id: uuid.UUID,
    package_sha256: str,
    accepted_claims: Optional[List[str]] = None,
) -> Application:
    """Approve application review package and advance to awaiting_submission (R17)."""
    # 1. Fetch application
    stmt = select(Application).where(
        Application.id == application_id,
        Application.user_id == user_id,
    )
    res = await session.execute(stmt)
    app = res.scalar_one_or_none()
    if not app:
        raise HTTPException(status_code=404, detail="Application not found")

    if app.status != "ready_for_review":
        raise HTTPException(
            status_code=409,
            detail=f"Application cannot be approved from status '{app.status}'",
        )

    # 2. Verify snapshot hash
    if app.package_sha256 != package_sha256:
        raise HTTPException(status_code=409, detail="snapshot_mismatch")

    # 3. Verify unverified claims acknowledged (R12, R17)
    if app.unverified_claims:
        accepted_set = set(accepted_claims or [])
        unacknowledged = []
        for claim in app.unverified_claims:
            claim_id = claim.get("id") or claim.get("claim_id") or hashlib.sha256(str(claim).encode()).hexdigest()[:16]
            if claim_id not in accepted_set:
                unacknowledged.append(claim_id)
        if unacknowledged:
            raise HTTPException(
                status_code=409,
                detail=f"l3_claims_unacknowledged: {len(unacknowledged)} unverified claim(s) must be accepted",
            )

    # 4. Check profile apply_mode for block_reason (R17)
    p_stmt = select(Profile).where(Profile.user_id == user_id)
    p_res = await session.execute(p_stmt)
    profile = p_res.scalar_one_or_none()
    apply_mode = profile.apply_mode if profile else "review_each"

    if apply_mode == "copilot":
        block_reason = "user_mode_copilot"
    else:
        # Phase-1 review_each has no automated worker -> adapter_not_available
        block_reason = "adapter_not_available"

    now = datetime.now(timezone.utc)
    extra_values = {
        "approved_snapshot_sha256": package_sha256,
        "approved_at": now,
        "approved_by": "user",
    }

    return await transition_application(
        session,
        application_id=app.id,
        user_id=user_id,
        from_status="ready_for_review",
        to_status="awaiting_submission",
        expected_version=app.version,
        actor="user",
        reason_code=block_reason,
        details={"accepted_claims": accepted_claims or [], "package_sha256": package_sha256},
        extra_values=extra_values,
    )


async def mark_applied(
    session: AsyncSession,
    user_id: uuid.UUID,
    application_id: uuid.UUID,
    confirmation_data: Optional[Dict[str, Any]] = None,
) -> Application:
    """Record manual submission ('I applied' -> submitted) (R17).

    Sets submitted_document_id to the exact locked document and stores
    encrypted answers snapshot.
    """
    stmt = select(Application).where(
        Application.id == application_id,
        Application.user_id == user_id,
    )
    res = await session.execute(stmt)
    app = res.scalar_one_or_none()
    if not app:
        raise HTTPException(status_code=404, detail="Application not found")

    if app.status not in ("awaiting_submission", "ready_for_review"):
        raise HTTPException(
            status_code=409,
            detail=f"Cannot mark application applied from status '{app.status}'",
        )

    now = datetime.now(timezone.utc)
    extra_values: Dict[str, Any] = {
        "submitted_at": now,
        "submitted_via": "manual",
        "confirmation": confirmation_data or {},
    }

    # Lock document if present
    if app.document_id:
        doc_stmt = select(Document).where(Document.id == app.document_id)
        doc_res = await session.execute(doc_stmt)
        doc = doc_res.scalar_one_or_none()
        if doc:
            if not doc.locked_at:
                doc.locked_at = now
            extra_values["submitted_document_id"] = doc.id
            extra_values["submitted_document_sha256"] = doc.sha256

    # Encrypted answers snapshot (R17)
    if app.answers_plan:
        sealer = get_sealer()
        import json
        from server.services.hunter.vault_crypto import build_encryption_context
        plain_answers = json.dumps(app.answers_plan, sort_keys=True)
        ctx = build_encryption_context(
            app="hunter",
            purpose="answers_snapshot",
            user_id=str(user_id),
            owner_id=str(app.id),
            secret_id="snapshot",
            version=1,
            tenant_hash="local",
        )
        sealed = sealer.seal(
            plaintext=plain_answers.encode("utf-8"),
            context=ctx,
        )
        extra_values["ciphertext"] = sealed.ciphertext
        extra_values["nonce"] = sealed.nonce
        extra_values["wrapped_dek"] = sealed.wrapped_dek
        extra_values["kms_key_arn"] = sealed.kms_key_arn
        extra_values["alg"] = sealed.alg
        extra_values["enc_context"] = sealed.enc_context

    return await transition_application(
        session,
        application_id=app.id,
        user_id=user_id,
        from_status=app.status,
        to_status="submitted",
        expected_version=app.version,
        actor="user",
        reason_code="user_manual_submission",
        details={"submitted_via": "manual"},
        extra_values=extra_values,
    )


async def record_outcome(
    session: AsyncSession,
    user_id: uuid.UUID,
    application_id: uuid.UUID,
    outcome: str,
    notes: Optional[str] = None,
) -> Application:
    """Record application outcome (responded, interviewing, offer, rejected, withdrawn)."""
    valid_outcomes = {"responded", "interviewing", "offer", "rejected", "withdrawn"}
    if outcome not in valid_outcomes:
        raise HTTPException(
            status_code=400,
            detail=f"Invalid outcome '{outcome}'. Expected one of {valid_outcomes}",
        )

    stmt = select(Application).where(
        Application.id == application_id,
        Application.user_id == user_id,
    )
    res = await session.execute(stmt)
    app = res.scalar_one_or_none()
    if not app:
        raise HTTPException(status_code=404, detail="Application not found")

    now = datetime.now(timezone.utc)
    extra_values: Dict[str, Any] = {}
    if notes:
        extra_values["notes"] = notes

    outcome_timestamps = {
        "responded": "responded_at",
        "interviewing": "interviewing_at",
        "offer": "offer_at",
        "rejected": "rejected_at",
        "withdrawn": "withdrawn_at",
    }
    col_name = outcome_timestamps.get(outcome)
    if col_name:
        extra_values[col_name] = now

    return await transition_application(
        session,
        application_id=app.id,
        user_id=user_id,
        from_status=app.status,
        to_status=outcome,
        expected_version=app.version,
        actor="user",
        reason_code=f"outcome_{outcome}",
        details={"outcome": outcome, "notes": notes},
        extra_values=extra_values,
    )


async def skip_application(
    session: AsyncSession,
    user_id: uuid.UUID,
    application_id: uuid.UUID,
    reason: Optional[str] = None,
) -> Application:
    """Skip an application prior to submission."""
    stmt = select(Application).where(
        Application.id == application_id,
        Application.user_id == user_id,
    )
    res = await session.execute(stmt)
    app = res.scalar_one_or_none()
    if not app:
        raise HTTPException(status_code=404, detail="Application not found")

    return await transition_application(
        session,
        application_id=app.id,
        user_id=user_id,
        from_status=app.status,
        to_status="skipped",
        expected_version=app.version,
        actor="user",
        reason_code=reason or "user_skipped",
        details={"reason": reason},
    )
