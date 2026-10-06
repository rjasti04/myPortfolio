"""What the user does to an application: tailor, approve, "I applied", record
an outcome, skip (R16-R18).

Phase 1 has no worker, so Hunter prepares and the user submits:

- `copilot`: a tailored package with nothing to confirm is "prepared" and goes
  straight to `awaiting_submission (user_mode_copilot)`.
- `review_each` / `review_documents`: the user approves the package - echoing
  its hash, ticking every unverified claim - and it waits in
  `awaiting_submission (adapter_not_available)`.
- "I applied" records the exact locked document and a sealed snapshot of the
  answers sent, and moves it to `submitted`.
- The automatic modes are refused (409 `phase_unavailable`) until Phase 2.
"""

import hashlib
import json
import re
import uuid
from datetime import timedelta
from typing import Optional

import structlog
from fastapi import HTTPException, status
from sqlalchemy import delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from server.models.hunter import (
    HunterApplication,
    HunterApplicationEvent,
    HunterDocument,
    HunterPosting,
    HunterProfile,
    HunterSearch,
)
from server.models.hunter.document import MAX_DOCUMENT_BYTES
from server.models.user import User
from server.schemas.hunter import (
    AppliedIn,
    ApplicationDetailOut,
    ApplicationEventOut,
    ApplicationSummary,
    ApplicationsOut,
    ApproveIn,
    OutcomeIn,
    PackageOut,
    PlannedAnswer,
    SkipIn,
    TailorIn,
)
from server.services import bedrock_service as bedrock_module
from server.services.hunter import answers as answers_service
from server.services.hunter import budget, pipeline, render, tailor, verify
from server.services.hunter import documents as documents_service
from server.services.hunter import profile as profile_service
from server.services.hunter.common import (
    CLAIMS_UNACKNOWLEDGED,
    SNAPSHOT_MISMATCH,
    VERSION_CONFLICT,
    conflict,
    not_found,
    unavailable,
    utcnow,
)
from server.services.hunter.postings import posting_out, score_fit, set_jd
from server.services.hunter.vault_crypto import SealerUnavailable, build_context, sealer_for

logger = structlog.get_logger(__name__)

TAILORABLE = frozenset({"discovered", "filtered_out", "queued", "needs_input", "ready_for_review"})
SKIPPABLE = frozenset({"discovered", "filtered_out", "ready_for_review", "needs_input", "awaiting_submission"})


# --- reading --------------------------------------------------------------------------


async def _owned(db: AsyncSession, user_id, application_id) -> tuple[HunterApplication, HunterPosting]:
    row = (
        await db.execute(
            select(HunterApplication, HunterPosting)
            .join(HunterPosting, HunterPosting.id == HunterApplication.posting_id)
            .where(HunterApplication.id == application_id, HunterApplication.user_id == user_id)
        )
    ).first()
    if row is None:
        raise not_found()
    return row[0], row[1]


def _ghosted(application: HunterApplication, ghost_after_days: int, now) -> bool:
    submitted = application.submitted_at
    if application.status != "submitted" or submitted is None:
        return False
    submitted = submitted if submitted.tzinfo else submitted.replace(tzinfo=now.tzinfo)
    return now - submitted > timedelta(days=ghost_after_days)


def _summary(application: HunterApplication, posting: HunterPosting, ghost_after_days: int) -> ApplicationSummary:
    return ApplicationSummary(
        id=application.id,
        posting_id=application.posting_id,
        status=application.status,
        status_changed_at=application.status_changed_at,
        block_reason=application.block_reason,
        target=application.target,
        title=posting.title,
        company=posting.company,
        apply_url=application.apply_url,
        fit_score=application.fit_score,
        rewrite_level=application.rewrite_level,
        apply_mode_at_decision=application.apply_mode_at_decision,
        submitted_at=application.submitted_at,
        ghosted=_ghosted(application, ghost_after_days, utcnow()),
        version=application.version,
    )


def allowed_actions(application: HunterApplication) -> list[str]:
    status_ = application.status
    actions = []
    if status_ in TAILORABLE:
        actions.append("tailor")
    if status_ == "ready_for_review" and application.document_id is not None:
        actions.append("approve")
    if status_ == "awaiting_submission":
        actions.append("applied")
    if pipeline.TRANSITIONS.get(status_, frozenset()) & set(pipeline.OUTCOMES):
        actions.append("outcome")
    if status_ in SKIPPABLE:
        actions.append("skip")
    return actions


