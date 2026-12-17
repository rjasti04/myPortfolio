"""R6, R7 and R15's gate: the job queue, the heartbeat, the scheduler and the loop around them."""

import asyncio
import os
import uuid
from contextlib import asynccontextmanager
from datetime import date, datetime, time, timedelta, timezone
from pathlib import Path

import pytest
import pytest_asyncio
from sqlalchemy import delete, select
from sqlalchemy.dialects import postgresql
from sqlalchemy.exc import IntegrityError

from server.db import quant_worker_grants as qg
from server.db.database import get_db
from server.main import app
from server.models.quant import QuantAlert, QuantDataSnapshot, QuantJob, QuantWorkerHeartbeat
from server.quant_worker import VERSION, child, config, jobs, scheduler
from tests.backend.quant.one_session import SHARED_CONNECTION, OneSessionAtATime

SQLITE = "sqlite+aiosqlite:///:memory:"
# Monday 30 November 2026, 18:40 in New York (EST, UTC-5).
MONDAY_EVENING = datetime(2026, 11, 30, 23, 40, tzinfo=timezone.utc)
# 20:10 New York time: after the default `QUANT_INGEST_AT` (20:00).
MONDAY_NIGHT = datetime(2026, 12, 1, 1, 10, tzinfo=timezone.utc)


def _factory():
    return asynccontextmanager(app.dependency_overrides[get_db])


def _naive(moment: datetime) -> datetime:
    """SQLite returns timestamps naive; compare in UTC."""
    return moment.astimezone(timezone.utc).replace(tzinfo=None) if moment.tzinfo else moment


async def _clean(factory):
    async with factory() as session:
        for model in (QuantWorkerHeartbeat, QuantJob, QuantDataSnapshot, QuantAlert):
            await session.execute(delete(model))
        await session.commit()


@pytest_asyncio.fixture
async def factory(setup_db):
    made = _factory()
    if SHARED_CONNECTION:
        made = OneSessionAtATime(made)
    await _clean(made)
    yield made
    await _clean(made)


async def _snapshot(factory, status, session_date=date(2026, 11, 27)):
    async with factory() as session:
        session.add(QuantDataSnapshot(kind="daily", session_date=session_date, status=status, checksum="0" * 64))
        await session.commit()


async def _enqueue(factory, *kinds, **kwargs):
    async with factory() as session:
        made = [await jobs.enqueue(session, kind, **kwargs) for kind in kinds]
        await session.commit()
    return made


# --- R6 ---------------------------------------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_claim_priority_order(factory):
    await _snapshot(factory, "passed")
    await _enqueue(factory, "sensitivity_grid", "backtest", "trading_cycle")
    claimed = []
    for _ in range(3):
        async with factory() as session:
            job = await jobs.claim_next(session, "w1")
        claimed.append(job)
    assert [job.kind for job in claimed] == ["trading_cycle", "backtest", "sensitivity_grid"]
    assert [job.priority for job in claimed] == [100, 40, 20]
    assert all(job.status == "running" and job.claimed_by == "w1" and job.attempts == 1 for job in claimed)
    assert all(job.claimed_at is not None and job.started_at is not None for job in claimed)
    async with factory() as session:
        assert await jobs.claim_next(session, "w1") is None
        assert set((await session.scalars(select(QuantJob.status))).all()) == {"running"}


def test_claim_statement_locks_and_orders_on_postgresql():
    sql = str(jobs.claim_statement(["ingest", "backtest"]).compile(dialect=postgresql.dialect()))
    assert "FOR UPDATE SKIP LOCKED" in sql
    assert "ORDER BY quant.jobs.priority DESC, quant.jobs.created_at ASC" in sql
    assert "LIMIT" in sql and "quant.jobs.status = " in sql


@pytest.mark.asyncio
async def test_signals_blocked(factory):
    async with factory() as session:
        assert await jobs.signals_blocked(session) == "no data snapshot yet"
    await _snapshot(factory, "passed", date(2026, 11, 26))
    async with factory() as session:
        assert await jobs.signals_blocked(session) is None
    # The newest session decides, whatever came before it.
    await _snapshot(factory, "failed", date(2026, 11, 27))
    async with factory() as session:
        reason = await jobs.signals_blocked(session)
    assert reason is not None and "2026-11-27" in reason and "failed" in reason
    await _snapshot(factory, "passed", date(2026, 11, 30))
    async with factory() as session:
        assert await jobs.signals_blocked(session) is None


@pytest.mark.asyncio
async def test_a_blocked_gate_holds_the_trading_cycle_only(factory):
    await _snapshot(factory, "failed")
    await _enqueue(factory, "trading_cycle", "backtest")
    async with factory() as session:
        assert await jobs.claim_next(session, "w1", kinds=("trading_cycle",)) is None
    async with factory() as session:
        job = await jobs.claim_next(session, "w1")
    assert job.kind == "backtest"
    async with factory() as session:
        assert await jobs.claim_next(session, "w1") is None
        statuses = dict((await session.execute(select(QuantJob.kind, QuantJob.status))).all())
    assert statuses == {"trading_cycle": "queued", "backtest": "running"}


@pytest.mark.asyncio
async def test_preempt_requested(factory):
    await _snapshot(factory, "failed")
    await _enqueue(factory, "trading_cycle", "sensitivity_grid")
    async with factory() as session:
        # A held trading cycle cannot be claimed, so it does not pre-empt a backtest.
        assert await jobs.preempt_requested(session, 40) is False
    await _enqueue(factory, "ingest")
    async with factory() as session:
        assert await jobs.preempt_requested(session, 40) is True
        assert await jobs.preempt_requested(session, 80) is False
        assert await jobs.preempt_requested(session, 40, kinds=("sensitivity_grid",)) is False


