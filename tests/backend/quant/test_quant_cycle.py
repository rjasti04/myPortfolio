"""The daily trading cycle (`server/quant_worker/cycle/`, step 17): R58, R59, R66 (cycle side),
R67-R69, R73, and the paper/shadow split of R56 on the cycle's side.

Every test runs the real cycle against a file-backed SQLite database (so a "fresh session"
sees only what is committed), a `FakeBroker`, and a small panel from `panel_from_closes`
through the `panel_loader` seam. The template is a stub strategy (monkeypatched over
`registry.strategy`) that targets the weights a deployment's `state.strategy.w` names.
"""

import datetime as dt
import uuid
from contextlib import asynccontextmanager
from decimal import Decimal

import numpy as np
import pytest
import pytest_asyncio
from sqlalchemy import select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from server.db.schemas import HUNTER_SCHEMA, QUANT_SCHEMA
from server.models import Base
from server.models.quant import (
    QuantAccountNavDaily,
    QuantAlert,
    QuantControls,
    QuantDataSnapshot,
    QuantDeployment,
    QuantDeploymentLimits,
    QuantDeploymentNavDaily,
    QuantDeploymentVersion,
    QuantEvent,
    QuantFill,
    QuantFillAllocation,
    QuantGlobalLimits,
    QuantInstrument,
    QuantOrder,
    QuantOrderAllocation,
    QuantPositionRiskState,
    QuantRiskEvent,
    QuantTargetPortfolio,
    QuantVirtualPosition,
)
from server.quant_worker import jobs
from server.quant_worker.broker.base import BrokerAuthError, OrderRequest
from server.quant_worker.broker.factory import DryRunBroker
from server.quant_worker.broker.fake import FakeBroker, default_clock
from server.quant_worker.catalog import registry
from server.quant_worker.catalog.context import TargetResult, panel_from_closes
from server.quant_worker.config import WorkerConfig
from server.quant_worker.cycle import orders as order_math
from server.quant_worker.cycle import runner
from server.quant_worker.cycle.market import CorporateAction
from server.quant_worker.data.calendar import is_session_day, previous_session_day

DAY = dt.date(2026, 1, 6)  # a Tuesday
PREV = dt.date(2026, 1, 5)
REBALANCE_AT = dt.datetime(2026, 1, 6, 20, 45, tzinfo=dt.timezone.utc)  # 15:45 in New York
POST_CLOSE_AT = dt.datetime(2026, 1, 6, 23, 30, tzinfo=dt.timezone.utc)
SPY, QQQ, SPYC = 1, 2, 3
TICKERS = ("SPY", "QQQ")
CFG = WorkerConfig(database_url="sqlite+aiosqlite://", paper_trading_enabled=True, alpaca_key_id="k",
                   alpaca_secret_key="s")


# --- fixtures ------------------------------------------------------------------------------------------------------


@asynccontextmanager
async def cycle_database(path):
    """A file-backed SQLite database with the kill-switch row, global limits and three instruments."""
    engine = create_async_engine(f"sqlite+aiosqlite:///{path / 'cycle.db'}").execution_options(
        schema_translate_map={HUNTER_SCHEMA: None, QUANT_SCHEMA: None})
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    made = async_sessionmaker(engine, expire_on_commit=False)
    async with made() as session:
        session.add(QuantControls(id=1, api_paper_armed=True))  # the API has published its arming (R95)
        session.add(QuantGlobalLimits(id=1, total_capital_cap=100000, max_order_notional=100000,
                                      max_daily_notional=1000000, max_active_deployments=5))
        listing = QuantDataSnapshot(kind="daily", session_date=dt.date(2025, 12, 31), status="passed",
                                    checksum="0" * 64)
        session.add(listing)
        await session.flush()
        for perma, ticker in ((SPY, "SPY"), (QQQ, "QQQ"), (SPYC, "SPYC")):
            session.add(QuantInstrument(permaticker=perma, ticker=ticker, table_name="SFP", alpaca_fractionable=True,
                                        alpaca_tradable=True, snapshot_id=listing.id))
        await session.commit()
    try:
        yield made
    finally:
        await engine.dispose()


@pytest_asyncio.fixture
async def factory(tmp_path):
    async with cycle_database(tmp_path) as made:
        yield made


class StubStrategy:
    """Signals every session; targets `state["w"]` (ticker -> weight), SPY 50% when unset."""

    spec = registry.spec("sma_timing")

    def signal_days(self, panel, params):
        return np.arange(panel.n_sessions, dtype=np.int64)

    def targets(self, ctx, params):
        wanted = ctx.state.get("w", {"SPY": 0.5})
        weights = np.zeros(ctx.panel.n_symbols)
        for ticker, w in wanted.items():
            weights[ctx.panel.column(ticker)] = w
        return TargetResult(weights=weights, state=dict(ctx.state))


@pytest.fixture(autouse=True)
def stub_strategy(monkeypatch):
    monkeypatch.setattr(registry, "strategy", lambda key: StubStrategy())


def sessions_ending(day: dt.date, n: int) -> list[dt.date]:
    out, d = [], day
    while len(out) < n:
        if is_session_day(d):
            out.append(d)
        d -= dt.timedelta(days=1)
    return out[::-1]


def make_panel(end: dt.date, prices=None, n: int = 40):
    prices = prices or {"SPY": 100.0, "QQQ": 50.0}
    close = np.array([[prices[t] for t in TICKERS]] * n, dtype=np.float64)
    return panel_from_closes(close, tickers=TICKERS, sessions=np.array(sessions_ending(end, n), dtype="datetime64[D]"))


def loader(end: dt.date, prices=None):
    panel = make_panel(end, prices)
    return lambda snapshot, versions: panel


class Clock:
    def __init__(self, at: dt.datetime):
        self.at = at
        self.sleeps: list[float] = []

    def __call__(self) -> dt.datetime:
        return self.at

    async def sleep(self, seconds: float) -> None:
        self.sleeps.append(seconds)
        self.at += dt.timedelta(seconds=float(seconds))


def fake_broker(at: dt.datetime = REBALANCE_AT, **kwargs) -> FakeBroker:
    broker = FakeBroker(clock=default_clock(at), **kwargs)
    broker.set_price("SPY", 100)
    broker.set_price("QQQ", 50)
    return broker


async def snapshot(factory, day: dt.date, status: str = "passed"):
    async with factory() as session:
        session.add(QuantDataSnapshot(kind="daily", session_date=day, status=status, checksum="0" * 64))
        await session.commit()


async def deployment(factory, name: str, *, status: str = "paper", mode: str = "paper", weights=None,
                     capital: float = 10000, cash=None, ramp: float = 1.0, state=None, stop_loss=None,
                     stop_check: str = "close"):
    from server.models.quant import QuantDeploymentRisk

    dep_id = uuid.uuid4()
    base = {"ramp": {"fraction": ramp}, "strategy": {"w": weights or {}}}
    if cash is not None:
        base["paper"] = {"funded": str(Decimal(str(capital))), "cash": str(Decimal(str(cash)))}
    base.update(state or {})
    async with factory() as session:
        session.add(QuantDeployment(id=dep_id, template="sma_timing", name=name, status=status, mode=mode,
                                    universe_kind="custom", schedule="monthly", state=base))
        await session.flush()
        session.add(QuantDeploymentVersion(deployment_id=dep_id, version=1, params={}, tickers=list(TICKERS),
                                           universe={}, config_hash="a" * 64))
        session.add(QuantDeploymentLimits(deployment_id=dep_id, allocated_capital=capital, max_order_notional=100000,
                                          max_daily_notional=100000, max_position_notional=100000))
        if stop_loss is not None or stop_check != "close":
            session.add(QuantDeploymentRisk(deployment_id=dep_id, stop_loss_pct=stop_loss, stop_check=stop_check))
        await session.flush()
        row = await session.get(QuantDeployment, dep_id)
        row.active_version = 1
        await session.commit()
    return dep_id


async def hold(factory, dep_id, perma: int, symbol: str, qty, avg, *, high=None, stop=None):
    async with factory() as session:
        session.add(QuantVirtualPosition(deployment_id=dep_id, permaticker=perma, symbol=symbol, quantity=qty,
                                         avg_cost=avg, cost_basis=Decimal(str(qty)) * Decimal(str(avg))))
        session.add(QuantPositionRiskState(deployment_id=dep_id, permaticker=perma, entry_price=avg,
                                           high_water_price=high or avg, stop_price=stop, entered_on=PREV))
        await session.commit()


async def rows(factory, model, *where):
    async with factory() as session:
        return list((await session.execute(select(model).where(*where))).scalars())


