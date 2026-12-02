"""PR 4's planners (`scheduler.py`, contract Q10), the run loop's market clock and the `cycle` CLI (Q14).

Monday 30 November 2026 is a full session; Friday 27 November, the day after Thanksgiving, closes at
13:00 (the broker's clock says so; the NYSE calendar fallback does not know half-days), and Thursday
26 November is a holiday. New York is on EST (UTC-5) throughout.
"""

import argparse
import asyncio
import json
import sys
import types
import uuid
from datetime import date, datetime, time, timedelta, timezone

import pytest
import pytest_asyncio
from sqlalchemy import select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from sqlalchemy.pool import StaticPool

from server.db.schemas import HUNTER_SCHEMA, QUANT_SCHEMA
from server.models import Base
from server.models.quant import QuantDataSnapshot, QuantDeployment, QuantDeploymentRisk, QuantJob
from server.quant_worker import VERSION, config, guard, jobs, scheduler
from server.quant_worker.broker.base import MarketClock

NY = scheduler.NEW_YORK
MONDAY = date(2026, 11, 30)
HALF_DAY = date(2026, 11, 27)
THANKSGIVING = date(2026, 11, 26)
SATURDAY = date(2026, 11, 28)
# Keep the daily ingest out of the way: due only from 23:59.
INGEST_AT = time(23, 59)


def at(day: date, hh: int, mm: int = 0) -> datetime:
    return datetime.combine(day, time(hh, mm), NY).astimezone(timezone.utc)


def half_day_clock(now_hh: int, now_mm: int = 0, *, is_open: bool) -> MarketClock:
    """Alpaca's clock on the half-day: before the open both next times are today's; while open,
    `next_open` is Monday's; after the close both are Monday's."""
    stamp = at(HALF_DAY, now_hh, now_mm)
    monday_open, monday_close = at(MONDAY, 9, 30), at(MONDAY, 16)
    if stamp < at(HALF_DAY, 9, 30):
        return MarketClock(stamp, False, at(HALF_DAY, 9, 30), at(HALF_DAY, 13))
    if is_open:
        return MarketClock(stamp, True, monday_open, at(HALF_DAY, 13))
    return MarketClock(stamp, False, monday_open, monday_close)


@pytest_asyncio.fixture
async def quant_db():
    engine = create_async_engine(
        "sqlite+aiosqlite://", poolclass=StaticPool, connect_args={"check_same_thread": False}
    ).execution_options(schema_translate_map={HUNTER_SCHEMA: None, QUANT_SCHEMA: None})
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    yield async_sessionmaker(engine, expire_on_commit=False)
    await engine.dispose()


async def _deployment(factory, *, status="paper", mode="paper", stop_check=None, name=None):
    deployment_id = uuid.uuid4()
    async with factory() as session:
        session.add(QuantDeployment(id=deployment_id, template="sma_timing", name=name or str(deployment_id),
                                    status=status, mode=mode, universe_kind="custom", schedule="monthly"))
        await session.flush()
        if stop_check is not None:
            session.add(QuantDeploymentRisk(deployment_id=deployment_id, stop_check=stop_check))
        await session.commit()
    return deployment_id


async def _snapshot(factory, session_date, status="passed", kind="daily"):
    async with factory() as session:
        session.add(QuantDataSnapshot(kind=kind, session_date=session_date, status=status, checksum="0" * 64))
        await session.commit()


async def _prior_job(factory, key, status, finished_at=None, kind="trading_cycle"):
    async with factory() as session:
        session.add(QuantJob(kind=kind, priority=100, status=status, dedupe_key=key, attempts=1,
                             finished_at=finished_at))
        await session.commit()


async def _tick(factory, now, market=None):
    async with factory() as session:
        queued = await scheduler.tick(session, now=now, ingest_at=INGEST_AT, market=market)
    return [(job.kind, job.payload, job.dedupe_key) for job in queued]


def _keys(queued):
    return [key for _, _, key in queued]


# --- session hours --------------------------------------------------------------------------------------------------


