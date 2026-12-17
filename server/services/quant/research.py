"""Research jobs and their results: backtests, the one-time holdout, job status
(intent §7-§8; spec "PR 3 contract": `POST /backtests`, holdout, Backtest JSON).

The API never runs a backtest: it queues a `backtest` job the worker drains
(R6), with exactly the payload `server/quant_worker/engine/research.py::
parse_backtest` accepts - `{"deployment_version_id", "mode"}`, plus
`"deployment_version_ids"` for a combined run and the run's `"snapshot_id"`
for the holdout - and `requested_by` set to the admin. One active job per
dedupe key: `backtest:<mode>:<version id>`, `backtest:combined:<first 32 hex of
the sha256 of the sorted version ids>`, `holdout:<version id>`. Asking again
while one is queued or running returns that job (a holdout answers 409
`holdout_queued`). Every run targets the deployment's current version (A8).

Run results are passed through as the worker stored them; a job's error is the
worker's fixed sentence, truncated to 500 characters. One thing is derived (R122):
a run still stored `running` whose job is no longer queued or running reads
`failed`, with the job's error, and a single run whose newest grid job failed reads
`sensitivity_status: "failed"` - the rule the worker applies to the rows
themselves (`server/quant_worker/runs.py`, R121), so the console does not wait for
its next sweep.
"""

import hashlib
from dataclasses import dataclass, field
from datetime import timedelta
from typing import Any, Optional, Sequence

from fastapi import Request
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from server.models.quant import (
    QuantBacktestRun,
    QuantDataSnapshot,
    QuantDeployment,
    QuantDeploymentVersion,
    QuantHoldoutRun,
    QuantInstrument,
    QuantJob,
)
from server.models.quant._base import ACTIVE_JOB_STATUSES, JOB_PRIORITIES
from server.schemas.quant import (
    BacktestOut,
    BacktestRequest,
    BacktestsOut,
    BacktestSummary,
    DataQualityOut,
    DataQualityReason,
    FamilyHoldoutOut,
    HoldoutOut,
    JobOut,
    JobsOut,
    RunSnapshotOut,
    SnapshotWarning,
    SourceHoldoutOut,
)
from server.quant_worker.catalog import registry
from server.quant_worker.catalog.family import family_key
from server.services.quant import common
from server.services.quant import tickers as tickers_service
from server.services.quant.common import conflict, current_version, not_found, truncate, unprocessable, utcnow

BACKTEST_KIND = "backtest"
GRID_KIND = "sensitivity_grid"
# R138: one broker check at a time, whoever asks (the worker paces its requests).
BROKER_CHECK_KIND = "broker_check"
BROKER_CHECK_KEY = "broker_check"
# server/quant_worker/runs.py's sentences for a job that left no error of its own (a test asserts
# they match; the API does not import the worker).
JOB_GONE = "abandoned: the run's job no longer exists"
JOB_ENDED = "abandoned: the run's job ended without finishing the run"
CLOSED_JOB_STATUSES = ("failed", "cancelled")
LIST_LIMIT_DEFAULT = 50
LIST_LIMIT_MAX = 200


# --- reads --------------------------------------------------------------------------------------


def run_mode(run: QuantBacktestRun) -> Optional[str]:
    """`single`, `walk_forward` or `combined`, read off what the worker stored, since the table
    keeps no mode column (`server/quant_worker/engine/research.py::compute_backtest`): a
    combined run's diagnostics carry `combined`, a single run's the full protocol's
    `robustness`, a walk-forward run's neither. None until the run has succeeded."""
    diagnostics = run.diagnostics
    if run.status != "succeeded" or not isinstance(diagnostics, dict):
        return None
    if "combined" in diagnostics:
        return "combined"
    return "single" if "robustness" in diagnostics else "walk_forward"