@pytest.mark.asyncio
async def test_enqueue_stamps_priority_and_dedupes_active_jobs(factory):
    (job,) = await _enqueue(factory, "ingest", payload={"mode": "daily"}, dedupe_key="ingest:daily:2026-11-30")
    assert (job.priority, job.status, job.payload) == (80, "queued", {"mode": "daily"})
    async with factory() as session:
        with pytest.raises(IntegrityError):
            await jobs.enqueue(session, "ingest", dedupe_key="ingest:daily:2026-11-30")
        await session.rollback()
        with pytest.raises(ValueError):
            await jobs.enqueue(session, "rebalance")


@pytest.mark.asyncio
async def test_finish_and_orphans(factory):
    await _enqueue(factory, "ingest", "backtest", "monitoring")
    claimed = []
    for _ in range(3):
        async with factory() as session:
            claimed.append(await jobs.claim_next(session, "w1"))
    ok, bad, orphan = claimed
    async with factory() as session:
        await jobs.finish(session, ok, result={"rows": 3})
        await jobs.finish(session, bad, error="x" * 5000)
        # Only a running job is finished: a second call changes nothing.
        await jobs.finish(session, ok, error="late")
    async with factory() as session:
        assert await jobs.fail_orphans(session) == 1
    async with factory() as session:
        rows = {row.id: row for row in (await session.scalars(select(QuantJob))).all()}
    assert (rows[ok.id].status, rows[ok.id].result, rows[ok.id].error) == ("succeeded", {"rows": 3}, None)
    assert rows[bad.id].status == "failed" and len(rows[bad.id].error) == jobs.ERROR_MAX_CHARS
    assert rows[orphan.id].status == "failed" and rows[orphan.id].error == jobs.ORPHAN_ERROR
    assert all(row.finished_at is not None for row in rows.values())


# --- R7 ---------------------------------------------------------------------------------------------------------


class Clock:
    def __init__(self, start: datetime):
        self.now = start

    def __call__(self) -> datetime:
        return self.now

    def advance(self, **delta):
        self.now += timedelta(**delta)


@pytest.mark.asyncio
async def test_heartbeat_written(factory):
    clock = Clock(MONDAY_EVENING)
    started = clock()
    status = jobs.WorkerStatus()
    heartbeat = jobs.Heartbeat(factory, "hb-worker", started_at=started, status=status, clock=clock, pid=4242)
    await heartbeat.beat()
    (job,) = await _enqueue(factory, "ingest")
    status.start(child.Running(job=child.ChildJob(id=job.id, kind=job.kind, payload=None), started_at=started,
                               cap_mb=1536, weight="heavy", pid=99))
    clock.advance(seconds=60)
    await heartbeat.beat()
    async with factory() as session:
        rows = (await session.scalars(select(QuantWorkerHeartbeat))).all()
    assert len(rows) == 1
    row = rows[0]
    assert row.worker_id == "hb-worker" and row.pid == 4242 and row.code_version == VERSION
    assert _naive(row.beat_at) == _naive(started + timedelta(seconds=60))
    assert _naive(row.started_at) == _naive(started)
    assert row.current_job_id == job.id and row.state == {"phase": "running", "job_kind": "ingest", "jobs": [{
        "id": str(job.id), "kind": "ingest", "weight": "heavy", "deployment_id": None, "deployment_name": None,
        "started_at": started.isoformat(), "pid": 99, "memory_cap_mb": 1536, "peak_mb": None}]}


@pytest.mark.asyncio
async def test_the_heartbeat_task_beats_until_stopped(factory):
    clock = Clock(MONDAY_EVENING)
    beats = []
    two_beats = asyncio.Event()

    class Counting(jobs.Heartbeat):
        async def beat(self):
            beats.append(self._clock())
            clock.advance(seconds=1)
            await super().beat()
            if len(beats) >= 2:
                two_beats.set()

    stop = asyncio.Event()
    heartbeat = Counting(factory, "task-worker", started_at=clock(), status=jobs.WorkerStatus(), clock=clock,
                         interval=0.01)
    task = asyncio.create_task(heartbeat.run(stop))
    await asyncio.wait_for(two_beats.wait(), 5)
    stop.set()
    await asyncio.wait_for(task, 5)
    async with factory() as session:
        row = (await session.scalars(select(QuantWorkerHeartbeat))).one()
    assert _naive(row.beat_at) >= _naive(MONDAY_EVENING + timedelta(seconds=1))


# --- Scheduler ----------------------------------------------------------------------------------------------------


def test_the_daily_ingest_is_due_on_weekday_evenings_in_new_york():
    at = time(18, 30)
    assert scheduler.daily_ingest_date(MONDAY_EVENING, at) == date(2026, 11, 30)
    assert scheduler.daily_ingest_date(MONDAY_EVENING - timedelta(minutes=20), at) is None  # 18:20 ET
    # Saturday and Sunday evenings: nothing.
    assert scheduler.daily_ingest_date(MONDAY_EVENING - timedelta(days=2), at) is None
    assert scheduler.daily_ingest_date(MONDAY_EVENING - timedelta(days=1), at) is None
    # Summer time: 22:40 UTC is 18:40 EDT.
    assert scheduler.daily_ingest_date(datetime(2026, 7, 1, 22, 40, tzinfo=timezone.utc), at) == date(2026, 7, 1)
    # Past midnight UTC is still the New York evening.
    assert scheduler.daily_ingest_date(datetime(2026, 12, 1, 2, 0, tzinfo=timezone.utc), at) == date(2026, 11, 30)
    assert scheduler.daily_ingest_key(date(2026, 11, 30)) == "ingest:daily:2026-11-30"


def test_a_failed_ingest_is_retried_a_bounded_number_of_times():
    run = scheduler.PriorRun
    now = MONDAY_EVENING
    rules = {"attempts": 3, "retry_after": timedelta(minutes=30)}
    assert scheduler.may_queue([], now, **rules)
    assert not scheduler.may_queue([run("queued", None)], now, **rules)
    assert not scheduler.may_queue([run("succeeded", now)], now, **rules)
    assert not scheduler.may_queue([run("failed", now - timedelta(minutes=10))], now, **rules)
    assert scheduler.may_queue([run("failed", now - timedelta(minutes=31))], now, **rules)
    old = now - timedelta(hours=3)
    assert not scheduler.may_queue([run("failed", old)] * 3, now, **rules)


