"""What is due, and queueing it. The clock is always passed in.

**The daily ingest** (PR 1): on weekdays once New York's clock passes
`QUANT_INGEST_AT`, keyed `ingest:daily:<date>`, so the partial unique index on
`jobs.dedupe_key` makes a second queued or running one a no-op. A failed ingest
is retried at most `INGEST_ATTEMPTS` times a day, no sooner than
`INGEST_RETRY_AFTER` after the last failure, so a vendor outage is not hammered
every poll. Holidays are not known here, so a holiday's ingest runs and finds
nothing new.

**Trading** (PR 4 contract Q10). Each planner queues a `trading_cycle` job,
payload `{"kind", "session_date", "dry_run": false}`, keyed
`cycle:<kind>:<date>` (Q5's cycle id with a prefix):

| Kind | Due | Attempts |
| :--- | :--- | :--- |
| `post_close` | once session D's daily snapshot has passed (D = today or the previous session) | 3, 10 min apart |
| `protective` | open + 10 min, until the close | 3, 10 min apart |
| `rebalance` | close - 15 min, until the close | 1 (C3: a failed rebalance skips the day) |
| `intraday:HHMM` | every 2 min from open + 12 min to close - 17 min, while a paper-book deployment has `stop_check = 'intraday'` | 1 (the next slot supersedes it) |

and `monitoring` (payload `{"month": "YYYY-MM"}`, keyed `monitoring:<YYYY-MM>`)
once the month's last session's `post_close` has succeeded. Nothing of the
kind is planned while no deployment is running (`shadow`, `paper`, `paused`).

Open and close come from the broker's `MarketClock` when the run loop has one
and its `next_open` / `next_close` fall on today (half-days included); a clock
read today that says the market is closed with no open left today means the
session is over (or never was), and nothing intraday is planned. Otherwise New
York 09:30 / 16:00 on `data/calendar.is_session_day`. A planner fires only
inside its window, so a worker that was down does not send a stale rebalance
after the close, and a missed intraday slot is skipped, not replayed.
"""

from __future__ import annotations

import logging
from dataclasses import dataclass
from datetime import date, datetime, time, timedelta, timezone
from typing import TYPE_CHECKING, Iterable, Optional

from sqlalchemy import and_, or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from server.models.quant import QuantDataSnapshot, QuantDeployment, QuantDeploymentRisk, QuantJob
from server.models.quant._base import ACTIVE_JOB_STATUSES
from server.quant_worker import jobs
from server.quant_worker.data import calendar

if TYPE_CHECKING:  # the broker seam is standard library only, but nothing here needs it at run time
    from server.quant_worker.broker.base import MarketClock

logger = logging.getLogger("quant_worker")

NEW_YORK = calendar.MARKET_TZ
INGEST_ATTEMPTS = 3
INGEST_RETRY_AFTER = timedelta(minutes=30)

MONITORING = "monitoring"
# A deployment is running in any of these (Q10: nothing trading-related is planned otherwise).
RUNNING_STATUSES = ("shadow", "paper", "paused")
REGULAR_OPEN = time(9, 30)
REGULAR_CLOSE = time(16, 0)
PROTECTIVE_AFTER_OPEN = timedelta(minutes=10)
REBALANCE_BEFORE_CLOSE = timedelta(minutes=15)
INTRADAY_AFTER_OPEN = timedelta(minutes=12)
INTRADAY_BEFORE_CLOSE = timedelta(minutes=17)
INTRADAY_EVERY = timedelta(minutes=2)
POST_CLOSE_ATTEMPTS = 3
POST_CLOSE_RETRY_AFTER = timedelta(minutes=10)
PROTECTIVE_ATTEMPTS = 3
PROTECTIVE_RETRY_AFTER = timedelta(minutes=10)
# Never retried: C3 skips the day's rebalance on a failure; a missed intraday slot is superseded.
SINGLE_ATTEMPT = 1
MONITORING_ATTEMPTS = 3
MONITORING_RETRY_AFTER = timedelta(minutes=30)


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


