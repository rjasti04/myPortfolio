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

Phase 2 (R55): with `HUNTER_WORKER_ENABLED` and a target the worker can
submit, an approval in any mode but `copilot` schedules the application at the
next slot the pace allows instead; the user can unschedule it, resolve a
`submit_uncertain` one, or move a card on the board (R67, R82).
"""

import asyncio
import hashlib
import json
import re
import unicodedata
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
from server.config import settings
from server.models.user import User
from server.schemas.hunter_automation import MoveIn, ResolveUncertainIn, UndoIn, UnscheduleIn
from server.schemas.hunter import (
    AppliedIn,
    ApplicationDetailOut,
    BulkSkipIn,
    BulkSkipOut,
    EmployerSwitchIn,
    ApplicationEventOut,
    ApplicationSummary,
    ApplicationsOut,
    ApproveIn,
    FetchJdOut,
    OutcomeIn,
    OutreachDrafts,
    PackageOut,
    PlannedAnswer,
    SkipIn,
    TailorIn,
)
from server.services import bedrock_service as bedrock_module
from server.services.hunter import ai_keys, answers as answers_service
from server.services.hunter import budget, links, pipeline, render, states, tailor, variants, verify
from server.services.hunter import postings as postings_service
from server.services.hunter import documents as documents_service
from server.services.hunter import executors, followups, leases, pace, portal_accounts, portal_gate
from server.services.hunter import profile as profile_service
from server.services.hunter.common import (
    CLAIMS_UNACKNOWLEDGED,
    SNAPSHOT_MISMATCH,
    VERSION_CONFLICT,
    as_utc,
    conflict,
    not_found,
    unavailable,
    unprocessable,
    utcnow,
)
from server.services.hunter.postings import employer_context, posting_out, score_fit, set_jd
from server.services.hunter.vault_crypto import SealerUnavailable, build_context, sealer_for

logger = structlog.get_logger(__name__)

TAILORABLE = frozenset({
    "discovered", "filtered_out", "queued", "needs_input", "ready_for_review",
    # Re-tailoring from Applying clears the approval first (R3).
    "awaiting_submission", "awaiting_verification",
})
# Applying: a re-tailor or a board move back to review starts from these.
APPLYING = frozenset({"awaiting_submission", "awaiting_verification"})
SKIPPABLE = frozenset({"discovered", "filtered_out", "queued", "ready_for_review", "needs_input", "awaiting_submission"})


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


async def _employer_facts(db: AsyncSession, user_id, posting_rows) -> dict:
    """`{posting_id: {employer_match_state, employer_target, found_on}}` for
    the listed postings: `postings.employer_context`, which `PostingOut` uses
    too, so a summary and its posting never disagree."""
    return await employer_context(db, user_id, posting_rows)


def _summary(
    application: HunterApplication, posting: HunterPosting, ghost_after_days: int, employer: Optional[dict] = None
) -> ApplicationSummary:
    return ApplicationSummary(
        **(employer or {}),
        id=application.id,
        posting_id=application.posting_id,
        status=application.status,
        status_changed_at=application.status_changed_at,
        block_reason=application.block_reason,
        target=application.target,
        title=posting.title,
        company=posting.company,
        company_key=application.company_key or posting.company_key,
        source=posting.source,
        source_kind=posting.source_kind,
        apply_url=application.apply_url,
        fit_score=application.fit_score,
        rewrite_level=application.rewrite_level,
        apply_mode_at_decision=application.apply_mode_at_decision,
        submitted_at=application.submitted_at,
        ghosted=_ghosted(application, ghost_after_days, utcnow()),
        version=application.version,
        allowed_moves=allowed_moves(application),
    )


def allowed_actions(application: HunterApplication, *, undoable: bool = False) -> list[str]:
    """`undoable`: the caller found the latest event reversible (R9, R11)."""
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
    if status_ == "scheduled":
        actions.append("unschedule")
    if status_ == "submit_uncertain":
        actions.append("resolve_uncertain")
    if undoable:
        actions.append("undo")
    if status_ in REOPENABLE and allowed_moves(application):
        actions.append("reopen")
    return actions


# R82: the board's "Move to" targets besides the outcomes and `skipped`.
REQUEUE_FROM = frozenset({"filtered_out", "ready_for_review", "needs_input"})
# R11: a closed job's review card offers "Reopen" when it has somewhere to go.
REOPENABLE = frozenset({"skipped", "failed", "rejected", "withdrawn"})
# The order corrections are listed in, after the moves the table allows.
_CORRECTION_ORDER = (*states.POST_SUBMISSION, "awaiting_submission", "queued")


def _user_reported(application: HunterApplication) -> bool:
    # `submitted_via` is set by the server; the proof's `method` alone could
    # come from the worker (`broker._proof`), so it never decides this alone.
    return application.submitted_via == "user" and (application.submission_proof or {}).get("method") == "user_reported"


def allowed_moves(application: HunterApplication) -> list[str]:
    """What the board may move a card to (R82, and spec 2026-10-22 R4): back
    to `queued` from the review states, the outcomes the table allows,
    `skipped` where the user may skip, back to review from Applying, and the
    corrections in `states.CORRECTIONS`. `awaiting_submission` only as the
    un-apply of a submission the user reported; never `scheduled`,
    `submitting` or `tailoring`, which need an approval or the worker."""
    status_ = application.status
    moves = ["queued"] if status_ in REQUEUE_FROM else []
    moves += [o for o in pipeline.OUTCOMES if o in pipeline.TRANSITIONS.get(status_, frozenset())]
    if "skipped" in states.allowed_moves("user").get(status_, frozenset()):
        moves.append("skipped")
    if status_ in APPLYING:
        moves.append("ready_for_review")
    corrections = set(states.CORRECTIONS.get(status_, frozenset()))
    if status_ == "submitted" and not _user_reported(application):
        corrections.discard("awaiting_submission")
    moves += [target for target in _CORRECTION_ORDER if target in corrections and target not in moves]
    return moves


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
                verification={
                    key: verification.get(key)
                    for key in ("level", "status", "violations", "flags", "coverage", "tailoring")
                },
                target_title=(document.structured or {}).get("target_title") if isinstance(document.structured, dict) else None,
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
    latest = max(events, key=lambda event: (as_utc(event.created_at), event.id), default=None)
    employer = await _employer_facts(db, user.id, [posting])
    return ApplicationDetailOut(
        application=_summary(application, posting, profile.ghost_after_days, employer.get(posting.id)),
        posting=posting_out(posting, employer),
        notes=application.notes,
        approved_at=application.approved_at,
        submitted_document_id=application.submitted_document_id,
        package=package,
        answers_plan=[PlannedAnswer(**item) for item in application.answers_plan or []],
        outreach_drafts=OutreachDrafts(**application.outreach_drafts) if application.outreach_drafts else None,
        events=[
            ApplicationEventOut(
                id=event.id, event_type=event.event_type, from_status=event.from_status,
                to_status=event.to_status, actor=event.actor, reason_code=event.reason_code,
                created_at=event.created_at,
                # Only the autopilot's approval: its claim log (R3, ADR-032).
                details=event.details if event.event_type == "auto_approved" else None,
            )
            for event in events
        ],
        allowed_actions=allowed_actions(application, undoable=_undo_target(application, latest) is not None),
        allowed_outcomes=[
            o for o in pipeline.OUTCOMES if o in pipeline.TRANSITIONS.get(application.status, frozenset())
        ],
        executor=application.executor or "user",
        scheduled_at=application.scheduled_at,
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
    employer = await _employer_facts(db, user.id, [posting for _app, posting in rows])
    return ApplicationsOut(
        items=[_summary(app, posting, profile.ghost_after_days, employer.get(posting.id)) for app, posting in rows],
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
        # A master chosen by hand or by the search is not an experiment's pick (R106).
        application.resume_experiment_id = None
    else:
        # Neither the request nor the search chose: a running resume experiment
        # may (R106), else the active master.
        master = await variants.pick_master(db, user, application)
        if master is None:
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


def _tailored_filename(resume, company: str, filename: str) -> str:
    """`Jane-Doe-resume.pdf`: what a recruiter expects, not a machine's
    `acme-resume.pdf`. Falls back to the company key without a usable name."""
    name = getattr(getattr(resume, "contact", None), "name", None) or ""
    ascii_name = unicodedata.normalize("NFKD", name).encode("ascii", "ignore").decode("ascii")
    slug = re.sub(r"[^A-Za-z0-9]+", "-", ascii_name).strip("-")[:60]
    return f"{slug or company}-{filename}"


async def _model_tailoring(db, profile, master, jd_text, level) -> tailor.TailoringOutcome:
    own_key_active = await ai_keys.has_active_key(db, profile.user_id)
    max_tokens = budget.effective_max_tokens(profile, "tailor", own_key_active)

    async def call(target):
        # Every converse_json of the run is metered, not just the last: a run
        # makes three to five calls (decompose, blueprint, synthesis, retry).
        results = []

        async def call_fn(system: str, prompt: str, max_tokens: int = max_tokens, temperature: float = 0.2):
            res = await bedrock_module.bedrock_service.converse_json(
                [{"role": "user", "content": prompt}],
                max_tokens=max_tokens,
                system=system,
                target=target,
                temperature=temperature,
            )
            results.append(res)
            return res.data

        try:
            outcome = await tailor.run_agentic_tailoring(
                call_fn,
                master,
                jd_text,
                level,
                [s.get("name", "") for s in profile.skills_inventory or []],
                narrative_anchors=profile.narrative_anchors,
            )
        except Exception as exc:
            # The calls that returned were billed even though the run failed;
            # `budget.run_metered` meters them from here.
            exc.metered = (sum(r.input_tokens for r in results), sum(r.output_tokens for r in results))
            raise
        return bedrock_module.ConverseJSONResult(
            data=outcome,
            input_tokens=sum(r.input_tokens for r in results) if results else 1000,
            output_tokens=sum(r.output_tokens for r in results) if results else 500,
            model_id=results[-1].model_id if results else "agentic-tailor",
        )

    estimate = budget.estimate_micro(len(jd_text) + 2000, max_tokens)
    result = await budget.run_metered(db, profile, estimate, call)
    return result.data


async def tailor_application(
    db: AsyncSession, user: User, application_id, data: TailorIn, *, is_autopilot: bool = False
) -> ApplicationDetailOut:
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
    if application.status in APPLYING:
        # R3: re-tailoring from Applying withdraws the approval first, so the
        # new package goes through review again. The locked document stays.
        await pipeline.transition(db, application, "ready_for_review", actor="user", values=dict(_APPROVAL_CLEARED))

    if level >= 1 and not posting.jd_text:
        if application.status != "needs_input":
            await _block(db, application, "jd_text_required")
        return await detail(db, user, application.id)

    path = (["queued"] if application.status != "queued" else []) + ["tailoring"]
    await pipeline.walk(db, application, path, actor="user", details={"rewrite_level": level})
    await db.commit()

    inventory = [s.get("name", "") for s in profile.skills_inventory or []]
    fallback_reason: Optional[str] = None
    try:
        master_struct = await documents_service.ensure_parsed(db, user, master) if (level >= 1 or master.structured) else None
        if level == 0:
            content, mime, filename = master.content, master.mime, master.filename
            output_struct = master_struct
            result = verify.verify_bytes(master.content, content)
        else:
            # The terms `verification.coverage` measures: the model's
            # decomposition at L2/L3, the job text's own on any L1 path.
            l1_requirements = tailor.requirement_terms(None, posting.jd_text)
            requirements = l1_requirements
            if level == 1:
                output_struct = tailor.select_and_reorder(master_struct, posting.jd_text, inventory)
            else:
                try:
                    outcome = await _model_tailoring(db, profile, master_struct, posting.jd_text, level)
                    output_struct, requirements = outcome.resume, outcome.requirements
                    fallback_reason = outcome.fallback_reason
                except (*budget.REFUSED, HTTPException):
                    raise
                except Exception as exc:
                    logger.warning(
                        "hunter_model_tailoring_failed_fallback_l1",
                        user_id=str(user.id),
                        error=type(exc).__name__,
                    )
                    output_struct = tailor.select_and_reorder(master_struct, posting.jd_text, inventory)
                    requirements = l1_requirements
                    fallback_reason = tailor.MODEL_FAILED
            result = verify.verify(
                master_struct,
                output_struct,
                1 if fallback_reason else level,
                skills_inventory=inventory,
                master_fingerprint=master.immutable_fingerprint,
            )
            if result.status == verify.REJECTED and level > 1 and not fallback_reason:
                logger.warning(
                    "hunter_tailoring_rejected_fallback_l1",
                    user_id=str(user.id),
                    violations=result.violations,
                )
                output_struct = tailor.select_and_reorder(master_struct, posting.jd_text, inventory)
                requirements = l1_requirements
                fallback_reason = tailor.FAILED_VERIFICATION
                result = verify.verify(
                    master_struct,
                    output_struct,
                    level=1,
                    skills_inventory=inventory,
                    master_fingerprint=master.immutable_fingerprint,
                )
            if fallback_reason:
                logger.warning(
                    "hunter_tailoring_fell_back", user_id=str(user.id), requested_level=level, reason=fallback_reason
                )
            if getattr(profile, "preferred_format", "pdf") == "pdf":
                content = await asyncio.to_thread(render.render_pdf, output_struct)
                mime, filename = "application/pdf", "resume.pdf"
            else:
                content = await asyncio.to_thread(render.render_docx, output_struct)
                mime, filename = documents_service.DOCX_MIME, "resume.docx"
    except budget.REFUSED as exc:
        if isinstance(exc, budget.ai_keys.AIKeyFailed):
            reason = exc.code
        else:
            reason = "ai_budget_exhausted" if isinstance(exc, budget.BudgetExhausted) else "ai_busy"
        if is_autopilot and reason == "ai_busy":
            await pipeline.transition(db, application, "needs_input", actor="system", block_reason=reason)
            await pipeline.transition(db, application, "queued", actor="system")
            await db.commit()
        else:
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

    # What was really made decides the recorded level, so the metrics, the
    # package hash and the approval rules never describe a rewrite that did not
    # happen. The level the user asked for stays in `verification.tailoring`.
    applied_level = 1 if fallback_reason else level
    company = (posting.company_key or "resume")[:40]
    verification_json = result.to_json()
    verification_json["diff"] = tailor.diff(master_struct, output_struct, result) if master_struct else []
    if level >= 1:
        verification_json["coverage"] = tailor.coverage(
            master_struct, output_struct, requirements, inventory
        ).to_json()
    if level >= 2:
        jd_hash = posting.jd_sha256 or (
            hashlib.sha256(posting.jd_text.encode("utf-8")).hexdigest() if posting.jd_text else None
        )
        if posting.jd_text and not posting.jd_sha256:
            posting.jd_sha256 = jd_hash
        is_truncated = bool(posting.jd_text and len(posting.jd_text.strip()) > tailor.JD_PROMPT_CHARS)
        verification_json["tailoring"] = {
            "requested_level": level,
            "applied_level": applied_level,
            "fallback_reason": fallback_reason,
            "jd_sha256": jd_hash,
            "jd_truncated": is_truncated,
        }
    document = HunterDocument(
        id=uuid.uuid4(),
        user_id=user.id,
        kind="tailored_resume",
        label=f"{posting.title or 'Tailored resume'}"[:120],
        parent_id=master.id,
        mime=mime,
        filename=_tailored_filename(output_struct, company, filename) if level else filename,
        content=content,
        size_bytes=len(content),
        sha256=hashlib.sha256(content).hexdigest(),
        structured=output_struct.model_dump(mode="json") if output_struct else None,
        immutable_fingerprint=master.immutable_fingerprint,
        rewrite_level=applied_level,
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
    package = tailor.package_sha256(document.sha256, applied_level, claims, plan)
    await pipeline.transition(
        db,
        application,
        "ready_for_review",
        actor="system",
        details={"rewrite_level": applied_level, "verification_status": result.status, "package_sha256": package},
        values={
            "document_id": document.id,
            "rewrite_level": applied_level,
            "answers_plan": plan,
            "unverified_claims": claims,
            "outreach_drafts": application.outreach_drafts,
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
        pipeline.record_event(
            db, application, "prepared", actor="system",
            details={"package_sha256": package, "experiment_id": application.resume_experiment_id},
        )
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
    application, posting = await _owned(db, user.id, application_id)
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
    profile = await profile_service.get_or_create(db, user)
    mode = leases.effective_mode(profile, now, await _mode_override(db, application))
    schedulable = settings.HUNTER_WORKER_ENABLED and mode in SCHEDULING_MODES
    executor = _executor(application, posting) if schedulable else None
    portal_values: dict = {}
    waiting = False
    if schedulable and executor is None:
        executor, portal_values, waiting = await _portal_route(db, user, application, posting, profile, now)
    slot = await leases.slot_for(db, profile, application, now) if executor is not None and not waiting else None
    approval = {
        "approved_snapshot_sha256": application.package_sha256,
        "approved_at": now,
        "approved_by": "user",
        # A fresh approval gets its retries back (review #19).
        "attempt_count": 0,
    }
    details = {"claims_accepted": len(required), "package_sha256": application.package_sha256}
    if waiting:
        # R70: the Workday account is still to be created or verified; the
        # autopilot schedules this once it is `active` (`promote_verified`).
        await pipeline.transition(
            db, application, "awaiting_verification", actor="user", block_reason="portal_account_pending",
            details={**details, "executor": executor},
            values={**approval, **portal_values, "executor": executor},
        )
    elif isinstance(slot, pace.Slot):
        await pipeline.transition(
            db, application, "scheduled", actor="user",
            details={**details, "executor": executor, "scheduled_at": slot.at.isoformat()},
            values={**approval, **portal_values, "executor": executor, "scheduled_at": slot.at},
        )
    elif isinstance(slot, pace.Refusal):
        await pipeline.transition(
            db, application, "awaiting_submission", actor="user", block_reason=leases.refusal_block(slot),
            details=details, values=approval,
        )
    else:
        await pipeline.transition(
            db,
            application,
            "awaiting_submission",
            actor="user",
            # No worker, `copilot`, a pause, or a target the worker cannot
            # submit: the user does (the Phase-1 result).
            block_reason="adapter_not_available",
            details=details,
            values=approval,
        )
    if mode in profile_service.AUTO_MODES and (profile.warmup_remaining or 0) > 0:
        # R63: every user approval under an auto mode counts toward the warm-up.
        profile.warmup_remaining -= 1
    await db.commit()
    return await detail(db, user, application.id)


async def employer_switch(db: AsyncSession, user: User, application_id, data: EmployerSwitchIn) -> ApplicationDetailOut:
    """R14: move a late LinkedIn or Indeed application onto the employer's
    own posting the match recorded, to be tailored again there.

    Only a late application (`ready_for_review`, never approved or clicked)
    whose posting's match state is `late`; anything else is 409
    `invalid_transition`. The employer's job is read before the transaction
    that writes, and the application is read again after it, so the version
    the user saw is compared with the row as it is then."""
    from server.services.hunter import employer_match
    from server.services.hunter import postings as postings_service

    def switchable(application, posting):
        if (
            not employer_match.is_late(application) or posting.employer_match_state != "late"
            or posting.duplicate_of_id is not None
        ):
            return None
        return employer_match.recorded_twin(posting)

    application, posting = await _owned(db, user.id, application_id)
    twin = switchable(application, posting)
    if twin is None:
        raise conflict("invalid_transition")
    if data.version != application.version:
        raise conflict(VERSION_CONFLICT)
    # No transaction is held across the employer's request.
    await db.commit()
    description = await postings_service.fetch_description(twin.link)
    if description.block_reason is not None:
        raise unavailable("employer_unreadable")
    row = (
        await db.execute(
            select(HunterApplication, HunterPosting)
            .join(HunterPosting, HunterPosting.id == HunterApplication.posting_id)
            .where(HunterApplication.id == application_id, HunterApplication.user_id == user.id)
            .execution_options(populate_existing=True)
        )
    ).first()
    if row is None:
        raise not_found()
    application, posting = row
    twin = switchable(application, posting)
    if twin is None:
        raise conflict("invalid_transition")
    await employer_match.switch(
        db, posting, application, twin, description, utcnow(), actor="user", expected_version=data.version
    )
    return await detail(db, user, application.id)


# R55: the modes in which an approval hands the submission to the worker.
SCHEDULING_MODES = frozenset({"review_each", "review_documents", "auto_strong", "auto_all", "autonomous"})


async def _mode_override(db: AsyncSession, application: HunterApplication) -> Optional[str]:
    if application.search_id is None:
        return None
    return await db.scalar(
        select(HunterSearch.apply_mode_override).where(
            HunterSearch.id == application.search_id, HunterSearch.user_id == application.user_id
        )
    )


def _executor(application: HunterApplication, posting: Optional[HunterPosting]) -> Optional[str]:
    """`form_bot` for a vendor form the worker can fill, else None.

    A portal vendor is never answered here: it needs its portal account,
    which `_portal_route` finds or creates (R70, R95) - on the user's own
    approval, or on an `autonomous` one with that vendor's Autonomous opt-in
    (spec 2026-10-28, R18). The autopilot's auto-approval reads this too, so
    no other auto mode approves a portal application.
    """
    apply_url = application.apply_url or (posting.apply_url if posting is not None else None)
    return executors.executor_for(application.target, apply_url, portal_automation=False)


async def _portal_route(
    db: AsyncSession, user: User, application: HunterApplication, posting: Optional[HunterPosting],
    profile: HunterProfile, now,
) -> tuple[Optional[str], dict, bool]:
    """`(executor, values, waiting)` for an application on a portal vendor
    Hunter applies through (R69, R70, R94, R95).

    With that vendor's automation available: an `active` account the bot may
    use - an email-code vendor's is written `active` on the spot - schedules
    it like a form (`portal_bot`); a vendor that creates accounts with none
    yet creates one and the application waits for it (`waiting`); any other
    account - imported, needing attention, bot access off - or no portal key
    keeps the Phase-1 result, as does a gate that is closed.
    """
    apply_url = application.apply_url or (posting.apply_url if posting is not None else None)
    vendor = executors.portal_vendor(apply_url)
    if vendor is None or not portal_gate.available(profile, vendor, now):
        return None, {}, False
    if executors.executor_for(application.target, apply_url, portal_vendors={vendor}) != executors.PORTAL_BOT:
        return None, {}, False
    try:
        account = await portal_accounts.ensure_for_application(db, user, application, posting)
    except SealerUnavailable:
        return None, {}, False
    if portal_accounts.usable(account):
        return executors.PORTAL_BOT, {"portal_account_id": account.id}, False
    if portal_accounts.waiting_on(account):
        return executors.PORTAL_BOT, {"portal_account_id": account.id}, True
    return None, {}, False


async def mark_applied(db: AsyncSession, user: User, application_id, data: AppliedIn) -> ApplicationDetailOut:
    application, _ = await _owned(db, user.id, application_id)
    if application.status != "awaiting_submission" or application.document_id is None:
        raise conflict("invalid_transition")
    if data.version is not None and data.version != application.version:
        raise conflict(VERSION_CONFLICT)
    await seal_submission(
        db, user.id, application,
        proof={"method": "user_reported", "note": (data.note or "")[:500] or None},
        submitted_via="user", executor="user",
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
        details={"via": "skip", "prior_block_reason": application.block_reason}, values={"notes": (data.reason or application.notes)},
    )
    await db.commit()
    return await detail(db, user, application.id)


async def bulk_skip(db: AsyncSession, user: User, data: BulkSkipIn) -> BulkSkipOut:
    """Skip each skippable row the user owns, one commit per row.

    A row the autopilot or discovery moved in the meantime loses its
    compare-and-set and is left out of `skipped_ids`; the rest still skip.
    `pipeline.transition` rolls the whole session back on that miss, so each
    skip is committed as it lands rather than once at the end.
    """
    stmt = (
        select(HunterApplication)
        .where(
            HunterApplication.id.in_(data.application_ids),
            HunterApplication.user_id == user.id,
        )
    )
    result = await db.execute(stmt)
    app_ids = [app.id for app in result.scalars().all()]
    skipped_ids: list[uuid.UUID] = []
    for app_id in app_ids:
        # From the identity map, or re-read if a conflict's rollback expired it.
        app = await db.get(HunterApplication, app_id)
        if app is None or app.status not in SKIPPABLE:
            continue
        try:
            await pipeline.transition(
                db,
                app,
                "skipped",
                actor="user",
                reason_code="user_skipped",
                details={"via": "skip", "prior_block_reason": app.block_reason},
                values={"notes": (data.reason or app.notes)},
            )
        except HTTPException as exc:
            if exc.status_code != status.HTTP_409_CONFLICT:
                raise
            logger.info("hunter_bulk_skip_raced", application_id=str(app_id))
            continue
        await db.commit()
        skipped_ids.append(app_id)
    return BulkSkipOut(skipped_ids=skipped_ids, count=len(skipped_ids))


async def fetch_job_description(
    db: AsyncSession, user: User, application_id: uuid.UUID
) -> FetchJdOut:
    """Re-attempts fetching the job description for a stalled application."""
    application, posting = await _owned(db, user.id, application_id)
    url = posting.canonical_url or posting.shared_url or posting.apply_url
    if not url:
        return FetchJdOut(
            status="blocked",
            reason="jd_text_required",
            message="No job URL available for this application. Please paste the job description below.",
        )

    parsed = links.classify(url)
    if parsed.target == "other" and posting.apply_url:
        apply_parsed = links.classify(posting.apply_url)
        if apply_parsed.target != "other":
            parsed = apply_parsed

    description = await postings_service.fetch_description(parsed)
    if description.block_reason is not None or not description.jd_text or len(description.jd_text.strip()) < 100:
        return FetchJdOut(
            status="blocked",
            reason=description.block_reason or "jd_text_required",
            message="The job site blocked automated retrieval. Please paste the job description below.",
        )

    set_jd(posting, description.jd_text, description.jd_source or "page")
    for name in ("title", "company", "workplace_type", "employment_type", "salary_min", "salary_max", "salary_currency"):
        val = getattr(description, name, None)
        if val is not None and getattr(posting, name, None) is None:
            setattr(posting, name, str(val)[:300] if isinstance(val, str) else val)
    if description.locations and not posting.locations:
        posting.locations = [str(place)[:200] for place in description.locations if place][:20]

    await score_fit(db, user, posting, application)
    if application.status == "needs_input" and application.block_reason == "jd_text_required":
        application.block_reason = None
        await pipeline.transition(
            db,
            application,
            "queued",
            actor="user",
            details={"via": "fetch_jd", "fit_score": application.fit_score},
        )
    await db.commit()
    return FetchJdOut(
        status="ok",
        jd_text=posting.jd_text,
        jd_source=posting.jd_source,
        fit_score=application.fit_score,
    )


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



# --- Phase 2: unschedule, resolve an uncertain submission, board moves ----------------------


# An approval that no longer stands: re-approving is what schedules again.
_APPROVAL_CLEARED = {
    "approved_snapshot_sha256": None,
    "approved_at": None,
    "approved_by": None,
    "scheduled_at": None,
    "executor": "user",
}


async def unschedule(db: AsyncSession, user: User, application_id, data: UnscheduleIn) -> ApplicationDetailOut:
    """`scheduled -> ready_for_review` (R55). Any other status - `submitting`
    above all, where the worker already holds the lease - is 409."""
    application, _ = await _owned(db, user.id, application_id)
    if application.status != "scheduled":
        raise conflict("not_scheduled")
    await pipeline.transition(
        db, application, "ready_for_review", actor="user", expected_version=data.version,
        reason_code="unscheduled", values=dict(_APPROVAL_CLEARED),
    )
    pipeline.record_event(db, application, "unscheduled", actor="user")
    await db.commit()
    return await detail(db, user, application.id)


async def resolve_uncertain(
    db: AsyncSession, user: User, application_id, data: ResolveUncertainIn
) -> ApplicationDetailOut:
    """The user says whether a click Hunter could not confirm reached the
    employer (R67). Nothing automatic ever leaves `submit_uncertain`."""
    application, _ = await _owned(db, user.id, application_id)
    if application.status != "submit_uncertain":
        raise conflict("not_uncertain")
    if data.version is not None and data.version != application.version:
        raise conflict(VERSION_CONFLICT)
    if data.outcome == "not_submitted":
        await pipeline.transition(
            db, application, "ready_for_review", actor="user", reason_code="not_submitted",
            details={"outcome": "not_submitted"}, values={**_APPROVAL_CLEARED, "submit_clicked_at": None, "attempt_count": 0},
        )
        await db.commit()
        return await detail(db, user, application.id)
    await seal_submission(
        db, user.id, application,
        proof={"method": "user_resolved_uncertain", "note": (data.note or "")[:500] or None},
        submitted_via="user",
    )
    await db.commit()
    return await detail(db, user, application.id)


async def seal_submission(
    db: AsyncSession,
    user_id,
    application: HunterApplication,
    *,
    proof: dict,
    submitted_via: str,
    actor: str = "user",
    executor: Optional[str] = None,
) -> None:
    """Move `application` to `submitted` with its locked document and a sealed
    snapshot of the answers sent, and schedule the first follow-up (R13, R81).

    The one sealing path every submission shares: the user's "I applied",
    "it was submitted" on a `submit_uncertain` row, and the broker's
    `complete_submission` (actor `system`). `executor` replaces the row's own
    when given. The caller checks the starting status and commits; a move the
    actor may not make is 409 from `pipeline.transition`.
    """
    if application.document_id is None:
        raise conflict("invalid_transition")
    document = await db.get(HunterDocument, application.document_id)
    if document is None or document.user_id != user_id:
        raise conflict("invalid_transition")
    if document.locked_at is None:
        document.locked_at = utcnow()
    try:
        sealer = sealer_for(answers_service.PURPOSE)
    except SealerUnavailable:
        raise unavailable("answers_vault_not_configured") from None
    snapshot = await answers_service.snapshot(db, user_id, application.answers_plan or [])
    context = build_context(
        purpose=answers_service.PURPOSE, user_id=user_id, owner_id=application.id,
        secret_id=application.id, version=1, tenant=application.company_key,
    )
    blob = await sealer.seal(snapshot, context)
    source = await db.scalar(select(HunterPosting.source).where(HunterPosting.id == application.posting_id))
    follow_up_after_days = await db.scalar(
        select(HunterProfile.follow_up_after_days).where(HunterProfile.user_id == user_id)
    )
    now = utcnow()
    values = {
        "submitted_at": now,
        "submitted_via": submitted_via,
        "submitted_document_id": document.id,
        "submitted_document_sha256": document.sha256,
        "submission_proof": proof,
        **blob.columns(prefix="submitted_answers_"),
        **followups.due_values(follow_up_after_days or followups.DEFAULT_AFTER_DAYS, now),
    }
    if executor is not None:
        values["executor"] = executor
    await pipeline.transition(
        db,
        application,
        "submitted",
        actor=actor,
        details={
            "apply_mode": application.apply_mode_at_decision,
            "rewrite_level": application.rewrite_level,
            "source": source,
            "master_document_id": document.parent_id,
            "document_id": document.id,
            "executor": executor or application.executor,
            # R106: which resume experiment, if any, chose that master.
            "experiment_id": application.resume_experiment_id,
        },
        values=values,
    )


# Un-apply (R8): the submission record and the sealed answers snapshot go;
# the tailored document, its lock and the approval stay, so "I applied" works
# again at once.
_SUBMISSION_CLEARED = {
    "submitted_at": None,
    "submitted_via": None,
    "submitted_document_id": None,
    "submitted_document_sha256": None,
    "submission_proof": None,
    "confirmation": None,
    "submitted_answers_ciphertext": None,
    "submitted_answers_nonce": None,
    "submitted_answers_wrapped_dek": None,
    "submitted_answers_kms_key_arn": None,
    "submitted_answers_alg": None,
    "submitted_answers_enc_context": None,
    "follow_up_due_at": None,
    "follow_up_count": 0,
}


async def _correction_values(db: AsyncSession, application: HunterApplication, to_status: str) -> dict:
    """The columns a correction (or the undo of a post-submission move) sets
    alongside the status (R6-R8). The outcome left loses its timestamp; the
    one entered keeps its own, else now; back in `submitted` the follow-up
    returns unless dismissed or both were sent; un-apply clears the record."""
    from_status = application.status
    values: dict = {}
    if from_status in pipeline.OUTCOMES:
        values[f"{from_status}_at"] = None
    if to_status in pipeline.OUTCOMES:
        values[f"{to_status}_at"] = getattr(application, f"{to_status}_at") or utcnow()
    if to_status == "submitted":
        count = application.follow_up_count or 0
        if application.follow_up_dismissed_at is None and count < followups.MAX_SENT and application.submitted_at:
            after_days = await db.scalar(
                select(HunterProfile.follow_up_after_days).where(HunterProfile.user_id == application.user_id)
            )
            after_days = after_days or followups.DEFAULT_AFTER_DAYS
            values["follow_up_due_at"] = as_utc(application.submitted_at) + timedelta(days=after_days * (count + 1))
    if from_status == "submitted" and to_status == "awaiting_submission":
        values.update(_SUBMISSION_CLEARED)
    return values


async def move(db: AsyncSession, user: User, application_id, data: MoveIn) -> ApplicationDetailOut:
    """One board move (R82), or 409 `move_not_allowed`. A move never
    approves, schedules or submits. Corrections (`states.CORRECTIONS`) go
    through here only, by naming the table to `pipeline.transition`."""
    application, _ = await _owned(db, user.id, application_id)
    if data.to not in allowed_moves(application):
        raise conflict("move_not_allowed")
    from_status = application.status
    values: dict = {}
    reason = None
    if data.to in states.CORRECTIONS.get(from_status, frozenset()):
        values.update(await _correction_values(db, application, data.to))
    elif data.to in pipeline.OUTCOMES:
        values[f"{data.to}_at"] = utcnow()
    if data.to == "skipped":
        reason = "user_skipped"
    elif data.to in ("queued", "ready_for_review"):
        values.update(_APPROVAL_CLEARED)
    details = {
        "via": "board", "prior_block_reason": application.block_reason,
        **({"outcome": data.to} if data.to in pipeline.OUTCOMES else {}),
    }
    allowed = {
        from_status: states.allowed_moves("user").get(from_status, frozenset())
        | states.CORRECTIONS.get(from_status, frozenset())
    }
    await pipeline.transition(
        db, application, data.to, actor="user", expected_version=data.version, reason_code=reason,
        details=details, values=values, allowed=allowed,
    )
    await db.commit()
    return await detail(db, user, application.id)


# --- undo (spec 2026-10-22, R9-R11) -------------------------------------------------------------


UNDO_WINDOW = timedelta(minutes=10)
UNDO_VIA = frozenset({"board", "skip"})


def _undo_target(application: HunterApplication, event: Optional[HunterApplicationEvent], now=None) -> Optional[str]:
    """The status an undo would restore, or None when the application's
    latest event is not a recent board move or skip the allowlist reverses."""
    if event is None or event.event_type != "transition" or event.actor != "user":
        return None
    if (event.details or {}).get("via") not in UNDO_VIA:
        return None
    created = as_utc(event.created_at)
    if created is None or (now or utcnow()) - created > UNDO_WINDOW:
        return None
    if event.to_status != application.status or (event.from_status, event.to_status) not in states.UNDOABLE:
        return None
    return event.from_status


async def _latest_event(db: AsyncSession, application: HunterApplication) -> Optional[HunterApplicationEvent]:
    return (
        await db.execute(
            select(HunterApplicationEvent)
            .where(
                HunterApplicationEvent.application_id == application.id,
                HunterApplicationEvent.user_id == application.user_id,
            )
            .order_by(HunterApplicationEvent.created_at.desc(), HunterApplicationEvent.id.desc())
            .limit(1)
        )
    ).scalar_one_or_none()


async def undo(db: AsyncSession, user: User, application_id, data: UndoIn) -> ApplicationDetailOut:
    """Reverse the application's latest event when it is a board move or a
    skip made in the last ten minutes, or 409 `undo_not_available`. An undo
    is itself never undoable: its event carries `via: "undo"`."""
    application, _ = await _owned(db, user.id, application_id)
    latest = await _latest_event(db, application)
    target = _undo_target(application, latest)
    if target is None:
        raise conflict("undo_not_available")
    values: dict = {}
    if target in states.CORRECTIONS.get(application.status, frozenset()):
        # R10: the reverse of a forward move is a correction (R6, R7).
        values = await _correction_values(db, application, target)
    elif target in pipeline.OUTCOMES:
        # The reverse of a correction is a forward move: the outcome entered
        # keeps its timestamp if it still has one, as a correction would.
        values[f"{target}_at"] = getattr(application, f"{target}_at") or utcnow()
    await pipeline.transition(
        db, application, target, actor="user", expected_version=data.version,
        # The block the row had when the move cleared it (R10).
        block_reason=(latest.details or {}).get("prior_block_reason"),
        details={"via": "undo"}, values=values, allowed={application.status: frozenset({target})},
    )
    await db.commit()
    return await detail(db, user, application.id)


async def generate_application_outreach(db: AsyncSession, user: User, application_id) -> OutreachDrafts:
    """Generates or regenerates the 3 outreach drafts for an application."""
    application, posting = await _owned(db, user.id, application_id)
    if not posting.jd_text:
        raise unprocessable("jd_text_required")
    master = await _master_for(db, user, application, None)
    profile = await profile_service.get_or_create(db, user)
    master_struct = await documents_service.ensure_parsed(db, user, master)

    own_key_active = await ai_keys.has_active_key(db, profile.user_id)
    max_tokens = budget.effective_max_tokens(profile, "tailor", own_key_active)

    async def call(target):
        results = []

        async def call_fn(system: str, prompt: str, max_tokens: int = max_tokens, temperature: float = 0.3):
            res = await bedrock_module.bedrock_service.converse_json(
                [{"role": "user", "content": prompt}],
                max_tokens=max_tokens,
                system=system,
                target=target,
                temperature=temperature,
            )
            results.append(res)
            return res.data

        decomp = await tailor.decompose_jd(call_fn, posting.jd_text)
        blueprint = await tailor.create_blueprint(
            call_fn, master_struct, decomp, 2, [s.get("name", "") for s in profile.skills_inventory or []],
            narrative_anchors=profile.narrative_anchors,
        )
        drafts = await tailor.generate_outreach_drafts(
            call_fn, decomp, blueprint, master_struct, narrative_anchors=profile.narrative_anchors
        )
        if not drafts:
            raise HTTPException(status_code=status.HTTP_502_BAD_GATEWAY, detail="outreach_generation_failed")
        return bedrock_module.ConverseJSONResult(
            data=drafts,
            input_tokens=sum(r.input_tokens for r in results),
            output_tokens=sum(r.output_tokens for r in results),
            model_id=results[-1].model_id if results else "agentic-outreach",
        )

    estimate = budget.estimate_micro(len(posting.jd_text) + 2000, max_tokens)
    result = await budget.run_metered(db, profile, estimate, call)
    application.outreach_drafts = result.data
    await db.commit()
    return OutreachDrafts(**result.data)