async def state_of(factory, dep_id) -> dict:
    async with factory() as session:
        return dict((await session.get(QuantDeployment, dep_id)).state or {})


async def refresh_arming(factory, at: dt.datetime) -> None:
    """What the API's publisher does each minute (R111): an armed row's lease is fresh at `at`."""
    async with factory() as session:
        row = await session.get(QuantControls, 1)
        if row is not None and row.api_paper_armed:
            row.api_armed_at = at
            await session.commit()


async def run(factory, kind="rebalance", day=DAY, *, broker=None, panel=None, clock=None, dry_run=False,
              actions=None, broker_factory=None, refresh=True):
    clock = clock or Clock(REBALANCE_AT if kind == "rebalance" else POST_CLOSE_AT if kind == "post_close"
                           else dt.datetime(2026, 1, 6, 14, 40, tzinfo=dt.timezone.utc))
    if refresh:
        await refresh_arming(factory, clock.at)
    return await runner.run_cycle_job(
        {"kind": kind, "session_date": day.isoformat(), "dry_run": dry_run}, cfg=CFG, session_factory=factory,
        code_version="test-1", broker_factory=broker_factory or (lambda: broker),
        panel_loader=panel or loader(PREV if kind == "rebalance" else DAY),
        actions_loader=lambda snap, start, end: list(actions or []), clock=clock, sleep=clock.sleep)


def submits(broker) -> list:
    return [args[0] for name, args in broker.calls if name == "submit_order"]


# --- R58: the nine steps ----------------------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_step_order(factory):
    await snapshot(factory, PREV)
    await deployment(factory, "A", weights={"SPY": 0.1}, cash=10000)
    broker = fake_broker(auto_fill=True)
    result = await run(factory, broker=broker)
    assert [s["step"] for s in result["steps"]] == list(runner.STEPS)
    assert all(s["ok"] for s in result["steps"]) and result["stopped_at"] is None
    assert result["orders_journalled"] == result["orders_submitted"] == 1
    events = await rows(factory, QuantEvent)
    assert {e.cycle_id for e in events} == {"rebalance:2026-01-06"}
    assert {e.code_version for e in events} == {"test-1"}
    assert "cycle_finished" in {e.kind for e in events}
    (target,) = await rows(factory, QuantTargetPortfolio)
    assert target.weights == {str(SPY): 0.1} and target.cycle_id == "rebalance:2026-01-06"


@pytest.mark.asyncio
async def test_payload_is_refused_with_a_fixed_sentence(factory):
    for payload in ({"kind": "weekly", "session_date": "2026-01-06", "dry_run": False},
                    {"kind": "rebalance", "session_date": "2026-01-10", "dry_run": False},  # a Saturday
                    {"kind": "intraday:2460", "session_date": "2026-01-06", "dry_run": False},
                    {"kind": "rebalance", "session_date": "2026-01-06", "dry_run": "yes"},
                    {"kind": "rebalance", "session_date": "2026-01-06", "extra": 1}):
        with pytest.raises(jobs.JobRejected, match=runner.R_PAYLOAD):
            await runner.run_cycle_job(payload, cfg=CFG, session_factory=factory, code_version="t")


class LiveHostBroker(FakeBroker):
    host = "api.alpaca.markets"


GATES = ["stale_snapshot", "failed_snapshot", "clock_drift", "reconciliation_mismatch", "max_orders", "paper_host",
         "broker_auth", "kill_switch_buys"]


@pytest.mark.asyncio
@pytest.mark.parametrize("gate", GATES)
async def test_stops_at_failed_gate(factory, monkeypatch, gate):
    await snapshot(factory, PREV if gate != "stale_snapshot" else dt.date(2026, 1, 2),
                   "failed" if gate == "failed_snapshot" else "passed")
    await deployment(factory, "A", weights={"SPY": 0.1}, cash=10000)
    broker = (LiveHostBroker(clock=default_clock(REBALANCE_AT)) if gate == "paper_host" else fake_broker())
    broker.set_price("SPY", 100)
    expected = {"stale_snapshot": ("ingest", "stale_snapshot"), "failed_snapshot": ("ingest", "failed_snapshot"),
                "clock_drift": ("pre_trade", "clock_drift"),
                "reconciliation_mismatch": ("pre_trade", "reconciliation_mismatch"),
                "max_orders": ("pre_trade", "max_orders"), "paper_host": ("pre_trade", "paper_host"),
                "broker_auth": ("risk", "broker_auth"), "kill_switch_buys": (None, None)}[gate]
    if gate == "clock_drift":
        broker.set_clock(timestamp=REBALANCE_AT + dt.timedelta(seconds=5))
    elif gate == "reconciliation_mismatch":
        broker.set_position("QQQ", 3, 50)  # shares no sub-ledger holds
    elif gate == "max_orders":
        monkeypatch.setattr(order_math, "MAX_ORDERS_PER_CYCLE", 0)
    elif gate == "broker_auth":
        broker.fail_next("account", BrokerAuthError("bad key", status=401))
    elif gate == "kill_switch_buys":
        async with factory() as session:
            (await session.get(QuantControls, 1)).kill_switch_engaged = True
            await session.commit()
    result = await run(factory, broker=broker)
    assert (result["stopped_at"], result["reason"]) == expected
    assert submits(broker) == []  # nothing reached the broker
    assert await rows(factory, QuantOrder) == []
    if expected[0] is not None:
        stopped = [e for e in await rows(factory, QuantEvent) if e.kind == "cycle_stopped"]
        assert [e.payload for e in stopped] == [{"step": expected[0], "reason": expected[1]}]
        assert [s["step"] for s in result["steps"]] == list(runner.STEPS[:runner.STEPS.index(expected[0]) + 1])
    if gate == "broker_auth":
        assert [a.severity for a in await rows(factory, QuantAlert, QuantAlert.incident_key == "worker:broker_auth")] \
            == ["P1"]
    if gate == "reconciliation_mismatch":
        assert (await state_of(factory, (await rows(factory, QuantDeployment))[0].id))["risk"]["frozen"]["2"]


# --- R59: netting, the cross and allocation ---------------------------------------------------------------------


@pytest.mark.asyncio
async def test_netting_and_allocation(factory):
    await snapshot(factory, PREV)
    a = await deployment(factory, "A", weights={"SPY": 0.1}, cash=10000)  # +10 SPY
    b = await deployment(factory, "B", weights={}, cash=9600)  # holds 4 SPY, target 0 -> -4
    await hold(factory, b, SPY, "SPY", 4, 100)
    broker = fake_broker(auto_fill=True)
    broker.set_position("SPY", 4, 100)
    broker.cash = Decimal(100000) - 400
    result = await run(factory, broker=broker)
    assert result["stopped_at"] is None
    (order,) = await rows(factory, QuantOrder)
    assert (order.side, order.quantity, order.intent) == ("buy", Decimal(6), "rebalance")
    assert {r.deployment_id: r.quantity for r in await rows(factory, QuantOrderAllocation)} == {a: Decimal(6)}
    crosses = [e.payload for e in await rows(factory, QuantEvent, QuantEvent.kind == "internal_cross_planned")]
    assert [(c["permaticker"], c["symbol"]) for c in crosses] == [(SPY, "SPY")]
    assert {k: Decimal(v) for k, v in crosses[0]["allocations"].items()} == {str(a): 4, str(b): -4}

    # The cross is booked at the official close in post_close; the broker fill is already allocated.
    await snapshot(factory, DAY)
    broker.set_clock(timestamp=POST_CLOSE_AT, is_open=False)
    result = await run(factory, "post_close", broker=broker)
    assert result["stopped_at"] is None, (result["stopped_at"], result["reason"])
    fills = await rows(factory, QuantFill)
    by_source = {f.source: f for f in fills}
    assert by_source["broker"].quantity == Decimal(6)
    assert by_source["internal_cross"].quantity == Decimal(4) and by_source["internal_cross"].order_id is None
    allocs = await rows(factory, QuantFillAllocation)
    broker_parts = [x.quantity for x in allocs if x.fill_id == by_source["broker"].id]
    assert sum(broker_parts) == by_source["broker"].quantity
    cross_parts = {x.deployment_id: x.quantity for x in allocs if x.fill_id == by_source["internal_cross"].id}
    assert cross_parts == {a: Decimal(4), b: Decimal(-4)}
    positions = {v.deployment_id: v.quantity for v in await rows(factory, QuantVirtualPosition)}
    assert positions == {a: Decimal(10), b: Decimal(0)}
    assert sum(positions.values()) == broker.holdings["SPY"].qty  # Σ virtual == broker
    # Cash moved with the shares: A paid 6 at the fill and 4 at the close; B got 4 × close.
    assert Decimal((await state_of(factory, a))["paper"]["cash"]) == Decimal(9000)
    assert Decimal((await state_of(factory, b))["paper"]["cash"]) == Decimal(10000)


