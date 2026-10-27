"""Saved searches: the criteria fit is scored against, and since Phase 2 the
boards discovery polls for new matches (R77, `discovery.py`).

New and edited searches are written as criteria version 2; a version-1 row
(no `boards`, `hide_ghost`, `require_salary` or `require_sponsor`) still reads
with the defaults.
"""

import uuid
from typing import Optional

from sqlalchemy import select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from server.models.hunter import HunterApplication, HunterDocument, HunterPosting, HunterSearch
from server.models.user import User
from server.schemas.hunter import CRITERIA_VERSION, SearchCriteria, SearchIn, SearchOut, SearchPatch, SearchesOut
from server.services.hunter.common import conflict, not_found, unprocessable, utcnow
from server.services.hunter.profile import AUTO_MODES, refuse_auto_mode


def to_out(search: HunterSearch) -> SearchOut:
    return SearchOut(
        id=search.id,
        name=search.name,
        criteria=SearchCriteria(**(search.criteria or {})),
        auto_queue=bool(search.auto_queue),
        master_document_id=search.master_document_id,
        rewrite_level_override=search.rewrite_level_override,
        apply_mode_override=search.apply_mode_override,
        poll_interval_minutes=search.poll_interval_minutes,
        max_new_per_day=search.max_new_per_day,
        last_matched_at=search.last_matched_at,
        paused_at=search.paused_at,
        created_at=search.created_at,
    )


async def _owned(db: AsyncSession, user: User, search_id: uuid.UUID) -> HunterSearch:
    search = (
        await db.execute(select(HunterSearch).where(HunterSearch.id == search_id, HunterSearch.user_id == user.id))
    ).scalar_one_or_none()
    if search is None:
        raise not_found()
    return search


async def _check_master(db: AsyncSession, user: User, document_id) -> None:
    if document_id is None:
        return
    found = await db.scalar(
        select(HunterDocument.id).where(
            HunterDocument.id == document_id,
            HunterDocument.user_id == user.id,
            HunterDocument.kind == "master_resume",
        )
    )
    if found is None:
        raise unprocessable("master_document_not_found")


async def list_searches(db: AsyncSession, user: User) -> SearchesOut:
    rows = (
        await db.execute(select(HunterSearch).where(HunterSearch.user_id == user.id).order_by(HunterSearch.name))
    ).scalars().all()
    return SearchesOut(items=[to_out(row) for row in rows])


async def all_criteria(db: AsyncSession, user_id) -> list[dict]:
    """Criteria of every unpaused search, for fit scoring."""
    rows = (
        await db.execute(
            select(HunterSearch.criteria).where(HunterSearch.user_id == user_id, HunterSearch.paused_at.is_(None))
        )
    ).scalars().all()
    return [row or {} for row in rows]


async def _check_mode_override(db: AsyncSession, user: User, mode, current=None) -> bool:
    """An automatic override needs the worker (409 `phase_unavailable`, like
    the profile) and the user's live automation consent (R60, R61): the
    override must not be a way round the profile's unlock. True when it also
    needs the `enable_auto_mode` step-up - turning automation on for the
    search, not moving between the auto modes - which the caller spends
    last, after every other check (`_spend_step_up`)."""
    refuse_auto_mode(mode)
    if mode not in AUTO_MODES:
        return False
    from server.services.hunter import leases
    from server.services.hunter import profile as profile_service

    profile = await profile_service.find(db, user.id)
    if profile is None or not leases.consent_valid(profile, utcnow()):
        raise unprocessable("terms_not_acknowledged")
    # Moving a search onto Autonomous needs the step-up even from another
    # auto mode (ADR-032).
    return current not in AUTO_MODES or (mode == "autonomous" and current != "autonomous")


async def _spend_step_up(db: AsyncSession, user: User, sid: Optional[str]) -> None:
    from server.services.hunter import step_up as step_up_service

    await step_up_service.spend_step_up(db, user, sid)


async def create(db: AsyncSession, user: User, data: SearchIn, sid: Optional[str] = None) -> SearchOut:
    needs_step_up = await _check_mode_override(db, user, data.apply_mode_override)
    await _check_master(db, user, data.master_document_id)
    if needs_step_up:
        await _spend_step_up(db, user, sid)
    search = HunterSearch(
        user_id=user.id,
        name=data.name.strip(),
        criteria=data.criteria.model_dump(mode="json"),
        criteria_version=CRITERIA_VERSION,
        auto_queue=data.auto_queue,
        master_document_id=data.master_document_id,
        rewrite_level_override=data.rewrite_level_override,
        apply_mode_override=data.apply_mode_override,
        poll_interval_minutes=data.poll_interval_minutes,
        max_new_per_day=data.max_new_per_day,
    )
    db.add(search)
    try:
        await db.commit()
    except IntegrityError:
        await db.rollback()
        raise conflict("search_name_taken") from None
    return to_out(search)


async def patch(
    db: AsyncSession, user: User, search_id: uuid.UUID, data: SearchPatch, sid: Optional[str] = None
) -> SearchOut:
    search = await _owned(db, user, search_id)
    fields = data.model_dump(exclude_unset=True, mode="json")
    needs_step_up = await _check_mode_override(
        db, user, fields.get("apply_mode_override"), current=search.apply_mode_override
    )
    if "master_document_id" in fields:
        await _check_master(db, user, data.master_document_id)
        fields["master_document_id"] = data.master_document_id
    if needs_step_up:
        # Last of the checks and before any change: it commits.
        await _spend_step_up(db, user, sid)
    if "paused" in fields:
        search.paused_at = utcnow() if fields.pop("paused") else None
    if "name" in fields:
        fields["name"] = fields["name"].strip()
    if fields.get("criteria") is not None:
        fields["criteria_version"] = CRITERIA_VERSION
    elif "criteria" in fields:
        fields.pop("criteria")  # `criteria: null` leaves them as they are
    for name, value in fields.items():
        setattr(search, name, value)
    try:
        await db.commit()
    except IntegrityError:
        await db.rollback()
        raise conflict("search_name_taken") from None
    return to_out(search)


async def remove(db: AsyncSession, user: User, search_id: uuid.UUID) -> None:
    """Postings and applications found through the search keep existing; their
    optional reference is cleared first (the composite FK is NO ACTION)."""
    search = await _owned(db, user, search_id)
    for model in (HunterPosting, HunterApplication):
        await db.execute(
            update(model)
            .where(model.user_id == user.id, model.search_id == search.id)
            .values(search_id=None)
            .execution_options(synchronize_session=False)
        )
    await db.delete(search)
    await db.commit()