@dataclass
class JobFacts:
    """The jobs behind a page of runs (R122): each running run's own job, (status, error), and
    each unjudged succeeded run's newest grid job, (id, status, error)."""

    run_jobs: dict = field(default_factory=dict)
    grid_jobs: dict = field(default_factory=dict)
    # The runs whose grid jobs were looked up: only these can be known to have none (R139).
    grid_checked: set = field(default_factory=set)

    def status(self, run: QuantBacktestRun) -> tuple[str, Optional[str]]:
        """The run's status and error as the console shows them."""
        if run.status != "running":
            return run.status, run.error
        job = self.run_jobs.get(run.job_id) if run.job_id is not None else None
        if job is not None and job[0] in ACTIVE_JOB_STATUSES:
            return "running", None
        if job is None:
            return "failed", JOB_GONE
        return "failed", job[1] if job[0] in CLOSED_JOB_STATUSES and job[1] else JOB_ENDED

    def failed_grid(self, run: QuantBacktestRun) -> Optional[dict]:
        """`{"status": "failed", "job_id", "error"}` when the run's grid failed, else None."""
        value = run.sensitivity
        if isinstance(value, dict) and value.get("status") == "failed":
            return {**value, "error": truncate(value.get("error"))}
        job = self.grid_jobs.get(run.id)
        if run.status == "succeeded" and run.verdict is None and job is not None and job[1] in CLOSED_JOB_STATUSES:
            return {"status": "failed", "job_id": str(job[0]), "error": truncate(job[2] or JOB_ENDED)}
        return None

    def no_grid(self, run: QuantBacktestRun) -> bool:
        """An unjudged single run with no grid job at all (R139). The worker enqueues the grid in
        the transaction that marks the run succeeded, so a run without one never gets a verdict."""
        return run.id in self.grid_checked and run.id not in self.grid_jobs and run.sensitivity is None


async def job_facts(db: AsyncSession, runs: Sequence[QuantBacktestRun]) -> JobFacts:
    """Two queries at most, whatever the page's size."""
    facts = JobFacts()
    job_ids = [run.job_id for run in runs if run.status == "running" and run.job_id is not None]
    if job_ids:
        for job_id, status, error in (await db.execute(
            select(QuantJob.id, QuantJob.status, QuantJob.error).where(QuantJob.id.in_(job_ids))
            .execution_options(populate_existing=True)
        )).all():
            facts.run_jobs[job_id] = (status, error)
    keys = {f"{GRID_KIND}:{run.id}": run.id for run in runs if run.status == "succeeded" and run.verdict is None}
    facts.grid_checked = set(keys.values())
    if keys:
        for job_id, key, status, error in (await db.execute(
            select(QuantJob.id, QuantJob.dedupe_key, QuantJob.status, QuantJob.error)
            .where(QuantJob.kind == GRID_KIND, QuantJob.dedupe_key.in_(list(keys)))
            .order_by(QuantJob.created_at.desc())
        )).all():
            facts.grid_jobs.setdefault(keys[key], (job_id, status, error))
    return facts


def sensitivity_status(run: QuantBacktestRun, facts: Optional[JobFacts] = None) -> str:
    """`pending` until the grid starts, `in_progress` while it runs, then `done`; `failed` when
    its job failed (R122); `none` when no grid will follow - the run failed, only a `single`
    run enqueues one (R85), or this single run has no grid job at all (R139)."""
    facts = facts or JobFacts()
    value = run.sensitivity
    if isinstance(value, dict) and value.get("status") == "in_progress":
        return "in_progress"
    if facts.status(run)[0] == "failed":
        return "none"
    if facts.failed_grid(run) is not None:
        return "failed"
    if value is None and run.verdict is None:
        return "none" if run_mode(run) in ("walk_forward", "combined") or facts.no_grid(run) else "pending"
    return "done"


# Why a run will never get a verdict (R139), as the console prints it after "Not judged: ".
NOT_JUDGED_NOTES = {
    "failed": "the backtest failed",
    "grid_failed": "its sensitivity grid failed",
    "walk_forward": "a walk-forward run is a stability check and gets no verdict",
    "combined": "a combined run nets several versions and gets no verdict",
    "no_grid": "no sensitivity grid was queued for it",
}