@pytest.mark.asyncio
async def test_tick_queues_the_daily_ingest_once(factory):
    async with factory() as session:
        queued = await scheduler.tick(session, now=MONDAY_EVENING, ingest_at=time(18, 30))
    assert [(job.kind, job.payload, job.dedupe_key) for job in queued] == [
        ("ingest", {"mode": "daily"}, "ingest:daily:2026-11-30")
    ]
    async with factory() as session:
        assert await scheduler.tick(session, now=MONDAY_EVENING + timedelta(minutes=5), ingest_at=time(18, 30)) == []
        assert await scheduler.tick(session, now=MONDAY_EVENING - timedelta(days=2), ingest_at=time(18, 30)) == []
        assert len((await session.scalars(select(QuantJob))).all()) == 1


@pytest.mark.asyncio
async def test_tick_treats_a_racing_duplicate_as_a_no_op(factory, monkeypatch):
    await _enqueue(factory, "ingest", dedupe_key="ingest:daily:2026-11-30")
    # As if another writer queued it between the scheduler's read and its insert.
    monkeypatch.setattr(scheduler, "may_queue", lambda *args, **kwargs: True)
    async with factory() as session:
        assert await scheduler.tick(session, now=MONDAY_EVENING, ingest_at=time(18, 30)) == []
    async with factory() as session:
        assert len((await session.scalars(select(QuantJob))).all()) == 1


# --- The loop -----------------------------------------------------------------------------------------------------


class FakeLock:
    def __init__(self):
        self.calls = []

    async def acquire(self):
        self.calls.append("acquire")
        return True

    async def alive(self):
        self.calls.append("alive")
        return True

    async def release(self):
        self.calls.append("release")


def _config(**overrides):
    values = {"database_url": SQLITE, "worker_id": "loop-worker", "poll_seconds": 0.01, "heartbeat_seconds": 3600}
    return config.WorkerConfig(**{**values, **overrides})


@pytest.mark.asyncio
async def test_the_loop_runs_a_scheduled_ingest_and_leaves_kinds_without_a_handler(factory):
    from server.quant_worker import __main__ as worker

    (backtest,) = await _enqueue(factory, "backtest")
    async with factory() as session:
        # A job a dead worker left running is failed at start-up.
        session.add(QuantJob(kind="monitoring", priority=60, status="running", attempts=1, claimed_by="old"))
        await session.commit()
    stop = asyncio.Event()
    ran = []

    async def ingest(job):
        ran.append(job.payload)
        stop.set()
        return {"rows": 1}

    lock = FakeLock()
    code = await worker.run(_config(), factory, lock=lock, handlers={"ingest": ingest}, clock=lambda: MONDAY_NIGHT,
                            stop=stop)
    assert code == 0 and ran == [{"mode": "daily"}]
    assert lock.calls[0] == "acquire" and lock.calls[-1] == "release" and "alive" in lock.calls
    async with factory() as session:
        rows = {row.kind: row for row in (await session.scalars(select(QuantJob))).all()}
        beat = (await session.scalars(select(QuantWorkerHeartbeat))).one()
    assert (rows["ingest"].status, rows["ingest"].result) == ("succeeded", {"rows": 1})
    assert rows["ingest"].dedupe_key == "ingest:daily:2026-11-30"
    assert rows["backtest"].id == backtest.id and rows["backtest"].status == "queued"
    assert rows["monitoring"].status == "failed" and rows["monitoring"].error == jobs.ORPHAN_ERROR
    # R119: a stop that ran its course says so in the last beat.
    assert beat.worker_id == "loop-worker" and beat.state == {"phase": "stopped", "job_kind": None, "jobs": []}


@pytest.mark.asyncio
async def test_a_failed_job_stores_a_redacted_error(factory):
    from server.quant_worker import __main__ as worker

    (job,) = await _enqueue(factory, "ingest", payload={"mode": "daily"})
    stop = asyncio.Event()

    async def ingest(_job):
        stop.set()
        raise RuntimeError("GET https://data.nasdaq.com/api/v3/x?api_key=ndl-secret&qopts=1 -> 503 (key ndl-secret)")

    cfg = _config(nasdaq_api_key="ndl-secret")
    # A Saturday: the scheduler queues nothing, so only the queued job runs.
    saturday = MONDAY_EVENING - timedelta(days=2)
    assert await worker.run(cfg, factory, lock=FakeLock(), handlers={"ingest": ingest}, clock=lambda: saturday,
                            stop=stop) == 0
    async with factory() as session:
        row = await session.get(QuantJob, job.id)
    # The type and a fixed sentence: none of the exception's text reaches the row.
    assert row.status == "failed" and row.error == f"RuntimeError: {worker.JOB_FAILED_DETAIL}"
    assert "ndl-secret" not in row.error and "data.nasdaq.com" not in row.error


@pytest.mark.asyncio
async def test_a_rejected_job_stores_its_fixed_reason(factory):
    from server.quant_worker import __main__ as worker
    from server.quant_worker.data import ingest

    (job,) = await _enqueue(factory, "ingest", payload={"mode": "tbill", "path": "/etc/passwd"})
    stop = asyncio.Event()

    async def handler(claimed):
        stop.set()
        return await ingest.run_job(claimed.payload, data_dir=Path("/nonexistent"), api_key="k",
                                    session_factory=factory, code_version="t")

    saturday = MONDAY_EVENING - timedelta(days=2)
    assert await worker.run(_config(), factory, lock=FakeLock(), handlers={"ingest": handler},
                            clock=lambda: saturday, stop=stop) == 0
    async with factory() as session:
        row = await session.get(QuantJob, job.id)
    assert row.status == "failed" and row.error.startswith("JobRejected: ") and "CLI-only" in row.error
    assert "/etc/passwd" not in row.error