_ENTRY_SECTION = re.compile(r"^([ep])([0-9]+)$")


def section_label(section: Optional[str], structured: Optional[dict]) -> Optional[str]:
    """A diff item's heading, from the tailored resume's own structure (R35).

    Computed at read time, so packages tailored before labels existed get them
    too and the stored diff never changes. A diff `section` is `summary` or
    the id of the role (`e<n>`) or project (`p<n>`) a bullet sits in - the
    positional ids `documents.assign_ids` gives, which tailoring keeps.
    """
    if section == "summary":
        return "Summary"
    match = _ENTRY_SECTION.match(section or "")
    if match is None:
        return None
    kind, number = match.group(1), int(match.group(2))
    entries = (structured or {}).get("experience" if kind == "e" else "projects") or []
    entry = next((e for e in entries if isinstance(e, dict) and e.get("id") == section), None) or {}
    if kind == "e":
        title, employer = (entry.get("title") or "").strip(), (entry.get("employer") or "").strip()
        return f"{title} · {employer}" if title and employer else f"Experience {number}"
    name = (entry.get("name") or "").strip()
    return f"Project · {name}" if name else f"Project {number}"


async def detail(db: AsyncSession, user: User, application_id) -> ApplicationDetailOut:
    application, posting = await _owned(db, user.id, application_id)
    profile = await profile_service.get_or_create(db, user)
    package = None
    if application.document_id is not None:
        document = await db.get(HunterDocument, application.document_id)
        if document is not None and document.user_id == user.id:
            verification = document.verification or {}
            package = PackageOut(
                document_id=document.id,
                filename=document.filename,
                sha256=document.sha256,
                rewrite_level=document.rewrite_level or 0,
                package_sha256=application.package_sha256 or "",
                diff=[
                    {**item, "section_label": section_label(item.get("section"), document.structured)}
                    for item in verification.get("diff") or []
                ],
                unverified_claims=[
                    {"id": c["id"], "bullet_id": c.get("bullet_id"), "text": c["text"], "reason": c["reason"]}
                    for c in application.unverified_claims or []
                ],
                verification={key: verification.get(key) for key in ("level", "status", "violations", "flags")},
            )
    events = (
        await db.execute(
            select(HunterApplicationEvent)
            .where(
                HunterApplicationEvent.application_id == application.id,
                HunterApplicationEvent.user_id == user.id,
            )
            .order_by(HunterApplicationEvent.id)
        )
    ).scalars().all()
    return ApplicationDetailOut(
        application=_summary(application, posting, profile.ghost_after_days),
        posting=posting_out(posting),
        notes=application.notes,
        approved_at=application.approved_at,
        submitted_document_id=application.submitted_document_id,
        package=package,
        answers_plan=[PlannedAnswer(**item) for item in application.answers_plan or []],
        events=[
            ApplicationEventOut(
                id=event.id, event_type=event.event_type, from_status=event.from_status,
                to_status=event.to_status, actor=event.actor, reason_code=event.reason_code,
                created_at=event.created_at,
            )
            for event in events
        ],
        allowed_actions=allowed_actions(application),
        allowed_outcomes=[
            o for o in pipeline.OUTCOMES if o in pipeline.TRANSITIONS.get(application.status, frozenset())
        ],
    )


async def list_applications(db: AsyncSession, user: User, status_filter: Optional[str]) -> ApplicationsOut:
    profile = await profile_service.get_or_create(db, user)
    statement = (
        select(HunterApplication, HunterPosting)
        .join(HunterPosting, HunterPosting.id == HunterApplication.posting_id)
        .where(HunterApplication.user_id == user.id)
    )
    if status_filter:
        statement = statement.where(HunterApplication.status == status_filter)
    rows = (
        await db.execute(statement.order_by(HunterApplication.status_changed_at.desc(), HunterApplication.id).limit(500))
    ).all()
    counts = dict(
        (
            await db.execute(
                select(HunterApplication.status, func.count())
                .where(HunterApplication.user_id == user.id)
                .group_by(HunterApplication.status)
            )
        ).all()
    )
    return ApplicationsOut(
        items=[_summary(app, posting, profile.ghost_after_days) for app, posting in rows],
        counts={key: int(value) for key, value in counts.items()},
    )


