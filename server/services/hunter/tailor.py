"""Hunter Resume Tailoring Service (R12, R13).

Coordinates tailoring a master resume for a specific application/posting,
rendering to DOCX, and verifying rewrite guarantees per R12.
"""
from datetime import datetime, timezone
import hashlib
from typing import Any, Dict, List, Optional
import uuid

from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from server.models.hunter.document import Document
from server.services.hunter.render import render_resume_docx
from server.services.hunter.verify import (
    compute_immutable_fingerprint,
    verify_rewrite,
)


async def create_tailored_resume(
    session: AsyncSession,
    user_id: uuid.UUID,
    master_doc: Document,
    tailored_structured: Dict[str, Any],
    rewrite_level: int = 1,
    skills_inventory: Optional[List[str]] = None,
    approved_claims: Optional[List[str]] = None,
    label: Optional[str] = None,
    lock: bool = False,
) -> Document:
    """Create a tailored resume document from a master resume and tailored structure.

    Verifies the rewrite constraints before saving.
    """
    if master_doc.kind != "master_resume":
        raise HTTPException(
            status_code=422,
            detail="Parent document must be a master_resume",
        )

    # 1. Content generation
    if rewrite_level == 0:
        # L0: output bytes = master bytes
        content = master_doc.content
        mime = master_doc.mime
        filename = f"tailored_{master_doc.filename}"
    else:
        # L1, L2, L3: render single-column DOCX
        content = render_resume_docx(tailored_structured)
        mime = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
        filename = f"tailored_resume_{uuid.uuid4().hex[:8]}.docx"

    content_sha256 = hashlib.sha256(content).hexdigest()
    fingerprint = compute_immutable_fingerprint(tailored_structured)

    # Candidate document representation for verification
    candidate_data = {
        "content": content,
        "structured": tailored_structured,
        "immutable_fingerprint": fingerprint,
    }

    # 2. Run rewrite verifier (R12)
    verification = verify_rewrite(
        master=master_doc,
        tailored=candidate_data,
        rewrite_level=rewrite_level,
        skills_inventory=skills_inventory,
        approved_claims=approved_claims,
    )

    if not verification.passed:
        raise HTTPException(
            status_code=409,
            detail={
                "message": f"Rewrite verification failed: {verification.rejection_reason}",
                "rejection_reason": verification.rejection_reason,
                "unverified_claims": verification.unverified_claims,
                "flags": verification.flags,
            },
        )

    doc_id = uuid.uuid4()
    locked_at = datetime.now(timezone.utc) if lock else None

    doc = Document(
        id=doc_id,
        user_id=user_id,
        kind="tailored_resume",
        label=label or f"Tailored L{rewrite_level}",
        parent_id=master_doc.id,
        mime=mime,
        filename=filename,
        content=content,
        size_bytes=len(content),
        sha256=content_sha256,
        structured=tailored_structured,
        immutable_fingerprint=fingerprint,
        rewrite_level=rewrite_level,
        verification={
            "passed": verification.passed,
            "flags": verification.flags,
            "unverified_claims": verification.unverified_claims,
            "details": verification.details,
        },
        locked_at=locked_at,
    )
    session.add(doc)
    await session.flush()
    return doc