def test_session_hours_from_the_calendar_and_the_broker_clock():
    hours = scheduler.session_hours(at(MONDAY, 8))
    assert (hours.day, hours.open, hours.close) == (MONDAY, at(MONDAY, 9, 30), at(MONDAY, 16))
    assert scheduler.session_hours(at(SATURDAY, 11)) is None
    assert scheduler.session_hours(at(THANKSGIVING, 11)) is None
    # The calendar does not know the half-day; the broker does.
    assert scheduler.session_hours(at(HALF_DAY, 11)).close == at(HALF_DAY, 16)
    before = scheduler.session_hours(at(HALF_DAY, 9), half_day_clock(9, 0, is_open=False))
    assert (before.open, before.close) == (at(HALF_DAY, 9, 30), at(HALF_DAY, 13))
    during = scheduler.session_hours(at(HALF_DAY, 11), half_day_clock(11, 0, is_open=True))
    assert (during.open, during.close) == (at(HALF_DAY, 9, 30), at(HALF_DAY, 13))
    # Read after the close: no session is left today, whatever the calendar says.
    assert scheduler.session_hours(at(HALF_DAY, 13, 30), half_day_clock(13, 30, is_open=False)) is None
    # A clock read on another day says nothing about today: the calendar decides.
    stale = MarketClock(at(MONDAY - timedelta(days=7), 12), True, at(MONDAY - timedelta(days=6), 9, 30),
                        at(MONDAY - timedelta(days=7), 16))
    assert scheduler.session_hours(at(MONDAY, 10), stale).close == at(MONDAY, 16)
    # Summer time: 13:30 UTC is 09:30 EDT.
    july = scheduler.session_hours(datetime(2026, 7, 1, 13, 0, tzinfo=timezone.utc))
    assert july.open == datetime(2026, 7, 1, 13, 30, tzinfo=timezone.utc)


def test_intraday_slots_and_month_ends():
    hours = scheduler.session_hours(at(MONDAY, 8))
    assert scheduler.intraday_slot(at(MONDAY, 9, 41), hours) is None
    assert scheduler.intraday_slot(at(MONDAY, 9, 42), hours) == at(MONDAY, 9, 42)
    assert scheduler.intraday_slot(at(MONDAY, 9, 43), hours) == at(MONDAY, 9, 42)
    assert scheduler.intraday_slot(at(MONDAY, 15, 43), hours) == at(MONDAY, 15, 42)  # close - 17 min = 15:43
    assert scheduler.intraday_slot(at(MONDAY, 15, 44), hours) is None
    assert scheduler.last_session_of_month(2026, 11) == date(2026, 11, 30)
    assert scheduler.last_session_of_month(2026, 10) == date(2026, 10, 30)  # the 31st is a Saturday
    assert scheduler.last_session_of_month(2027, 12) == date(2027, 12, 31)
    assert scheduler.cycle_key("post_close", MONDAY) == "cycle:post_close:2026-11-30"
    assert scheduler.monitoring_key("2026-11") == "monitoring:2026-11"


# --- planners ------------------------------------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_nothing_trading_is_planned_while_no_deployment_runs(quant_db):
    await _deployment(quant_db, status="draft", mode="shadow", stop_check="intraday")
    await _deployment(quant_db, status="stopped", mode="paper", stop_check="intraday")
    await _snapshot(quant_db, MONDAY)
    await _prior_job(quant_db, "cycle:post_close:2026-10-30", "succeeded")
    for now in (at(MONDAY, 9, 42), at(MONDAY, 15, 45), at(MONDAY, 21)):
        assert await _tick(quant_db, now) == []
    # The daily ingest is not trading: it is still planned.
    async with quant_db() as session:
        queued = await scheduler.tick(session, now=at(MONDAY, 21), ingest_at=time(18, 30))
    assert [job.dedupe_key for job in queued] == ["ingest:daily:2026-11-30"]


@pytest.mark.asyncio
async def test_protective_at_open_plus_ten_and_retried(quant_db):
    await _deployment(quant_db, status="shadow", mode="shadow")
    assert await _tick(quant_db, at(MONDAY, 9, 39)) == []
    queued = await _tick(quant_db, at(MONDAY, 9, 40))
    assert queued == [("trading_cycle", {"kind": "protective", "session_date": "2026-11-30", "dry_run": False},
                       "cycle:protective:2026-11-30")]
    assert await _tick(quant_db, at(MONDAY, 9, 41)) == []  # deduped while queued
    async with quant_db() as session:
        job = (await session.scalars(select(QuantJob))).one()
        job.status, job.finished_at = "failed", at(MONDAY, 9, 45)
        await session.commit()
    assert await _tick(quant_db, at(MONDAY, 9, 50)) == []  # 10 minutes after the failure, not 5
    assert _keys(await _tick(quant_db, at(MONDAY, 9, 55))) == ["cycle:protective:2026-11-30"]
    # Not on a weekend or a holiday, and not after the close.
    assert await _tick(quant_db, at(SATURDAY, 9, 40)) == []
    assert await _tick(quant_db, at(THANKSGIVING, 9, 40)) == []
    assert await _tick(quant_db, at(MONDAY + timedelta(days=1), 16, 5)) == []


