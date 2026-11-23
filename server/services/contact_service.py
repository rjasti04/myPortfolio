"""The durable contact inbox (spec 2026-11-19-review-followups, R12-R15).

`POST /contact` used to email and forget: an SMTP failure or a spam-filtered
message left no record. Each submission that passes the honeypot is now written
here as `pending` before the send and marked `sent` or `failed` after it. The
owner reads the rows in `/admin` (admin-only), and they are deleted
CONTACT_RETENTION_DAYS after they arrived.

The rows hold a stranger's name, address and message, so nothing here logs
any of the three: log lines carry the row id, the status and an exception's
type, never its text (a driver error can echo the bound parameters).
"""

import asyncio
import uuid
from datetime import datetime, timedelta, timezone
from typing import Callable, Optional

import structlog
from sqlalchemy import delete, func, select, text, update
from sqlalchemy.ext.asyncio import AsyncSession

from server.models.audit_event import AuditEvent
from server.models.contact_message import ContactMessage

logger = structlog.get_logger(__name__)

CONTACT_RETENTION_DAYS = 365
CONTACT_RETENTION = timedelta(days=CONTACT_RETENTION_DAYS)
CONTACT_RETENTION_INTERVAL_SECONDS = 24 * 60 * 60
# How long POST /contact waits on the cap check and the insert together before
# giving up on storing and sending anyway: a slow database must not hold the
# visitor's request, nor the delivery path that worked without one. It bounds
# the statements, never the COMMIT: cancelling a commit the server has already
# applied would leave a stored row the caller believes failed, stuck `pending`
# for good (weekly audit 20261122-C1). On PostgreSQL the same figure is also
# the transaction's `statement_timeout`, so the COMMIT is bounded server-side.
CONTACT_PERSIST_TIMEOUT_SECONDS = 2.0
# A global ceiling on rows stored per rolling 24 hours. The per-IP hourly
# budget bounds one sender; this bounds many, so a distributed flood cannot
# grow the table without limit. Past it a message is still emailed - only the
# durable copy is skipped. The cap is soft: it is a COUNT then an INSERT, so
# concurrent posts can overshoot it, by at most what the per-IP contact limit
# lets them send at once.
CONTACT_STORE_DAILY_CAP = 200
CONTACT_STORE_WINDOW = timedelta(hours=24)


async def record_pending(
    db: AsyncSession, *, name: str, email: str, message: str, now: datetime
) -> Optional[uuid.UUID]:
    """Writes and commits the `pending` row; returns its id, or None when
    CONTACT_STORE_DAILY_CAP rows already arrived in the last 24 hours (nothing
    is stored then; the cap is soft, see above). Raises on any DB failure, and
    TimeoutError when the cap check and the insert outlast
    CONTACT_PERSIST_TIMEOUT_SECONDS - nothing is committed then. The commit runs
    outside that wait, so a row that is committed always gets its id returned
    and its outcome recorded. The caller decides that a failed write must not
    stop the send."""
    async with asyncio.timeout(CONTACT_PERSIST_TIMEOUT_SECONDS):
        if db.get_bind().dialect.name == "postgresql":
            # Milliseconds, as an integer literal: SET takes no bind parameter.
            await db.execute(text(f"SET LOCAL statement_timeout = {int(CONTACT_PERSIST_TIMEOUT_SECONDS * 1000)}"))
        recent = await db.scalar(
            select(func.count())
            .select_from(ContactMessage)
            # created_at is indexed, so this is a range scan, not a table scan.
            .where(ContactMessage.created_at >= now - CONTACT_STORE_WINDOW)
        )
        if int(recent or 0) >= CONTACT_STORE_DAILY_CAP:
            logger.warning("contact_store_capped", cap=CONTACT_STORE_DAILY_CAP)
            return None
        message_id = uuid.uuid4()
        db.add(ContactMessage(
            id=message_id, name=name, email=email, message=message, status="pending", created_at=now,
        ))
        await db.flush()
    await db.commit()
    return message_id


async def record_outcome(db: AsyncSession, message_id: uuid.UUID, *, delivered: bool, now: datetime) -> None:
    """Marks the row `sent` (with `delivered_at`) or `failed`, and commits."""
    values = {"status": "sent", "delivered_at": now} if delivered else {"status": "failed"}
    await db.execute(
        update(ContactMessage)
        .where(ContactMessage.id == message_id)
        .values(**values)
        .execution_options(synchronize_session=False)
    )
    await db.commit()


def _visible(include_archived: bool):
    return [] if include_archived else [ContactMessage.archived_at.is_(None)]


async def list_messages(
    db: AsyncSession, *, include_archived: bool, limit: int, offset: int
) -> tuple[list[ContactMessage], int]:
    """Newest first; `total` counts the same filter the page is cut from."""
    where = _visible(include_archived)
    total = await db.scalar(select(func.count()).select_from(ContactMessage).where(*where))
    rows = (await db.execute(
        select(ContactMessage)
        .where(*where)
        # id breaks ties, so offset paging never skips or repeats a row.
        .order_by(ContactMessage.created_at.desc(), ContactMessage.id.desc())
        .offset(offset)
        .limit(limit)
    )).scalars().all()
    return list(rows), int(total or 0)


async def set_archived(
    db: AsyncSession,
    message_id: uuid.UUID,
    *,
    archived: bool,
    now: datetime,
    audit: Optional[AuditEvent] = None,
) -> Optional[ContactMessage]:
    """None when no such row, and then `audit` is not written. Otherwise the
    change and `audit` commit together. Archiving an archived row keeps its
    first time."""
    row = await db.get(ContactMessage, message_id)
    if row is None:
        return None
    if not archived:
        row.archived_at = None
    elif row.archived_at is None:
        row.archived_at = now
    if audit is not None:
        db.add(audit)
    await db.commit()
    return row


async def delete_message(
    db: AsyncSession, message_id: uuid.UUID, *, audit: Optional[AuditEvent] = None
) -> bool:
    """False when no such row, and then `audit` is not written. Otherwise the
    delete and `audit` commit together."""
    row = await db.get(ContactMessage, message_id)
    if row is None:
        return False
    if audit is not None:
        db.add(audit)
    await db.delete(row)
    await db.commit()
    return True


async def purge_old_contact_messages(db: AsyncSession, now: datetime) -> int:
    """Deletes every row that arrived more than CONTACT_RETENTION_DAYS before
    `now` - passed in, so a test can freeze the clock. Returns the count."""
    result = await db.execute(
        delete(ContactMessage)
        .where(ContactMessage.created_at < now - CONTACT_RETENTION)
        .execution_options(synchronize_session=False)
    )
    await db.commit()
    deleted = result.rowcount or 0
    if deleted:
        logger.info("contact_retention_purged", deleted=deleted)
    return deleted


async def run_contact_retention(session_factory: Optional[Callable] = None) -> None:
    """Purges at start and then every CONTACT_RETENTION_INTERVAL_SECONDS.

    Started from the app's lifespan (skipped under TESTING). A failed run is
    logged and retried on the next interval rather than ending the task;
    cancellation at shutdown is re-raised, never swallowed.
    """
    from server.db.database import AsyncSessionLocal

    factory = session_factory or AsyncSessionLocal
    while True:
        try:
            async with factory() as db:
                await purge_old_contact_messages(db, datetime.now(timezone.utc))
        except asyncio.CancelledError:
            raise
        except Exception as exc:  # noqa: BLE001 - one bad run must not end the loop
            logger.error("contact_retention_failed", error=type(exc).__name__)
        await asyncio.sleep(CONTACT_RETENTION_INTERVAL_SECONDS)