def verdict_state(status: str, verdict: Optional[str], grid: str, mode: Optional[str]) -> tuple[str, Optional[str]]:
    """(`judged` | `pending` | `not_judged`, the reason when not judged) for a run (R139), from
    its derived status and `sensitivity_status`: a verdict badge says "Pending" only while one
    can still come."""
    if verdict is not None:
        return "judged", None
    if status == "failed":
        return "not_judged", NOT_JUDGED_NOTES["failed"]
    if grid == "failed":
        return "not_judged", NOT_JUDGED_NOTES["grid_failed"]
    if grid == "none":
        return "not_judged", NOT_JUDGED_NOTES.get(mode or "", NOT_JUDGED_NOTES["no_grid"])
    return "pending", None


def holdout_out(row: Optional[QuantHoldoutRun]) -> Optional[HoldoutOut]:
    if row is None:
        return None
    return HoldoutOut(
        id=row.id, deployment_version_id=row.deployment_version_id, backtest_run_id=row.backtest_run_id,
        snapshot_id=row.snapshot_id, holdout_start=row.holdout_start, holdout_end=row.holdout_end,
        metrics=row.metrics, passed=row.passed, created_at=row.created_at,
    )


async def holdout_for(db: AsyncSession, version_id) -> Optional[QuantHoldoutRun]:
    return (await db.execute(
        select(QuantHoldoutRun).where(QuantHoldoutRun.deployment_version_id == version_id)
    )).scalar_one_or_none()


def _summary_fields(run: QuantBacktestRun, version: QuantDeploymentVersion, deployment: QuantDeployment,
                    snapshot_date, facts: Optional[JobFacts] = None) -> dict[str, Any]:
    facts = facts or JobFacts()
    status, grid, mode = facts.status(run)[0], sensitivity_status(run, facts), run_mode(run)
    state, note = verdict_state(status, run.verdict, grid, mode)
    return {
        "id": run.id, "deployment_id": deployment.id, "deployment_name": deployment.name,
        "deployment_version_id": version.id, "version": version.version, "config_hash": run.config_hash,
        "matches_version": run.config_hash == version.config_hash, "status": status,
        "verdict": run.verdict, "sensitivity_status": grid, "mode": mode,
        "verdict_state": state, "verdict_note": note, "snapshot_id": run.snapshot_id,
        "snapshot_session_date": snapshot_date, "start_date": run.start_date, "end_date": run.end_date,
        "metrics": run.metrics, "hindsight_selected": bool(version.hindsight_selected),
        "created_at": run.created_at, "finished_at": run.finished_at,
    }


def _runs_statement():
    return (
        select(QuantBacktestRun, QuantDeploymentVersion, QuantDeployment, QuantDataSnapshot.session_date)
        .join(QuantDeploymentVersion, QuantDeploymentVersion.id == QuantBacktestRun.deployment_version_id)
        .join(QuantDeployment, QuantDeployment.id == QuantDeploymentVersion.deployment_id)
        .join(QuantDataSnapshot, QuantDataSnapshot.id == QuantBacktestRun.snapshot_id)
    )


async def latest_run(db: AsyncSession, version: QuantDeploymentVersion) -> Optional[BacktestSummary]:
    """The version's newest run, whatever its state."""
    row = (await db.execute(
        _runs_statement().where(QuantBacktestRun.deployment_version_id == version.id)
        .order_by(QuantBacktestRun.created_at.desc()).limit(1)
    )).first()
    return None if row is None else BacktestSummary(**_summary_fields(*row, await job_facts(db, [row[0]])))


# How many of a version's newest succeeded runs `ready_run` looks through for one that is not a
# walk-forward check. A version rarely has more than a handful.
READY_SCAN = 10