@pytest.mark.asyncio
async def test_rebalance_at_close_minus_fifteen_never_retried(quant_db):
    await _deployment(quant_db, status="paper", mode="paper")
    assert "cycle:rebalance:2026-11-30" not in _keys(await _tick(quant_db, at(MONDAY, 15, 44)))
    queued = await _tick(quant_db, at(MONDAY, 15, 45))
    assert ("trading_cycle", {"kind": "rebalance", "session_date": "2026-11-30", "dry_run": False},
            "cycle:rebalance:2026-11-30") in queued
    async with quant_db() as session:
        job = (await session.scalars(select(QuantJob).where(QuantJob.dedupe_key == "cycle:rebalance:2026-11-30"))).one()
        job.status, job.finished_at = "failed", at(MONDAY, 15, 46)
        await session.commit()
    # C3: a failed rebalance skips the day, however long the window stays open.
    assert "cycle:rebalance:2026-11-30" not in _keys(await _tick(quant_db, at(MONDAY, 15, 59)))
    # A worker that wakes after the close sends no stale rebalance.
    tuesday = MONDAY + timedelta(days=1)
    assert "cycle:rebalance:2026-12-01" not in _keys(await _tick(quant_db, at(tuesday, 16, 1)))


@pytest.mark.asyncio
async def test_a_half_day_moves_the_rebalance_when_the_broker_says_so(quant_db):
    await _deployment(quant_db, status="paper", mode="paper")
    # Without the broker's clock the half-day looks like a full day: nothing at 12:45.
    assert "cycle:rebalance:2026-11-27" not in _keys(await _tick(quant_db, at(HALF_DAY, 12, 45)))
    queued = await _tick(quant_db, at(HALF_DAY, 12, 45), half_day_clock(12, 40, is_open=True))
    assert "cycle:rebalance:2026-11-27" in _keys(queued)


@pytest.mark.asyncio
async def test_after_a_half_day_close_nothing_intraday_is_planned(quant_db):
    await _deployment(quant_db, status="paper", mode="paper", stop_check="intraday")
    closed = half_day_clock(13, 30, is_open=False)
    assert await _tick(quant_db, at(HALF_DAY, 15, 45), closed) == []  # the calendar's 15:45 rebalance: not today
    assert await _tick(quant_db, at(HALF_DAY, 14, 0), closed) == []


@pytest.mark.asyncio
async def test_intraday_only_with_an_intraday_stop_in_the_paper_book(quant_db):
    shadow = await _deployment(quant_db, status="shadow", mode="shadow", stop_check="intraday")
    await _deployment(quant_db, status="paper", mode="paper", stop_check="close")

    def intraday(queued):
        return [(payload["kind"], key) for kind, payload, key in queued if payload["kind"].startswith("intraday")]

    assert intraday(await _tick(quant_db, at(MONDAY, 9, 42))) == []  # shadow's intraday stop does not count
    async with quant_db() as session:
        await session.delete(await session.get(QuantDeploymentRisk, shadow))
        await session.commit()
    paused = await _deployment(quant_db, status="paused", mode="paper", stop_check="intraday")
    assert intraday(await _tick(quant_db, at(MONDAY, 9, 44))) == [("intraday:0944", "cycle:intraday:0944:2026-11-30")]
    assert intraday(await _tick(quant_db, at(MONDAY, 9, 45))) == []  # same slot
    assert intraday(await _tick(quant_db, at(MONDAY, 9, 46))) == [("intraday:0946", "cycle:intraday:0946:2026-11-30")]
    assert intraday(await _tick(quant_db, at(MONDAY, 9, 41))) == []  # before open + 12 min
    assert intraday(await _tick(quant_db, at(MONDAY, 15, 43))) == [("intraday:1542", "cycle:intraday:1542:2026-11-30")]
    assert intraday(await _tick(quant_db, at(MONDAY, 15, 44))) == []  # after close - 17 min
    # A failed slot is not retried: the next one supersedes it.
    async with quant_db() as session:
        job = (await session.scalars(select(QuantJob).where(
            QuantJob.dedupe_key == "cycle:intraday:0946:2026-11-30"))).one()
        job.status, job.finished_at = "failed", at(MONDAY, 9, 46)
        await session.commit()
    assert intraday(await _tick(quant_db, at(MONDAY, 9, 47))) == []
    # Paper book means `paper`, or `paused` with mode `paper` (Q4): this one counts as well.
    async with quant_db() as session:
        assert (await scheduler.running_book(session)).intraday_stops
        assert await scheduler.paper_book_running(session)
        (await session.get(QuantDeployment, paused)).mode = "shadow"
        await session.commit()
        assert not (await scheduler.running_book(session)).intraday_stops