def test_the_default_ingest_waits_for_the_vendor():
    """20:00 New York: after SEP/SFP and DAILY publish, and the hour from which
    validation expects the day's session (`VENDOR_READY_TIME`)."""
    from server.quant_worker.data.calendar import VENDOR_READY_TIME

    assert config.DEFAULT_INGEST_AT == time(20, 0) == VENDOR_READY_TIME
    assert config.WorkerConfig(database_url=SQLITE).ingest_at == time(20, 0)
    assert scheduler.daily_ingest_date(MONDAY_EVENING, config.DEFAULT_INGEST_AT) is None  # 18:40 ET: too early
    assert scheduler.daily_ingest_date(MONDAY_NIGHT, config.DEFAULT_INGEST_AT) == date(2026, 11, 30)


@pytest.mark.asyncio
async def test_a_failed_snapshot_fails_its_ingest_job_so_it_is_retried(factory, tmp_path):
    """The failed `data_snapshots` row is written (signals stay blocked), the
    job is `failed` with a fixed-part error, and the scheduler queues the day's
    ingest again 30 minutes later, up to `INGEST_ATTEMPTS`."""
    from server.quant_worker import __main__ as worker
    from server.quant_worker.data import ingest

    stop = asyncio.Event()

    async def handler(claimed):
        stop.set()
        # A daily with no passed snapshot behind it: `no_base_version`, nothing fetched.
        return await ingest.run_job(claimed.payload, data_dir=tmp_path, api_key="ndl-secret",
                                    session_factory=factory, code_version="t", expected_session=date(2026, 11, 30))

    assert await worker.run(_config(nasdaq_api_key="ndl-secret"), factory, lock=FakeLock(),
                            handlers={"ingest": handler}, clock=lambda: MONDAY_NIGHT, stop=stop) == 0
    async with factory() as session:
        (job,) = (await session.scalars(select(QuantJob))).all()
        (snap,) = (await session.scalars(select(QuantDataSnapshot))).all()
        assert await jobs.signals_blocked(session)
    assert snap.status == "failed"
    assert job.dedupe_key == "ingest:daily:2026-11-30" and job.status == "failed" and job.result is None
    assert job.error == (f"IngestFailed: the daily snapshot {snap.id} for 2026-11-30 failed validation "
                         "(blocking: no_base_version, no_price_data)")
    assert "ndl-secret" not in job.error
    # R129, R131: from the job, the failed snapshot is the one incident; the ingest raises no second.
    incidents = await _incidents(factory)
    assert set(incidents) == {"worker:snapshot:daily"}
    alert = incidents["worker:snapshot:daily"]
    assert alert.detail["snapshot_id"] == str(snap.id) and alert.detail["blocking"] == ["no_base_version",
                                                                                        "no_price_data"]
    assert alert.severity == ("P1" if alert.detail["paper_book"] else "P2") and alert.acknowledged_at is None

    async with factory() as session:
        early = MONDAY_NIGHT + timedelta(minutes=10)
        assert await scheduler.tick(session, now=early, ingest_at=config.DEFAULT_INGEST_AT) == []
    async with factory() as session:
        later = MONDAY_NIGHT + scheduler.INGEST_RETRY_AFTER + timedelta(minutes=1)
        queued = await scheduler.tick(session, now=later, ingest_at=config.DEFAULT_INGEST_AT)
    assert [(j.kind, j.dedupe_key) for j in queued] == [("ingest", "ingest:daily:2026-11-30")]


@pytest.mark.asyncio
async def test_enqueue_names_requested_by_only_when_given(factory):
    """The worker's INSERT grant on `jobs` leaves out `requested_by`: its own
    enqueues must not name the column at all, not even as NULL."""
    from sqlalchemy import event

    statements = []
    async with factory() as session:
        engine = session.get_bind()
        sync_engine = getattr(engine, "sync_engine", engine)

        def capture(conn, cursor, statement, parameters, context, executemany):
            if statement.lstrip().upper().startswith("INSERT INTO") and "jobs" in statement:
                statements.append(statement)

        event.listen(sync_engine, "before_cursor_execute", capture)
        try:
            job = await jobs.enqueue(session, "ingest", {"mode": "daily"}, dedupe_key="k1")
            owner = uuid.uuid4()
            asked = await jobs.enqueue(session, "backtest", requested_by=owner)
            await session.commit()
        finally:
            event.remove(sync_engine, "before_cursor_execute", capture)
    def named(statement):
        """The INSERT's target column list (RETURNING, which needs only SELECT, is not it)."""
        return {c.strip().strip('"') for c in statement.split("(", 1)[1].split(")", 1)[0].split(",")}

    assert len(statements) == 2
    assert "requested_by" not in named(statements[0]) and "requested_by" in named(statements[1])
    assert named(statements[0]) <= set(qg.JOB_INSERT_COLUMNS), named(statements[0]) - set(qg.JOB_INSERT_COLUMNS)
    async with factory() as session:
        stored = await session.get(QuantJob, job.id)
        other = await session.get(QuantJob, asked.id)
    assert (stored.kind, stored.status, stored.priority, stored.payload) == ("ingest", "queued", 80, {"mode": "daily"})
    assert stored.requested_by is None and stored.created_at is not None and stored.attempts == 0
    assert other.requested_by == owner


def test_redact_scrubs_configured_secrets_and_query_credentials():
    from server.quant_worker.__main__ import redact

    text = redact("postgresql+asyncpg://quant_worker:pw@db/rj failed; token=abc&x=1", ("pw@db",))
    assert "pw@db" not in text and "token=[redacted]" in text and "x=1" in text


# --- R117-R119: each job in its own process, slots by weight, the heartbeat thread --------------------------------

CHILD = "tests.backend.quant.child_handlers"
SATURDAY_NOON = datetime(2026, 12, 5, 17, 0, tzinfo=timezone.utc)  # nothing is due: the tick queues nothing


async def _job(factory, kind, payload=None):
    async with factory() as session:
        made = await jobs.enqueue(session, kind, payload)
        await session.commit()
    return made


async def _rows(factory):
    async with factory() as session:
        return {row.id: row for row in (await session.scalars(select(QuantJob))).all()}


