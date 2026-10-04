"""Hunter Lifecycle Hooks (R7).

Handles user inactivation events:
- Account soft deletion
- Revocation of superuser role
Sets hunter.profiles.paused_at (paused_reason='account_inactive'),
unschedules any scheduled applications, and (in S5) revokes mail grants.
"""
from datetime import datetime, timezone
import uuid

from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from server.models.hunter.application import Application, ApplicationEvent
from server.models.hunter.profile import Profile


async def handle_user_inactivated(
    session: AsyncSession,
    user_id: uuid.UUID,
    *,
    reason: str = "account_inactive",
) -> None:
    """Pause hunter profile and unschedule applications when account is deactivated (R7)."""
    now = datetime.now(timezone.utc)

    # 1. Update Profile if exists
    p_stmt = (
        update(Profile)
        .where(Profile.user_id == user_id)
        .values(
            paused_at=now,
            paused_reason=reason,
        )
    )
    await session.execute(p_stmt)

    # 2. Unschedule any applications in 'scheduled' status
    app_stmt = select(Application).where(
        Application.user_id == user_id,
        Application.status == "scheduled",
    )
    res = await session.execute(app_stmt)
    scheduled_apps = list(res.scalars().all())

    for app in scheduled_apps:
        app.status = "ready_for_review"
        app.status_changed_at = now
        app.scheduled_at = None
        app.version += 1
        app.block_reason = reason

        event = ApplicationEvent(
            application_id=app.id,
            user_id=user_id,
            event_type="ready_for_review",
            from_status="scheduled",
            to_status="ready_for_review",
            actor="system",
            reason_code=reason,
            details={"action": "unscheduled_due_to_inactivation"},
        )
        session.add(event)

    # 3. Disconnect mail and revoke provider grants (R7, R22)
    try:
        from server.services.hunter.mail_connect import disconnect_mail
        await disconnect_mail(session, user_id)
    except Exception:
        pass

    await session.flush()