@pytest.mark.asyncio
async def test_post_close_once_the_snapshot_passed_with_three_attempts(quant_db):
    await _deployment(quant_db, status="shadow", mode="shadow")
    await _snapshot(quant_db, MONDAY, status="failed")
    assert "cycle:post_close:2026-11-30" not in _keys(await _tick(quant_db, at(MONDAY, 20, 30)))
    await _snapshot(quant_db, MONDAY, kind="tbill")  # not the daily kind
    assert "cycle:post_close:2026-11-30" not in _keys(await _tick(quant_db, at(MONDAY, 20, 31)))
    await _snapshot(quant_db, MONDAY)
    queued = await _tick(quant_db, at(MONDAY, 20, 32))
    assert queued == [("trading_cycle", {"kind": "post_close", "session_date": "2026-11-30", "dry_run": False},
                       "cycle:post_close:2026-11-30")]
    key = "cycle:post_close:2026-11-30"
    async with quant_db() as session:
        job = (await session.scalars(select(QuantJob).where(QuantJob.dedupe_key == key))).one()
        job.status, job.finished_at = "failed", at(MONDAY, 20, 35)
        await session.commit()
    assert key not in _keys(await _tick(quant_db, at(MONDAY, 20, 40)))
    assert key in _keys(await _tick(quant_db, at(MONDAY, 20, 45)))
    async with quant_db() as session:
        for job in (await session.scalars(select(QuantJob).where(QuantJob.dedupe_key == key))).all():
            job.status, job.finished_at = "failed", at(MONDAY, 20, 50)
        await session.commit()
    await _prior_job(quant_db, key, "failed", at(MONDAY, 20, 50))
    assert key not in _keys(await _tick(quant_db, at(MONDAY, 23)))  # three failures: no fourth


@pytest.mark.asyncio
async def test_post_close_for_the_previous_session_only(quant_db):
    await _deployment(quant_db, status="paper", mode="paper")
    await _snapshot(quant_db, HALF_DAY)
    await _snapshot(quant_db, date(2026, 11, 25))  # Wednesday: two sessions back, never replayed
    assert _keys(await _tick(quant_db, at(SATURDAY, 10))) == ["cycle:post_close:2026-11-27"]
    assert await _tick(quant_db, at(MONDAY, 8)) == []  # queued already
    await _prior_job(quant_db, "cycle:post_close:2026-11-27", "succeeded")
    async with quant_db() as session:
        keys = [k for (k,) in await session.execute(select(QuantJob.dedupe_key))]
    assert "cycle:post_close:2026-11-25" not in keys


@pytest.mark.asyncio
async def test_monitoring_after_the_months_last_post_close(quant_db):
    await _deployment(quant_db, status="paper", mode="paper")
    await _prior_job(quant_db, "cycle:post_close:2026-11-27", "succeeded")  # not the month's last session
    assert "monitoring:2026-11" not in _keys(await _tick(quant_db, at(MONDAY, 21)))
    await _prior_job(quant_db, "cycle:post_close:2026-11-30", "failed", at(MONDAY, 20))
    assert "monitoring:2026-11" not in _keys(await _tick(quant_db, at(MONDAY, 21, 1)))
    await _prior_job(quant_db, "cycle:post_close:2026-11-30", "succeeded")
    queued = await _tick(quant_db, at(MONDAY, 21, 2))
    assert ("monitoring", {"month": "2026-11"}, "monitoring:2026-11") in queued
    assert "monitoring:2026-11" not in _keys(await _tick(quant_db, at(MONDAY, 21, 3)))  # deduped
    # Picked up the next morning too, if the evening missed it - but only once.
    async with quant_db() as session:
        job = (await session.scalars(select(QuantJob).where(QuantJob.kind == "monitoring"))).one()
        job.status, job.finished_at = "succeeded", at(MONDAY, 21, 5)
        await session.commit()
    assert "monitoring:2026-11" not in _keys(await _tick(quant_db, at(MONDAY + timedelta(days=1), 9)))