async def _run_until_done(factory, cfg, count, **kwargs):
    """The worker loop until `count` jobs are finished, then a stop; returns the exit code."""
    from server.quant_worker import __main__ as worker

    stop = asyncio.Event()

    async def watch():
        while True:
            rows = await _rows(factory)
            if sum(row.status in ("succeeded", "failed") for row in rows.values()) >= count:
                stop.set()
                return
            await asyncio.sleep(0.05)

    watcher = asyncio.create_task(watch())
    try:
        return await asyncio.wait_for(worker.run(cfg, factory, lock=FakeLock(), clock=lambda: SATURDAY_NOON,
                                                 stop=stop, **kwargs), 60)
    finally:
        # The watcher ends itself once it sets `stop`. Cancelling it mid-query would invalidate the
        # suite's one StaticPool connection, and the in-memory database with it.
        if not watcher.done():
            watcher.cancel()
        await asyncio.gather(watcher, return_exceptions=True)


@pytest.mark.asyncio
async def test_child_result_and_refusal_round_trip():
    """R117: a child reports its handler's result, a refusal's fixed sentence, a crash as its type
    only (the vendor key in its text never leaves the child's log) and a yield."""
    cfg = _config(nasdaq_api_key="ndl-secret")

    async def outcome(name, payload=None):
        return await child.run_in_child(child.ChildJob(id=uuid.uuid4(), kind="backtest", payload=payload), cfg,
                                        cap_mb=512, handler_path=f"{CHILD}:{name}", sample_seconds=0.05)

    echoed = await outcome("echo", {"a": 1})
    assert echoed.error is None and echoed.result["echo"] == {"a": 1} and echoed.result["pid"] != os.getpid()
    assert (await outcome("refuse")).error == "JobRejected: the payload names no deployment"
    crashed = await outcome("crash")
    assert crashed.error == f"RuntimeError: {child.JOB_FAILED_DETAIL}"
    assert (await outcome("yielded")).yielded is True


@pytest.mark.asyncio
async def test_memory_cap_fails_the_job_not_the_worker(factory):
    """R117: a job past its cap is killed and failed with the cap and its peak; the worker keeps
    claiming, and the next job runs."""
    big = await _job(factory, "backtest", {"mb": 256, "hold": 30})
    after = await _job(factory, "sensitivity_grid", {"x": 1})
    code = await _run_until_done(factory, _config(job_memory_mb=128), 2,
                                 child_handlers={"backtest": f"{CHILD}:allocate", "sensitivity_grid": f"{CHILD}:echo"})
    rows = await _rows(factory)
    assert code == 0
    failed = rows[big.id]
    assert failed.status == "failed" and failed.error.startswith(
        "MemoryCapExceeded: the job's process passed its 128 MB memory cap (peak ")
    assert failed.error.endswith("MB); the worker kept running")
    assert rows[after.id].status == "succeeded" and rows[after.id].result["echo"] == {"x": 1}


@pytest.mark.asyncio
async def test_killed_child_fails_its_job(factory):
    """R117: a child ended by a signal (the kernel's OOM killer sends SIGKILL) fails its job with
    the signal; the worker goes on."""
    killed = await _job(factory, "backtest", {})
    after = await _job(factory, "sensitivity_grid", {"x": 2})
    code = await _run_until_done(factory, _config(), 2,
                                 child_handlers={"backtest": f"{CHILD}:die", "sensitivity_grid": f"{CHILD}:echo"})
    rows = await _rows(factory)
    assert code == 0
    assert rows[killed.id].status == "failed" and rows[killed.id].error == (
        "JobProcessKilled: the job's process was killed by signal 9, most likely out of memory")
    assert rows[after.id].status == "succeeded"


@pytest.mark.asyncio
async def test_a_child_that_cannot_start_fails_its_job_and_alerts(factory, monkeypatch):
    """R117 (security review of 76c972f): a process that cannot start - EAGAIN or ENOMEM when
    memory is tight - fails its job with a fixed sentence and raises its alert; the worker goes on
    and the next job runs. Nothing is left `running`."""
    import errno
    import multiprocessing.context

    real_start, calls = multiprocessing.context.SpawnProcess.start, []

    def start(process):
        calls.append(process.name)
        if len(calls) == 1:
            raise OSError(errno.EAGAIN, "Resource temporarily unavailable")
        return real_start(process)

    monkeypatch.setattr(multiprocessing.context.SpawnProcess, "start", start)
    first = await _job(factory, "backtest", {})
    after = await _job(factory, "sensitivity_grid", {"x": 3})
    code = await _run_until_done(factory, _config(), 2,
                                 child_handlers={"backtest": f"{CHILD}:echo", "sensitivity_grid": f"{CHILD}:echo"})
    rows = await _rows(factory)
    assert code == 0
    assert rows[first.id].status == "failed" and rows[first.id].error == (
        "JobProcessFailed: the worker could not start or follow the job's process (BlockingIOError)")  # EAGAIN
    assert rows[after.id].status == "succeeded"
    alert = (await _incidents(factory))["worker:job_failed:backtest"]
    assert alert.severity == "P2" and alert.acknowledged_at is None


@pytest.mark.asyncio
async def test_an_oversized_or_unreadable_result_fails_its_job(monkeypatch):
    """R117 (security review of 76c972f): the parent reads at most `RESULT_MAX_BYTES` of a child's
    report and kills a child that sends more; a report that does not unpickle fails the job too."""
    import pickle

    monkeypatch.setattr(child, "RESULT_MAX_BYTES", 1024 * 1024)

    async def run(payload, name="oversized"):
        return await child.run_in_child(child.ChildJob(id=uuid.uuid4(), kind="backtest", payload=payload), _config(),
                                        cap_mb=512, handler_path=f"{CHILD}:{name}", sample_seconds=0.05)

    big = await run({"mb": 3})
    assert big.error == "JobResultTooLarge: the job's process reported more than 1 MB" and big.result is None

    def unreadable(data):
        raise pickle.UnpicklingError("garbled")

    monkeypatch.setattr(child.pickle, "loads", unreadable)
    garbled = await run({"a": 1}, name="echo")
    assert garbled.error == ("JobResultUnreadable: the job's process sent a result that could not be read "
                             "(UnpicklingError)")