async def ready_run(db: AsyncSession, version: QuantDeploymentVersion) -> Optional[QuantBacktestRun]:
    """The newest succeeded run of the version's exact config hash on a passed snapshot
    (readiness `backtest_missing`, A6's derived `backtested`). A walk-forward run is a
    stability check that never gets a verdict, so a newer one does not displace a single run
    (R85); it counts only when the version has nothing else."""
    runs = (await db.execute(
        select(QuantBacktestRun)
        .join(QuantDataSnapshot, QuantDataSnapshot.id == QuantBacktestRun.snapshot_id)
        .where(QuantBacktestRun.deployment_version_id == version.id, QuantBacktestRun.status == "succeeded",
               QuantBacktestRun.config_hash == version.config_hash, QuantDataSnapshot.status == "passed")
        .order_by(QuantBacktestRun.created_at.desc()).limit(READY_SCAN)
    )).scalars().all()
    return next((run for run in runs if run_mode(run) != "walk_forward"), runs[0] if runs else None)


async def list_runs(db: AsyncSession, deployment_id=None, limit: int = LIST_LIMIT_DEFAULT) -> BacktestsOut:
    statement = _runs_statement()
    if deployment_id is not None:
        statement = statement.where(QuantDeployment.id == deployment_id)
    rows = (await db.execute(
        statement.order_by(QuantBacktestRun.created_at.desc()).limit(min(max(limit, 1), LIST_LIMIT_MAX))
    )).all()
    facts = await job_facts(db, [row[0] for row in rows])
    return BacktestsOut(runs=[BacktestSummary(**_summary_fields(*row, facts)) for row in rows])


async def get_run(db: AsyncSession, run_id) -> BacktestOut:
    row = (await db.execute(_runs_statement().where(QuantBacktestRun.id == run_id))).first()
    if row is None:
        raise not_found()
    run, version, deployment, _ = row
    facts = await job_facts(db, [run])
    snapshot = await db.get(QuantDataSnapshot, run.snapshot_id)
    return BacktestOut(
        **_summary_fields(*row, facts), template=deployment.template, weekly_series=run.weekly_series,
        diagnostics=run.diagnostics, sensitivity=facts.failed_grid(run) or run.sensitivity,
        gate_results=run.gate_results, error=truncate(facts.status(run)[1]), preregistration=version.preregistration,
        holdout=holdout_out(await holdout_for(db, version.id)),
        snapshot=None if snapshot is None else run_snapshot_out(snapshot),
        family_holdout=await family_holdout(db, deployment, version),
        source_holdout=await source_holdout(db, deployment, version),
        data_quality=data_quality_out(deployment.template, snapshot),
    )


# `quant_worker/data/snapshots.py::BLOCKING`, which a test asserts; that module imports Polars.
SNAPSHOT_BLOCKING = "blocking"
TEXT_MAX = 64


def run_snapshot_out(snapshot: QuantDataSnapshot) -> RunSnapshotOut:
    """R140: the snapshot a run read and its non-blocking issues, each `{code, dataset, count}`.
    Read defensively: `issues` is the worker's JSON, and an entry of the wrong shape is skipped."""
    warnings = []
    for item in snapshot.issues if isinstance(snapshot.issues, list) else []:
        if not isinstance(item, dict) or not isinstance(item.get("code"), str):
            continue
        if item.get("severity") == SNAPSHOT_BLOCKING:
            continue
        count = item.get("count")
        dataset = item.get("dataset")
        warnings.append(SnapshotWarning(
            code=item["code"][:TEXT_MAX], dataset=dataset[:TEXT_MAX] if isinstance(dataset, str) else None,
            count=count if isinstance(count, int) and not isinstance(count, bool) and count >= 0 else 1))
    return RunSnapshotOut(id=snapshot.id, kind=snapshot.kind, status=snapshot.status,
                          session_date=snapshot.session_date, warnings=warnings)


# R140 (the owner's D3): the share of a dataset's rows over which a stock verdict is flagged, by
# the worker's issue code - `data/snapshots.py::_outliers` and `data/ingest.py` write them, per
# dataset of `data/sharadar.py::DATATABLES` (a test asserts the names; those modules import
# Polars). Unexplained moves count in equity prices only; unresolved ticker rows in every
# dataset a stock template reads.
DQ_UNEXPLAINED = "unexplained_moves"
DQ_UNRESOLVED = "unresolved_ticker_rows"
DQ_STOCK_DATASETS = ("sep", "daily", "sf1", "actions")
DQ_RULES = ((DQ_UNEXPLAINED, ("sep",), 0.005), (DQ_UNRESOLVED, DQ_STOCK_DATASETS, 0.01))