# --- the run loop's market clock -----------------------------------------------------------------------------------


class FakeBroker:
    def __init__(self, clocks):
        self.clocks = list(clocks)
        self.calls = 0
        self.closed = False

    async def clock(self):
        self.calls += 1
        value = self.clocks.pop(0)
        if isinstance(value, Exception):
            raise value
        return value

    async def aclose(self):
        self.closed = True


def _armed(**overrides):
    values = {"database_url": "sqlite+aiosqlite://", "paper_trading_enabled": True, "alpaca_key_id": "kid",
              "alpaca_secret_key": "secret-not-logged"}
    return config.WorkerConfig(**{**values, **overrides})


@pytest.mark.asyncio
async def test_market_clocks_build_a_broker_only_for_the_paper_book_and_cache_the_clock(quant_db, caplog):
    from server.quant_worker import __main__ as worker

    made = []
    first = half_day_clock(9, 0, is_open=False)
    broker = FakeBroker([first, RuntimeError("secret-not-logged"), half_day_clock(11, 0, is_open=True)])

    def make(cfg):
        made.append(cfg)
        return broker

    # Not armed: never a database read, never a build.
    assert await worker.MarketClocks(config.WorkerConfig(database_url="x"), make_broker=make).get(None, at(MONDAY, 9)) is None
    clocks = worker.MarketClocks(_armed(), make_broker=make)
    await _deployment(quant_db, status="shadow", mode="shadow")
    assert await clocks.get(quant_db, at(HALF_DAY, 9)) is None and made == []  # shadow only: no client (R56)
    await _deployment(quant_db, status="paper", mode="paper")
    assert await clocks.get(quant_db, at(HALF_DAY, 9)) is first and len(made) == 1
    assert await clocks.get(quant_db, at(HALF_DAY, 9, 29)) is first and broker.calls == 1  # cached
    assert await clocks.get(quant_db, at(HALF_DAY, 9, 30)) is first and broker.calls == 2  # failed: keeps the last
    assert "RuntimeError" in caplog.text and "secret-not-logged" not in caplog.text
    assert (await clocks.get(quant_db, at(HALF_DAY, 10))).is_open and broker.calls == 3
    await clocks.aclose()
    assert broker.closed and len(made) == 1

    # A factory that answers None (paper trading off in fact) is retried after the refresh, not every poll.
    nothing = []
    lazy = worker.MarketClocks(_armed(), make_broker=lambda cfg: nothing.append(cfg))
    assert await lazy.get(quant_db, at(MONDAY, 9)) is None
    assert await lazy.get(quant_db, at(MONDAY, 9, 10)) is None and len(nothing) == 1
    assert await lazy.get(quant_db, at(MONDAY, 9, 31)) is None and len(nothing) == 2
    await lazy.aclose()


# --- handlers and the `cycle` CLI ----------------------------------------------------------------------------------


@pytest.fixture
def fake_runner(monkeypatch):
    """A stand-in for `server.quant_worker.cycle.runner` (step 17), whether or not the package exists yet."""
    calls = []
    behaviour = {"result": {"status": "stopped", "stopped_at": "pre_trade", "orders": [1, 2]}, "raise": None}
    module = types.ModuleType("server.quant_worker.cycle.runner")

    async def run_cycle_job(payload, **kwargs):
        calls.append((payload, kwargs))
        if behaviour["raise"] is not None:
            raise behaviour["raise"]
        return behaviour["result"]

    module.run_cycle_job = run_cycle_job
    try:
        import server.quant_worker.cycle as package
    except Exception:  # not written yet, or mid-edit: a bare package will do
        package = types.ModuleType("server.quant_worker.cycle")
        package.__path__ = []
        monkeypatch.setitem(sys.modules, "server.quant_worker.cycle", package)
    monkeypatch.setattr(package, "runner", module, raising=False)
    monkeypatch.setitem(sys.modules, "server.quant_worker.cycle.runner", module)
    return types.SimpleNamespace(calls=calls, behaviour=behaviour)


