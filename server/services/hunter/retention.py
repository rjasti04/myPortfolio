"""Hunter Retention Sweeps Service (R24).

Implements mandatory data minimization and retention rules:
1. mail_messages.excerpt_redacted is nulled after 30 days.
2. mail_codes rows are deleted once consumed or after 900 s (expires_at < now).
3. Retired secrets (mail_secrets and portal_secrets) are deleted after 30 days.
"""
from datetime import datetime, timedelta, timezone
from typing import Dict, Optional

from sqlalchemy import delete, update
from sqlalchemy.ext.asyncio import AsyncSession

from server.models.hunter.mail import MailCode, MailMessage, MailSecret
from server.models.hunter.portal import PortalSecret


async def null_old_mail_excerpts(
    session: AsyncSession,
    cutoff: datetime,
) -> int:
    """Null excerpt_redacted for mail messages received before cutoff (30 days)."""
    stmt = (
        update(MailMessage)
        .where(
            MailMessage.excerpt_redacted.isnot(None),
            MailMessage.received_at < cutoff,
        )
        .values(excerpt_redacted=None)
    )
    res = await session.execute(stmt)
    return res.rowcount or 0


async def cleanup_mail_codes(
    session: AsyncSession,
    now: datetime,
) -> int:
    """Delete mail_codes rows that have been consumed or expired (> 900 s)."""
    stmt = delete(MailCode).where(
        (MailCode.consumed_at.isnot(None)) | (MailCode.expires_at <= now)
    )
    res = await session.execute(stmt)
    return res.rowcount or 0


async def purge_retired_secrets(
    session: AsyncSession,
    cutoff: datetime,
) -> int:
    """Permanently delete retired mail and portal secrets older than cutoff (30 days)."""
    mail_sec_stmt = delete(MailSecret).where(
        MailSecret.status == "retired",
        MailSecret.updated_at < cutoff,
    )
    mail_res = await session.execute(mail_sec_stmt)

    portal_sec_stmt = delete(PortalSecret).where(
        PortalSecret.status == "retired",
        PortalSecret.updated_at < cutoff,
    )
    portal_res = await session.execute(portal_sec_stmt)

    return (mail_res.rowcount or 0) + (portal_res.rowcount or 0)


async def run_retention_sweep(
    session: AsyncSession,
    now: Optional[datetime] = None,
) -> Dict[str, int]:
    """Execute all retention cleanup sweeps."""
    current_time = now or datetime.now(timezone.utc)
    thirty_days_ago = current_time - timedelta(days=30)

    nulled_excerpts = await null_old_mail_excerpts(session, thirty_days_ago)
    deleted_codes = await cleanup_mail_codes(session, current_time)
    deleted_secrets = await purge_retired_secrets(session, thirty_days_ago)

    await session.flush()
    return {
        "nulled_excerpts": nulled_excerpts,
        "deleted_codes": deleted_codes,
        "deleted_secrets": deleted_secrets,
    }


async def run_periodic_retention(interval_seconds: int = 3600) -> None:
    """Background task executing retention sweeps periodically (R24)."""
    import asyncio
    import logging
    from server.db.database import AsyncSessionLocal

    logger = logging.getLogger(__name__)
    while True:
        try:
            async with AsyncSessionLocal() as session:
                await run_retention_sweep(session)
                await session.commit()
        except asyncio.CancelledError:
            raise
        except Exception as e:
            logger.error("Error in hunter periodic retention sweep: %s", e)

        await asyncio.sleep(interval_seconds)