def _count(value: Any) -> Optional[int]:
    return value if isinstance(value, int) and not isinstance(value, bool) and value >= 0 else None


def data_quality_out(template: str, snapshot: Optional[QuantDataSnapshot]) -> Optional[DataQualityOut]:
    """D3: flag a `factor`-family verdict whose snapshot's issue counts pass `DQ_RULES` shares of
    the dataset's rows. None for a trend template, or a snapshot without row counts. The snapshot
    records rows, not tickers, so the share is per row. Read defensively, like the warnings."""
    if snapshot is None or registry.spec(template).family != "factor":
        return None
    rows = snapshot.row_counts if isinstance(snapshot.row_counts, dict) else {}
    if not rows:
        return None
    counts: dict[tuple[str, str], int] = {}
    for item in snapshot.issues if isinstance(snapshot.issues, list) else []:
        if not isinstance(item, dict) or not isinstance(item.get("dataset"), str):
            continue
        count = _count(item.get("count"))
        if item.get("code") in (DQ_UNEXPLAINED, DQ_UNRESOLVED) and count is not None:
            key = (item["code"], item["dataset"])
            counts[key] = counts.get(key, 0) + count
    reasons = []
    for code, datasets, threshold in DQ_RULES:
        for dataset in datasets:
            total, count = _count(rows.get(dataset)), counts.get((code, dataset), 0)
            if total and count / total > threshold:
                reasons.append(DataQualityReason(code=code, dataset=dataset, count=count, rows=total,
                                                 share=count / total, threshold=threshold))
    return DataQualityOut(flagged=bool(reasons), reasons=reasons)


def _family_of(deployment: QuantDeployment, version: QuantDeploymentVersion) -> str:
    """The worker's trial family (R30), read the way `engine/research.py::_info` reads it."""
    return _family(deployment.template, deployment.universe_kind, deployment.universe_preset, version.tickers,
                   version.universe)


def _family(template: str, universe_kind: str, universe_preset: Optional[str], tickers: Any, universe: Any) -> str:
    names = [str(t) for t in tickers] if isinstance(tickers, list) else []
    return family_key(template, universe_kind, universe_preset, names, universe)


async def family_holdout(db: AsyncSession, deployment: QuantDeployment,
                         version: QuantDeploymentVersion) -> Optional[FamilyHoldoutOut]:
    """R141: the first holdout run in `version`'s trial family, or None."""
    return await _first_holdout(db, deployment.template, deployment.universe_kind, deployment.universe_preset,
                                _family_of(deployment, version), version.id)


async def source_holdout(db: AsyncSession, deployment: QuantDeployment,
                         version: QuantDeploymentVersion) -> Optional[SourceHoldoutOut]:
    """R137 (the owner's D10 b): a list derived from a preset keeps its own trial family - its own
    trials, its own holdout - and shows, for display only, the first holdout of the preset's family
    it came from. None for any other universe."""
    provenance = version.universe_provenance
    if not isinstance(provenance, dict) or provenance.get("source") != common.DERIVED_SOURCE:
        return None
    preset = provenance.get("preset")
    if not isinstance(preset, str) or not preset:
        return None
    key = family_key(deployment.template, "preset", preset, (), None)
    used = await _first_holdout(db, deployment.template, "preset", preset, key, version.id)
    return None if used is None else SourceHoldoutOut(**used.model_dump(), preset=preset)


