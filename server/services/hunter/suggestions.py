"""Hunter Status Suggestions Service (R23).

Manages user approval/decline of fuzzy-matched mail and sync status suggestions.
"""
from datetime import datetime, timezone
from typing import List, Optional
import uuid

from fastapi import HTTPException
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from server.models.hunter.application import Application
from server.models.hunter.posting import Posting
from server.models.hunter.suggestion import StatusSuggestion
from server.services.hunter.pipeline import transition_application


async def list_suggestions(
    session: AsyncSession,
    user_id: uuid.UUID,
    status: Optional[str] = "pending",
) -> List[dict]:
    """List status suggestions for a user with joined posting information."""
    stmt = (
        select(StatusSuggestion, Application, Posting)
        .join(Application, Application.id == StatusSuggestion.application_id)
        .join(Posting, Posting.id == Application.posting_id)
        .where(StatusSuggestion.user_id == user_id)
    )
    if status:
        stmt = stmt.where(StatusSuggestion.status == status)

    stmt = stmt.order_by(StatusSuggestion.created_at.desc())
    res = await session.execute(stmt)
    rows = res.all()

    items = []
    for sugg, app, posting in rows:
        items.append({
            "id": str(sugg.id),
            "application_id": str(sugg.application_id),
            "source": sugg.source,
            "source_ref": sugg.source_ref,
            "from_state": sugg.from_state,
            "to_state": sugg.to_state,
            "confidence": float(sugg.confidence) if sugg.confidence is not None else None,
            "rule_id": sugg.rule_id,
            "status": sugg.status,
            "created_at": sugg.created_at.isoformat() if sugg.created_at else None,
            "decided_at": sugg.decided_at.isoformat() if sugg.decided_at else None,
            "company": posting.company,
            "title": posting.title,
            "current_application_status": app.status,
        })
    return items


async def approve_suggestion(
    session: AsyncSession,
    user_id: uuid.UUID,
    suggestion_id: uuid.UUID,
) -> StatusSuggestion:
    """Approves suggestion, executes state transition on application, and supersedes conflicting suggestions."""
    stmt = select(StatusSuggestion).where(
        StatusSuggestion.id == suggestion_id,
        StatusSuggestion.user_id == user_id,
    )
    res = await session.execute(stmt)
    sugg = res.scalar_one_or_none()
    if not sugg:
        raise HTTPException(status_code=404, detail="Suggestion not found")

    if sugg.status != "pending":
        raise HTTPException(status_code=400, detail=f"Suggestion is already {sugg.status}")

    app = await session.get(Application, sugg.application_id)
    if not app or app.user_id != user_id:
        raise HTTPException(status_code=404, detail="Application not found")

    # Transition application via CAS
    await transition_application(
        session=session,
        application_id=app.id,
        user_id=user_id,
        from_status=app.status,
        to_status=sugg.to_state,
        expected_version=app.version,
        actor="user",
        actor_ref=str(user_id),
        reason_code="suggestion_approved",
        details={"suggestion_id": str(sugg.id)},
    )

    now = datetime.now(timezone.utc)
    sugg.status = "approved"
    sugg.decided_at = now

    # Mark any other pending suggestions for the same application as superseded
    await session.execute(
        update(StatusSuggestion)
        .where(
            StatusSuggestion.application_id == app.id,
            StatusSuggestion.id != sugg.id,
            StatusSuggestion.status == "pending",
        )
        .values(status="superseded", decided_at=now)
    )

    await session.flush()
    return sugg


async def decline_suggestion(
    session: AsyncSession,
    user_id: uuid.UUID,
    suggestion_id: uuid.UUID,
) -> StatusSuggestion:
    """Declines a status suggestion without transitioning the application."""
    stmt = select(StatusSuggestion).where(
        StatusSuggestion.id == suggestion_id,
        StatusSuggestion.user_id == user_id,
    )
    res = await session.execute(stmt)
    sugg = res.scalar_one_or_none()
    if not sugg:
        raise HTTPException(status_code=404, detail="Suggestion not found")

    if sugg.status != "pending":
        raise HTTPException(status_code=400, detail=f"Suggestion is already {sugg.status}")

    sugg.status = "declined"
    sugg.decided_at = datetime.now(timezone.utc)
    await session.flush()
    return sugg