# --- R67: journal before submit, day only, no same-session resend ------------------------------------------------


class JournalCheckingBroker(FakeBroker):
    def __init__(self, factory, **kwargs):
        super().__init__(**kwargs)
        self.factory = factory
        self.seen = []

    async def submit_order(self, req):
        async with self.factory() as fresh:  # a new connection: only committed rows are visible
            row = (await fresh.execute(select(QuantOrder).where(
                QuantOrder.client_order_id == req.client_order_id))).scalar_one_or_none()
            allocations = (await fresh.execute(select(QuantOrderAllocation))).scalars().all()
        self.seen.append((row.status if row else None, row.submitted_at if row else "missing", len(allocations)))
        return await super().submit_order(req)


@pytest.mark.asyncio
async def test_journal_before_submit(factory):
    await snapshot(factory, PREV)
    await deployment(factory, "A", weights={"SPY": 0.1}, cash=10000)
    broker = JournalCheckingBroker(factory, clock=default_clock(REBALANCE_AT))
    broker.set_price("SPY", 100)
    await run(factory, broker=broker)
    assert broker.seen == [("journalled", None, 1)]
    (order,) = await rows(factory, QuantOrder)
    assert order.client_order_id == order_math.client_order_id("rebalance:2026-01-06", SPY, "buy")
    assert len(order.client_order_id) == 32 and order.status == "submitted" and order.submitted_at is not None


@pytest.mark.asyncio
async def test_day_tif_only(factory):
    await snapshot(factory, PREV)
    await deployment(factory, "A", weights={"SPY": 0.1, "QQQ": 0.1}, cash=10000)
    broker = fake_broker()
    await run(factory, broker=broker)
    requests = submits(broker)
    assert len(requests) == 2 and {r.time_in_force for r in requests} == {"day"}
    assert {o.time_in_force for o in await rows(factory, QuantOrder)} == {"day"}
    # The collar (CB2): a buy at most 5% over the close, rounded down to the cent.
    assert {r.symbol: r.limit_price for r in requests} == {"SPY": Decimal("105.00"), "QQQ": Decimal("52.50")}
    with pytest.raises(ValueError):
        OrderRequest(client_order_id="q1", symbol="SPY", side="buy", qty=Decimal(1), order_type="limit",
                     limit_price=Decimal(1), time_in_force="gtc")


@pytest.mark.asyncio
async def test_no_same_day_resend(factory):
    await snapshot(factory, PREV)
    await deployment(factory, "A", weights={"SPY": 0.1}, cash=10000)
    broker = fake_broker()  # nothing fills
    await run(factory, broker=broker)
    assert len(submits(broker)) == 1
    # The day order expires unfilled; a resumed or repeated rebalance the same session sends nothing.
    cid = submits(broker)[0].client_order_id
    from dataclasses import replace

    broker.orders[cid] = replace(broker.orders[cid], status="expired")
    await run(factory, broker=broker)
    assert len(submits(broker)) == 1
    assert len(await rows(factory, QuantOrder)) == 1
    # The next session recomputes it (a new cycle id, a new client order id).
    await snapshot(factory, DAY)
    nxt = dt.date(2026, 1, 7)
    broker.set_clock(timestamp=REBALANCE_AT + dt.timedelta(days=1))
    await run(factory, day=nxt, broker=broker, panel=loader(DAY),
              clock=Clock(REBALANCE_AT + dt.timedelta(days=1)))
    assert len(submits(broker)) == 2 and submits(broker)[1].client_order_id != cid


# --- R68: unknown outcomes ---------------------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_submit_unknown_found_after_backoff(factory):
    await snapshot(factory, PREV)
    await deployment(factory, "A", weights={"SPY": 0.1}, cash=10000)
    broker = fake_broker()
    broker.timeout_on_submit(1, reached=True)
    clock = Clock(REBALANCE_AT)
    result = await run(factory, broker=broker, clock=clock)
    (order,) = await rows(factory, QuantOrder)
    assert order.status == "submitted" and order.lookup_attempts == 1 and order.broker_order_id
    assert clock.sleeps == [1]
    assert len(submits(broker)) == 1 and result["orders_submitted"] == 1


@pytest.mark.asyncio
async def test_submit_unknown_still_unknown_freezes(factory):
    await snapshot(factory, PREV)
    a = await deployment(factory, "A", weights={"SPY": 0.1}, cash=10000)
    b = await deployment(factory, "B", status="shadow", mode="shadow")
    broker = fake_broker()
    broker.timeout_on_submit(1, reached=False)
    clock = Clock(REBALANCE_AT)
    await run(factory, broker=broker, clock=clock)
    (order,) = await rows(factory, QuantOrder)
    assert order.status == "submit_unknown" and order.lookup_attempts == 8
    assert clock.sleeps == [1, 2, 4, 8, 16, 32, 64, 120]
    assert len(submits(broker)) == 1  # never resubmitted
    for dep_id in (a, b):  # frozen for every deployment
        assert (await state_of(factory, dep_id))["risk"]["frozen"][str(SPY)]["reason"] == "submit_unknown"
    alerts = await rows(factory, QuantAlert, QuantAlert.incident_key == f"worker:submit_unknown:{order.client_order_id}")
    assert [x.severity for x in alerts] == ["P1"]
    # A second run does not resend: the symbol is frozen and the row is looked up once more.
    await run(factory, broker=broker, clock=Clock(REBALANCE_AT))
    assert len(submits(broker)) == 1


@pytest.mark.asyncio
async def test_submit_unknown_resume_looks_up_first(factory):
    await snapshot(factory, PREV)
    a = await deployment(factory, "A", weights={"SPY": 0.1}, cash=10000)
    broker = fake_broker()
    cid = order_math.client_order_id("rebalance:2026-01-06", SPY, "buy")
    # A crash after the journal commit: the row is journalled, and the broker did receive it.
    async with factory() as session:
        order = QuantOrder(cycle_id="rebalance:2026-01-06", client_order_id=cid, permaticker=SPY, symbol="SPY",
                           side="buy", order_type="limit", intent="rebalance", quantity=Decimal(10),
                           limit_price=Decimal(105), status="journalled")
        session.add(order)
        await session.flush()
        session.add(QuantOrderAllocation(order_id=order.id, deployment_id=a, quantity=Decimal(10)))
        await session.commit()
    await broker.submit_order(OrderRequest(client_order_id=cid, symbol="SPY", side="buy", qty=Decimal(10),
                                           order_type="limit", limit_price=Decimal(105)))
    broker.fill(cid, 10, 100)  # filled, so no longer among the open orders: only a lookup finds it
    broker.calls.clear()
    clock = Clock(REBALANCE_AT)
    result = await run(factory, broker=broker, clock=clock)
    assert ("order_by_client_id", (cid,)) in broker.calls and clock.sleeps[0] == 1
    assert submits(broker) == []  # looked up, never re-sent
    (row,) = await rows(factory, QuantOrder)
    assert row.status == "filled" and row.broker_order_id == broker.orders[cid].broker_order_id
    assert result["fills_booked"] == 1
    (vp,) = await rows(factory, QuantVirtualPosition)
    assert vp.quantity == 10


# --- R69: reconciliation -----------------------------------------------------------------------------------------


RECON_CASES = ["split", "reverse_split", "spin_off", "cash_merger", "unexplained", "cash_gap"]


