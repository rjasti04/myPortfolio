"""Retention sweeps (R24): Hunter keeps the least it can for the shortest time.

- A stored mail excerpt is nulled 30 days after the message arrived; the
  redacted subject and the match stay as the status history's evidence.
- A verification code is deleted once used, or 900 seconds after it arrived.
- A retired secret version - a rotated portal password, a replaced mailbox
  token - is deleted 30 days after it was retired.
- An unused Gmail OAuth state is deleted once it has expired.
"""

import asyncio
from datetime import datetime, timedelta
from typing import Callable, Optional

import structlog
from sqlalchemy import and_, delete, or_, update
from sqlalchemy.ext.asyncio import AsyncSession

from server.config.settings import HUNTER_RETENTION_INTERVAL_SECONDS
from server.models.hunter import HunterMailCode, HunterMailMessage, HunterMailSecret, HunterPortalSecret
from server.models.one_time_token import OneTimeToken
from server.services.hunter.mail_connect import OAUTH_STATE_PURPOSE

logger = structlog.get_logger(__name__)

EXCERPT_RETENTION = timedelta(days=30)
RETIRED_SECRET_RETENTION = timedelta(days=30)


async def sweep(db: AsyncSession, now: datetime) -> dict[str, int]:
    """One pass at `now` - passed in, so a test can freeze the clock."""
    excerpts = await db.execute(
        update(HunterMailMessage)
        .where(HunterMailMessage.excerpt_redacted.is_not(None), HunterMailMessage.received_at < now - EXCERPT_RETENTION)
        .values(excerpt_redacted=None)
        .execution_options(synchronize_session=False)
    )
    codes = await db.execute(
        delete(HunterMailCode)
        .where(or_(HunterMailCode.consumed_at.is_not(None), HunterMailCode.expires_at <= now))
        .execution_options(synchronize_session=False)
    )
    cutoff = now - RETIRED_SECRET_RETENTION
    portal = await db.execute(
        delete(HunterPortalSecret)
        .where(
            HunterPortalSecret.status == "retired",
            or_(
                and_(HunterPortalSecret.purge_after.is_not(None), HunterPortalSecret.purge_after <= now),
                and_(HunterPortalSecret.retired_at.is_not(None), HunterPortalSecret.retired_at <= cutoff),
            ),
        )
        .execution_options(synchronize_session=False)
    )
    mail = await db.execute(
        delete(HunterMailSecret)
        .where(HunterMailSecret.status == "retired", HunterMailSecret.retired_at <= cutoff)
        .execution_options(synchronize_session=False)
    )
    states = await db.execute(
        delete(OneTimeToken)
        .where(OneTimeToken.purpose == OAUTH_STATE_PURPOSE, OneTimeToken.expires_at <= now)
        .execution_options(synchronize_session=False)
    )
    await db.commit()
    counts = {
        "excerpts_nulled": excerpts.rowcount or 0,
        "codes_deleted": codes.rowcount or 0,
        "portal_secrets_deleted": portal.rowcount or 0,
        "mail_secrets_deleted": mail.rowcount or 0,
        "oauth_states_deleted": states.rowcount or 0,
    }
    if any(counts.values()):
        logger.info("hunter_retention_swept", **counts)
    return counts


async def run_retention(session_factory: Optional[Callable] = None) -> None:
    """Started from the lifespan; skipped under TESTING."""
    from server.db.database import AsyncSessionLocal
    from server.services.hunter.common import utcnow

    factory = session_factory or AsyncSessionLocal
    while True:
        try:
            async with factory() as db:
                await sweep(db, utcnow())
        except Exception as exc:  # noqa: BLE001 - one bad pass must not end the loop
            logger.error("hunter_retention_failed", error=type(exc).__name__)
        await asyncio.sleep(HUNTER_RETENTION_INTERVAL_SECONDS)