# --- tailoring ------------------------------------------------------------------------


async def _master_for(
    db: AsyncSession, user: User, application: HunterApplication, requested: Optional[uuid.UUID]
) -> HunterDocument:
    document_id = requested
    if document_id is None and application.search_id is not None:
        document_id = await db.scalar(
            select(HunterSearch.master_document_id).where(
                HunterSearch.id == application.search_id, HunterSearch.user_id == user.id
            )
        )
    if document_id is not None:
        master = await documents_service.owned(db, user.id, document_id)
    else:
        master = await documents_service.active_master(db, user.id)
    if master is None or master.kind != "master_resume" or master.archived_at is not None:
        raise conflict("no_master_resume")
    return master


async def _level_for(db: AsyncSession, application: HunterApplication, profile: HunterProfile, requested) -> int:
    if requested is not None:
        return requested
    if application.search_id is not None:
        override = await db.scalar(
            select(HunterSearch.rewrite_level_override).where(HunterSearch.id == application.search_id)
        )
        if override is not None:
            return override
    return profile.default_rewrite_level


async def _block(db: AsyncSession, application: HunterApplication, reason: str) -> None:
    """Park the application in `needs_input` from wherever tailoring left it."""
    if application.status == "queued":
        await pipeline.transition(db, application, "tailoring", actor="system")
    if application.status != "needs_input":
        await pipeline.transition(db, application, "needs_input", actor="system", block_reason=reason)
    await db.commit()


async def _model_tailoring(db, profile, master, jd_text, level) -> documents_service.ResumeStructure:
    system, prompt = tailor.build_prompt(master, jd_text, level, [s.get("name", "") for s in profile.skills_inventory or []])

    async def call():
        return await bedrock_module.bedrock_service.converse_json(
            [{"role": "user", "content": prompt}], max_tokens=tailor.TAILOR_MAX_TOKENS, system=system
        )

    result = await budget.run_metered(
        db, profile, budget.estimate_micro(len(system) + len(prompt), tailor.TAILOR_MAX_TOKENS), call
    )
    return tailor.assemble(master, result.data, jd_text)


