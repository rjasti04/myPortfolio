"""Status suggestions: changes Hunter thinks happened but could not prove.

A fuzzy mail match never moves an application. It leaves a suggestion, and
only the user's approval applies it - through the same compare-and-set
transition as every other change, so a suggestion made stale by a later
change fails rather than overwriting it.
"""

import uuid
from decimal import Decimal
from typing import Optional

from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from server.models.hunter import HunterApplication, HunterPosting, HunterStatusSuggestion
from server.models.user import User
from server.schemas.hunter import SuggestionOut, SuggestionsOut
from server.services.hunter import pipeline
from server.services.hunter.common import conflict, not_found, utcnow


async def create(
    db: AsyncSession,
    application: HunterApplication,
    *,
    source: str,
    to_state: str,
    source_ref: Optional[str] = None,
    confidence: Optional[float] = None,
    rule_id: Optional[str] = None,
) -> HunterStatusSuggestion:
    """A pending suggestion; any older pending one for the application is
    superseded. The caller commits."""
    await db.execute(
        update(HunterStatusSuggestion)
        .where(
            HunterStatusSuggestion.application_id == application.id,
            HunterStatusSuggestion.user_id == application.user_id,
            HunterStatusSuggestion.status == "pending",
        )
        .values(status="superseded", decided_at=utcnow())
        .execution_options(synchronize_session=False)
    )
    suggestion = HunterStatusSuggestion(
        id=uuid.uuid4(),
        user_id=application.user_id,
        application_id=application.id,
        source=source,
        source_ref=source_ref,
        from_state=application.status,
        to_state=to_state,
        confidence=Decimal(str(round(confidence, 2))) if confidence is not None else None,
        rule_id=rule_id,
        status="pending",
    )
    db.add(suggestion)
    return suggestion


def _out(suggestion: HunterStatusSuggestion, posting: Optional[HunterPosting]) -> SuggestionOut:
    return SuggestionOut(
        id=suggestion.id,
        application_id=suggestion.application_id,
        title=posting.title if posting else None,
        company=posting.company if posting else None,
        source=suggestion.source,
        from_state=suggestion.from_state,
        to_state=suggestion.to_state,
        confidence=suggestion.confidence,
        rule_id=suggestion.rule_id,
        status=suggestion.status,
        created_at=suggestion.created_at,
        decided_at=suggestion.decided_at,
    )


async def list_suggestions(db: AsyncSession, user: User) -> SuggestionsOut:
    rows = (
        await db.execute(
            select(HunterStatusSuggestion, HunterPosting)
            .join(HunterApplication, HunterApplication.id == HunterStatusSuggestion.application_id)
            .join(HunterPosting, HunterPosting.id == HunterApplication.posting_id)
            .where(HunterStatusSuggestion.user_id == user.id)
            .order_by(HunterStatusSuggestion.status != "pending", HunterStatusSuggestion.created_at.desc())
            .limit(200)
        )
    ).all()
    return SuggestionsOut(items=[_out(suggestion, posting) for suggestion, posting in rows])


async def _owned(db: AsyncSession, user: User, suggestion_id) -> HunterStatusSuggestion:
    suggestion = (
        await db.execute(
            select(HunterStatusSuggestion).where(
                HunterStatusSuggestion.id == suggestion_id, HunterStatusSuggestion.user_id == user.id
            )
        )
    ).scalar_one_or_none()
    if suggestion is None:
        raise not_found()
    if suggestion.status != "pending":
        raise conflict("suggestion_decided")
    return suggestion


async def approve(db: AsyncSession, user: User, suggestion_id) -> SuggestionOut:
    suggestion = await _owned(db, user, suggestion_id)
    application = (
        await db.execute(
            select(HunterApplication).where(
                HunterApplication.id == suggestion.application_id, HunterApplication.user_id == user.id
            )
        )
    ).scalar_one()
    if suggestion.to_state == "submitted":
        from server.schemas.hunter import AppliedIn
        from server.services.hunter import applications

        await applications.mark_applied(db, user, application.id, AppliedIn(note="confirmed by mail"))
    else:
        values = {f"{suggestion.to_state}_at": utcnow()} if suggestion.to_state in pipeline.OUTCOMES else {}
        await pipeline.transition(
            db, application, suggestion.to_state, actor="user", reason_code=suggestion.rule_id,
            details={"suggestion_id": suggestion.id, "source": suggestion.source}, values=values,
        )
    suggestion.status = "approved"
    suggestion.decided_at = utcnow()
    await db.commit()
    posting = await db.get(HunterPosting, application.posting_id)
    return _out(suggestion, posting)


async def decline(db: AsyncSession, user: User, suggestion_id) -> SuggestionOut:
    suggestion = await _owned(db, user, suggestion_id)
    suggestion.status = "declined"
    suggestion.decided_at = utcnow()
    await db.commit()
    application = await db.get(HunterApplication, suggestion.application_id)
    posting = await db.get(HunterPosting, application.posting_id) if application else None
    return _out(suggestion, posting)