async def _first_holdout(db: AsyncSession, template: str, universe_kind: str, universe_preset: Optional[str],
                         key: str, own_version_id) -> Optional[FamilyHoldoutOut]:
    """The first holdout run in the trial family `key`, or None. Only the template's own holdouts
    can share a family, and a preset's family only that preset's, so only those are read - the
    columns the family key and the notice need, never a holdout's metrics."""
    statement = (
        select(QuantHoldoutRun.created_at.label("used_at"), QuantDeploymentVersion.id.label("version_id"),
               QuantDeploymentVersion.version, QuantDeploymentVersion.tickers, QuantDeploymentVersion.universe,
               QuantDeployment.id.label("deployment_id"), QuantDeployment.name, QuantDeployment.universe_kind,
               QuantDeployment.universe_preset)
        .join(QuantDeploymentVersion, QuantDeploymentVersion.id == QuantHoldoutRun.deployment_version_id)
        .join(QuantDeployment, QuantDeployment.id == QuantDeploymentVersion.deployment_id)
        .where(QuantDeployment.template == template)
        .order_by(QuantHoldoutRun.created_at, QuantHoldoutRun.id)
    )
    if universe_kind == "preset" and universe_preset:
        statement = statement.where(QuantDeployment.universe_kind == "preset",
                                    QuantDeployment.universe_preset == universe_preset)
    family = [row for row in (await db.execute(statement)).all()
              if _family(template, row.universe_kind, row.universe_preset, row.tickers, row.universe) == key]
    if not family:
        return None
    first = family[0]
    return FamilyHoldoutOut(used_at=first.used_at, deployment_id=first.deployment_id, deployment_name=first.name,
                            version=first.version, count=len(family), own=first.version_id == own_version_id)


def job_out(job: QuantJob) -> JobOut:
    return JobOut(
        id=job.id, kind=job.kind, status=job.status, priority=job.priority, progress=job.progress,
        deployment_id=job.deployment_id, error=truncate(job.error),
        result=job.result if isinstance(job.result, dict) else None, created_at=job.created_at,
        started_at=job.started_at, finished_at=job.finished_at,
    )


async def get_job(db: AsyncSession, job_id) -> JobOut:
    job = (await db.execute(
        select(QuantJob).where(QuantJob.id == job_id).execution_options(populate_existing=True)
    )).scalar_one_or_none()
    if job is None:
        raise not_found()
    return job_out(job)


# --- writes -------------------------------------------------------------------------------------


def combined_key(version_ids: Sequence) -> str:
    digest = hashlib.sha256(",".join(sorted(str(v) for v in version_ids)).encode("ascii")).hexdigest()
    return f"backtest:combined:{digest[:32]}"


async def _active(db: AsyncSession, key: str) -> Optional[QuantJob]:
    return (await db.execute(
        select(QuantJob).where(QuantJob.dedupe_key == key, QuantJob.status.in_(ACTIVE_JOB_STATUSES))
        .execution_options(populate_existing=True)
    )).scalar_one_or_none()


async def _enqueue_all(db: AsyncSession, user, items: list[tuple[str, dict, Any]],
                       kind: str = BACKTEST_KIND) -> list[tuple[QuantJob, bool]]:
    """Each (dedupe key, payload, deployment id) as a queued `kind` job, or the active one under the
    key. One retry: a unique-index race with a concurrent request finds that request's job."""
    for attempt in range(2):
        out: list[tuple[QuantJob, bool]] = []
        try:
            for key, payload, deployment_id in items:
                existing = await _active(db, key)
                if existing is not None:
                    out.append((existing, False))
                    continue
                now = utcnow()
                job = QuantJob(
                    kind=kind, priority=JOB_PRIORITIES[kind], status="queued", payload=payload,
                    dedupe_key=key, deployment_id=deployment_id, requested_by=user.id, attempts=0,
                    created_at=now, updated_at=now,
                )
                db.add(job)
                await db.flush()
                out.append((job, True))
            return out
        except IntegrityError:
            await db.rollback()
            if attempt:
                raise
    raise AssertionError("unreachable")


