"""The research jobs (`engine/research.py`) on a tiny lake and an in-memory database (step 9b).

The backtest job end to end - its writes within the `quant_worker` grant columns, the grid job it
enqueues, reproducible stored metrics for the same snapshot and config hash (R26) - and the
sensitivity grid's pre-emption and resumption, directly and through the worker loop. R30, R37 and
R38, which need the same fixtures, are in `test_quant_validation.py`; the helpers are repeated here
so each file stands alone.
"""

import asyncio
import datetime as dt
import json
import uuid
from pathlib import Path

import numpy as np
import polars as pl
import pytest
import pytest_asyncio
from sqlalchemy import event, select, update
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from sqlalchemy.pool import StaticPool

from server.db import quant_worker_grants as qg
from server.db.schemas import HUNTER_SCHEMA, QUANT_SCHEMA
from server.models import Base
from server.models.quant import QuantBacktestRun, QuantDataSnapshot, QuantDeployment, QuantDeploymentVersion, QuantJob
from server.quant_worker import jobs
from server.quant_worker.catalog import registry
from server.quant_worker.data.lake import LakeWriter
from server.quant_worker.engine import research
from server.quant_worker.engine.simulator import config_hash
from server.quant_worker.engine.validation import gates, protocol, sensitivity

SMALL = protocol.ProtocolSettings(bootstrap_paths=100, random_portfolios=60, subsample_draws=4, n_joint=3,
                                  walkforward_warmup=126, walkforward_test=63)
PREREG = {"hypothesis": "SMA timing on two trending funds beats holding them.", "metrics": ["return_risk.sharpe"],
          "max_drawdown_limit": 0.6}


@pytest_asyncio.fixture
async def quant_db():
    engine = create_async_engine(
        "sqlite+aiosqlite://", poolclass=StaticPool, connect_args={"check_same_thread": False}
    ).execution_options(schema_translate_map={HUNTER_SCHEMA: None, QUANT_SCHEMA: None})
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    yield async_sessionmaker(engine, expire_on_commit=False)
    await engine.dispose()


FUNDS = ((301, "AAA"), (302, "BBB"), (303, "SPY"), (304, "IEF"), (305, "BIL"))