@pytest.mark.asyncio
async def test_any_failure_to_run_a_job_still_finishes_it(factory, monkeypatch):
    """R117/R131: whatever `run_in_child` raises, `_execute` records the job as failed and alerts,
    rather than leave it `running` until the next start."""
    from server.quant_worker import __main__ as worker

    async def broken(*args, **kwargs):
        raise MemoryError()

    monkeypatch.setattr(child, "run_in_child", broken)
    made = await _job(factory, "backtest", {})
    async with factory() as session:
        claimed = await jobs.claim_next(session, "w", kinds=("backtest",))
    assert claimed is not None and claimed.id == made.id
    await worker._execute(_config(), factory, claimed, jobs.WorkerStatus(), lambda: SATURDAY_NOON)
    row = (await _rows(factory))[made.id]
    assert row.status == "failed" and row.error == (
        "JobProcessFailed: the worker could not start or follow the job's process (MemoryError)")
    assert "worker:job_failed:backtest" in await _incidents(factory)


@pytest.mark.asyncio
async def test_slots_run_one_heavy_beside_one_light_job(factory):
    """R118: a light job (monitoring) runs beside a heavy one; a second heavy job waits for the first."""
    events = []
    heavy_started, light_done = asyncio.Event(), asyncio.Event()

    async def heavy(job):
        events.append(("start", job.kind))
        heavy_started.set()
        if job.kind == "backtest":
            await asyncio.wait_for(light_done.wait(), 10)  # only possible if the light job runs meanwhile
        events.append(("end", job.kind))
        return {}

    async def light(job):
        events.append(("start", job.kind))
        await asyncio.wait_for(heavy_started.wait(), 10)
        events.append(("end", job.kind))
        light_done.set()
        return {}

    for kind in ("backtest", "sensitivity_grid", "monitoring"):
        await _job(factory, kind, {})
    code = await _run_until_done(factory, _config(), 3,
                                 handlers={"backtest": heavy, "sensitivity_grid": heavy, "monitoring": light})
    assert code == 0
    assert events.index(("start", "backtest")) < events.index(("end", "monitoring")) < events.index(("end", "backtest"))
    assert events.index(("end", "backtest")) < events.index(("start", "sensitivity_grid"))


def test_free_kinds_cap_heavy_jobs_and_keep_ingest_apart_from_research():
    """R118: which kinds a free slot may take, given what runs."""
    from server.quant_worker import __main__ as worker

    kinds = ("trading_cycle", "ingest", "monitoring", "backtest", "sensitivity_grid")

    def running(*names):
        return [child.Running(job=child.ChildJob(id=k, kind=name, payload=None), started_at=None, cap_mb=0,
                              weight=child.weight(name)) for k, name in enumerate(names)]

    assert worker.free_kinds(kinds, [], 1) == kinds
    assert worker.free_kinds(kinds, running("backtest"), 1) == ("monitoring",)
    assert worker.free_kinds(kinds, running("monitoring"), 1) == ("trading_cycle", "ingest", "backtest",
                                                                   "sensitivity_grid")
    assert worker.free_kinds(kinds, running("backtest", "monitoring"), 1) == ()
    # With two heavy slots, an ingest still never runs beside research, nor research beside an ingest.
    assert worker.free_kinds(kinds, running("sensitivity_grid"), 2) == ("trading_cycle", "monitoring", "backtest",
                                                                        "sensitivity_grid")
    assert worker.free_kinds(kinds, running("ingest"), 2) == ("trading_cycle", "monitoring")
    assert worker.free_kinds(kinds, running("trading_cycle"), 2) == ("trading_cycle", "ingest", "monitoring",
                                                                     "backtest", "sensitivity_grid")
    assert {k for k in kinds if child.weight(k) == "light"} == {"monitoring"}
    # R138: a broker check waits out a trading cycle - they share the paper account's rate budget.
    kinds += ("broker_check",)
    assert worker.free_kinds(kinds, running("trading_cycle"), 2) == ("trading_cycle", "ingest", "monitoring",
                                                                     "backtest", "sensitivity_grid")
    assert worker.free_kinds(kinds, running("backtest"), 2) == ("trading_cycle", "monitoring", "backtest",
                                                                "sensitivity_grid", "broker_check")
    assert worker.free_kinds(kinds, running("broker_check"), 1) == ("trading_cycle", "ingest", "backtest",
                                                                     "sensitivity_grid")


@pytest.mark.asyncio
async def test_heartbeat_beats_while_the_loop_is_blocked(tmp_path):
    """R119: the heartbeat thread keeps beating while this thread - the worker loop's - is blocked,
    with its own loop and engine; its last beat after a clean stop says `stopped`."""
    import time as clock_time

    from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

    from server.db.schemas import HUNTER_SCHEMA, QUANT_SCHEMA
    from server.quant_worker import db

    url = f"sqlite+aiosqlite:///{tmp_path / 'beat.db'}"

    def make():
        engine = create_async_engine(url).execution_options(schema_translate_map={QUANT_SCHEMA: None,
                                                                                    HUNTER_SCHEMA: None})
        return async_sessionmaker(bind=engine, expire_on_commit=False)

    setup = make()
    async with setup.kw["bind"].begin() as conn:
        await conn.run_sync(QuantWorkerHeartbeat.__table__.create)
    status = jobs.WorkerStatus()
    status.start(child.Running(job=child.ChildJob(id=uuid.uuid4(), kind="backtest", payload=None),
                               started_at=MONDAY_EVENING, cap_mb=1536, deployment_name="init"))
    heartbeat = jobs.Heartbeat(None, "thread-worker", started_at=MONDAY_EVENING, status=status, interval=0.05)
    beater = jobs.HeartbeatThread(heartbeat, make, db.dispose)
    beater.start()
    clock_time.sleep(0.6)  # noqa: ASYNC251 - blocking the loop on purpose: a task on it could not beat now
    assert beater.beats >= 4
    async with setup() as session:
        row = (await session.scalars(select(QuantWorkerHeartbeat))).one()
    assert row.state["phase"] == "running" and row.state["jobs"][0]["deployment_name"] == "init"
    status.clear()
    status.stopped = True
    await asyncio.to_thread(beater.stop)
    async with setup() as session:
        row = (await session.scalars(select(QuantWorkerHeartbeat))).one()
    assert row.state == {"phase": "stopped", "job_kind": None, "jobs": []}
    await db.dispose(setup)


