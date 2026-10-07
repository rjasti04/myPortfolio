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
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from server.models.hunter import HunterApplication, HunterProfile
from server.services.hunter import mail_connect, pipeline
from server.services.hunter.common import utcnow

logger = structlog.get_logger(__name__)

INACTIVE = "account_inactive"


async def on_account_inactive(db: AsyncSession, user_id, reason: str = INACTIVE) -> None:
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
        scheduled = (
            await db.execute(
                select(HunterApplication).where(
                    HunterApplication.user_id == user_id, HunterApplication.status == "scheduled"
                )
            )
        ).scalars().all()
        for application in scheduled:
            await pipeline.transition(
                db, application, "ready_for_review", actor="system", reason_code=INACTIVE,
                details={"lifecycle_reason": reason}, allowed=pipeline.LIFECYCLE_TRANSITIONS,
            )
        await mail_connect.disconnect(db, user_id, reason=reason)
        await db.commit()
        logger.info("hunter_account_inactive", user_id=str(user_id), reason=reason, unscheduled=len(scheduled))
    except Exception as exc:  # noqa: BLE001 - see the module docstring
        await db.rollback()
        logger.error("hunter_lifecycle_failed", user_id=str(user_id), error=type(exc).__name__)


async def on_account_active(db: AsyncSession, user_id, reason: Optional[str] = None) -> None:
    """A superuser grant is restored: lift the pause the lifecycle set, and
    only that one."""
    profile = (await db.execute(select(HunterProfile).where(HunterProfile.user_id == user_id))).scalar_one_or_none()
    if profile is not None and profile.paused_reason == INACTIVE:
        profile.paused_at = None
        profile.paused_reason = None
        await db.commit()
