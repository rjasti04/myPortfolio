"""What happens to Hunter when its user stops being staff (R7).

Soft-deleting the account, or revoking its superuser grant, stops Hunter at
once rather than at the next request: the profile is paused
(`account_inactive`), nothing is left scheduled for the Phase-2 worker, and
the Gmail grant is revoked at Google and its token deleted. The role check on
every route already refuses the user's requests; this covers the parts that
run without one.

Called by `auth_service.delete_user_account` and the admin's superuser revoke,
after their own commit. A failure here is logged, never raised: it must not
undo the deletion or the revoke that called it.
"""

from typing import Optional

import structlog
from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from server.models.hunter import HunterApplication, HunterProfile
from server.services.hunter import mail_connect, pipeline
from server.services.hunter.common import utcnow

logger = structlog.get_logger(__name__)

INACTIVE = "account_inactive"


RETURN_ATTEMPTS = 3


async def _unschedule(db: AsyncSession, user_id, reason: str) -> int:
    """Every `scheduled` row back to review, each committed on its own and
    re-read when a worker's claim moved it meanwhile (as `leases.return_to_review`
    does for a pause). One that left `scheduled` is left alone."""
    ids = (
        await db.execute(
            select(HunterApplication.id).where(
                HunterApplication.user_id == user_id, HunterApplication.status == "scheduled"
            )
        )
    ).scalars().all()
    moved = 0
    for application_id in ids:
        for _ in range(RETURN_ATTEMPTS):
            application = await db.get(HunterApplication, application_id, populate_existing=True)
            if application is None or application.status != "scheduled":
                break
            try:
                await pipeline.transition(
                    db, application, "ready_for_review", actor="system", reason_code=INACTIVE,
                    details={"lifecycle_reason": reason}, allowed=pipeline.LIFECYCLE_TRANSITIONS,
                )
                await db.commit()
                moved += 1
                break
            except HTTPException:
                # `transition` rolled back its compare-and-set; read again.
                await db.rollback()
    return moved


async def on_account_inactive(db: AsyncSession, user_id, reason: str = INACTIVE) -> None:
    """Three steps, each committed before the next, so a row racing the
    unscheduling can never roll the pause or the mailbox disconnect back."""
    unscheduled = 0
    try:
        profile = (
            await db.execute(select(HunterProfile).where(HunterProfile.user_id == user_id))
        ).scalar_one_or_none()
        if profile is not None and profile.paused_at is None:
            profile.paused_at = utcnow()
            profile.paused_reason = INACTIVE
        # An existing pause (`user`, `auto_anomaly`) keeps its reason: the
        # re-grant below lifts only the pause this function set, so it must
        # not take over one the user or an anomaly set (review #6). The
        # staff check on every route and broker operation stops the account
        # either way.
        await db.commit()
    except Exception as exc:  # noqa: BLE001 - see the module docstring
        await db.rollback()
        logger.error("hunter_lifecycle_failed", step="pause", user_id=str(user_id), error=type(exc).__name__)
    try:
        unscheduled = await _unschedule(db, user_id, reason)
    except Exception as exc:  # noqa: BLE001 - see the module docstring
        await db.rollback()
        logger.error("hunter_lifecycle_failed", step="unschedule", user_id=str(user_id), error=type(exc).__name__)
    try:
        await mail_connect.disconnect(db, user_id, reason=reason)
        await db.commit()
    except Exception as exc:  # noqa: BLE001 - see the module docstring
        await db.rollback()
        logger.error("hunter_lifecycle_failed", step="mail", user_id=str(user_id), error=type(exc).__name__)
    logger.info("hunter_account_inactive", user_id=str(user_id), reason=reason, unscheduled=unscheduled)


async def on_account_active(db: AsyncSession, user_id, reason: Optional[str] = None) -> None:
    """A superuser grant is restored: lift the pause the lifecycle set, and
    only that one."""
    profile = (await db.execute(select(HunterProfile).where(HunterProfile.user_id == user_id))).scalar_one_or_none()
    if profile is not None and profile.paused_reason == INACTIVE:
        profile.paused_at = None
        profile.paused_reason = None
        await db.commit()