@pytest.mark.asyncio
async def test_a_crash_does_not_mark_the_worker_stopped(factory):
    """R119: only a stop that ran its course writes `stopped`; a loop that died leaves the last
    beat as it was, so the next start can tell (R130)."""
    from server.quant_worker import __main__ as worker

    class Broken(FakeLock):
        async def alive(self):
            raise RuntimeError("the database went away")

    with pytest.raises(RuntimeError):
        await worker.run(_config(), factory, lock=Broken(), handlers={}, clock=lambda: SATURDAY_NOON)
    async with factory() as session:
        beat = (await session.scalars(select(QuantWorkerHeartbeat))).one()
    assert beat.state["phase"] == "idle"


def test_every_job_kind_has_a_child_handler():
    from server.models.quant._base import JOB_KINDS

    assert set(child.HANDLERS) == set(JOB_KINDS)
    for path in child.HANDLERS.values():
        assert callable(child.resolve(path))
    # R138: the broker check only reads the broker and writes four columns - a light job beside the heavy one.
    assert child.weight("broker_check") == "light" and child.HEAVY_KINDS.isdisjoint(child.LIGHT_KINDS)
    assert child.HEAVY_KINDS | child.LIGHT_KINDS == set(JOB_KINDS)


# --- R130, R131: the worker's own incidents ----------------------------------------------------------------------


async def _incidents(factory):
    async with factory() as session:
        return {row.incident_key: row for row in (await session.scalars(select(QuantAlert))).all()}


async def _seed_beat(factory, phase, *, worker_id="old-worker"):
    at = SATURDAY_NOON - timedelta(hours=1)
    async with factory() as session:
        session.add(QuantWorkerHeartbeat(worker_id=worker_id, beat_at=at, started_at=at - timedelta(hours=5),
                                         state={"phase": phase, "job_kind": None, "jobs": []}))
        await session.commit()
    return at


async def _seed_running(factory, kind, *, claimed_by="old-worker"):
    async with factory() as session:
        job = QuantJob(kind=kind, priority=60, status="running", attempts=1, claimed_by=claimed_by,
                       started_at=SATURDAY_NOON - timedelta(hours=2))
        session.add(job)
        await session.commit()
        return job.id


async def _start_then_stop(factory, handlers=None):
    """Start-up only: `stop` is set before the first claim."""
    from server.quant_worker import __main__ as worker

    stop = asyncio.Event()
    stop.set()
    return await worker.run(_config(), factory, lock=FakeLock(), handlers=handlers or {}, clock=lambda: SATURDAY_NOON,
                            stop=stop)


def _unacknowledged(rows):
    assert all(row.acknowledged_at is None and row.acknowledged_by is None for row in rows)


@pytest.mark.asyncio
@pytest.mark.parametrize("case", ["died_mid_job", "crashed_idle"])
async def test_unclean_restart_raises_an_alert(factory, case):
    """R130: a start that finds the last beat not `stopped`, or jobs left running, raises the P2
    `worker:restart` with the previous start, last beat and abandoned job ids; each abandoned job
    raises its own R131 incident. Nothing acknowledges either."""
    from server.quant_worker import __main__ as worker
    from server.quant_worker import incidents

    if case == "died_mid_job":
        beat_at = await _seed_beat(factory, "running")
        abandoned = await _seed_running(factory, "backtest")
        previous_worker, phase = "old-worker", "running"
    else:
        class Broken(FakeLock):
            async def alive(self):
                raise RuntimeError("the database went away")

        with pytest.raises(RuntimeError):  # R119: a crash leaves the last running phase
            await worker.run(_config(), factory, lock=Broken(), handlers={}, clock=lambda: SATURDAY_NOON)
        assert await _incidents(factory) == {}  # the first start found nothing behind it
        beat_at, abandoned = SATURDAY_NOON, None
        previous_worker, phase = "loop-worker", "idle"

    assert await _start_then_stop(factory) == 0
    found = await _incidents(factory)
    restart = found.pop(incidents.RESTART_INCIDENT)
    assert (restart.severity, restart.kind, restart.source, restart.occurrences) == (
        "P2", "worker_restarted", "worker", 1)
    detail = restart.detail
    assert detail["worker_id"] == "loop-worker" and detail["previous_worker_id"] == previous_worker
    assert detail["last_phase"] == phase and detail["last_beat_at"].startswith(_naive(beat_at).isoformat())
    assert detail["previous_started_at"] is not None
    if abandoned is None:
        assert (detail["abandoned_jobs"], detail["abandoned_job_ids"]) == (0, [])
        assert restart.title == "The Quant worker restarted after an unclean stop"
        assert found == {}
    else:
        assert (detail["abandoned_jobs"], detail["abandoned_job_ids"]) == (1, [str(abandoned)])
        assert restart.title.endswith("; 1 job(s) it was running were failed")
        failed = found.pop("worker:job_failed:backtest")
        assert (failed.severity, failed.detail["job_id"], failed.detail["error"]) == (
            "P2", str(abandoned), jobs.ORPHAN_ERROR)
        assert found == {}
        _unacknowledged([failed])
    _unacknowledged([restart])


@pytest.mark.asyncio
@pytest.mark.parametrize("phase", ["stopped", None])
async def test_clean_restart_raises_none(factory, phase):
    """R130: after a stop that ran its course - or on a first start, with no beat at all - a start
    raises nothing, and nor does the next one."""
    if phase is not None:
        await _seed_beat(factory, phase)
    assert await _start_then_stop(factory) == 0
    assert await _start_then_stop(factory) == 0  # the first start's own clean stop
    assert await _incidents(factory) == {}