def _lake(path: Path, snapshot_id: uuid.UUID, n: int = 1300, seed: int = 5) -> list[dt.date]:
    """Five funds over n weekday sessions, written as the lake version named by the snapshot id."""
    days, day = [], dt.date(2012, 1, 2)
    while len(days) < n:
        if day.weekday() < 5:
            days.append(day)
        day += dt.timedelta(days=1)
    rng = np.random.default_rng(seed)
    frames = []
    for perma, ticker in FUNDS:
        if ticker == "BIL":
            close = 90 * 1.0001 ** np.arange(n)
        else:
            drift = np.repeat(rng.choice([-1, 1], size=n // 200 + 1), 200)[:n] * 0.001
            close = 50 * np.exp(np.cumsum(drift + rng.normal(0, 0.01, n)))
        c = [float(x) for x in close]
        frames.append(pl.DataFrame({
            "permaticker": [perma] * n, "ticker": [ticker] * n, "date": days, "open": c, "high": c, "low": c,
            "close": c, "volume": [2e6] * n, "close_adj": c, "close_unadj": c, "last_updated": days}))
    tickers = pl.DataFrame([{
        "permaticker": p, "ticker": t, "table": "SFP", "category": "ETF", "exchange": "NYSE", "is_delisted": False,
        "cusips": f"{p:06d}AA0", "sector": None, "industry": None, "first_price_date": days[0],
        "last_price_date": days[-1], "last_updated": days[-1]} for p, t in FUNDS],
        schema_overrides={"sector": pl.String, "industry": pl.String})
    writer = LakeWriter(path, None, str(snapshot_id))
    writer.replace("sfp", pl.concat(frames))
    writer.replace("tickers", tickers)
    writer.commit()
    return days


async def _snapshot(factory, snapshot_id, session_date, status="passed"):
    async with factory() as session:
        session.add(QuantDataSnapshot(id=snapshot_id, kind="daily", session_date=session_date, status=status,
                                      checksum="0" * 64))
        await session.commit()


async def _version(factory, *, name="d1", template="sma_timing", params=None, tickers=("AAA", "BBB"),
                   preset=None, preregistration=PREREG, offline=0, deployment_id=None, version=1):
    """A deployment (unless `deployment_id` is given) and one version; returns (deployment id, version id, hash)."""
    params = dict(params or {})
    universe = "list"
    digest = config_hash(template, params, list(tickers), universe)
    async with factory() as session:
        if deployment_id is None:
            deployment_id = uuid.uuid4()
            session.add(QuantDeployment(id=deployment_id, template=template, name=name,
                                        universe_kind="preset" if preset else "custom", universe_preset=preset,
                                        schedule=registry.spec(template).schedule))
            await session.flush()
        version_id = uuid.uuid4()
        session.add(QuantDeploymentVersion(
            id=version_id, deployment_id=deployment_id, version=version, params=params, tickers=list(tickers),
            universe=universe, config_hash=digest, offline_trials=offline, preregistration=preregistration,
            preregistered_at=dt.datetime.now(dt.timezone.utc) if preregistration is not None else None))
        await session.commit()
    return deployment_id, version_id, digest


async def _world(tmp_path, factory, **version):
    snapshot_id = uuid.uuid4()
    days = _lake(tmp_path, snapshot_id)
    await _snapshot(factory, snapshot_id, days[-1])
    _, version_id, digest = await _version(factory, **version)
    return days, snapshot_id, version_id, digest


async def _backtest(factory, tmp_path, version_id, **payload):
    return await research.run_backtest_job({"deployment_version_id": str(version_id), **payload}, data_dir=tmp_path,
                                           session_factory=factory, code_version="test", settings=SMALL)


def _table(statement: str) -> str:
    """The target table of an INSERT or UPDATE, schema prefix dropped."""
    words = statement.split()
    name = words[2] if words[0].upper() == "INSERT" else words[1]
    return name.strip('"').split(".")[-1]


def _set_columns(statement: str) -> set[str]:
    body = statement.split(" SET ", 1)[1].split(" WHERE ", 1)[0]
    return {part.split("=", 1)[0].strip().strip('"') for part in body.split(",")}


@pytest.mark.asyncio
async def test_backtest_job_end_to_end(tmp_path, quant_db):
    """A `single` backtest writes `backtest_runs` within the worker's grant columns, leaves the verdict
    to the grid and enqueues the grid job; the same snapshot and config hash reproduce its metrics (R26)."""
    _, snapshot_id, version_id, digest = await _world(tmp_path, quant_db)
    statements = []
    async with quant_db() as session:
        sync_engine = session.get_bind()

    def capture(conn, cursor, statement, parameters, context, executemany):
        if statement.lstrip().upper().startswith(("UPDATE", "INSERT")):
            statements.append(statement)

    event.listen(sync_engine, "before_cursor_execute", capture)
    try:
        out = await _backtest(quant_db, tmp_path, version_id)
    finally:
        event.remove(sync_engine, "before_cursor_execute", capture)
    run_id = uuid.UUID(out["backtest_run_ids"][0])
    updates = [s for s in statements if s.lstrip().upper().startswith("UPDATE")]
    assert updates and all(_table(s) == "backtest_runs" for s in updates)
    for statement in updates:
        assert _set_columns(statement) <= set(qg.BACKTEST_UPDATE_COLUMNS), statement
    job_inserts = [s for s in statements if s.upper().startswith("INSERT") and _table(s) == "jobs"]
    assert job_inserts and "requested_by" not in job_inserts[0].split(")")[0]
    async with quant_db() as session:
        run = await session.get(QuantBacktestRun, run_id)
        job = (await session.scalars(select(QuantJob))).one()
    assert (run.status, run.config_hash, run.snapshot_id, run.verdict) == ("succeeded", digest, snapshot_id, None)
    assert run.metrics["n_trials"] == 1 and run.weekly_series["dates"] and run.finished_at is not None
    assert {g["name"] for g in run.gate_results} == set(gates.GATE_KEYS)
    json.dumps(run.diagnostics, allow_nan=False)
    for section in ("robustness", "placebos", "benchmarks", "walkforward", "trials", "significance"):
        assert section in run.diagnostics, section
    assert (job.kind, job.status, job.priority) == ("sensitivity_grid", "queued", 20)
    assert job.payload == {"backtest_run_id": str(run_id)} and job.dedupe_key == f"sensitivity_grid:{run_id}"
    assert out["sensitivity_job_id"] == str(job.id) and out["n_trials"] == 1

    again = await _backtest(quant_db, tmp_path, version_id)  # same snapshot, same hash: not a new trial
    async with quant_db() as session:
        second = await session.get(QuantBacktestRun, uuid.UUID(again["backtest_run_ids"][0]))
    assert second.metrics == run.metrics and second.diagnostics == run.diagnostics
    assert second.weekly_series == run.weekly_series and second.gate_results == run.gate_results

    walk = await _backtest(quant_db, tmp_path, version_id, mode="walk_forward")
    assert walk["sensitivity_job_id"] is None
    async with quant_db() as session:
        wf = await session.get(QuantBacktestRun, uuid.UUID(walk["backtest_run_ids"][0]))
    assert "robustness" not in wf.diagnostics and wf.diagnostics["walkforward"]["n_windows"] >= 1

    _, other, _ = await _version(quant_db, name="partner", tickers=("AAA", "SPY"))
    combined = await _backtest(quant_db, tmp_path, version_id, mode="combined", deployment_version_ids=[str(other)])
    assert len(combined["backtest_run_ids"]) == 2 and combined["config_hash"] not in (digest,)
    async with quant_db() as session:
        rows = [await session.get(QuantBacktestRun, uuid.UUID(r)) for r in combined["backtest_run_ids"]]
        trials = await research.family_trials(session, await research.load_version(session, version_id),
                                              current_hash=digest)
    assert {r.deployment_version_id for r in rows} == {version_id, other} and rows[0].gate_results is None
    assert set(rows[0].diagnostics["combined"]["components"]) == {str(version_id), str(other)}
    assert rows[0].metrics["dsr_method"] == rows[0].diagnostics["significance"]["method"]  # R124
    assert trials.n_trials == 2  # the combined run is a trial in the family


@pytest.mark.asyncio
async def test_sensitivity_job_resumes_after_preemption(tmp_path, quant_db, monkeypatch):
    _, _, version_id, _ = await _world(tmp_path, quant_db)
    out = await _backtest(quant_db, tmp_path, version_id)
    run_id = uuid.UUID(out["backtest_run_ids"][0])
    async with quant_db() as session:
        job = await jobs.claim_next(session, "w1", kinds=("sensitivity_grid",))
    calls = {"preempt": 0, "points": 0}

    async def preempt_on_third():
        calls["preempt"] += 1
        return calls["preempt"] == 3

    real = protocol.run_point

    def counting(*args, **kwargs):
        calls["points"] += 1
        return real(*args, **kwargs)

    monkeypatch.setattr(protocol, "run_point", counting)
    statements = []
    async with quant_db() as session:
        sync_engine = session.get_bind()

    def capture(conn, cursor, statement, parameters, context, executemany):
        if statement.lstrip().upper().startswith("UPDATE"):
            statements.append(statement)

    event.listen(sync_engine, "before_cursor_execute", capture)
    try:
        yielded = await research.run_sensitivity_job(job.payload, data_dir=tmp_path, session_factory=quant_db,
                                                     job_id=job.id, settings=SMALL, preempt=preempt_on_third)
    finally:
        event.remove(sync_engine, "before_cursor_execute", capture)
    assert yielded[research.YIELDED] is True and yielded["done"] == 2 and calls["points"] == 2
    for statement in statements:
        allowed = qg.JOB_UPDATE_COLUMNS if _table(statement) == "jobs" else qg.BACKTEST_UPDATE_COLUMNS
        assert _set_columns(statement) <= set(allowed), statement
    directory = research.grid_dir(tmp_path, run_id)
    assert len(list(directory.glob("*.npy"))) == 2
    async with quant_db() as session:
        row = await session.get(QuantJob, job.id)
        run = await session.get(QuantBacktestRun, run_id)
    total = yielded["total"]
    assert (row.status, row.claimed_by, row.started_at) == ("queued", None, None)
    assert row.progress == pytest.approx(2 / total)
    assert run.sensitivity == {"status": "in_progress", "done": 2, "total": total} and run.verdict is None

    async with quant_db() as session:
        resumed = await jobs.claim_next(session, "w1", kinds=("sensitivity_grid",))
    assert resumed.id == job.id and resumed.attempts == 2

    async def never():
        return False

    done = await research.run_sensitivity_job(resumed.payload, data_dir=tmp_path, session_factory=quant_db,
                                              job_id=resumed.id, settings=SMALL, preempt=never)
    assert calls["points"] == total  # only the missing points ran the second time
    assert done["verdict"] in gates.VALIDATION_VERDICTS and not directory.exists()
    async with quant_db() as session:
        run = await session.get(QuantBacktestRun, run_id)
    assert run.verdict == done["verdict"] and run.sensitivity["status"] == "complete"
    assert run.sensitivity["n_run"] == total and run.diagnostics["pbo"]["n_configs"] == total
    assert "sensitivity" in run.diagnostics and run.diagnostics["robustness"]  # the backtest's sections kept
    # R124: the headline DSR numbers follow the grid's deflation, the method with them.
    assert {k: run.metrics[k] for k in protocol.significance_metrics(run.diagnostics)} == \
        protocol.significance_metrics(run.diagnostics)
    assert run.metrics["dsr_method"]["version"] == protocol.DSR_METHOD_VERSION
    final = {g["name"]: g for g in run.gate_results}
    assert final["pbo"]["value"] == run.diagnostics["pbo"]["pbo"]
    assert run.verdict == gates.verdict([gates.GateResult(**{**g, "keys": tuple(g["keys"])})
                                         for g in run.gate_results], run.diagnostics["pbo"]["pbo"])
    with pytest.raises(jobs.JobRejected) as refused:
        await research.run_sensitivity_job(resumed.payload, data_dir=tmp_path, session_factory=quant_db,
                                           settings=SMALL)
    assert str(refused.value) == research.R_GRID_DONE


@pytest.mark.asyncio
async def test_the_loop_resumes_a_preempted_grid(tmp_path, quant_db):
    """Through the worker loop: a grid yields to an ingest that arrives mid-grid, the loop runs the
    ingest, then claims the grid again and finishes it - with nothing recorded for the yield. One
    session at a time: on the shared in-memory connection the loop's poll could roll back the
    ingest's finish between its UPDATE and its COMMIT (`one_session.py`)."""
    from server.quant_worker import __main__ as worker
    from server.quant_worker import config
    from tests.backend.quant.one_session import OneSessionAtATime

    _, _, version_id, _ = await _world(tmp_path, quant_db)
    await _backtest(quant_db, tmp_path, version_id)
    factory = OneSessionAtATime(quant_db)
    stop = asyncio.Event()
    order = []
    checks = {"n": 0}

    async def grid(job):
        async def preempt():
            checks["n"] += 1
            if checks["n"] == 2:  # an ingest is queued while the grid runs
                async with factory() as session:
                    await jobs.enqueue(session, "ingest", {"mode": "daily"})
                    await session.commit()
            return await research._default_preempt(factory)

        result = await research.run_sensitivity_job(job.payload, data_dir=tmp_path, session_factory=factory,
                                                    job_id=job.id, settings=SMALL, preempt=preempt)
        order.append("grid:yield" if result.get(worker.YIELDED) else "grid:done")
        if not result.get(worker.YIELDED):
            stop.set()
        return result

    async def ingest(job):
        order.append("ingest")
        return {"rows": 0}

    class Lock:
        async def acquire(self):
            return True

        async def alive(self):
            return True

        async def release(self):
            return None

    cfg = config.WorkerConfig(database_url="sqlite+aiosqlite:///:memory:", worker_id="w", poll_seconds=0.01,
                              heartbeat_seconds=3600)
    saturday = dt.datetime(2026, 11, 28, 18, 0, tzinfo=dt.timezone.utc)  # the scheduler queues nothing
    code = await asyncio.wait_for(worker.run(cfg, factory, lock=Lock(), handlers={"sensitivity_grid": grid,
                                                                                    "ingest": ingest},
                                             clock=lambda: saturday, stop=stop), 120)
    assert code == 0 and order == ["grid:yield", "ingest", "grid:done"]
    async with quant_db() as session:
        rows = {row.kind: row for row in (await session.scalars(select(QuantJob))).all()}
    assert rows["sensitivity_grid"].status == "succeeded" and rows["sensitivity_grid"].attempts == 2
    assert rows["sensitivity_grid"].result["verdict"] in gates.VALIDATION_VERDICTS
    assert rows["ingest"].status == "succeeded"
    assert worker.YIELDED == research.YIELDED


def test_default_handlers_wire_the_research_jobs():
    from server.quant_worker import __main__ as worker
    from server.quant_worker import config

    cfg = config.WorkerConfig(database_url="sqlite+aiosqlite:///:memory:", worker_id="w")
    handlers = worker.default_handlers(cfg, factory=None)
    assert set(handlers) == {"ingest", "backtest", "sensitivity_grid", "trading_cycle", "monitoring", "broker_check"}
    from server.models.quant._base import JOB_KINDS

    assert set(handlers) == set(JOB_KINDS), "every kind a job can have is wired (R138 added broker_check)"


# --- R121-R123: runs their job left running, and grids that failed ---------------------------------

SATURDAY = dt.datetime(2026, 11, 28, 18, 0, tzinfo=dt.timezone.utc)  # the scheduler queues nothing
CAP_ERROR = ("MemoryCapExceeded: the job's process passed its 1536 MB memory cap (peak 1602 MB); "
             "the worker kept running")


def _naive(moment):
    """SQLite returns timestamps naive; compare in UTC."""
    return moment.astimezone(dt.timezone.utc).replace(tzinfo=None) if moment.tzinfo else moment


async def _ids(factory):
    """A snapshot and a version for runs to point at: (snapshot id, version id, hash)."""
    snapshot_id = uuid.uuid4()
    await _snapshot(factory, snapshot_id, dt.date(2026, 11, 27))
    _, version_id, digest = await _version(factory)
    return snapshot_id, version_id, digest


async def _job_row(factory, *, kind="backtest", status="failed", error=None, finished_at=None, dedupe_key=None,
                   created_at=None):
    job_id = uuid.uuid4()
    values = {"created_at": created_at} if created_at is not None else {}
    async with factory() as session:
        session.add(QuantJob(id=job_id, kind=kind, priority=jobs.JOB_PRIORITIES[kind], status=status, payload={},
                             error=error, finished_at=finished_at, dedupe_key=dedupe_key, **values))
        await session.commit()
    return job_id


async def _run_row(factory, ids, *, job_id=None, status="running", verdict=None, sensitivity=None):
    snapshot_id, version_id, digest = ids
    run_id = uuid.uuid4()
    async with factory() as session:
        session.add(QuantBacktestRun(id=run_id, deployment_version_id=version_id, snapshot_id=snapshot_id,
                                     job_id=job_id, config_hash=digest, status=status, verdict=verdict,
                                     sensitivity=sensitivity))
        await session.commit()
    return run_id


async def _get_run(factory, run_id) -> QuantBacktestRun:
    async with factory() as session:
        return await session.get(QuantBacktestRun, run_id, populate_existing=True)


@pytest.mark.asyncio
async def test_close_orphaned_runs_copies_the_jobs_reason(quant_db):
    """R121: a run left `running` by a job that ended fails with that job's own error and finish
    time - a memory cap, the worker stopping under it - or a fixed sentence when the job is gone or
    ended without closing the run. A run whose job is still active, and a closed run, are left
    alone; a second pass changes nothing."""
    from server.quant_worker import runs

    ids = await _ids(quant_db)
    ended = dt.datetime(2026, 11, 27, 21, 5, tzinfo=dt.timezone.utc)
    abandoned = await _run_row(quant_db, ids, job_id=await _job_row(quant_db, error=jobs.ORPHAN_ERROR,
                                                                    finished_at=ended))
    capped = await _run_row(quant_db, ids, job_id=await _job_row(quant_db, error=CAP_ERROR, finished_at=ended))
    cancelled = await _run_row(quant_db, ids, job_id=await _job_row(quant_db, status="cancelled", finished_at=ended))
    finished = await _run_row(quant_db, ids, job_id=await _job_row(quant_db, status="succeeded", finished_at=ended))
    gone = await _run_row(quant_db, ids, job_id=None)
    active = {status: await _run_row(quant_db, ids, job_id=await _job_row(quant_db, status=status))
              for status in ("queued", "running")}
    closed = await _run_row(quant_db, ids, job_id=await _job_row(quant_db, error=CAP_ERROR), status="failed")

    async with quant_db() as session:
        found = await runs.close_orphaned_runs(session, now=SATURDAY)
    assert {row.run_id: (row.what, row.error) for row in found} == {
        abandoned: ("run", jobs.ORPHAN_ERROR), capped: ("run", CAP_ERROR), cancelled: ("run", runs.JOB_ENDED),
        finished: ("run", runs.JOB_ENDED), gone: ("run", runs.JOB_GONE)}
    for run_id, error in ((abandoned, jobs.ORPHAN_ERROR), (capped, CAP_ERROR), (cancelled, runs.JOB_ENDED),
                          (finished, runs.JOB_ENDED)):
        run = await _get_run(quant_db, run_id)
        assert (run.status, run.error, _naive(run.finished_at)) == ("failed", error, _naive(ended)), run_id
    run = await _get_run(quant_db, gone)
    assert (run.status, run.error, _naive(run.finished_at)) == ("failed", runs.JOB_GONE, _naive(SATURDAY))
    for run_id in active.values():
        run = await _get_run(quant_db, run_id)
        assert (run.status, run.error, run.finished_at) == ("running", None, None)
    run = await _get_run(quant_db, closed)
    assert (run.status, run.error) == ("failed", None)

    async with quant_db() as session:
        assert await runs.close_orphaned_runs(session, now=SATURDAY) == []


@pytest.mark.asyncio
async def test_a_failed_grid_is_recorded_on_its_run(quant_db):
    """R121: a single run whose newest grid job failed records `sensitivity.status = "failed"`, the
    job and its error, and keeps a NULL verdict - nothing judges it. A grid still active speaks for
    the run over an older failure; a run with a verdict is never touched - its grid jobs are not even
    read - and recording is once."""
    from server.quant_worker import runs

    ids = await _ids(quant_db)
    earlier = dt.datetime(2026, 11, 27, 21, 0, tzinfo=dt.timezone.utc)
    later = earlier + dt.timedelta(minutes=5)
    run_id = await _run_row(quant_db, ids, status="succeeded")
    key = f"{research.SENSITIVITY_KIND}:{run_id}"
    await _job_row(quant_db, kind="sensitivity_grid", error="old failure", dedupe_key=key, created_at=earlier)
    newest = await _job_row(quant_db, kind="sensitivity_grid", status="running", dedupe_key=key, created_at=later)
    judged = await _run_row(quant_db, ids, status="succeeded", verdict="rejected", sensitivity={"points": {}})
    await _job_row(quant_db, kind="sensitivity_grid", error=CAP_ERROR, dedupe_key=f"sensitivity_grid:{judged}")

    async with quant_db() as session:
        sync_engine = session.get_bind()
    bound = []

    def capture(conn, cursor, statement, parameters, context, executemany):
        bound.extend(value for value in (parameters or ()) if isinstance(value, str))

    event.listen(sync_engine, "before_cursor_execute", capture)
    try:
        async with quant_db() as session:
            assert await runs.close_orphaned_runs(session, now=SATURDAY) == []
    finally:
        event.remove(sync_engine, "before_cursor_execute", capture)
    assert key in bound and f"sensitivity_grid:{judged}" not in bound  # the scan follows the runs awaiting a verdict
    async with quant_db() as session:
        job = await session.get(QuantJob, newest)
        job.status, job.error = "failed", CAP_ERROR
        await session.commit()
    async with quant_db() as session:
        found = await runs.close_orphaned_runs(session, now=SATURDAY)
    assert [(row.run_id, row.what, row.job_id, row.error) for row in found] == [(run_id, "grid", newest, CAP_ERROR)]
    run = await _get_run(quant_db, run_id)
    assert run.status == "succeeded" and run.verdict is None
    assert run.sensitivity == {"status": "failed", "job_id": str(newest), "error": CAP_ERROR}
    other = await _get_run(quant_db, judged)
    assert (other.verdict, other.sensitivity) == ("rejected", {"points": {}})
    async with quant_db() as session:
        assert await runs.close_orphaned_runs(session, now=SATURDAY) == []


@pytest.mark.asyncio
async def test_repair_runs_lists_then_applies_under_the_lock(quant_db):
    """R123: `repair-runs` lists what R121 would close and changes nothing; `--apply` closes it
    under the worker's advisory lock and refuses while the worker holds it; a second apply finds
    nothing."""
    from server.quant_worker import __main__ as worker
    from server.quant_worker import guard

    ids = await _ids(quant_db)
    run_id = await _run_row(quant_db, ids, job_id=await _job_row(quant_db, error=jobs.ORPHAN_ERROR))
    code, rows = await worker.repair_runs(quant_db, apply=False)
    assert code == 0 and rows == [{"run_id": str(run_id), "closes": "run", "job_id": rows[0]["job_id"],
                                   "job_status": "failed", "error": jobs.ORPHAN_ERROR}]
    assert (await _get_run(quant_db, run_id)).status == "running"

    class Held:
        released = False

        async def acquire(self):
            return False

        async def release(self):
            self.released = True

    assert await worker.repair_runs(quant_db, apply=True, lock=Held()) == (guard.EXIT_SECOND_INSTANCE, [])
    assert await worker.repair_runs(quant_db, apply=True, lock=None) == (guard.EXIT_SECOND_INSTANCE, [])
    assert (await _get_run(quant_db, run_id)).status == "running"

    class Free(Held):
        async def acquire(self):
            return True

    lock = Free()
    code, rows = await worker.repair_runs(quant_db, apply=True, lock=lock)
    assert code == 0 and [row["run_id"] for row in rows] == [str(run_id)] and lock.released
    run = await _get_run(quant_db, run_id)
    assert (run.status, run.error) == ("failed", jobs.ORPHAN_ERROR)
    assert await worker.repair_runs(quant_db, apply=True, lock=Free()) == (0, [])


class _Lock:
    """The advisory lock, held; `alive` marks the loop's first poll (start-up done)."""

    def __init__(self):
        self.polling = asyncio.Event()

    async def acquire(self):
        return True

    async def alive(self):
        self.polling.set()
        return True

    async def release(self):
        return None


async def _until(check, seconds: float = 30.0):
    deadline = asyncio.get_running_loop().time() + seconds
    while not await check():
        assert asyncio.get_running_loop().time() < deadline, "timed out"
        await asyncio.sleep(0.02)


@pytest.mark.asyncio
@pytest.mark.parametrize("when", ["start", "after_job", "sweep"])
async def test_the_loop_closes_orphaned_runs(quant_db, when):
    """R121, through the worker loop. `start`: the production case - a job the last worker left
    running is failed with the abandoned sentence, and its run with it. `after_job`: a job whose
    process passes its memory cap is failed with the cap (R117), the worker lives, and the run
    reads the same error. `sweep`: a run orphaned while the loop runs is closed by the next
    ten-minute sweep, not before."""
    from server.quant_worker import __main__ as worker
    from server.quant_worker import config, runs
    from tests.backend.quant.one_session import OneSessionAtATime

    factory = OneSessionAtATime(quant_db)
    ids = await _ids(factory)
    now = [SATURDAY]
    stop, lock = asyncio.Event(), _Lock()
    cfg = config.WorkerConfig(database_url="sqlite+aiosqlite:///:memory:", worker_id="w", poll_seconds=0.01,
                              heartbeat_seconds=3600, job_memory_mb=128)
    child_handlers = {"backtest": "tests.backend.quant.child_handlers:allocate"}
    job_id = None
    if when == "start":
        job_id = await _job_row(factory, status="running")
        run_id = await _run_row(factory, ids, job_id=job_id)
    elif when == "after_job":
        async with factory() as session:
            job_id = (await jobs.enqueue(session, "backtest", {"mb": 256, "hold": 30})).id
            await session.commit()
        run_id = await _run_row(factory, ids, job_id=job_id)

    async def closed():
        return (await _get_run(factory, run_id)).status == "failed"

    if when == "start":
        stop.set()  # start-up only
    loop = asyncio.create_task(worker.run(cfg, factory, lock=lock, child_handlers=child_handlers,
                                          clock=lambda: now[0], stop=stop))
    try:
        if when == "after_job":
            await _until(closed, 60)
        elif when == "sweep":
            await asyncio.wait_for(lock.polling.wait(), 30)
            job_id = await _job_row(factory, error=CAP_ERROR)
            run_id = await _run_row(factory, ids, job_id=job_id)
            await asyncio.sleep(0.2)  # many polls, no sweep yet
            assert not await closed()
            now[0] += dt.timedelta(seconds=runs.SWEEP_SECONDS + 1)
            await _until(closed)
        stop.set()
        assert await asyncio.wait_for(loop, 60) == 0
    finally:
        stop.set()
        await asyncio.gather(loop, return_exceptions=True)
    async with factory() as session:
        job = await session.get(QuantJob, job_id, populate_existing=True)
    run = await _get_run(factory, run_id)
    assert job.status == "failed" and run.status == "failed" and run.error == job.error
    if when == "start":
        assert job.error == jobs.ORPHAN_ERROR
    elif when == "after_job":
        assert job.error.startswith("MemoryCapExceeded: the job's process passed its 128 MB memory cap")


def test_the_worker_and_the_api_agree_on_run_repair():
    """R121/R122: the API derives what the worker writes, with the same sentences and kind."""
    from server.quant_worker import runs
    from server.services.quant import research as api_research

    assert runs.GRID_KIND == research.SENSITIVITY_KIND == api_research.GRID_KIND
    assert (api_research.JOB_GONE, api_research.JOB_ENDED) == (runs.JOB_GONE, runs.JOB_ENDED)
    assert tuple(api_research.CLOSED_JOB_STATUSES) == runs.CLOSED_STATUSES
    assert len(runs.JOB_GONE) <= jobs.ERROR_MAX_CHARS and len(runs.JOB_ENDED) <= jobs.ERROR_MAX_CHARS


def test_the_api_reads_snapshot_issues_as_the_worker_writes_them():
    """R140: the report lists a snapshot's non-blocking issues; the API skips the blocking ones by
    the worker's own severity word, without importing the worker's Polars module."""
    from server.quant_worker.data import snapshots
    from server.services.quant import research as api_research

    assert api_research.SNAPSHOT_BLOCKING == snapshots.BLOCKING
    sample = snapshots.issue("stale", snapshots.WARNING, dataset="SEP", count=3)
    assert {"code", "severity", "dataset", "count"} <= set(sample)

    # D3: the flag reads the worker's own issue codes and dataset names.
    import inspect

    from server.quant_worker.data import ingest, sharadar

    assert f'"{api_research.DQ_UNEXPLAINED}"' in inspect.getsource(snapshots._outliers)
    assert f'"{api_research.DQ_UNRESOLVED}"' in inspect.getsource(ingest)
    assert set(api_research.DQ_STOCK_DATASETS) <= set(sharadar.DATATABLES)
    assert "sep" in sharadar.PRICE_DATASETS and "sfp" not in api_research.DQ_STOCK_DATASETS
    flagged = snapshots.issue(api_research.DQ_UNEXPLAINED, snapshots.WARNING, dataset="sep", count=3)
    assert (flagged["code"], flagged["dataset"], flagged["count"]) == ("unexplained_moves", "sep", 3)


# --- R126, R127: what counts as a trial (the owner's D2) ------------------------------------------------------

T0 = dt.datetime(2026, 12, 1, 12, 0, tzinfo=dt.timezone.utc)


def _grid_summary(template, params, sharpe=lambda i: 0.1 + i / 1000):
    """A finished grid's stored summary, as `protocol.finish_sensitivity` writes it, around `params`."""
    grid = sensitivity.build_grid(template, params, seed=0, n_joint=sensitivity.JOINT_DRAWS)
    results = {key: {"sharpe": sharpe(i), "calmar": 0.5, "max_dd": -0.2} for i, key in enumerate(grid.configs())}
    return grid, {"status": "complete", "template": template, "seed": 0, "n_points": len(grid.points),
                  "n_configs": len(results), "n_run": len(results), "default_key": grid.default_key,
                  "results": results, "plateau": {}}


async def _finished_run(factory, version_id, snapshot_id, digest, *, sharpe, minute, grid=None):
    """A succeeded run finished (and its grid written) `minute` minutes after T0."""
    at = T0 + dt.timedelta(minutes=minute)
    async with factory() as session:
        session.add(QuantBacktestRun(deployment_version_id=version_id, snapshot_id=snapshot_id, config_hash=digest,
                                     status="succeeded", metrics={"sharpe": sharpe}, finished_at=at,
                                     sensitivity=grid, updated_at=at))
        await session.commit()


async def _created(factory, version_id, minute):
    async with factory() as session:
        await session.execute(update(QuantDeploymentVersion).where(QuantDeploymentVersion.id == version_id)
                              .values(created_at=T0 + dt.timedelta(minutes=minute)))
        await session.commit()


async def _trials(factory, version_id, current_hash):
    async with factory() as session:
        return await research.family_trials(session, await research.load_version(session, version_id),
                                            current_hash=current_hash)


@pytest.mark.asyncio
async def test_identical_reruns_add_no_trials(quant_db):
    """Item 4: the family behind "805 trials" - four versions of one hash, three grids - is one trial."""
    snapshot_id = uuid.uuid4()
    await _snapshot(quant_db, snapshot_id, dt.date(2026, 12, 9))
    grid, summary = _grid_summary("trend_ensemble", {})
    assert 1 + 3 * (len(grid.configs()) - 1) == 805  # the old rule: every grid again after each identical version
    versions = []
    for i in range(4):  # a new deployment or a rerun with the same configuration each time
        _, version_id, digest = await _version(quant_db, name=f"trend {i}", template="trend_ensemble",
                                               preset="sector_spdrs_11", offline=2 * i)
        await _created(quant_db, version_id, 10 * i)
        versions.append((version_id, digest))
    assert len({digest for _, digest in versions}) == 1
    for i in range(3):
        await _finished_run(quant_db, versions[i][0], snapshot_id, versions[i][1], sharpe=0.4, minute=10 * i + 5,
                            grid=summary)
    trials = await _trials(quant_db, *versions[3])
    assert trials.detail["grid_trials"] == 0 and trials.detail["distinct_configs"] == 1
    # One configuration: one trial, plus the largest offline count declared for it (6), not 0 + 2 + 4 + 6.
    assert trials.n_trials == 1 + 6 and trials.detail["offline_trials"] == 6
    # The grids' points are no trial yet, so the variance has only the one configuration: unknown (R102).
    assert trials.sharpes == () and trials.variance_with(0.4) == (None, None)


@pytest.mark.asyncio
async def test_grid_points_counted_once(quant_db):
    """R127: each grid configuration once across the family's grids; never a cost-stress point, the
    default point, or a point the owner adopted as a version (its hash already counts)."""
    snapshot_id = uuid.uuid4()
    await _snapshot(quant_db, snapshot_id, dt.date(2026, 12, 9))
    grid, summary = _grid_summary("trend_ensemble", {})
    stress = sensitivity.stress_keys("trend_ensemble", {})
    neighbourhood = set(grid.configs()) - stress - {grid.default_key}
    assert len(stress) == 20 and len(neighbourhood) == 248  # B3's buffer x cost heatmap holds the stress points
    _, v1, h1 = await _version(quant_db, name="trend", template="trend_ensemble", preset="sector_spdrs_11")
    await _created(quant_db, v1, 0)
    await _finished_run(quant_db, v1, snapshot_id, h1, sharpe=0.4, minute=5, grid=summary)
    await _finished_run(quant_db, v1, snapshot_id, h1, sharpe=0.4, minute=15, grid=summary)  # the same grid again
    adopted = next(p for p in grid.layer("oat") if p.valid and p.config_key in neighbourhood)
    _, v2, h2 = await _version(quant_db, name="trend tuned", template="trend_ensemble", preset="sector_spdrs_11",
                               params=adopted.params)
    await _created(quant_db, v2, 20)
    trials = await _trials(quant_db, v2, h2)
    assert trials.detail["grid_trials"] == 247 and trials.n_trials == 2 + 247

    points = research.grid_trial_points([research.GridRecord(summary, T0, {})], [T0 + dt.timedelta(minutes=1)],
                                        template="trend_ensemble")
    assert set(points.sharpes) == neighbourhood and not set(points.sharpes) & stress


@pytest.mark.asyncio
async def test_grid_counts_only_after_a_new_hash(quant_db):
    """R127: an identical version after the grid, or a new configuration created before it finished,
    leaves the grid diagnostic; a configuration new to the family created after it makes it count."""
    snapshot_id = uuid.uuid4()
    await _snapshot(quant_db, snapshot_id, dt.date(2026, 12, 9))
    grid, summary = _grid_summary("sma_timing", {})
    _, v1, h1 = await _version(quant_db, name="sma", preset="sma_family")
    await _created(quant_db, v1, 0)
    _, early, h_early = await _version(quant_db, name="sma early", preset="sma_family", params={"sma_months": 11})
    await _created(quant_db, early, 5)
    await _finished_run(quant_db, v1, snapshot_id, h1, sharpe=0.4, minute=10, grid=summary)
    _, same, h_same = await _version(quant_db, name="sma again", preset="sma_family")
    await _created(quant_db, same, 20)
    assert h_same == h1 and h_early != h1
    assert (await _trials(quant_db, same, h_same)).detail["grid_trials"] == 0
    assert (await _trials(quant_db, early, h_early)).detail["grid_trials"] == 0

    new_params = {"sma_months": 15}
    _, late, h_late = await _version(quant_db, name="sma late", preset="sma_family", params=new_params)
    await _created(quant_db, late, 30)
    trials = await _trials(quant_db, late, h_late)
    expected = set(grid.configs()) - {grid.default_key, sensitivity.params_key("sma_timing", new_params)}
    assert trials.detail["grid_trials"] == len(expected) > 0
    assert trials.n_trials == 2 + len(expected)  # h1 and the run in hand's hash, then the grid


@pytest.mark.asyncio
async def test_variance_covers_the_counted_trials(quant_db):
    """R126: the trial-Sharpe variance is over the trials N counts whose Sharpe is known - the other
    hashes' latest Sharpes and the counted grid points' - plus the run's own; offline trials only
    count in N, and a grid point without a Sharpe counts in N but not in the variance."""
    snapshot_id = uuid.uuid4()
    await _snapshot(quant_db, snapshot_id, dt.date(2026, 12, 9))
    grid, summary = _grid_summary("sma_timing", {}, sharpe=lambda i: None if i == 3 else 0.2 + i / 100)
    _, v1, h1 = await _version(quant_db, name="sma", preset="sma_var")
    await _created(quant_db, v1, 0)
    await _finished_run(quant_db, v1, snapshot_id, h1, sharpe=0.5, minute=5, grid=summary)
    two = {"sma_months": 14}
    _, v2, h2 = await _version(quant_db, name="sma two", preset="sma_var", params=two)
    await _created(quant_db, v2, 10)
    await _finished_run(quant_db, v2, snapshot_id, h2, sharpe=0.3, minute=12)
    three = {"sma_months": 15}
    _, v3, h3 = await _version(quant_db, name="sma three", preset="sma_var", params=three, offline=4)
    await _created(quant_db, v3, 20)
    trials = await _trials(quant_db, v3, h3)

    keys = set(grid.configs()) - {grid.default_key, sensitivity.params_key("sma_timing", two),
                                  sensitivity.params_key("sma_timing", three)}
    grid_sharpes = [summary["results"][k]["sharpe"] for k in keys if summary["results"][k]["sharpe"] is not None]
    assert len(grid_sharpes) == len(keys) - 1  # the point without a Sharpe
    assert trials.n_trials == 3 + 4 + len(keys)  # h1, h2, the run in hand; offline 4; the grid points
    assert sorted(trials.sharpes) == pytest.approx(sorted([0.5, 0.3, *grid_sharpes]))
    variance, source = trials.variance_with(0.6)
    assert source == "trials" and variance == pytest.approx(np.var([0.5, 0.3, *grid_sharpes, 0.6], ddof=1))
    assert trials.variance_count(0.6) == 2 + len(grid_sharpes) + 1