@pytest.mark.asyncio
@pytest.mark.parametrize("case", RECON_CASES)
async def test_reconciliation(factory, case):
    await snapshot(factory, DAY)
    a = await deployment(factory, "A", weights={"SPY": 0.2}, cash=9000)
    await hold(factory, a, SPY, "SPY", 10, 100, high=110, stop=90)
    broker = fake_broker(at=POST_CLOSE_AT)
    broker.set_clock(is_open=False)
    broker.set_position("SPY", 10, 100)
    broker.cash = Decimal(100000) - 1000
    actions = []
    if case == "cash_gap":  # yesterday's reconciliation set the unallocated cash
        async with factory() as session:
            session.add(QuantAccountNavDaily(session_date=PREV, equity=100000, cash=99000, gross_exposure=1000,
                                             detail={"unallocated_cash": "90000", "funded_total": "10000"}))
            await session.commit()
        broker.cash += 5000  # cash nobody can explain: 5% of equity
    elif case in ("split", "reverse_split"):
        ratio = 2 if case == "split" else Decimal("0.5")
        broker.split("SPY", ratio)
        actions = [CorporateAction(SPY, "SPY", DAY, "split", ratio=float(ratio))]
    elif case == "spin_off":
        broker.spin_off("SPY", "SPYC", "0.5", 20)
        actions = [CorporateAction(SPY, "SPY", DAY, "spinoff", ratio=0.5, child_permaticker=SPYC, child_symbol="SPYC")]
    elif case == "cash_merger":
        broker.cash_merger("SPY", 120)
        actions = [CorporateAction(SPY, "SPY", DAY, "cash_merger", cash_per_share=120.0)]
    elif case == "unexplained":
        broker.drop_position("SPY")
    result = await run(factory, "post_close", broker=broker, actions=actions)
    dep = (await rows(factory, QuantDeployment))[0]
    vps = {v.permaticker: v for v in await rows(factory, QuantVirtualPosition)}
    risk_row = (await rows(factory, QuantPositionRiskState, QuantPositionRiskState.permaticker == SPY))[0]
    state = dict(dep.state)
    controls = (await rows(factory, QuantControls))[0]
    if case in ("split", "reverse_split"):
        ratio = Decimal(2) if case == "split" else Decimal("0.5")
        assert result["stopped_at"] is None
        assert vps[SPY].quantity == 10 * ratio and vps[SPY].avg_cost == Decimal(100) / ratio
        assert (risk_row.entry_price, risk_row.high_water_price) == (Decimal(100) / ratio, Decimal(110) / ratio)
        assert risk_row.split_factor == ratio
        assert dep.status == "paper"
    elif case == "spin_off":
        assert result["stopped_at"] is None
        assert vps[SPYC].quantity == Decimal(5) and vps[SPY].quantity == Decimal(10)
        assert state["risk"]["pending_exits"][str(SPYC)]["rule"] == "spin_off"  # not in the list: sold next batch
    elif case == "cash_merger":
        assert result["stopped_at"] is None
        assert vps[SPY].quantity == 0 and Decimal(state["paper"]["cash"]) == Decimal(9000 + 1200)
        assert not controls.kill_switch_engaged
    elif case == "unexplained":
        assert (result["stopped_at"], result["reason"]) == ("reconcile", "reconciliation_mismatch")
        assert (dep.status, dep.pause_reason, dep.paused_by) == ("paused", "reconciliation_mismatch", "worker")
        assert state["risk"]["frozen"][str(SPY)]["reason"] == "reconciliation"
        assert [x.severity for x in await rows(factory, QuantAlert, QuantAlert.incident_key == "worker:reconciliation:SPY")] \
            == ["P1"]
    elif case == "cash_gap":
        assert (result["stopped_at"], result["reason"]) == ("reconcile", "cash_gap")
        assert controls.kill_switch_engaged and controls.engaged_by == "worker"
        assert [x.severity for x in await rows(factory, QuantAlert, QuantAlert.incident_key == "worker:cash_gap")] == ["P1"]
    if case not in ("unexplained", "cash_gap"):
        assert not controls.kill_switch_engaged
        applied = [e.payload["kind"] for e in await rows(factory, QuantEvent, QuantEvent.kind == "corporate_action_applied")]
        assert applied == [actions[0].kind]


# --- R73: the broker clock -----------------------------------------------------------------------------------


@pytest.mark.asyncio
@pytest.mark.parametrize("drift, stops", [(1.5, False), (-2.5, True), (3.0, True)])
async def test_clock_drift(factory, drift, stops):
    await snapshot(factory, PREV)
    await deployment(factory, "A", weights={"SPY": 0.1}, cash=10000)
    broker = fake_broker()
    broker.set_clock(timestamp=REBALANCE_AT + dt.timedelta(seconds=drift))
    result = await run(factory, broker=broker)
    assert (result["reason"] == "clock_drift") is stops
    assert (submits(broker) == []) is stops
    if stops:
        assert [x.severity for x in await rows(factory, QuantAlert, QuantAlert.incident_key == "worker:clock_drift")] \
            == ["P2"]


# --- R56 on the cycle's side: shadow never builds a broker; dry run sends and journals nothing -------------


def _no_broker():
    raise AssertionError("the broker factory must not be called for a shadow-only cycle")


@pytest.mark.asyncio
async def test_shadow_cycle_never_builds_a_broker(factory):
    await snapshot(factory, PREV)
    await snapshot(factory, DAY)
    dep = await deployment(factory, "S", status="shadow", mode="shadow",
                           state={"shadow": {"started_on": sessions_ending(DAY, 10)[0].isoformat()}})
    for kind in ("rebalance", "protective", "intraday:1030"):
        result = await run(factory, kind, broker_factory=_no_broker)
        if kind != "rebalance":
            assert result["stopped_at"] is None
    result = await run(factory, "post_close", broker_factory=_no_broker)
    assert result["stopped_at"] is None
    (row,) = await rows(factory, QuantDeploymentNavDaily)
    assert row.deployment_id == dep and row.detail == {"book": "shadow"}
    shadow = (await state_of(factory, dep))["shadow"]
    assert shadow["last_session"] == DAY.isoformat() and shadow["nav"] > 0
    assert await rows(factory, QuantAccountNavDaily) == []


@pytest.mark.asyncio
async def test_dry_run_journals_nothing(factory):
    await snapshot(factory, PREV)
    await deployment(factory, "A", weights={"SPY": 0.1}, cash=10000)
    inner = fake_broker(auto_fill=True)
    dry = DryRunBroker(inner)
    result = await run(factory, broker=dry, dry_run=True)
    assert result["stopped_at"] is None and result["orders_journalled"] == 0
    assert await rows(factory, QuantOrder) == [] and await rows(factory, QuantOrderAllocation) == []
    assert submits(inner) == [] and dry.suppressed == []
    (event,) = await rows(factory, QuantEvent, QuantEvent.kind == "cycle_dry_run")
    assert [(o["symbol"], o["side"], o["qty"]) for o in event.payload["orders"]] == [("SPY", "buy", "10.00000000")]


# --- R66: the kill switch ----------------------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_kill_switch_cancels_buys_only(factory):
    await snapshot(factory, PREV)
    a = await deployment(factory, "A", weights={"SPY": 0.1, "QQQ": 0.1}, cash=10000)
    broker = fake_broker()
    buy = await broker.submit_order(OrderRequest(client_order_id="manual-buy", symbol="QQQ", side="buy", qty=Decimal(1),
                                                 order_type="limit", limit_price=Decimal(40)))
    broker.set_position("SPY", 2, 100)
    sell = await broker.submit_order(OrderRequest(client_order_id="manual-sell", symbol="SPY", side="sell",
                                                  qty=Decimal(1), order_type="limit", limit_price=Decimal(150)))
    broker.calls.clear()
    async with factory() as session:
        controls = await session.get(QuantControls, 1)
        controls.kill_switch_engaged, controls.engaged_by = True, "owner"
        controls.engaged_at = dt.datetime(2026, 1, 6, 15, 0, tzinfo=dt.timezone.utc)
        await session.commit()
    await run(factory, broker=broker)
    assert submits(broker) == []  # no risk-increasing order
    assert [args for name, args in broker.calls if name == "cancel_order"] == [(buy.broker_order_id,)]
    assert broker.orders["manual-sell"].status == "new" and broker.orders["manual-buy"].status == "canceled"
    assert sell.side == "sell"
    # Never liquidates: the holdings are untouched. One P1 per engagement, however many cycles see it.
    assert broker.holdings["SPY"].qty == 2
    await run(factory, "protective", broker=broker)
    alerts = [x for x in await rows(factory, QuantAlert) if x.incident_key.startswith("worker:kill_switch")]
    assert [(x.severity, x.occurrences) for x in alerts] == [("P1", 1)]
    assert (await state_of(factory, a)).get("carry") is not None


# --- R65 through the cycle: protective exits ---------------------------------------------------------------------


class MovingPriceBroker(FakeBroker):
    """The second positions poll sees a different price."""

    def __init__(self, prices, **kwargs):
        super().__init__(**kwargs)
        self.poll_prices = list(prices)

    clock_source = None

    async def clock(self):
        if self.clock_source is not None:  # the broker's clock moves with the worker's
            self.set_clock(timestamp=self.clock_source.at)
        return await super().clock()

    async def positions(self):
        if self.poll_prices:
            self.set_price("SPY", self.poll_prices.pop(0))
        return await super().positions()