# --- trading (Q10) ------------------------------------------------------------------------------------------------


@dataclass(frozen=True)
class SessionHours:
    """Today's regular session in New York time."""

    day: date
    open: datetime
    close: datetime


def _new_york(moment: datetime) -> datetime:
    return _aware(moment).astimezone(NEW_YORK)


def session_hours(now: datetime, market: Optional["MarketClock"] = None) -> Optional[SessionHours]:
    """Today's (New York) regular hours, or None when there is no session left today.

    The broker's clock wins when it speaks about today: its `next_close` on today gives the
    close (a half-day's 13:00 included) and its `next_open` on today the open; while the market
    is open `next_open` is the next session's, so the open falls back to 09:30. A clock read
    today that is closed with no open or close left today means the day is over (a holiday, or
    after the close). A clock from another day, or none, falls back to the NYSE calendar."""
    today = _new_york(now).date()
    if market is not None:
        next_open, next_close = _new_york(market.next_open), _new_york(market.next_close)
        if next_close.date() == today:
            opens = next_open if next_open.date() == today else datetime.combine(today, REGULAR_OPEN, NEW_YORK)
            return SessionHours(today, opens, next_close)
        if _new_york(market.timestamp).date() == today and not market.is_open:
            return None
    if not calendar.is_session_day(today):
        return None
    return SessionHours(
        today, datetime.combine(today, REGULAR_OPEN, NEW_YORK), datetime.combine(today, REGULAR_CLOSE, NEW_YORK),
    )


def cycle_key(kind: str, session_date: date) -> str:
    return f"cycle:{kind}:{session_date.isoformat()}"


def monitoring_key(month: str) -> str:
    return f"{MONITORING}:{month}"


def _cycle(kind: str, session_date: date) -> DueJob:
    payload = {"kind": kind, "session_date": session_date.isoformat(), "dry_run": False}
    return DueJob(jobs.TRADING_CYCLE, payload, cycle_key(kind, session_date))