async def tailor_application(db: AsyncSession, user: User, application_id, data: TailorIn) -> ApplicationDetailOut:
    application, posting = await _owned(db, user.id, application_id)
    if application.status not in TAILORABLE:
        raise conflict("invalid_transition")
    if data.version is not None and data.version != application.version:
        raise conflict(VERSION_CONFLICT)
    profile = await profile_service.get_or_create(db, user)
    level = await _level_for(db, application, profile, data.rewrite_level)
    if data.jd_text:
        set_jd(posting, data.jd_text.strip(), "user_text")
        await score_fit(db, user, posting, application)
    master = await _master_for(db, user, application, data.master_document_id)

    if level >= 1 and not posting.jd_text:
        if application.status != "needs_input":
            await _block(db, application, "jd_text_required")
        return await detail(db, user, application.id)

    path = (["queued"] if application.status != "queued" else []) + ["tailoring"]
    await pipeline.walk(db, application, path, actor="user", details={"rewrite_level": level})
    await db.commit()

    try:
        master_struct = await documents_service.ensure_parsed(db, user, master) if (level >= 1 or master.structured) else None
        if level == 0:
            content, mime, filename = master.content, master.mime, master.filename
            output_struct = master_struct
            result = verify.verify_bytes(master.content, content)
        else:
            if level == 1:
                output_struct = tailor.select_and_reorder(master_struct, posting.jd_text)
            else:
                output_struct = await _model_tailoring(db, profile, master_struct, posting.jd_text, level)
            result = verify.verify(
                master_struct,
                output_struct,
                level,
                skills_inventory=[s.get("name", "") for s in profile.skills_inventory or []],
                master_fingerprint=master.immutable_fingerprint,
            )
            content = render.render_docx(output_struct)
            mime, filename = documents_service.DOCX_MIME, "resume.docx"
    except (budget.BudgetExhausted, budget.SlotUnavailable) as exc:
        reason = "ai_budget_exhausted" if isinstance(exc, budget.BudgetExhausted) else "ai_busy"
        await _block(db, application, reason)
        raise budget.as_http(exc) from None
    except HTTPException as exc:
        await _block(db, application, str(exc.detail)[:48])
        raise
    except tailor.TailoringRejected:
        await _block(db, application, "tailoring_failed")
        raise HTTPException(status_code=status.HTTP_502_BAD_GATEWAY, detail="tailoring_failed") from None
    except Exception as exc:  # noqa: BLE001 - a model or transport failure
        logger.warning("hunter_tailoring_failed", user_id=str(user.id), error=type(exc).__name__)
        await _block(db, application, "tailoring_failed")
        raise HTTPException(status_code=status.HTTP_502_BAD_GATEWAY, detail="tailoring_failed") from None

    if result.status == verify.REJECTED:
        application.last_error = ("verification_rejected: " + ", ".join(result.violations))[:500]
        await _block(db, application, "tailoring_rejected")
        return await detail(db, user, application.id)
    if len(content) > MAX_DOCUMENT_BYTES:
        await _block(db, application, "document_too_large")
        return await detail(db, user, application.id)

    company = (posting.company_key or "resume")[:40]
    verification_json = result.to_json()
    verification_json["diff"] = tailor.diff(master_struct, output_struct, result) if master_struct else []
    document = HunterDocument(
        id=uuid.uuid4(),
        user_id=user.id,
        kind="tailored_resume",
        label=f"{posting.title or 'Tailored resume'}"[:120],
        parent_id=master.id,
        mime=mime,
        filename=f"{company}-{filename}" if level else filename,
        content=content,
        size_bytes=len(content),
        sha256=hashlib.sha256(content).hexdigest(),
        structured=output_struct.model_dump(mode="json") if output_struct else None,
        immutable_fingerprint=master.immutable_fingerprint,
        rewrite_level=level,
        verification=verification_json,
    )
    db.add(document)
    await db.flush()
    previous = application.document_id
    claims = [
        {"id": claim.id, "bullet_id": claim.bullet_id, "text": claim.text, "reason": claim.reason}
        for claim in result.claims
    ]
    plan = [
        item.model_dump(mode="json")
        for item in await answers_service.plan(
            db, user.id, posting.company_key, posting.form_schema, regions=profile.regions
        )
    ]
    package = tailor.package_sha256(document.sha256, level, claims, plan)
    await pipeline.transition(
        db,
        application,
        "ready_for_review",
        actor="system",
        details={"rewrite_level": level, "verification_status": result.status, "package_sha256": package},
        values={
            "document_id": document.id,
            "rewrite_level": level,
            "answers_plan": plan,
            "unverified_claims": claims,
            "package_sha256": package,
            "approved_snapshot_sha256": None,
            "apply_mode_at_decision": profile.apply_mode,
            "last_error": None,
        },
    )
    await _discard_unlocked(db, user.id, previous)

    if profile.apply_mode == "copilot" and not claims:
        # Copilot: nothing for the user to confirm, so the package is prepared
        # and handed over for the user to submit themselves.
        pipeline.record_event(db, application, "prepared", actor="system", details={"package_sha256": package})
        document.locked_at = utcnow()
        await pipeline.transition(
            db, application, "awaiting_submission", actor="system", block_reason="user_mode_copilot",
            details={"apply_mode": "copilot"},
        )
    await db.commit()
    return await detail(db, user, application.id)


async def _discard_unlocked(db: AsyncSession, user_id, document_id) -> None:
    """A superseded, never-locked tailored document is just clutter."""
    if document_id is None:
        return
    await db.execute(
        delete(HunterDocument)
        .where(
            HunterDocument.id == document_id,
            HunterDocument.user_id == user_id,
            HunterDocument.kind == "tailored_resume",
            HunterDocument.locked_at.is_(None),
        )
        .execution_options(synchronize_session=False)
    )


# --- decisions ----------------------------------------------------------------------------