async def tailor_application_package(
    session: AsyncSession,
    user_id: uuid.UUID,
    application_id: uuid.UUID,
    rewrite_level: Optional[int] = None,
) -> Any:
    """Prepare tailored package (tailored resume, answers plan, claims) and advance to ready_for_review."""
    import json
    from server.models.hunter.application import Application
    from server.models.hunter.posting import Posting
    from server.models.hunter.profile import Profile
    from server.services.hunter.answers import list_answers
    from server.services.hunter.budget import reserve_ai_budget
    from server.services.hunter.pipeline import transition_application

    # 1. Fetch application and posting
    stmt = (
        select(Application, Posting)
        .join(Posting, Application.posting_id == Posting.id)
        .where(
            Application.id == application_id,
            Application.user_id == user_id,
        )
    )
    res = await session.execute(stmt)
    row = res.first()
    if not row:
        raise HTTPException(status_code=404, detail="Application not found")
    app, posting = row

    if app.status not in ("queued", "needs_input", "ready_for_review"):
        raise HTTPException(
            status_code=409,
            detail=f"Cannot tailor application in status '{app.status}'",
        )

    # 2. Fetch active master resume
    doc_stmt = select(Document).where(
        Document.user_id == user_id,
        Document.kind == "master_resume",
        Document.active_since.is_not(None),
        Document.archived_at.is_(None),
    )
    doc_res = await session.execute(doc_stmt)
    master_doc = doc_res.scalar_one_or_none()
    if not master_doc:
        raise HTTPException(status_code=400, detail="No active master resume found. Please upload and activate one.")

    # 3. Determine rewrite level and profile
    p_stmt = select(Profile).where(Profile.user_id == user_id)
    p_res = await session.execute(p_stmt)
    profile = p_res.scalar_one_or_none()
    effective_level = rewrite_level if rewrite_level is not None else (profile.default_rewrite_level if profile else 1)

    # 4. Reserve AI budget (R18)
    if effective_level > 0:
        await reserve_ai_budget(session, user_id, 20_000)

    # 5. Tailor structured content
    tailored_structure = dict(master_doc.structured or {})
    # Highlight skills matching posting
    skills_inv = [s.get("name") if isinstance(s, dict) else str(s) for s in (profile.skills_inventory or []) if s]
    matched_skills = posting.fit_detail.get("matched_skills", []) if posting.fit_detail else []
    if matched_skills:
        tailored_structure["skills"] = matched_skills + [s for s in tailored_structure.get("skills", []) if s not in matched_skills]

    tailored_doc = await create_tailored_resume(
        session=session,
        user_id=user_id,
        master_doc=master_doc,
        tailored_structured=tailored_structure,
        rewrite_level=effective_level,
        skills_inventory=skills_inv,
        label=f"Tailored for {posting.company} - {posting.title}"[:100],
    )

    # 6. Prepare answers plan from answer bank
    user_answers = await list_answers(session, user_id, decrypt_specials=False)
    answers_plan = [
        {"question_key": a["question_key"], "answer_mode": a["answer_mode"], "value": a.get("value"), "source": a.get("source")}
        for a in user_answers[:20]
    ]

    unverified = tailored_doc.verification.get("unverified_claims", []) if tailored_doc.verification else []

    # Calculate package SHA256 (tailored doc sha + answers plan sha)
    pkg_str = f"{tailored_doc.sha256}:{json.dumps(answers_plan, sort_keys=True)}"
    package_sha256 = hashlib.sha256(pkg_str.encode("utf-8")).hexdigest()

    extra = {
        "document_id": tailored_doc.id,
        "rewrite_level": effective_level,
        "answers_plan": answers_plan,
        "unverified_claims": unverified,
        "package_sha256": package_sha256,
        "apply_mode_at_decision": profile.apply_mode if profile else "review_each",
    }

    # Transition to ready_for_review
    from_st = app.status
    if from_st == "ready_for_review":
        # Re-tailoring while already in ready_for_review: update directly
        app.document_id = tailored_doc.id
        app.rewrite_level = effective_level
        app.answers_plan = answers_plan
        app.unverified_claims = unverified
        app.package_sha256 = package_sha256
        app.apply_mode_at_decision = profile.apply_mode if profile else "review_each"
        app.version += 1
        await session.flush()
        return app

    updated_app = await transition_application(
        session,
        application_id=app.id,
        user_id=user_id,
        from_status=from_st,
        to_status="ready_for_review",
        expected_version=app.version,
        actor="system",
        reason_code="tailoring_complete",
        details={"rewrite_level": effective_level, "package_sha256": package_sha256},
        extra_values=extra,
    )
    return updated_app
