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
from sqlalchemy import event, select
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
from server.quant_worker.engine.validation import gates, protocol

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
    ingest, then claims the grid again and finishes it - with nothing recorded for the yield."""
    from server.quant_worker import __main__ as worker
    from server.quant_worker import config

    _, _, version_id, _ = await _world(tmp_path, quant_db)
    await _backtest(quant_db, tmp_path, version_id)
    stop = asyncio.Event()
    order = []
    checks = {"n": 0}

    async def grid(job):
        async def preempt():
            checks["n"] += 1
            if checks["n"] == 2:  # an ingest is queued while the grid runs
                async with quant_db() as session:
                    await jobs.enqueue(session, "ingest", {"mode": "daily"})
                    await session.commit()
            return await research._default_preempt(quant_db)

        result = await research.run_sensitivity_job(job.payload, data_dir=tmp_path, session_factory=quant_db,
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
    code = await asyncio.wait_for(worker.run(cfg, quant_db, lock=Lock(), handlers={"sensitivity_grid": grid,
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
    assert set(handlers) == {"ingest", "backtest", "sensitivity_grid", "trading_cycle", "monitoring"}
