"""What is due, and queueing it. The clock is always passed in.

PR 1 schedules one thing: the daily ingest, on weekdays once New York's clock
passes `QUANT_INGEST_AT`. It is keyed `ingest:daily:<date>`, so the partial
unique index on `jobs.dedupe_key` makes a second queued or running one a no-op.
A failed ingest is retried at most `INGEST_ATTEMPTS` times a day, no sooner
than `INGEST_RETRY_AFTER` after the last failure, so a vendor outage is not
hammered every poll.

Seam for PR 4: trading cycles and monitoring are scheduled from the broker's
market calendar (half-days, holidays) and the 15:30-16:15 ET deploy freeze. Each
becomes another planner in `tick`, returning its own due jobs; none exists yet.
Holidays are not known here, so a holiday's ingest runs and finds nothing new.
"""

import logging
from dataclasses import dataclass
from datetime import date, datetime, time, timedelta, timezone
from typing import Iterable, Optional
from zoneinfo import ZoneInfo

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from server.models.quant import QuantJob
from server.models.quant._base import ACTIVE_JOB_STATUSES
from server.quant_worker import jobs

logger = logging.getLogger("quant_worker")

NEW_YORK = ZoneInfo("America/New_York")
INGEST_ATTEMPTS = 3
INGEST_RETRY_AFTER = timedelta(minutes=30)


@dataclass(frozen=True)
class DueJob:
    kind: str
    payload: dict
    dedupe_key: str


@dataclass(frozen=True)
class PriorRun:
    status: str
    finished_at: Optional[datetime]


def _aware(moment: datetime) -> datetime:
    # SQLite hands timestamps back naive; they were written in UTC.
    return moment if moment.tzinfo is not None else moment.replace(tzinfo=timezone.utc)


def daily_ingest_date(now: datetime, ingest_at: time) -> Optional[date]:
    """The New York date whose daily ingest is due at `now`, or None (a weekend, or too early)."""
    local = _aware(now).astimezone(NEW_YORK)
    if local.weekday() >= 5 or local.time() < ingest_at:
        return None
    return local.date()


def daily_ingest_key(session_date: date) -> str:
    return f"ingest:daily:{session_date.isoformat()}"


def may_queue(prior: Iterable[PriorRun], now: datetime, *, attempts: int, retry_after: timedelta) -> bool:
    """Whether a job may be queued again under a key whose earlier runs are `prior`."""
    prior = list(prior)
    if any(run.status in ACTIVE_JOB_STATUSES or run.status == "succeeded" for run in prior):
        return False
    failed = [run for run in prior if run.status == "failed"]
    if len(failed) >= attempts:
        return False
    finished = [_aware(run.finished_at) for run in failed if run.finished_at is not None]
    return not finished or _aware(now) - max(finished) >= retry_after


async def _prior(session: AsyncSession, dedupe_key: str) -> list[PriorRun]:
    rows = await session.execute(
        select(QuantJob.status, QuantJob.finished_at).where(QuantJob.dedupe_key == dedupe_key)
    )
    return [PriorRun(status, finished_at) for status, finished_at in rows]


async def _plan_daily_ingest(session: AsyncSession, now: datetime, ingest_at: time) -> list[DueJob]:
    session_date = daily_ingest_date(now, ingest_at)
    if session_date is None:
        return []
    key = daily_ingest_key(session_date)
    if not may_queue(await _prior(session, key), now, attempts=INGEST_ATTEMPTS, retry_after=INGEST_RETRY_AFTER):
        return []
    return [DueJob("ingest", {"mode": "daily"}, key)]


async def tick(session: AsyncSession, *, now: datetime, ingest_at: time) -> list[QuantJob]:
    """Queue whatever is due at `now`; return the jobs queued. Each is committed on its own,
    and a duplicate (another queued or running job under its key) is rolled back and skipped."""
    due = await _plan_daily_ingest(session, now, ingest_at)
    # The read above opened a transaction; end it before the writes.
    await session.rollback()
    queued = []
    for item in due:
        try:
            job = await jobs.enqueue(session, item.kind, item.payload, dedupe_key=item.dedupe_key)
            await session.commit()
        except IntegrityError:
            await session.rollback()
            logger.info("quant_worker_job_already_queued key=%s", item.dedupe_key)
            continue
        logger.info("quant_worker_job_queued kind=%s key=%s", item.kind, item.dedupe_key)
        queued.append(job)
    return queued
