"""The job queue and the heartbeat (R6, R7, and R15's signal gate).

One queue, `quant.jobs`, fed by the scheduler (`scheduler.py`) and - from PR 3 -
the API, drained one job at a time. The next job is the queued one with the
highest `priority` (`JOB_PRIORITIES`: trading cycle 100 > ingest 80 >
monitoring 60 > backtest 40 > sensitivity grid 20), oldest first, claimed
`FOR UPDATE SKIP LOCKED`. Pre-emption is between jobs: the worker never runs
two at once, and a long job polls `preempt_requested` to yield (PR 2).

Every write fits the `quant_worker` grants: `JOB_UPDATE_COLUMNS` on `jobs`,
`HEARTBEAT_UPDATE_COLUMNS` on `worker_heartbeats` (plus INSERT).
"""

import asyncio
import logging
import os
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Callable, Iterable, Optional

from sqlalchemy import Select, insert, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from server.models.quant import QuantDataSnapshot, QuantJob, QuantWorkerHeartbeat
from server.models.quant._base import JOB_KINDS, JOB_PRIORITIES
from server.quant_worker import VERSION
from server.quant_worker.db import dialect_insert

logger = logging.getLogger("quant_worker")

TRADING_CYCLE = "trading_cycle"
# `jobs.error` is Text; a traceback-sized message is cut to this.
ERROR_MAX_CHARS = 2000
ORPHAN_ERROR = "abandoned: the worker stopped while this job was running"


class JobRejected(ValueError):
    """A job refused for its payload. Its message is a fixed sentence written
    here, never data, so it is stored in `jobs.error` as is; any other
    exception but a `JobFailed` is stored as its type alone (`__main__`)."""


class JobFailed(RuntimeError):
    """A job that ran and failed with an outcome already recorded elsewhere
    (an ingest's `failed` snapshot row). Like a `JobRejected`, its message is
    built here from ids, dates and fixed codes, never from exception text or
    vendor data, so it is stored in `jobs.error` as is. The job is `failed`,
    so the scheduler's retry policy applies to it."""


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


async def enqueue(
    session: AsyncSession,
    kind: str,
    payload: Optional[dict] = None,
    *,
    dedupe_key: Optional[str] = None,
    deployment_id=None,
    requested_by=None,
) -> QuantJob:
    """Add a queued job, priority stamped from `JOB_PRIORITIES`, and flush (not commit).

    A Core INSERT naming only the columns given, not `session.add`: the ORM
    names every nullable column without a default, `requested_by` included,
    and the worker's column-limited INSERT grant leaves `requested_by` out (it
    is the owner's, `JOB_INSERT_COLUMNS`). So it is sent only when set - by the
    API, from PR 3.

    With a `dedupe_key`, a second queued or running job with the same key fails
    with IntegrityError (`uq_quant_jobs_dedupe_active`); the caller rolls back.
    The caller commits."""
    if kind not in JOB_KINDS:
        raise ValueError(f"unknown job kind {kind!r}")
    values = {
        "kind": kind, "priority": JOB_PRIORITIES[kind], "status": "queued", "payload": payload,
        "dedupe_key": dedupe_key, "deployment_id": deployment_id, "attempts": 0,
    }
    if requested_by is not None:
        values["requested_by"] = requested_by
    statement = insert(QuantJob).values(**values).returning(QuantJob)
    return (await session.execute(statement)).scalar_one()


async def signals_blocked(session: AsyncSession) -> Optional[str]:
    """Why signals (and so trading cycles) are blocked, or None (R15).

    The newest data snapshot - by session, then by write time - must exist and
    have passed validation."""
    row = (await session.execute(
        select(QuantDataSnapshot.status, QuantDataSnapshot.session_date)
        .order_by(QuantDataSnapshot.session_date.desc(), QuantDataSnapshot.created_at.desc())
        .limit(1)
    )).first()
    if row is None:
        return "no data snapshot yet"
    if row.status != "passed":
        return f"the latest data snapshot ({row.session_date.isoformat()}) is {row.status}"
    return None


async def _claimable(session: AsyncSession, kinds: Optional[Iterable[str]]) -> tuple[str, ...]:
    chosen = tuple(JOB_KINDS if kinds is None else kinds)
    if TRADING_CYCLE in chosen:
        reason = await signals_blocked(session)
        if reason is not None:
            logger.info("quant_worker_trading_cycle_held reason=%s", reason)
            chosen = tuple(kind for kind in chosen if kind != TRADING_CYCLE)
    return chosen


def claim_statement(kinds: Iterable[str]) -> Select:
    """The next queued job among `kinds`: priority first, then oldest, skipping rows
    another transaction has locked. `FOR UPDATE` renders nothing on SQLite."""
    return (
        select(QuantJob)
        .where(QuantJob.status == "queued", QuantJob.kind.in_(tuple(kinds)))
        .order_by(QuantJob.priority.desc(), QuantJob.created_at.asc())
        .limit(1)
        .with_for_update(skip_locked=True)
    )