@pytest.mark.asyncio
@pytest.mark.parametrize("second, confirmed", [(89.5, True), (80.0, False)])
async def test_protective_exit_two_polls(factory, second, confirmed):
    await snapshot(factory, PREV)
    a = await deployment(factory, "A", cash=9000, state={"risk": {"pending_exits": {
        str(SPY): {"symbol": "SPY", "rule": "stop_loss", "on": PREV.isoformat()}}}})
    await hold(factory, a, SPY, "SPY", 10, 100)
    open_at = dt.datetime(2026, 1, 6, 14, 40, tzinfo=dt.timezone.utc)
    broker = MovingPriceBroker([90, second], clock=default_clock(open_at))
    broker.set_position("SPY", 10, 100, current=90)
    broker.cash = Decimal(99000)
    clock = Clock(open_at)
    broker.clock_source = clock
    result = await run(factory, "protective", broker=broker, clock=clock)
    assert result["stopped_at"] is None, (result["stopped_at"], result["reason"])
    assert clock.sleeps[0] == 30  # two polls at least 30 s apart
    requests = submits(broker)
    if not confirmed:
        assert requests == []
        assert [e.kind for e in await rows(factory, QuantEvent, QuantEvent.kind == "exit_unconfirmed")] == [
            "exit_unconfirmed"]
        return
    (req,) = requests
    assert (req.side, req.qty, req.limit_price) == ("sell", Decimal(10), Decimal("87.71"))  # 89.5 × 0.98, down
    (order,) = await rows(factory, QuantOrder)
    assert order.intent == "protective_exit" and order.quantity <= 10  # never more than held


# --- paper disabled ------------------------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_paper_disabled_skips_paper_deployments(factory):
    await snapshot(factory, DAY)
    paper = await deployment(factory, "P", cash=10000)
    shadow = await deployment(factory, "S", status="shadow", mode="shadow")
    result = await run(factory, "post_close", broker_factory=lambda: None)
    assert result["stopped_at"] is None
    navs = {r.deployment_id for r in await rows(factory, QuantDeploymentNavDaily)}
    assert navs == {shadow} and paper not in navs
    assert [e.payload for e in await rows(factory, QuantEvent, QuantEvent.kind == "paper_disabled")] == [
        {"deployments": ["P"]}]
    alerts = await rows(factory, QuantAlert, QuantAlert.incident_key == "worker:paper_disabled")
    assert [(x.severity, x.occurrences) for x in alerts] == [("P2", 1)]


# --- post_close: NAVs, shadow, stops ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_post_close_writes_navs_and_shadow(factory):
    await snapshot(factory, DAY)
    start = sessions_ending(DAY, 10)[0]
    a = await deployment(factory, "A", weights={"SPY": 0.1}, cash=9000, ramp=0.5, stop_loss=0.05,
                         state={"shadow": {"started_on": start.isoformat()}})
    await hold(factory, a, SPY, "SPY", 10, 100)
    broker = fake_broker(at=POST_CLOSE_AT)
    broker.set_clock(is_open=False)
    broker.set_position("SPY", 10, 100)
    broker.cash = Decimal(99000)
    # A fill today: a journalled order the broker executed at 101 (the close is 100).
    cid = "qtestfill"
    async with factory() as session:
        order = QuantOrder(cycle_id="rebalance:2026-01-06", client_order_id=cid, permaticker=QQQ, symbol="QQQ",
                           side="buy", order_type="limit", intent="rebalance", quantity=Decimal(2),
                           limit_price=Decimal("52.50"), status="submitted")
        session.add(order)
        await session.flush()
        session.add(QuantOrderAllocation(order_id=order.id, deployment_id=a, quantity=Decimal(2)))
        await session.commit()
    placed = await broker.submit_order(OrderRequest(client_order_id=cid, symbol="QQQ", side="buy", qty=Decimal(2),
                                                    order_type="limit", limit_price=Decimal("52.50")))
    async with factory() as session:
        row = (await session.execute(select(QuantOrder).where(QuantOrder.client_order_id == cid))).scalar_one()
        row.broker_order_id = placed.broker_order_id
        await session.commit()
    broker.fill(cid, 2, 51)
    result = await run(factory, "post_close", broker=broker, panel=loader(DAY, {"SPY": 94.0, "QQQ": 50.0}))
    assert result["stopped_at"] is None, (result["stopped_at"], result["reason"])
    assert result["fills_booked"] == 1
    (nav,) = await rows(factory, QuantDeploymentNavDaily)
    assert nav.nav == Decimal("9000") - 102 + 940 + 100  # cash − fill + 10 SPY × 94 + 2 QQQ × 50
    assert nav.detail["book"] == "paper" and nav.detail["ramp_fraction"] == 0.5
    assert {"shadow_nav", "shadow_return"} <= set(nav.detail)
    assert nav.detail["traded_notional"] == 102.0 and nav.detail["costs"] == 2.0  # (51 − 50) × 2, adverse
    assert nav.detail["model_costs"] > 0
    state = await state_of(factory, a)
    assert set(state["shadow"]) >= {"started_on", "last_session", "nav", "peak"}
    assert state["shadow"]["started_on"] == start.isoformat() and state["shadow"]["last_session"] == DAY.isoformat()
    assert state["ramp"] == {"fraction": 0.5}  # never written by the worker
    # The close (94) is 6% under the entry (100): a 5% stop is queued for the next protective cycle.
    assert state["risk"]["pending_exits"][str(SPY)]["rule"] == "stop_loss"
    (account,) = await rows(factory, QuantAccountNavDaily)
    assert account.broker_equity is not None and account.detail["cash_baseline"] is True


# --- Q14 (security review 2026-12-01): dry run first, and a missing kill-switch row ---------------------------

WED, THU = dt.date(2026, 1, 7), dt.date(2026, 1, 8)


def rebalance_at(day: dt.date) -> dt.datetime:
    return dt.datetime(day.year, day.month, day.day, 20, 45, tzinfo=dt.timezone.utc)  # 15:45 in New York


async def activate(factory, dep_id, at: dt.datetime) -> None:
    async with factory() as session:
        (await session.get(QuantDeployment, dep_id)).activated_at = at
        await session.commit()


async def event_kinds(factory) -> list[str]:
    return [e.kind for e in await rows(factory, QuantEvent)]


@pytest.mark.asyncio
async def test_first_rebalance_after_an_activation_is_a_forced_dry_run(factory):
    await snapshot(factory, PREV)
    a = await deployment(factory, "A", weights={"SPY": 0.1}, cash=10000)
    await activate(factory, a, dt.datetime(2026, 1, 6, 14, 0, tzinfo=dt.timezone.utc))
    broker = fake_broker(auto_fill=True)
    assert await runner.dry_run_due(factory) is not None

    # 1. The payload asked for a real run; the runner forces a dry run: nothing journalled or sent.
    first = await run(factory, broker=broker)
    assert first["stopped_at"] is None, (first["stopped_at"], first["reason"])
    assert first["dry_run"] is True and first["dry_run_forced"] is True
    assert first["orders_journalled"] == first["orders_submitted"] == 0
    assert submits(broker) == [] and await rows(factory, QuantOrder) == []
    (forced,) = await rows(factory, QuantEvent, QuantEvent.kind == runner.DRY_RUN_FORCED_EVENT)
    assert forced.payload["requested_dry_run"] is False and forced.cycle_id == "rebalance:2026-01-06"
    (dry,) = await rows(factory, QuantEvent, QuantEvent.kind == runner.DRY_RUN_EVENT)
    assert (dry.payload["kind"], dry.payload["broker"], dry.payload["forced"]) == ("rebalance", True, True)
    assert [(o["symbol"], o["side"]) for o in dry.payload["orders"]] == [("SPY", "buy")]
    assert await runner.dry_run_due(factory) is None

    # 2. The next rebalance sends for real.
    await snapshot(factory, DAY)
    broker.market_clock = default_clock(rebalance_at(WED))
    second = await run(factory, day=WED, broker=broker, panel=loader(DAY), clock=Clock(rebalance_at(WED)))
    assert second["stopped_at"] is None, (second["stopped_at"], second["reason"])
    assert second["dry_run"] is False and second["dry_run_forced"] is False
    assert second["orders_submitted"] == 1 and len(submits(broker)) == 1
    assert (await event_kinds(factory)).count(runner.DRY_RUN_FORCED_EVENT) == 1

    # 3. A re-activation (a newer `activated_at`) forces a dry run again.
    await activate(factory, a, dt.datetime(2026, 1, 7, 21, 30, tzinfo=dt.timezone.utc))
    await snapshot(factory, WED)
    broker.market_clock = default_clock(rebalance_at(THU))
    third = await run(factory, day=THU, broker=broker, panel=loader(WED), clock=Clock(rebalance_at(THU)))
    assert third["dry_run"] is True and third["dry_run_forced"] is True
    assert len(submits(broker)) == 1  # nothing new sent
    assert (await event_kinds(factory)).count(runner.DRY_RUN_FORCED_EVENT) == 2