FAILED_JOB_CASES = {
    # case: (job kind, what the handler raises, incident key, severity, alert kind)
    "cycle": ("trading_cycle", RuntimeError("cycle broke: key sk-live-123"), "worker:job_failed:trading_cycle", "P1",
              "job_failed"),
    "refusal": ("backtest", jobs.JobRejected("the payload names no deployment"), "worker:job_refused:backtest", "P3",
                "job_refused"),
    # A refused cycle is a day's paper cycle that did not run: not left to the evening digest.
    "cycle_refusal": ("trading_cycle", jobs.JobRejected("the cycle's session is not a trading day"),
                      "worker:job_refused:trading_cycle", "P2", "job_refused"),
    "crash": ("backtest", RuntimeError("GET https://data.nasdaq.com/x?api_key=sk-live-123"),
              "worker:job_failed:backtest", "P2", "job_failed"),
    "abandoned": ("monitoring", None, "worker:job_failed:monitoring", "P2", "job_failed"),
}


@pytest.mark.asyncio
@pytest.mark.parametrize("case", list(FAILED_JOB_CASES))
async def test_failed_job_raises_an_alert(factory, case):
    """R131: a failed job raises `worker:job_failed:<kind>` - P1 for a trading cycle, else P2 - and a
    refusal `worker:job_refused:<kind>` - P2 for a trading cycle, else P3 - with the job id and the
    job's stored (redacted) error; a job a dead worker left running raises it at the next start."""
    from server.quant_worker import __main__ as worker

    kind, raised, key, severity, alert_kind = FAILED_JOB_CASES[case]
    if raised is None:
        job_id = await _seed_running(factory, kind)
        assert await _start_then_stop(factory) == 0
    else:
        if kind == "trading_cycle":
            await _snapshot(factory, "passed")  # the gate holds a cycle without one
        job_id = (await _job(factory, kind)).id
        stop = asyncio.Event()

        async def handler(_job):
            stop.set()
            raise raised

        assert await worker.run(_config(), factory, lock=FakeLock(), handlers={kind: handler},
                                clock=lambda: SATURDAY_NOON, stop=stop) == 0
    row = (await _rows(factory))[job_id]
    assert row.status == "failed"
    found = await _incidents(factory)
    alert = found[key]
    assert (alert.severity, alert.kind, alert.source, alert.occurrences) == (severity, alert_kind, "worker", 1)
    assert alert.detail["job_id"] == str(job_id) and alert.detail["kind"] == kind
    assert alert.detail["error"] == row.error and alert.detail["deployment_id"] is None
    assert alert.title == f"A {kind} job {'was refused' if alert_kind == 'job_refused' else 'failed'}"
    # The stored error is already the fixed sentence: the exception's own text never reaches the alert.
    assert "sk-live-123" not in str(alert.detail) and "data.nasdaq.com" not in str(alert.detail)
    _unacknowledged(found.values())
    if case != "abandoned":
        assert set(found) == {key}  # a clean start behind it: no restart incident


@pytest.mark.asyncio
async def test_a_job_incident_names_its_deployment_and_keeps_to_it(factory):
    """R131: a bump keeps the title an incident opened with, so a title that names a deployment has
    a key that does too - one deployment's failures never reopen as another's. An abandoned job's
    incident names its deployment the same way."""
    from server.models.quant import QuantDeployment
    from server.quant_worker import incidents

    alpha, beta = uuid.uuid4(), uuid.uuid4()
    async with factory() as session:
        for dep_id, name in ((alpha, "Alpha"), (beta, "Beta")):
            session.add(QuantDeployment(id=dep_id, template="sma_timing", name=name, universe_kind="preset",
                                        universe_preset="us_stocks_rule", schedule="daily"))
        await session.commit()
    try:
        for dep_id, name in ((alpha, "Alpha"), (beta, "Beta"), (alpha, "Alpha")):
            assert await incidents.job_failed(factory, job_id=uuid.uuid4(), kind="trading_cycle",
                                              error="RuntimeError: x", deployment_id=dep_id, deployment_name=name,
                                              now=SATURDAY_NOON)
        found = await _incidents(factory)
        a, b = found[f"worker:job_failed:trading_cycle:{alpha}"], found[f"worker:job_failed:trading_cycle:{beta}"]
        assert (a.title, a.occurrences, a.severity) == ("A trading_cycle job for Alpha failed", 2, "P1")
        assert (b.title, b.occurrences, b.detail["deployment_name"]) == ("A trading_cycle job for Beta failed", 1, "Beta")
        assert len(found) == 2

        abandoned = await _seed_running(factory, "backtest")
        async with factory() as session:
            row = await session.get(QuantJob, abandoned)
            row.deployment_id = beta
            await session.commit()
        previous = await incidents.previous_run(factory)
        assert [(job.id, job.deployment_name) for job in previous.abandoned] == [(abandoned, "Beta")]
        assert await incidents.after_restart(factory, previous, worker_id="loop-worker", now=SATURDAY_NOON)
        orphan = (await _incidents(factory))[f"worker:job_failed:backtest:{beta}"]
        assert orphan.title == "A backtest job for Beta failed" and orphan.detail["error"] == jobs.ORPHAN_ERROR
    finally:
        async with factory() as session:
            await session.execute(delete(QuantJob))
            await session.execute(delete(QuantDeployment).where(QuantDeployment.id.in_([alpha, beta])))
            await session.commit()


@pytest.mark.asyncio
async def test_a_start_up_read_that_fails_raises_nothing():
    """R130 is best effort: when the previous run cannot be read, the start goes on and nothing is raised."""
    from server.quant_worker import incidents

    class Broken:
        async def __aenter__(self):
            raise RuntimeError("the database went away")

        async def __aexit__(self, *exc):
            return None

    assert await incidents.previous_run(lambda: Broken()) is None
    assert await incidents.after_restart(lambda: Broken(), None, worker_id="w") is False