def intraday_slot(now: datetime, hours: SessionHours) -> Optional[datetime]:
    """The 2-minute intraday slot `now` falls in, between open + 12 min and close - 17 min."""
    first, last = hours.open + INTRADAY_AFTER_OPEN, hours.close - INTRADAY_BEFORE_CLOSE
    local = _new_york(now)
    if local < first:
        return None
    slot = first + ((local - first) // INTRADAY_EVERY) * INTRADAY_EVERY
    return slot if slot <= last else None


def last_session_of_month(year: int, month: int) -> date:
    day = date(year + month // 12, month % 12 + 1, 1) - timedelta(days=1)
    while not calendar.is_session_day(day):
        day -= timedelta(days=1)
    return day


def _month(day: date) -> str:
    return f"{day.year:04d}-{day.month:02d}"


@dataclass(frozen=True)
class RunningBook:
    """What the trading planners need to know about the running deployments."""

    running: bool
    intraday_stops: bool


async def running_book(session: AsyncSession) -> RunningBook:
    running = await session.scalar(
        select(QuantDeployment.id).where(QuantDeployment.status.in_(RUNNING_STATUSES)).limit(1)
    )
    if running is None:
        return RunningBook(False, False)
    # Q4's paper book: `paper`, or `paused` with `mode = 'paper'`.
    intraday = await session.scalar(
        select(QuantDeployment.id)
        .join(QuantDeploymentRisk, QuantDeploymentRisk.deployment_id == QuantDeployment.id)
        .where(
            or_(QuantDeployment.status == "paper",
                and_(QuantDeployment.status == "paused", QuantDeployment.mode == "paper")),
            QuantDeploymentRisk.stop_check == "intraday",
        )
        .limit(1)
    )
    return RunningBook(True, intraday is not None)


async def paper_book_running(session: AsyncSession) -> bool:
    """Whether any deployment is in the paper book - the only reason to build a broker (R56)."""
    found = await session.scalar(
        select(QuantDeployment.id)
        .where(or_(QuantDeployment.status == "paper",
                   and_(QuantDeployment.status == "paused", QuantDeployment.mode == "paper")))
        .limit(1)
    )
    return found is not None


async def _passed_daily_snapshot(session: AsyncSession, session_date: date) -> bool:
    found = await session.scalar(
        select(QuantDataSnapshot.id)
        .where(QuantDataSnapshot.kind == "daily", QuantDataSnapshot.status == "passed",
               QuantDataSnapshot.session_date == session_date)
        .limit(1)
    )
    return found is not None


async def _if_allowed(session: AsyncSession, item: DueJob, now: datetime, *, attempts: int,
                      retry_after: timedelta) -> list[DueJob]:
    prior = await _prior(session, item.dedupe_key)
    return [item] if may_queue(prior, now, attempts=attempts, retry_after=retry_after) else []


async def _plan_post_close(session: AsyncSession, now: datetime) -> list[DueJob]:
    today = _new_york(now).date()
    candidates = [calendar.previous_session_day(today)]
    if calendar.is_session_day(today):
        candidates.append(today)
    due: list[DueJob] = []
    for session_date in candidates:
        if await _passed_daily_snapshot(session, session_date):
            due += await _if_allowed(session, _cycle("post_close", session_date), now,
                                     attempts=POST_CLOSE_ATTEMPTS, retry_after=POST_CLOSE_RETRY_AFTER)
    return due


async def _plan_intraday_session(session: AsyncSession, now: datetime, hours: Optional[SessionHours],
                                 book: RunningBook) -> list[DueJob]:
    if hours is None:
        return []
    local = _new_york(now)
    due: list[DueJob] = []
    if hours.open + PROTECTIVE_AFTER_OPEN <= local < hours.close:
        due += await _if_allowed(session, _cycle("protective", hours.day), now,
                                 attempts=PROTECTIVE_ATTEMPTS, retry_after=PROTECTIVE_RETRY_AFTER)
    if book.intraday_stops:
        slot = intraday_slot(now, hours)
        if slot is not None:
            due += await _if_allowed(session, _cycle(f"intraday:{slot:%H%M}", hours.day), now,
                                     attempts=SINGLE_ATTEMPT, retry_after=timedelta(0))
    if hours.close - REBALANCE_BEFORE_CLOSE <= local < hours.close:
        due += await _if_allowed(session, _cycle("rebalance", hours.day), now,
                                 attempts=SINGLE_ATTEMPT, retry_after=timedelta(0))
    return due


async def _plan_monitoring(session: AsyncSession, now: datetime) -> list[DueJob]:
    """The month whose last session's `post_close` succeeded: this month's or the last one's."""
    today = _new_york(now).date()
    first = today.replace(day=1)
    previous = first - timedelta(days=1)
    due: list[DueJob] = []
    for year, month in ((previous.year, previous.month), (today.year, today.month)):
        last = last_session_of_month(year, month)
        if last > today:
            continue
        prior = await _prior(session, cycle_key("post_close", last))
        if not any(run.status == "succeeded" for run in prior):
            continue
        label = _month(last)
        due += await _if_allowed(session, DueJob(MONITORING, {"month": label}, monitoring_key(label)), now,
                                 attempts=MONITORING_ATTEMPTS, retry_after=MONITORING_RETRY_AFTER)
    return due


async def _plan_trading(session: AsyncSession, now: datetime, market: Optional["MarketClock"]) -> list[DueJob]:
    book = await running_book(session)
    if not book.running:
        return []
    due = await _plan_post_close(session, now)
    due += await _plan_intraday_session(session, now, session_hours(now, market), book)
    due += await _plan_monitoring(session, now)
    return due


async def tick(
    session: AsyncSession, *, now: datetime, ingest_at: time, market: Optional["MarketClock"] = None,
) -> list[QuantJob]:
    """Queue whatever is due at `now`; return the jobs queued. Each is committed on its own,
    and a duplicate (another queued or running job under its key) is rolled back and skipped.
    `market` is the broker's clock when the run loop has one (`session_hours`)."""
    due = await _plan_daily_ingest(session, now, ingest_at)
    due += await _plan_trading(session, now, market)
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