@pytest.mark.asyncio
async def test_a_requested_dry_run_counts_and_is_not_marked_forced(factory):
    await snapshot(factory, PREV)
    a = await deployment(factory, "A", weights={"SPY": 0.1}, cash=10000)
    await activate(factory, a, dt.datetime(2026, 1, 6, 14, 0, tzinfo=dt.timezone.utc))
    result = await run(factory, broker=DryRunBroker(fake_broker(auto_fill=True)), dry_run=True)
    assert result["dry_run"] is True and result["dry_run_forced"] is False
    assert runner.DRY_RUN_FORCED_EVENT not in await event_kinds(factory)
    assert await runner.dry_run_due(factory) is None  # the CLI's `--dry-run` rebalance qualifies too


@pytest.mark.asyncio
async def test_protective_cycle_before_the_first_dry_run_is_not_forced_and_sends_its_exit(factory):
    """Q14: only a rebalance is forced dry; an exit only reduces risk, so it is never held back."""
    await snapshot(factory, PREV)
    a = await deployment(factory, "A", cash=9000, state={"risk": {"pending_exits": {
        str(SPY): {"symbol": "SPY", "rule": "stop_loss", "on": PREV.isoformat()}}}})
    await hold(factory, a, SPY, "SPY", 10, 100)
    await activate(factory, a, dt.datetime(2026, 1, 5, 14, 0, tzinfo=dt.timezone.utc))
    open_at = dt.datetime(2026, 1, 6, 14, 40, tzinfo=dt.timezone.utc)
    broker = MovingPriceBroker([90, 89.5], clock=default_clock(open_at))
    broker.set_position("SPY", 10, 100, current=90)
    broker.cash = Decimal(99000)
    clock = Clock(open_at)
    broker.clock_source = clock
    result = await run(factory, "protective", broker=broker, clock=clock)
    assert result["stopped_at"] is None, (result["stopped_at"], result["reason"])
    assert await runner.dry_run_due(factory) is not None  # a rebalance now would be forced dry
    assert result["dry_run"] is False and result["dry_run_forced"] is False
    (req,) = submits(broker)
    assert (req.side, req.symbol, req.qty) == ("sell", "SPY", Decimal(10))
    (order,) = await rows(factory, QuantOrder)
    assert order.intent == "protective_exit"
    kinds = await event_kinds(factory)
    assert runner.DRY_RUN_FORCED_EVENT not in kinds and runner.DRY_RUN_EVENT not in kinds
    # The exit does not lift the rule: the next rebalance is still a dry run.
    assert await runner.dry_run_due(factory) is not None


@pytest.mark.asyncio
async def test_shadow_only_cycle_is_never_forced(factory):
    await snapshot(factory, PREV)
    s = await deployment(factory, "S", status="shadow", mode="shadow")
    await activate(factory, s, dt.datetime(2026, 1, 6, 14, 0, tzinfo=dt.timezone.utc))  # not the paper book
    paused_shadow = await deployment(factory, "PS", status="paused", mode="shadow")
    await activate(factory, paused_shadow, dt.datetime(2026, 1, 6, 15, 0, tzinfo=dt.timezone.utc))
    assert await runner.dry_run_due(factory) is None
    for kind in ("rebalance", "protective", "intraday:1030"):
        result = await run(factory, kind, broker_factory=_no_broker)
        assert result["dry_run"] is False and result["dry_run_forced"] is False
    assert runner.DRY_RUN_FORCED_EVENT not in await event_kinds(factory)


@pytest.mark.asyncio
async def test_forced_dry_run_builds_the_dry_run_broker(factory, monkeypatch):
    """With no injected factory, the forced run builds `make_broker(cfg, dry_run=True)`."""
    from server.quant_worker.broker import factory as broker_factory_module

    await snapshot(factory, PREV)
    a = await deployment(factory, "A", weights={"SPY": 0.1}, cash=10000)
    await activate(factory, a, dt.datetime(2026, 1, 6, 14, 0, tzinfo=dt.timezone.utc))
    built = []

    def make_broker(cfg, *, dry_run=False):
        built.append(dry_run)
        return DryRunBroker(fake_broker(auto_fill=True))

    monkeypatch.setattr(broker_factory_module, "make_broker", make_broker)
    clock = Clock(REBALANCE_AT)
    await refresh_arming(factory, clock.at)
    result = await runner.run_cycle_job(
        {"kind": "rebalance", "session_date": DAY.isoformat(), "dry_run": False}, cfg=CFG, session_factory=factory,
        code_version="test-1", panel_loader=loader(PREV), actions_loader=lambda snap, start, end: [],
        clock=clock, sleep=clock.sleep)
    assert built == [True] and result["dry_run_forced"] is True and result["orders_submitted"] == 0


@pytest.mark.asyncio
async def test_missing_controls_row_fails_closed(factory):
    await snapshot(factory, PREV)
    await deployment(factory, "A", weights={"SPY": 0.1}, cash=10000)
    async with factory() as session:
        await session.delete(await session.get(QuantControls, 1))
        await session.commit()
    broker = fake_broker(auto_fill=True)
    result = await run(factory, broker=broker)
    assert (result["stopped_at"], result["reason"]) == ("pre_trade", "controls_missing")
    assert submits(broker) == [] and await rows(factory, QuantOrder) == []
    open_at = dt.datetime(2026, 1, 6, 14, 40, tzinfo=dt.timezone.utc)
    result = await run(factory, "protective", broker=fake_broker(open_at), clock=Clock(open_at))
    assert (result["stopped_at"], result["reason"]) == ("pre_trade", "controls_missing")
    (alert,) = await rows(factory, QuantAlert, QuantAlert.incident_key == "worker:controls_missing")
    assert alert.severity == "P1" and alert.occurrences == 2  # once per cycle
    stopped = [e.payload for e in await rows(factory, QuantEvent, QuantEvent.kind == "cycle_stopped")]
    assert stopped == [{"step": "pre_trade", "reason": "controls_missing"}] * 2
    assert await rows(factory, QuantControls) == []  # never inserted by the worker


# --- review follow-up 2026-12-14: R93-R95, R97-R99 -----------------------------------------------------------------

ENGAGED_AT = dt.datetime(2026, 1, 6, 20, 45, 30, tzinfo=dt.timezone.utc)


async def set_controls(factory, **values) -> None:
    async with factory() as session:
        controls = await session.get(QuantControls, 1)
        for key, value in values.items():
            setattr(controls, key, value)
        await session.commit()


class ControlsAfterFirstSubmit(FakeBroker):
    """Writes `controls` once its first order is in: the owner (or the API) acting mid-batch."""

    def __init__(self, factory, values, **kwargs):
        super().__init__(clock=default_clock(REBALANCE_AT), **kwargs)
        self.factory, self.values, self.done = factory, values, False
        self.set_price("SPY", 100)
        self.set_price("QQQ", 50)

    async def submit_order(self, req):
        placed = await super().submit_order(req)
        if not self.done:
            self.done = True
            await set_controls(self.factory, **self.values)
        return placed


@pytest.mark.asyncio
async def test_kill_switch_engaged_mid_batch(factory):
    """R93: the switch pulled after the first buy - no further buy, the sent one cancelled, one blocked event."""
    await snapshot(factory, PREV)
    await deployment(factory, "A", weights={"SPY": 0.1, "QQQ": 0.1}, cash=10000)
    broker = ControlsAfterFirstSubmit(factory, {"kill_switch_engaged": True, "engaged_by": "owner",
                                                "engaged_at": ENGAGED_AT})
    result = await run(factory, broker=broker)
    assert result["stopped_at"] is None
    (first,) = submits(broker)
    assert first.side == "buy"
    assert [args for name, args in broker.calls if name == "cancel_order"] == [
        (broker.orders[first.client_order_id].broker_order_id,)]
    assert broker.orders[first.client_order_id].status == "canceled"
    held_back = {SPY, QQQ} - {SPY if first.symbol == "SPY" else QQQ}
    blocked = [e for e in await rows(factory, QuantRiskEvent) if e.kind == "kill_switch" and e.action == "blocked"]
    assert [e.detail["dropped"] for e in blocked] == [sorted(held_back)]
    alerts = [a for a in await rows(factory, QuantAlert) if a.incident_key.startswith("worker:kill_switch")]
    assert [a.severity for a in alerts] == ["P1"]