async def enqueue_backtests(db: AsyncSession, user, data: BacktestRequest, request: Optional[Request]) -> JobsOut:
    if data.mode == "combined" and len(data.deployment_ids) < 2:
        raise unprocessable(common.COMBINED_NEEDS_TWO)
    versions: list[QuantDeploymentVersion] = []
    for deployment_id in data.deployment_ids:
        await common.get_deployment(db, deployment_id)
        version = await current_version(db, deployment_id)
        if version.preregistration is None:
            raise conflict(common.PREREGISTRATION_MISSING)
        versions.append(version)

    if data.mode == "combined":
        ids = [str(v.id) for v in versions]
        items = [(combined_key(ids), {"deployment_version_id": ids[0], "mode": "combined",
                                      "deployment_version_ids": ids}, versions[0].deployment_id)]
    else:
        items = [(f"backtest:{data.mode}:{v.id}", {"deployment_version_id": str(v.id), "mode": data.mode},
                  v.deployment_id) for v in versions]
    queued = await _enqueue_all(db, user, items)
    for job, created in queued:
        if created:
            common.audit(db, user, "backtest.requested", request, job_id=job.id, deployment_id=job.deployment_id,
                         mode=data.mode)
    await db.commit()
    return JobsOut(jobs=[job_out(job) for job, _ in queued])


async def enqueue_broker_check(db: AsyncSession, user, tickers: Sequence[str],
                               request: Optional[Request]) -> tuple[JobOut, bool]:
    """R138 (D8): queue a read-only lookup of Alpaca's flags for the given funds - those
    `instruments` lists, normalised and in order - or answer the broker check already queued or
    running (one at a time: the worker paces each request, and the trading cycle shares the keys).
    A new check past `BROKER_CHECK_PER_HOUR` in the last hour is 429. (The job, whether this call
    queued it.)"""
    wanted = list(dict.fromkeys(tickers_service.normalise(t) for t in tickers))
    known = set((await db.execute(
        select(QuantInstrument.ticker).where(QuantInstrument.ticker.in_(wanted))
    )).scalars().all())
    symbols = [t for t in wanted if t in known]
    if not symbols:
        raise unprocessable(common.BROKER_CHECK_NOTHING)
    active = await _active(db, BROKER_CHECK_KEY)
    if active is not None:
        return job_out(active), False
    since = utcnow() - timedelta(hours=1)
    recent = (await db.execute(
        select(func.count()).select_from(QuantJob)
        .where(QuantJob.kind == BROKER_CHECK_KIND, QuantJob.created_at >= since)
    )).scalar_one()
    if recent >= common.BROKER_CHECK_PER_HOUR:
        raise common.too_many(common.BROKER_CHECK_RATE_LIMITED)
    [(job, created)] = await _enqueue_all(db, user, [(BROKER_CHECK_KEY, {"symbols": symbols}, None)],
                                          kind=BROKER_CHECK_KIND)
    if created:
        common.audit(db, user, "broker_check.requested", request, job_id=job.id, symbols=len(symbols))
    await db.commit()
    return job_out(job), created


async def enqueue_holdout(db: AsyncSession, user, run_id, request: Optional[Request]) -> JobOut:
    run = await db.get(QuantBacktestRun, run_id)
    if run is None:
        raise not_found()
    version = await db.get(QuantDeploymentVersion, run.deployment_version_id)
    current = await current_version(db, version.deployment_id)
    if run.status != "succeeded":
        raise conflict(common.BACKTEST_NOT_SUCCEEDED)
    if current.id != version.id or run.config_hash != version.config_hash:
        raise conflict(common.NOT_CURRENT_VERSION)
    if await holdout_for(db, version.id) is not None:
        raise conflict(common.HOLDOUT_DONE)
    key = f"holdout:{version.id}"
    if await _active(db, key) is not None:
        raise conflict(common.HOLDOUT_QUEUED)
    payload = {"deployment_version_id": str(version.id), "mode": "holdout", "snapshot_id": str(run.snapshot_id)}
    try:
        [(job, created)] = await _enqueue_all(db, user, [(key, payload, version.deployment_id)])
    except IntegrityError:
        raise conflict(common.HOLDOUT_QUEUED) from None
    if not created:
        raise conflict(common.HOLDOUT_QUEUED)
    common.audit(db, user, "holdout.requested", request, job_id=job.id, deployment_id=version.deployment_id,
                 backtest_run_id=run.id)
    await db.commit()
    return job_out(job)