@pytest.mark.asyncio
async def test_the_handlers_wire_the_cycle_and_the_monitoring_job(fake_runner, monkeypatch):
    from server.quant_worker import __main__ as worker
    from server.quant_worker.monitor import job as monitoring

    cfg = config.WorkerConfig(database_url="sqlite+aiosqlite://", worker_id="w")
    factory = object()
    handlers = worker.default_handlers(cfg, factory)
    job = types.SimpleNamespace(id=uuid.uuid4(), payload={"kind": "post_close", "session_date": "2026-11-30",
                                                          "dry_run": False})
    assert await handlers["trading_cycle"](job) == fake_runner.behaviour["result"]
    assert fake_runner.calls == [(job.payload, {"cfg": cfg, "session_factory": factory, "code_version": VERSION,
                                                "job_id": job.id})]
    seen = []

    async def run_monitoring_job(payload, **kwargs):
        seen.append((payload, kwargs))
        return {"month": payload["month"]}

    monkeypatch.setattr(monitoring, "run_monitoring_job", run_monitoring_job)
    month = types.SimpleNamespace(id=uuid.uuid4(), payload={"month": "2026-11"})
    assert await handlers["monitoring"](month) == {"month": "2026-11"}
    assert seen == [({"month": "2026-11"}, {"session_factory": factory, "code_version": VERSION, "job_id": month.id})]


def test_cycle_arguments():
    from server.quant_worker import __main__ as worker

    args = worker._parse(["cycle", "--kind", "post_close", "--date", "2026-11-30", "--dry-run"])
    assert (args.command, args.kind, args.date, args.dry_run) == ("cycle", "post_close", MONDAY, True)
    assert worker._parse(["cycle", "--kind", "rebalance", "--date", "2026-11-30"]).dry_run is False
    for bad in (["cycle", "--kind", "intraday:0942", "--date", "2026-11-30"],  # the scheduler's alone
                ["cycle", "--kind", "post_close", "--date", "30/11/2026"],
                ["cycle", "--kind", "post_close"],
                ["cycle", "--date", "2026-11-30"]):
        with pytest.raises(SystemExit) as raised:
            worker._parse(bad)
        assert raised.value.code == 2


class FakeLock:
    held = False

    def __init__(self, engine):
        self.calls = []

    async def acquire(self):
        self.calls.append("acquire")
        FakeLock.instance = self
        return not FakeLock.held

    async def release(self):
        self.calls.append("release")


def _cycle_args(kind="post_close", dry_run=True):
    return argparse.Namespace(command="cycle", kind=kind, date=MONDAY, dry_run=dry_run)


@pytest.fixture
def cycle_db(monkeypatch, quant_db):
    """`_cycle` against SQLite, with PostgreSQL's checks stood in for."""
    from server.quant_worker import __main__ as worker
    from server.quant_worker import db

    async def no_problem(factory):
        return None

    async def dispose(factory):
        return None

    FakeLock.held = False
    monkeypatch.setattr(worker, "_refuse_non_postgres", lambda url: False)
    monkeypatch.setattr(db, "session_factory", lambda url: quant_db)
    monkeypatch.setattr(db, "confinement_problem", no_problem)
    monkeypatch.setattr(db, "engine_of", lambda factory: None)
    monkeypatch.setattr(db, "AdvisoryLock", FakeLock)
    monkeypatch.setattr(db, "dispose", dispose)
    return worker


@pytest.mark.asyncio
async def test_cycle_runs_once_under_the_lock_and_prints_a_summary(cycle_db, fake_runner, capsys):
    cfg = config.WorkerConfig(database_url="postgresql+asyncpg://q@db/quant")
    assert await cycle_db._cycle(cfg, _cycle_args()) == 0
    (payload, kwargs), = fake_runner.calls
    assert payload == {"kind": "post_close", "session_date": "2026-11-30", "dry_run": True}
    assert kwargs["cfg"] is cfg and kwargs["code_version"] == VERSION and kwargs["job_id"] is None
    assert FakeLock.instance.calls == ["acquire", "release"]
    printed = json.loads(capsys.readouterr().out.strip().splitlines()[-1])
    # It ran, even though it stopped at a gate: exit 0, the scalar fields printed, the lists left out.
    assert printed == {"cycle_id": "post_close:2026-11-30", "dry_run": True, "status": "stopped",
                       "stopped_at": "pre_trade"}