@pytest.mark.asyncio
async def test_kill_switch_mid_batch_of_sells_cancels_open_buys(factory):
    """R93 (PR #384 review): the switch pulled after the first of two sells - the second sell still goes, and
    an open buy from an earlier cycle is cancelled then, although no buy is left in the batch to trip it."""
    await snapshot(factory, PREV)
    a = await deployment(factory, "A", weights={"SPY": 0.0, "QQQ": 0.0}, cash=1000)
    await hold(factory, a, SPY, "SPY", 10, 100)
    await hold(factory, a, QQQ, "QQQ", 10, 50)
    broker = ControlsAfterFirstSubmit(factory, {"kill_switch_engaged": True, "engaged_by": "owner",
                                                "engaged_at": ENGAGED_AT})
    broker.set_position("SPY", 10, 100)
    broker.set_position("QQQ", 10, 50)
    cid = "qearlierbuy"
    async with factory() as session:
        order = QuantOrder(cycle_id="rebalance:2026-01-05", client_order_id=cid, permaticker=SPYC, symbol="SPYC",
                           side="buy", order_type="limit", intent="rebalance", quantity=Decimal(1),
                           limit_price=Decimal(10), status="submitted")
        session.add(order)
        await session.flush()
        session.add(QuantOrderAllocation(order_id=order.id, deployment_id=a, quantity=Decimal(1)))
        await session.commit()
    placed = await FakeBroker.submit_order(broker, OrderRequest(client_order_id=cid, symbol="SPYC", side="buy",
                                                                qty=Decimal(1), order_type="limit",
                                                                limit_price=Decimal(10)))
    async with factory() as session:
        row = (await session.execute(select(QuantOrder).where(QuantOrder.client_order_id == cid))).scalar_one()
        row.broker_order_id = placed.broker_order_id
        await session.commit()
    broker.calls.clear()
    result = await run(factory, broker=broker)
    assert result["stopped_at"] is None, (result["stopped_at"], result["reason"])
    sent = submits(broker)
    assert [r.side for r in sent] == ["sell", "sell"]  # sells still go after the switch
    assert broker.orders[cid].status == "canceled"
    assert [args for name, args in broker.calls if name == "cancel_order"] == [(placed.broker_order_id,)]
    alerts = [x for x in await rows(factory, QuantAlert) if x.incident_key.startswith("worker:kill_switch")]
    assert [x.severity for x in alerts] == ["P1"]


@pytest.mark.asyncio
@pytest.mark.parametrize("gate", ["stale_snapshot", "unknown_open_order"])
async def test_kill_effects_when_cycle_stops(factory, gate):
    """R94: a cycle that stops before submit still cancels open buys while the switch is engaged - at
    ingest (before any broker was built) and at pre-trade."""
    await snapshot(factory, dt.date(2026, 1, 2) if gate == "stale_snapshot" else PREV)
    a = await deployment(factory, "A", weights={}, cash=9000)  # targets nothing: sells what it holds
    await hold(factory, a, SPY, "SPY", 10, 100)
    broker = fake_broker()
    broker.set_position("SPY", 10, 100)
    buy = await broker.submit_order(OrderRequest(client_order_id="manual-buy", symbol="QQQ", side="buy",
                                                 qty=Decimal(1), order_type="limit", limit_price=Decimal(40)))
    broker.calls.clear()
    await set_controls(factory, kill_switch_engaged=True, engaged_by="owner", engaged_at=ENGAGED_AT)
    result = await run(factory, broker=broker)
    assert (result["stopped_at"], result["reason"]) == (
        ("ingest", "stale_snapshot") if gate == "stale_snapshot" else ("pre_trade", "unknown_open_order"))
    assert submits(broker) == []
    assert [args for name, args in broker.calls if name == "cancel_order"] == [(buy.broker_order_id,)]
    assert broker.orders["manual-buy"].status == "canceled"


@pytest.mark.asyncio
async def test_kill_effects_on_stop_skip_a_dry_run_and_a_clear_switch(factory):
    """R94: no cancel when the switch is clear, and none on a dry run."""
    await snapshot(factory, dt.date(2026, 1, 2))
    await deployment(factory, "A", weights={"SPY": 0.1}, cash=10000)
    broker = fake_broker()
    await broker.submit_order(OrderRequest(client_order_id="manual-buy", symbol="QQQ", side="buy", qty=Decimal(1),
                                           order_type="limit", limit_price=Decimal(40)))
    broker.calls.clear()
    await run(factory, broker=broker)
    assert [name for name, _ in broker.calls if name == "cancel_order"] == []
    await set_controls(factory, kill_switch_engaged=True, engaged_by="owner", engaged_at=ENGAGED_AT)
    await run(factory, broker=broker, dry_run=True)
    assert [name for name, _ in broker.calls if name == "cancel_order"] == []


@pytest.mark.asyncio
async def test_api_disarmed_sends_nothing(factory):
    """R95: `api_paper_armed` false - the broker is never built and the paper book sits the cycle out."""
    await snapshot(factory, PREV)
    await deployment(factory, "A", weights={"SPY": 0.1}, cash=10000)
    await set_controls(factory, api_paper_armed=False)
    built = []
    result = await run(factory, broker_factory=lambda: built.append(1) or fake_broker())
    assert built == [] and result["orders_submitted"] == 0 and await rows(factory, QuantOrder) == []
    assert [e.payload for e in await rows(factory, QuantEvent, QuantEvent.kind == "paper_disabled")] == [
        {"deployments": ["A"], "disarmed_by": "api", "lease_lapsed": False}]
    (alert,) = await rows(factory, QuantAlert, QuantAlert.incident_key == "worker:paper_disarmed_by_api")
    assert alert.severity == "P2"


@pytest.mark.asyncio
@pytest.mark.parametrize("case", ["fresh", "lapsed", "future", "never"])
async def test_api_arming_lease(factory, case):
    """R111: the API's arming counts only within five minutes of `api_armed_at`; a lapsed lease
    disarms the paper book, and the alert says the lease lapsed."""
    await snapshot(factory, PREV)
    await deployment(factory, "A", weights={"SPY": 0.1}, cash=10000)
    armed_at = {"fresh": REBALANCE_AT - dt.timedelta(minutes=4), "lapsed": REBALANCE_AT - dt.timedelta(minutes=6),
                "future": REBALANCE_AT + dt.timedelta(minutes=6), "never": None}[case]
    await set_controls(factory, api_armed_at=armed_at)
    broker = fake_broker()
    result = await run(factory, broker=broker, refresh=False)
    if case == "fresh":
        assert result["orders_submitted"] == 1 and len(submits(broker)) == 1
        assert await rows(factory, QuantEvent, QuantEvent.kind == "paper_disabled") == []
        return
    assert result["orders_submitted"] == 0 and submits(broker) == []
    (event,) = await rows(factory, QuantEvent, QuantEvent.kind == "paper_disabled")
    assert event.payload == {"deployments": ["A"], "disarmed_by": "api", "lease_lapsed": True}
    (alert,) = await rows(factory, QuantAlert, QuantAlert.incident_key == "worker:paper_disarmed_by_api")
    assert "lapsed" in alert.title and alert.detail["lease_lapsed"] is True


def test_api_arming_reads():
    """R111: (armed, lapsed) from a controls row - no row, false, NULL time, stale, fresh."""
    from types import SimpleNamespace

    from server.quant_worker.cycle import context as cyctx

    now = REBALANCE_AT
    row = lambda armed, at: SimpleNamespace(api_paper_armed=armed, api_armed_at=at)  # noqa: E731
    assert cyctx.api_arming(None, now) == (False, False)
    assert cyctx.api_arming(row(False, now), now) == (False, False)
    assert cyctx.api_arming(row(True, None), now) == (False, True)
    assert cyctx.api_arming(row(True, now - cyctx.API_ARMING_LEASE), now) == (True, False)
    assert cyctx.api_arming(row(True, now - cyctx.API_ARMING_LEASE - dt.timedelta(seconds=1)), now) == (False, True)
    assert cyctx.api_arming(row(True, (now - dt.timedelta(minutes=1)).replace(tzinfo=None)), now) == (True, False)
    # A lease dated ahead of the worker's clock gets 60 s of slack, not the whole five minutes.
    assert cyctx.api_arming(row(True, now + cyctx.API_ARMING_SKEW), now) == (True, False)
    assert cyctx.api_arming(row(True, now + dt.timedelta(minutes=2)), now) == (False, True)