async def claim_next(
    session: AsyncSession, worker_id: str, *, kinds: Optional[Iterable[str]] = None, now: Optional[datetime] = None,
) -> Optional[QuantJob]:
    """Claim the next job among `kinds` (default: every kind), mark it running and commit.

    Never a trading cycle while `signals_blocked` gives a reason; other kinds
    stay claimable. Returns None, with the transaction ended, when nothing is due."""
    now = now or utcnow()
    chosen = await _claimable(session, kinds)
    job = None
    if chosen:
        job = (await session.execute(claim_statement(chosen))).scalar_one_or_none()
    if job is None:
        await session.rollback()
        return None
    job.status = "running"
    job.claimed_by = worker_id
    job.claimed_at = now
    job.started_at = now
    # The row is locked FOR UPDATE, so read-modify-write is safe here.
    job.attempts = (job.attempts or 0) + 1
    await session.commit()
    return job


async def finish(
    session: AsyncSession, job: QuantJob, *, result: Optional[dict] = None, error: Optional[str] = None,
    now: Optional[datetime] = None,
) -> QuantJob:
    """`succeeded` with its result, or `failed` with its error, and commit.

    An UPDATE by id rather than through the ORM identity, so `job` may come from
    the session that claimed it. Only a running job is finished."""
    now = now or utcnow()
    status = "failed" if error is not None else "succeeded"
    error = None if error is None else error[:ERROR_MAX_CHARS]
    await session.execute(
        update(QuantJob)
        .where(QuantJob.id == job.id, QuantJob.status == "running")
        .values(status=status, result=result, error=error, finished_at=now)
        .execution_options(synchronize_session=False)
    )
    await session.commit()
    job.status, job.result, job.error, job.finished_at = status, result, error, now
    return job


async def preempt_requested(
    session: AsyncSession, current_priority: int, *, kinds: Optional[Iterable[str]] = None,
) -> bool:
    """Whether a queued job outranks the one in flight - one this worker could claim
    (a held trading cycle does not count). For PR 2's long jobs to poll."""
    chosen = await _claimable(session, kinds)
    if not chosen:
        return False
    found = await session.scalar(
        select(QuantJob.id)
        .where(QuantJob.status == "queued", QuantJob.kind.in_(chosen), QuantJob.priority > current_priority)
        .limit(1)
    )
    return found is not None


async def fail_orphans(session: AsyncSession, *, now: Optional[datetime] = None) -> int:
    """Fail every job left `running` by a worker that stopped mid-job, and commit.

    Called only while holding the advisory lock: no other worker can be running
    one. Failing (not requeueing) frees its `dedupe_key`, so the scheduler may
    queue it again under its own retry rules; a trading cycle resumes from its
    journal by cycle id (PR 4)."""
    now = now or utcnow()
    outcome = await session.execute(
        update(QuantJob)
        .where(QuantJob.status == "running")
        .values(status="failed", error=ORPHAN_ERROR, finished_at=now)
        .execution_options(synchronize_session=False)
    )
    await session.commit()
    return outcome.rowcount or 0


@dataclass
class WorkerStatus:
    """What the heartbeat reports about the job in flight."""

    job_id: Optional[object] = None
    job_kind: Optional[str] = None

    def start(self, job: QuantJob) -> None:
        self.job_id, self.job_kind = job.id, job.kind

    def clear(self) -> None:
        self.job_id, self.job_kind = None, None

    def state(self) -> dict:
        return {"phase": "running" if self.job_id else "idle", "job_kind": self.job_kind}


async def write_heartbeat(
    session: AsyncSession, *, worker_id: str, beat_at: datetime, started_at: datetime, pid: int,
    code_version: str, current_job_id=None, state: Optional[dict] = None,
) -> None:
    """Upsert this worker's one row (R7) and commit: INSERT the first time, UPDATE of
    `HEARTBEAT_UPDATE_COLUMNS` after. `started_at` is the process's start, so it
    holds still across beats and moves on a restart."""
    table = QuantWorkerHeartbeat.__table__
    values = {
        "beat_at": beat_at, "started_at": started_at, "pid": pid, "code_version": code_version,
        "current_job_id": current_job_id, "state": state,
    }
    insert = dialect_insert(session)(table).values(worker_id=worker_id, **values)
    await session.execute(
        insert.on_conflict_do_update(
            index_elements=[table.c.worker_id], set_={name: insert.excluded[name] for name in values},
        )
    )
    await session.commit()


class Heartbeat:
    """The heartbeat task: its own session per beat, independent of the job in flight."""

    def __init__(
        self, factory, worker_id: str, *, started_at: datetime, status: WorkerStatus,
        clock: Callable[[], datetime] = utcnow, interval: float = 60, pid: Optional[int] = None,
        code_version: str = VERSION,
    ):
        self._factory = factory
        self.worker_id = worker_id
        self.started_at = started_at
        self.status = status
        self._clock = clock
        self.interval = interval
        self.pid = os.getpid() if pid is None else pid
        self.code_version = code_version

    async def beat(self) -> None:
        async with self._factory() as session:
            await write_heartbeat(
                session, worker_id=self.worker_id, beat_at=self._clock(), started_at=self.started_at,
                pid=self.pid, code_version=self.code_version, current_job_id=self.status.job_id,
                state=self.status.state(),
            )

    async def run(self, stop: asyncio.Event) -> None:
        """Beat every `interval` seconds until `stop` is set. A failed beat is logged and
        retried on the next one; cancellation is re-raised."""
        while not stop.is_set():
            try:
                await asyncio.wait_for(stop.wait(), self.interval)
                return
            except TimeoutError:
                pass
            try:
                await self.beat()
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                logger.error("quant_worker_heartbeat_failed error=%s", type(exc).__name__)