async def approve(db: AsyncSession, user: User, application_id, data: ApproveIn) -> ApplicationDetailOut:
    application, _ = await _owned(db, user.id, application_id)
    if application.status != "ready_for_review" or application.document_id is None:
        raise conflict("invalid_transition")
    if data.version is not None and data.version != application.version:
        raise conflict(VERSION_CONFLICT)
    if data.package_sha256 != application.package_sha256:
        raise conflict(SNAPSHOT_MISMATCH)
    required = {claim["id"] for claim in application.unverified_claims or []}
    if not required <= set(data.accepted_claims):
        raise conflict(CLAIMS_UNACKNOWLEDGED)
    document = await db.get(HunterDocument, application.document_id)
    if document.locked_at is None:
        document.locked_at = utcnow()
    now = utcnow()
    await pipeline.transition(
        db,
        application,
        "awaiting_submission",
        actor="user",
        # Phase 1 has no worker to submit, whatever the mode.
        block_reason="adapter_not_available",
        details={"claims_accepted": len(required), "package_sha256": application.package_sha256},
        values={
            "approved_snapshot_sha256": application.package_sha256,
            "approved_at": now,
            "approved_by": "user",
        },
    )
    await db.commit()
    return await detail(db, user, application.id)


async def mark_applied(db: AsyncSession, user: User, application_id, data: AppliedIn) -> ApplicationDetailOut:
    application, posting = await _owned(db, user.id, application_id)
    if application.status != "awaiting_submission" or application.document_id is None:
        raise conflict("invalid_transition")
    if data.version is not None and data.version != application.version:
        raise conflict(VERSION_CONFLICT)
    document = await db.get(HunterDocument, application.document_id)
    if document.locked_at is None:
        document.locked_at = utcnow()
    try:
        sealer = sealer_for(answers_service.PURPOSE)
    except SealerUnavailable:
        raise unavailable("answers_vault_not_configured") from None
    snapshot = await answers_service.snapshot(db, user.id, application.answers_plan or [])
    context = build_context(
        purpose=answers_service.PURPOSE, user_id=user.id, owner_id=application.id,
        secret_id=application.id, version=1, tenant=application.company_key,
    )
    blob = await sealer.seal(snapshot, context)
    now = utcnow()
    await pipeline.transition(
        db,
        application,
        "submitted",
        actor="user",
        details={
            "apply_mode": application.apply_mode_at_decision,
            "rewrite_level": application.rewrite_level,
            "source": posting.source,
            "master_document_id": document.parent_id,
            "document_id": document.id,
        },
        values={
            "submitted_at": now,
            "submitted_via": "user",
            "executor": "user",
            "submitted_document_id": document.id,
            "submitted_document_sha256": document.sha256,
            "submission_proof": {"method": "user_reported", "note": (data.note or "")[:500] or None},
            **blob.columns(prefix="submitted_answers_"),
        },
    )
    await db.commit()
    return await detail(db, user, application.id)


async def record_outcome(db: AsyncSession, user: User, application_id, data: OutcomeIn) -> ApplicationDetailOut:
    application, _ = await _owned(db, user.id, application_id)
    await pipeline.transition(
        db,
        application,
        data.outcome,
        actor="user",
        expected_version=data.version,
        details={"outcome": data.outcome},
        values={f"{data.outcome}_at": utcnow()},
    )
    await db.commit()
    return await detail(db, user, application.id)


async def skip(db: AsyncSession, user: User, application_id, data: SkipIn) -> ApplicationDetailOut:
    application, _ = await _owned(db, user.id, application_id)
    if application.status not in SKIPPABLE:
        raise conflict("invalid_transition")
    await pipeline.transition(
        db, application, "skipped", actor="user", expected_version=data.version, reason_code="user_skipped",
        values={"notes": (data.reason or application.notes)},
    )
    await db.commit()
    return await detail(db, user, application.id)


async def open_submitted_answers(db: AsyncSession, user: User, application: HunterApplication) -> dict:
    """The sealed answers snapshot, for the owner - and for tests proving it
    round-trips."""
    from server.services.hunter.vault_crypto import SealedBlob

    context = build_context(
        purpose=answers_service.PURPOSE, user_id=user.id, owner_id=application.id,
        secret_id=application.id, version=1, tenant=application.company_key,
    )
    sealer = sealer_for(answers_service.PURPOSE)
    plaintext = await sealer.open(SealedBlob.from_row(application, prefix="submitted_answers_"), context)
    return json.loads(plaintext)