@pytest.mark.asyncio
@pytest.mark.parametrize("case", ["stale", "future"])
async def test_api_lease_lapses_mid_batch(factory, case):
    """R111: the lease re-read before every order - one gone stale (or moved far ahead) stops the batch."""
    await snapshot(factory, PREV)
    await deployment(factory, "A", weights={"SPY": 0.1, "QQQ": 0.1}, cash=10000)
    shift = dt.timedelta(minutes=-6 if case == "stale" else 6)
    broker = ControlsAfterFirstSubmit(factory, {"api_armed_at": REBALANCE_AT + shift})
    result = await run(factory, broker=broker)
    assert (result["stopped_at"], result["reason"]) == ("submit", "paper_disarmed")
    assert len(submits(broker)) == 1
    (event,) = await rows(factory, QuantEvent, QuantEvent.kind == "paper_disarmed")
    assert len(event.payload["unsent"]) == 1 and event.payload["lease_lapsed"] is True
    (alert,) = await rows(factory, QuantAlert, QuantAlert.incident_key == "worker:paper_disarmed_by_api")
    assert "lapsed" in alert.title


@pytest.mark.asyncio
async def test_controls_row_gone_mid_batch(factory):
    """R111: the `controls` row deleted mid-batch stops it as `controls_missing` (P1), not as the API's arming."""
    from sqlalchemy import delete

    class RowGone(ControlsAfterFirstSubmit):
        async def submit_order(self, req):
            placed = await FakeBroker.submit_order(self, req)
            if not self.done:
                self.done = True
                async with self.factory() as session:
                    await session.execute(delete(QuantControls))
                    await session.commit()
            return placed

    await snapshot(factory, PREV)
    await deployment(factory, "A", weights={"SPY": 0.1, "QQQ": 0.1}, cash=10000)
    broker = RowGone(factory, {})
    result = await run(factory, broker=broker)
    assert (result["stopped_at"], result["reason"]) == ("submit", "controls_missing")
    assert len(submits(broker)) == 1
    (alert,) = await rows(factory, QuantAlert, QuantAlert.incident_key == "worker:controls_missing")
    assert alert.severity == "P1"
    assert await rows(factory, QuantAlert, QuantAlert.incident_key == "worker:paper_disarmed_by_api") == []


@pytest.mark.asyncio
async def test_api_disarmed_mid_batch_stops(factory):
    """R95: the API gone dark after the first order - the rest of the batch is not sent."""
    await snapshot(factory, PREV)
    await deployment(factory, "A", weights={"SPY": 0.1, "QQQ": 0.1}, cash=10000)
    broker = ControlsAfterFirstSubmit(factory, {"api_paper_armed": False})
    result = await run(factory, broker=broker)
    assert (result["stopped_at"], result["reason"]) == ("submit", "paper_disarmed")
    assert len(submits(broker)) == 1
    (event,) = await rows(factory, QuantEvent, QuantEvent.kind == "paper_disarmed")
    assert len(event.payload["unsent"]) == 1


@pytest.mark.asyncio
async def test_account_peak_is_all_time(factory):
    """R97: a peak 300 sessions back (outside the 260-session window) still fires the −25% kill."""
    await snapshot(factory, PREV)
    await deployment(factory, "A", weights={"SPY": 0.1}, cash=10000)
    days = sessions_ending(previous_session_day(PREV), 300)
    async with factory() as session:
        for k, day in enumerate(days):
            equity = 140000 if k == 0 else 100000
            session.add(QuantAccountNavDaily(session_date=day, equity=equity, cash=equity, gross_exposure=0))
        await session.commit()
    cy = runner.Cycle("rebalance", DAY, False, cfg=CFG, session_factory=factory, code_version="t", job_id=None,
                      broker_factory=None, panel_loader=None, actions_loader=None, clock=None, sleep=None)
    assert len(await runner.nav.account_history(cy)) == runner.nav.HISTORY
    assert await runner.nav.account_peak(cy) == 140000.0
    broker = fake_broker()
    broker.cash = Decimal(100000)
    await run(factory, broker=broker)
    controls = (await rows(factory, QuantControls))[0]
    assert controls.kill_switch_engaged and controls.engaged_by == "worker"
    assert controls.engaged_reason.startswith("account_trigger:")


@pytest.mark.parametrize("case", ["withdrawal", "deposit", "rerun"])
def test_peak_nav_follows_funding(case):
    """R98: the peak moves with a funding transfer, once per session however often the update runs."""
    nav_mod = runner.nav
    state = {"peak_nav": 12000.0}
    if case == "withdrawal":  # 2,000 out at no loss: no drawdown
        assert nav_mod.next_peak(state, DAY, 10000.0, -2000.0) == 10000.0
    elif case == "deposit":  # 3,000 in, then a 1% loss: drawdown from 15,000, not from 15,000 − 3,000
        assert nav_mod.next_peak(state, DAY, 14850.0, 3000.0) == 15000.0
    else:
        nav_mod.next_peak(state, DAY, 10000.0, -2000.0)
        assert nav_mod.next_peak(state, DAY, 10000.0, -2000.0) == 10000.0  # not 8,000 vs 10,000 again
        assert nav_mod.next_peak(state, DAY + dt.timedelta(days=1), 9500.0, 0.0) == 10000.0
    assert state["peak_day"] in (DAY.isoformat(), (DAY + dt.timedelta(days=1)).isoformat())


@pytest.mark.asyncio
async def test_mismatch_still_updates_unaffected_deployments(factory):
    """R99: a break on SPY pauses A (it holds SPY); B, which does not, still gets its NAV row."""
    await snapshot(factory, DAY)
    a = await deployment(factory, "A", weights={"SPY": 0.2}, cash=9000)
    b = await deployment(factory, "B", weights={"QQQ": 0.1}, cash=9500)
    await hold(factory, a, SPY, "SPY", 10, 100)
    await hold(factory, b, QQQ, "QQQ", 10, 50)
    broker = fake_broker(at=POST_CLOSE_AT)
    broker.set_clock(is_open=False)
    broker.set_position("QQQ", 10, 50)  # SPY is gone at the broker: unexplained
    broker.cash = Decimal(100000) - 1000 - 500
    result = await run(factory, "post_close", broker=broker)
    assert (result["stopped_at"], result["reason"]) == ("reconcile", "reconciliation_mismatch")
    navs = {r.deployment_id: r for r in await rows(factory, QuantDeploymentNavDaily)}
    assert set(navs) == {b} and navs[b].detail["book"] == "paper"
    assert await rows(factory, QuantAccountNavDaily) == []  # A is left out, so no account row
    deps = {d.id: d for d in await rows(factory, QuantDeployment)}
    assert deps[a].status == "paused" and deps[b].status == "paper"
    (event,) = await rows(factory, QuantEvent, QuantEvent.kind == "partial_update")
    assert event.payload == {"excluded": [str(a)]}
    stopped = [e.payload for e in await rows(factory, QuantEvent, QuantEvent.kind == "cycle_stopped")]
    assert stopped == [{"step": "reconcile", "reason": "reconciliation_mismatch"}]


@pytest.mark.asyncio
@pytest.mark.parametrize("layer", ["deployment", "global", "env"])
async def test_caps_hold_at_limit_price(factory, layer):
    """R96: a $1,000 cap on a $5,000 buy - the journalled notional (qty × the close × 1.05 limit) stays
    within it at every dollar layer, not only at the close."""
    from dataclasses import replace

    from server.models.quant import QuantGlobalLimits

    await snapshot(factory, PREV)
    dep = await deployment(factory, "A", weights={"SPY": 0.5}, cash=10000)
    cfg = CFG
    async with factory() as session:
        if layer == "deployment":
            (await session.get(QuantDeploymentLimits, dep)).max_order_notional = 1000
        elif layer == "global":
            (await session.get(QuantGlobalLimits, 1)).max_order_notional = 1000
        await session.commit()
    if layer == "env":
        cfg = replace(CFG, max_daily_notional=Decimal(1000))
    broker = fake_broker()
    clock = Clock(REBALANCE_AT)
    await refresh_arming(factory, clock.at)
    result = await runner.run_cycle_job(
        {"kind": "rebalance", "session_date": DAY.isoformat(), "dry_run": False}, cfg=cfg, session_factory=factory,
        code_version="test-1", broker_factory=lambda: broker, panel_loader=loader(PREV),
        actions_loader=lambda snap, start, end: [], clock=clock, sleep=clock.sleep)
    assert result["stopped_at"] is None, result
    (order,) = await rows(factory, QuantOrder)
    assert order.side == "buy" and order.limit_price == Decimal("105.00")
    assert Decimal(900) < order.quantity * order.limit_price <= Decimal(1000)