@pytest.mark.asyncio
async def test_cycle_refusals(cycle_db, fake_runner, monkeypatch, capsys):
    from server.quant_worker import db

    cfg = config.WorkerConfig(database_url="postgresql+asyncpg://q@db/quant", alpaca_secret_key="s3cret-key")
    # A refused payload: its fixed sentence, exit 2.
    fake_runner.behaviour["raise"] = jobs.JobRejected("the session is not a trading day")
    assert await cycle_db._cycle(cfg, _cycle_args()) == cycle_db.EXIT_CYCLE_REFUSED
    assert "not a trading day" in capsys.readouterr().err
    assert FakeLock.instance.calls == ["acquire", "release"]
    # A crash: exit 1, its type only on stderr (never its text), the lock released.
    fake_runner.behaviour["raise"] = RuntimeError("boom s3cret-key")
    assert await cycle_db._cycle(cfg, _cycle_args()) == cycle_db.EXIT_CYCLE_FAILED
    err = capsys.readouterr().err
    assert "RuntimeError" in err and "s3cret-key" not in err
    assert FakeLock.instance.calls == ["acquire", "release"]
    # The service holds the lock: refused before any cycle.
    fake_runner.calls.clear()
    FakeLock.held = True
    assert await cycle_db._cycle(cfg, _cycle_args()) == guard.EXIT_SECOND_INSTANCE
    assert fake_runner.calls == [] and "stop quant-worker first" in capsys.readouterr().err
    FakeLock.held = False

    # Another role than quant_worker: refused with 78.
    async def problem(factory):
        return "the role is not quant_worker"

    monkeypatch.setattr(db, "confinement_problem", problem)
    assert await cycle_db._cycle(cfg, _cycle_args()) == guard.EXIT_FORBIDDEN_ENV
    assert fake_runner.calls == []


@pytest.mark.asyncio
async def test_cycle_refuses_a_database_other_than_postgresql(fake_runner, capsys):
    from server.quant_worker import __main__ as worker

    cfg = config.WorkerConfig(database_url="sqlite+aiosqlite://")
    assert await worker._cycle(cfg, _cycle_args()) == guard.EXIT_FORBIDDEN_ENV
    assert "PostgreSQL" in capsys.readouterr().err and fake_runner.calls == []


def test_run_passes_the_market_clock_to_the_scheduler(monkeypatch):
    """The loop hands `tick` whatever `MarketClocks.get` returns and closes the broker on stop."""
    from server.quant_worker import __main__ as worker
    from server.quant_worker import db as worker_db

    seen = []
    clock_value = half_day_clock(9, 0, is_open=False)

    class Clocks:
        closed = False

        async def get(self, factory, now):
            return clock_value

        async def aclose(self):
            Clocks.closed = True

    stop = asyncio.Event()

    async def tick(session, *, now, ingest_at, market=None):
        seen.append(market)
        stop.set()
        return []

    class Lock:
        async def acquire(self):
            return True

        async def alive(self):
            return True

        async def release(self):
            return None

    class Session:
        async def __aenter__(self):
            return self

        async def __aexit__(self, *exc):
            return None

    async def no_problem(factory):
        return None

    async def no_orphans(session, now=None):
        return 0

    async def beat(self):
        return None

    monkeypatch.setattr(worker_db, "confinement_problem", no_problem)
    monkeypatch.setattr(jobs, "fail_orphans", no_orphans)
    monkeypatch.setattr(jobs.Heartbeat, "beat", beat)
    monkeypatch.setattr(scheduler, "tick", tick)
    cfg = config.WorkerConfig(database_url="sqlite+aiosqlite://", poll_seconds=0.01, heartbeat_seconds=3600)
    code = asyncio.run(worker.run(cfg, lambda: Session(), lock=Lock(), handlers={}, stop=stop,
                                  clock=lambda: at(HALF_DAY, 9), market_clocks=Clocks()))
    assert code == 0 and seen == [clock_value] and Clocks.closed
