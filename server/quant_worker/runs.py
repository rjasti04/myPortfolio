"""Backtest runs whose job ended without closing them (spec R121, R123).

A backtest job writes its runs as `running` and closes them itself, `succeeded` or `failed`.
A job that never gets that far - its process killed past its memory cap or by the kernel, or
the worker stopped under it (`jobs.fail_orphans`) - leaves them `running` for ever, and the
console shows "still running" for a run nothing is computing. Likewise a single run's
`sensitivity_grid` job that fails leaves the run without a verdict and with no word why.

`close_orphaned_runs` closes both, from the job's own record:

- a `running` run whose job is not `queued` or `running` becomes `failed`, its `error` the
  job's (already a fixed, redacted sentence: R61, `child.py`), or a fixed sentence when the job
  is gone or ended without closing it, and its `finished_at` the job's;
- a `succeeded` run with no verdict whose newest grid job failed or was cancelled gets
  `sensitivity = {"status": "failed", "job_id", "error"}`; its verdict stays NULL.

The worker runs it at start (after `jobs.fail_orphans`), after every job and every
`SWEEP_SECONDS`; `python -m server.quant_worker repair-runs` lists the same rows and, with
`--apply`, closes them. Running it twice changes nothing the second time. Database only: the
worker loop imports this without the numerics stack.
"""

from __future__ import annotations

import uuid
from dataclasses import dataclass
from datetime import datetime
from typing import Optional

from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from server.models.quant import QuantBacktestRun, QuantJob
from server.models.quant._base import ACTIVE_JOB_STATUSES
from server.quant_worker.jobs import ERROR_MAX_CHARS, utcnow

GRID_KIND = "sensitivity_grid"  # research.SENSITIVITY_KIND (asserted in the tests)
GRID_KEY_PREFIX = f"{GRID_KIND}:"  # the grid job's dedupe key: "sensitivity_grid:<run id>"
SWEEP_SECONDS = 600
# Fixed sentences for the cases where the job left no error of its own.
JOB_GONE = "abandoned: the run's job no longer exists"
JOB_ENDED = "abandoned: the run's job ended without finishing the run"
CLOSED_STATUSES = ("failed", "cancelled")


@dataclass(frozen=True)
class OrphanedRun:
    """One row `close_orphaned_runs` closes: the run itself (`what="run"`) or its grid (`"grid"`)."""

    run_id: uuid.UUID
    what: str
    job_id: Optional[uuid.UUID]
    job_status: Optional[str]
    error: str
    finished_at: Optional[datetime]

    def as_dict(self) -> dict:
        return {"run_id": str(self.run_id), "closes": self.what, "job_id": None if self.job_id is None else str(self.job_id),
                "job_status": self.job_status, "error": self.error}


def run_error(job_status: Optional[str], job_error: Optional[str]) -> str:
    """The error a run closed for its job's sake carries (module docstring)."""
    if job_status is None:
        return JOB_GONE
    if job_status in CLOSED_STATUSES and job_error:
        return job_error[:ERROR_MAX_CHARS]
    return JOB_ENDED


async def find_orphaned_runs(session: AsyncSession) -> list[OrphanedRun]:
    """What `close_orphaned_runs` would close, changing nothing."""
    found: list[OrphanedRun] = []
    rows = (await session.execute(
        select(QuantBacktestRun.id, QuantBacktestRun.job_id, QuantJob.status, QuantJob.error, QuantJob.finished_at)
        .outerjoin(QuantJob, QuantJob.id == QuantBacktestRun.job_id)
        .where(QuantBacktestRun.status == "running")
        .order_by(QuantBacktestRun.created_at)
    )).all()
    for run_id, job_id, job_status, job_error, finished_at in rows:
        if job_status in ACTIVE_JOB_STATUSES:
            continue
        found.append(OrphanedRun(run_id, "run", job_id, job_status, run_error(job_status, job_error), finished_at))

    # Grids: only a run still waiting for its verdict can have one to close, and the newest grid
    # job keyed to it speaks for it - the API's reading (`services/quant/research.job_facts`), and
    # a scan that grows with the runs not yet judged, not with every grid job ever queued.
    waiting = (await session.execute(
        select(QuantBacktestRun.id, QuantBacktestRun.sensitivity)
        .where(QuantBacktestRun.status == "succeeded", QuantBacktestRun.verdict.is_(None))
        .order_by(QuantBacktestRun.created_at)
    )).all()
    keys = {f"{GRID_KEY_PREFIX}{run_id}": run_id for run_id, _ in waiting}
    newest: dict[uuid.UUID, tuple] = {}
    if keys:
        for job_id, key, job_status, job_error, finished_at in (await session.execute(
            select(QuantJob.id, QuantJob.dedupe_key, QuantJob.status, QuantJob.error, QuantJob.finished_at)
            .where(QuantJob.kind == GRID_KIND, QuantJob.dedupe_key.in_(list(keys)))
            .order_by(QuantJob.created_at.desc())
        )).all():
            newest.setdefault(keys[key], (job_id, job_status, job_error, finished_at))
    for run_id, sensitivity in waiting:
        job = newest.get(run_id)
        if job is None or job[1] not in CLOSED_STATUSES:
            continue
        job_id, job_status, job_error, finished_at = job
        if isinstance(sensitivity, dict) and sensitivity.get("status") == "failed" \
                and sensitivity.get("job_id") == str(job_id):
            continue  # already recorded
        found.append(OrphanedRun(run_id, "grid", job_id, job_status, run_error(job_status, job_error), finished_at))
    return found


async def close_orphaned_runs(session: AsyncSession, *, now: Optional[datetime] = None) -> list[OrphanedRun]:
    """Close what `find_orphaned_runs` finds, in one transaction, and commit (module docstring).
    Each UPDATE re-checks the state it was found in, so a run its job closed meanwhile is left
    alone."""
    now = now or utcnow()
    found = await find_orphaned_runs(session)
    for row in found:
        if row.what == "run":
            await session.execute(
                update(QuantBacktestRun)
                .where(QuantBacktestRun.id == row.run_id, QuantBacktestRun.status == "running")
                .values(status="failed", error=row.error, finished_at=row.finished_at or now)
                .execution_options(synchronize_session=False)
            )
        else:
            await session.execute(
                update(QuantBacktestRun)
                .where(QuantBacktestRun.id == row.run_id, QuantBacktestRun.status == "succeeded",
                       QuantBacktestRun.verdict.is_(None))
                .values(sensitivity={"status": "failed", "job_id": str(row.job_id), "error": row.error})
                .execution_options(synchronize_session=False)
            )
    await session.commit()
    return found
