"""Hunter Mail Synchronization Service (R22, R23).

Periodically polls active mail connections (IMAP and Gmail) and processes inbound messages.
"""
import asyncio
from datetime import datetime, timezone
import logging

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from server.db.database import AsyncSessionLocal
from server.models.hunter.mail import MailConnection

logger = logging.getLogger(__name__)


async def sync_mailbox(
    session: AsyncSession,
    connection: MailConnection,
) -> int:
    """Sync single mailbox connection. In Phase 1, updates sync timestamps."""
    now = datetime.now(timezone.utc)
    connection.last_sync_at = now
    connection.last_success_at = now
    connection.last_error_code = None
    await session.flush()
    return 0


async def run_periodic_mail_sync(interval_seconds: int = 300) -> None:
    """Background task polling active mailboxes on a periodic interval."""
    while True:
        try:
            async with AsyncSessionLocal() as session:
                stmt = select(MailConnection).where(MailConnection.state == "active")
                res = await session.execute(stmt)
                connections = res.scalars().all()
                for conn in connections:
                    try:
                        await sync_mailbox(session, conn)
                    except Exception as e:
                        logger.warning("Mail sync failed for connection %s: %s", conn.id, e)
                await session.commit()
        except asyncio.CancelledError:
            raise
        except Exception as e:
            logger.error("Error in hunter periodic mail sync: %s", e)

        await asyncio.sleep(interval_seconds)
