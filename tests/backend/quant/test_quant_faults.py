"""Fault injection for the trading cycle (step 19b): every Appendix C3 failure mode gives
exactly its response and alert and nothing is sent twice (R70); CB1-CB12 each fire under
their trigger (R71); the worker's half of R61 (a risk-drift re-allocation is proposed,
never applied); and the post-close refresh of Alpaca's instrument flags (Q2, Q5).

The cycle runs for real against the file-backed SQLite database, the stub strategy and
the seeding helpers of `test_quant_cycle.py`, with a `FakeBroker` whose clock follows the
worker's (so the 30 s exit confirmation never reads as clock drift).
"""

import datetime as dt
from dataclasses import replace
from decimal import Decimal

import numpy as np
import pytest
import pytest_asyncio
from sqlalchemy import update
from sqlalchemy.exc import OperationalError

from server.models.quant import (
    QuantAccountNavDaily,
    QuantAlert,
    QuantControls,
    QuantDeployment,
    QuantDeploymentLimits,
    QuantDeploymentNavDaily,
    QuantEvent,
    QuantInstrument,
    QuantOrder,
    QuantRiskEvent,
)
from server.quant_worker.broker.base import (
    BrokerAuthError,
    BrokerRateLimited,
    BrokerUnavailable,
    OrderRequest,
)
from server.quant_worker.broker.factory import make_broker
from server.quant_worker.broker.fake import FakeBroker, default_clock
from server.quant_worker.catalog import registry
from server.quant_worker.catalog.context import panel_from_closes
from server.quant_worker.cycle import allocation, execution, runner
from server.quant_worker.cycle import orders as order_math
from server.quant_worker.cycle.market import CorporateAction
from tests.backend.quant.test_quant_cycle import (
    CFG,
    DAY,
    POST_CLOSE_AT,
    PREV,
    QQQ,
    REBALANCE_AT,
    SPY,
    SPYC,
    TICKERS,
    Clock,
    StubStrategy,
    cycle_database,
    deployment,
    hold,
    refresh_arming,
    rows,
    sessions_ending,
    snapshot,
    state_of,
    submits,
)

OPEN_AT = dt.datetime(2026, 1, 6, 14, 40, tzinfo=dt.timezone.utc)  # 09:40 New York
INTRADAY_AT = dt.datetime(2026, 1, 6, 15, 30, tzinfo=dt.timezone.utc)
NEXT = dt.date(2026, 1, 7)


@pytest_asyncio.fixture
async def factory(tmp_path):
    async with cycle_database(tmp_path) as made:
        yield made


@pytest.fixture(autouse=True)
def stub_strategy(monkeypatch):
    monkeypatch.setattr(registry, "strategy", lambda key: StubStrategy())


class SyncedBroker(FakeBroker):
    """A FakeBroker whose clock reads the worker's test clock."""

    source = None
    buying_power = None

    async def clock(self):
        if self.source is not None:
            self.set_clock(timestamp=self.source.at)
        return await super().clock()

    async def account(self):
        acct = await super().account()
        return acct if self.buying_power is None else replace(acct, buying_power=Decimal(self.buying_power))


def broker_at(at: dt.datetime = REBALANCE_AT, *, closed: bool = False, **kwargs) -> SyncedBroker:
    broker = SyncedBroker(clock=default_clock(at), **kwargs)
    broker.set_price("SPY", 100)
    broker.set_price("QQQ", 50)
    if closed:
        broker.set_clock(is_open=False)
    return broker


def closes(end: dt.date, last=None, n: int = 40):
    close = np.array([[100.0, 50.0]] * n, dtype=np.float64)
    for ticker, price in (last or {}).items():
        close[-1, TICKERS.index(ticker)] = price
    panel = panel_from_closes(close, tickers=TICKERS, sessions=np.array(sessions_ending(end, n), dtype="datetime64[D]"))
    return lambda snapshot, versions: panel


def at_for(kind: str) -> dt.datetime:
    if kind == "rebalance":
        return REBALANCE_AT
    if kind == "post_close":
        return POST_CLOSE_AT
    return INTRADAY_AT if kind.startswith("intraday") else OPEN_AT


async def go(factory, kind="rebalance", day=DAY, *, broker=None, clock=None, panel=None, actions=None, cfg=CFG,
             broker_factory=None):
    clock = clock or Clock(at_for(kind) + (day - DAY))
    if isinstance(broker, SyncedBroker):
        broker.source = clock
    await refresh_arming(factory, clock.at)  # the API's lease, fresh at the cycle's clock (R111)
    return await runner.run_cycle_job(
        {"kind": kind, "session_date": day.isoformat(), "dry_run": False}, cfg=cfg, session_factory=factory,
        code_version="test-1", broker_factory=broker_factory or (lambda: broker),
        panel_loader=panel or closes(PREV if kind == "rebalance" else DAY),
        actions_loader=lambda snap, start, end: list(actions or []), clock=clock, sleep=clock.sleep)


async def severities(factory, key: str) -> list[str]:
    return [a.severity for a in await rows(factory, QuantAlert, QuantAlert.incident_key == key)]


async def alert_keys(factory) -> set[str]:
    return {a.incident_key for a in await rows(factory, QuantAlert)}


async def risk_events(factory, kind: str) -> list[QuantRiskEvent]:
    return await rows(factory, QuantRiskEvent, QuantRiskEvent.kind == kind)


async def pending_exit_holder(factory, *, current=90, **kwargs):
    """A paper deployment holding 10 SPY with a close-based stop queued for the next protective cycle."""
    dep = await deployment(factory, "A", cash=9000, state={"risk": {"pending_exits": {
        str(SPY): {"symbol": "SPY", "rule": "stop_loss", "on": PREV.isoformat()}}}}, **kwargs)
    await hold(factory, dep, SPY, "SPY", 10, 100)
    broker = broker_at(OPEN_AT)
    broker.set_position("SPY", 10, 100, current=current)
    broker.cash = Decimal(99000)
    return dep, broker


async def post_close_book(factory, **kwargs):
    await snapshot(factory, DAY)
    dep = await deployment(factory, "A", weights={"SPY": 0.2}, cash=9000, **kwargs)
    await hold(factory, dep, SPY, "SPY", 10, 100, high=110, stop=90)
    broker = broker_at(POST_CLOSE_AT, closed=True)
    broker.set_position("SPY", 10, 100)
    broker.cash = Decimal(100000) - 1000
    return dep, broker


async def seed_order(factory, day: dt.date, *, status="expired", perma=SPY, symbol="SPY", qty=10, filled=0):
    async with factory() as session:
        session.add(QuantOrder(cycle_id=f"rebalance:{day.isoformat()}", client_order_id=f"q-{day}-{perma}",
                               permaticker=perma, symbol=symbol, side="buy", order_type="limit", intent="rebalance",
                               quantity=Decimal(qty), filled_quantity=Decimal(filled), limit_price=Decimal(105),
                               status=status))
        await session.commit()


# --- C3: one case per row --------------------------------------------------------------------------------------


async def case_vendor_late(factory):
    """Snapshot one session late: no signal cycle, P2; protective exits from the prior close still run."""
    await snapshot(factory, dt.date(2026, 1, 2))
    dep, broker = await pending_exit_holder(factory)
    result = await go(factory, broker=broker)
    assert (result["stopped_at"], result["reason"]) == ("ingest", "stale_snapshot")
    assert submits(broker) == []
    assert await severities(factory, "worker:stale_data:2026-01-06") == ["P2"]
    result = await go(factory, "protective", broker=broker)
    assert result["stopped_at"] is None, result
    (req,) = submits(broker)
    assert (req.symbol, req.side, req.qty, req.limit_price) == ("SPY", "sell", Decimal(10), Decimal("88.20"))
    return [broker]


async def case_vendor_late_two_sessions(factory):
    """Two sessions behind (only the listing snapshot of 2025-12-31): P1."""
    await deployment(factory, "A", weights={"SPY": 0.1}, cash=10000)
    broker = broker_at()
    result = await go(factory, broker=broker)
    assert result["reason"] == "stale_snapshot" and submits(broker) == []
    assert await severities(factory, "worker:stale_data_p1:2025-12-31") == ["P1"]
    return [broker]


async def case_vendor_failed(factory):
    """A failed file (rows < 95% of prior, held symbols missing): P2, no signal cycle, exits allowed."""
    await snapshot(factory, PREV, "failed")
    dep, broker = await pending_exit_holder(factory)
    result = await go(factory, broker=broker)
    assert (result["stopped_at"], result["reason"]) == ("ingest", "failed_snapshot")
    assert await severities(factory, "worker:data_failed:2026-01-05") == ["P2"]
    result = await go(factory, "protective", broker=broker)
    assert result["stopped_at"] is None, result
    assert [(r.symbol, r.side) for r in submits(broker)] == [("SPY", "sell")]
    return [broker]


async def case_bad_print(factory):
    """A 30% ETF jump with no ACTIONS event: quarantined (no order), P2; with the event it trades."""
    await snapshot(factory, PREV)
    await deployment(factory, "A", weights={"SPY": 0.1, "QQQ": 0.1}, cash=10000)
    broker = broker_at()
    panel = closes(PREV, {"SPY": 130.0})
    result = await go(factory, broker=broker, panel=panel)
    assert result["stopped_at"] is None, result
    assert [r.symbol for r in submits(broker)] == ["QQQ"]  # SPY's signal is frozen
    (event,) = await risk_events(factory, "quarantine")
    assert event.detail["reason"] == "bad_print" and event.action == "signal_frozen"
    assert await severities(factory, "worker:quarantine:SPY:2026-01-05") == ["P2"]
    # The same move explained by an ACTIONS event is not a bad print.
    split = CorporateAction(SPY, "SPY", PREV, "split", ratio=0.77)
    result = await go(factory, broker=broker, panel=panel, actions=[split])
    assert [r.symbol for r in submits(broker)] == ["QQQ", "SPY"]
    return [broker]


async def case_vendor_broker_gap(factory):
    """A held symbol's vendor close 2.9% from Alpaca's `lastday_price`: quarantined, P2."""
    await snapshot(factory, PREV)
    dep = await deployment(factory, "A", weights={"SPY": 0.2}, cash=9000)
    await hold(factory, dep, SPY, "SPY", 10, 100)
    broker = broker_at()
    broker.set_position("SPY", 10, 100)
    broker.set_price("SPY", 100, lastday=103)
    broker.cash = Decimal(99000)
    result = await go(factory, broker=broker)
    assert result["stopped_at"] is None, result
    assert submits(broker) == []
    (event,) = await risk_events(factory, "quarantine")
    assert event.detail["reason"] == "vendor_broker_mismatch"
    assert await severities(factory, "worker:quarantine:SPY:2026-01-05") == ["P2"]
    return [broker]


async def case_frozen_intraday_price(factory):
    """`current_price` unchanged > 5 min: intraday monitor suspended, P2; close-based stops continue."""
    await snapshot(factory, PREV)
    dep = await deployment(factory, "A", cash=9000, stop_loss=0.05, stop_check="intraday")
    await hold(factory, dep, SPY, "SPY", 10, 100)
    broker = broker_at(INTRADAY_AT)
    broker.set_position("SPY", 10, 100, current=99)
    broker.cash = Decimal(99000)
    await go(factory, "intraday:1030", broker=broker, clock=Clock(INTRADAY_AT))
    assert "SPY" not in str((await state_of(factory, dep))["risk"].get("intraday_suspended", {}))
    result = await go(factory, "intraday:1036", broker=broker, clock=Clock(INTRADAY_AT + dt.timedelta(minutes=6)))
    assert result["stopped_at"] is None, result
    suspended = (await state_of(factory, dep))["risk"]["intraday_suspended"]
    assert suspended[str(SPY)]["symbol"] == "SPY"
    assert await severities(factory, "worker:frozen_price:SPY:2026-01-06") == ["P2"]
    assert [e.action for e in await risk_events(factory, "frozen_price")] == ["intraday_suspended"]
    # A close-based stop still exits while the intraday check is suspended.
    async with factory() as session:
        row = await session.get(QuantDeployment, dep)
        row.state = {**row.state, "risk": {**row.state["risk"], "pending_exits": {
            str(SPY): {"symbol": "SPY", "rule": "stop_loss", "on": PREV.isoformat()}}}}
        await session.commit()
    result = await go(factory, "intraday:1040", broker=broker, clock=Clock(INTRADAY_AT + dt.timedelta(minutes=10)))
    assert [(r.symbol, r.side) for r in submits(broker)] == [("SPY", "sell")]
    # The quote moves again: the monitor resumes.
    broker.set_price("SPY", "99.5")
    await go(factory, "intraday:1050", broker=broker, clock=Clock(INTRADAY_AT + dt.timedelta(minutes=20)))
    assert str(SPY) not in (await state_of(factory, dep))["risk"]["intraday_suspended"]
    return [broker]


async def case_duplicate_order(factory):
    """A reused client_order_id is refused by the broker: logged, P2, not retried, the symbol not frozen."""
    await snapshot(factory, PREV)
    dep = await deployment(factory, "A", weights={"SPY": 0.1}, cash=10000)
    broker = broker_at()
    cid = order_math.client_order_id("rebalance:2026-01-06", SPY, "buy")
    await broker.submit_order(OrderRequest(client_order_id=cid, symbol="SPY", side="buy", qty=Decimal(1),
                                           order_type="limit", limit_price=Decimal(90)))
    broker.orders[cid] = replace(broker.orders[cid], status="canceled")  # not open, so CB4 does not see it
    broker.calls.clear()
    await go(factory, broker=broker)
    assert [r.client_order_id for r in submits(broker)] == [cid]
    (row,) = await rows(factory, QuantOrder)
    assert row.status == "rejected"
    assert await severities(factory, f"worker:duplicate:{cid}") == ["P2"]
    assert str(SPY) not in (await state_of(factory, dep)).get("risk", {}).get("frozen", {})
    await go(factory, broker=broker)  # never retried
    assert len(submits(broker)) == 1 and len(await rows(factory, QuantOrder)) == 1
    return []  # the broker saw the id twice by construction: the first was the test's own


class RefusingLock:
    def __init__(self):
        self.calls = []

    async def acquire(self):
        self.calls.append("acquire")
        return False

    async def alive(self):
        return False

    async def release(self):
        self.calls.append("release")


async def case_two_workers(factory):
    """`pg_try_advisory_lock` refused: the second worker exits 75 before running anything, P1."""
    from server.quant_worker import __main__ as worker
    from server.quant_worker import config, guard

    ran = []
    lock = RefusingLock()
    cfg = config.WorkerConfig(database_url="sqlite+aiosqlite://", worker_id="second", poll_seconds=0.01)
    code = await worker.run(cfg, factory, lock=lock, handlers={"trading_cycle": lambda job: ran.append(job)})
    assert code == guard.EXIT_SECOND_INSTANCE and ran == [] and lock.calls == ["acquire"]
    assert await severities(factory, "worker:second_instance") == ["P1"]
    return []


async def case_submit_timeout(factory):
    """No ack and never found: `submit_unknown`, backoff lookups, symbol frozen everywhere, P1, never resent."""
    await snapshot(factory, PREV)
    a = await deployment(factory, "A", weights={"SPY": 0.1}, cash=10000)
    b = await deployment(factory, "B", status="shadow", mode="shadow")
    broker = broker_at()
    broker.timeout_on_submit(1, reached=False)
    clock = Clock(REBALANCE_AT)
    await go(factory, broker=broker, clock=clock)
    (order,) = await rows(factory, QuantOrder)
    assert order.status == "submit_unknown" and clock.sleeps == list(execution.LOOKUP_BACKOFF)
    for dep in (a, b):
        assert (await state_of(factory, dep))["risk"]["frozen"][str(SPY)]["reason"] == "submit_unknown"
    assert await severities(factory, f"worker:submit_unknown:{order.client_order_id}") == ["P1"]
    await go(factory, broker=broker)
    assert len(submits(broker)) == 1
    return [broker]


async def case_broker_5xx(factory):
    """Three 5xx in ten minutes: backoff between reads, then the cycle stops, P2."""
    await snapshot(factory, PREV)
    dep, broker = await pending_exit_holder(factory)
    for _ in range(3):
        broker.fail_next("positions", BrokerUnavailable("503", status=503))
    clock = Clock(OPEN_AT)
    result = await go(factory, "protective", broker=broker, clock=clock)
    assert (result["stopped_at"], result["reason"]) == ("risk", "broker_error_streak")
    assert clock.sleeps == [1, 2] and submits(broker) == []
    assert await severities(factory, "worker:broker_errors") == ["P2"]
    assert len(await rows(factory, QuantEvent, QuantEvent.kind == "broker_error")) == 3
    assert not any(k.startswith("worker:broker_down") for k in await alert_keys(factory))
    return [broker]


async def case_broker_429(factory):
    """Any 429: back off by Retry-After, then stop the cycle, P2."""
    await snapshot(factory, PREV)
    dep, broker = await pending_exit_holder(factory)
    broker.fail_next("positions", BrokerRateLimited(retry_after=7))
    clock = Clock(OPEN_AT)
    result = await go(factory, "protective", broker=broker, clock=clock)
    assert result["reason"] == "broker_rate_limited" and clock.sleeps == [7.0]
    assert await severities(factory, "worker:broker_rate_limited") == ["P2"] and submits(broker) == []
    return [broker]


async def case_broker_down_window(factory):
    """The broker down at close − 15 min, or the batch still unsent at close − 2 min: the day is skipped
    (no fallback order type), P1."""
    await snapshot(factory, PREV)
    await deployment(factory, "A", weights={"SPY": 0.1}, cash=10000)
    broker = broker_at()
    for _ in range(3):
        broker.fail_next("account", BrokerUnavailable("502", status=502))
    result = await go(factory, broker=broker)
    assert result["reason"] == "broker_error_streak" and submits(broker) == []
    assert await severities(factory, "worker:broker_down:2026-01-06") == ["P1"]
    # Up again, but only at 15:58:30 New York: past close − 2 min, nothing is sent.
    late = Clock(dt.datetime(2026, 1, 6, 20, 58, 30, tzinfo=dt.timezone.utc))
    result = await go(factory, broker=broker, clock=late)
    assert (result["stopped_at"], result["reason"]) == ("submit", "execution_window_closed")
    assert submits(broker) == [] and await rows(factory, QuantOrder) == []
    assert [a.occurrences for a in await rows(factory, QuantAlert,
                                              QuantAlert.incident_key == "worker:broker_down:2026-01-06")] == [2]
    return [broker]


async def case_auth_failure(factory):
    """401/403: all trading halted for the cycle, P1."""
    await snapshot(factory, PREV)
    await deployment(factory, "A", weights={"SPY": 0.1}, cash=10000)
    broker = broker_at()
    broker.fail_next("account", BrokerAuthError("bad key", status=403))
    result = await go(factory, broker=broker)
    assert result["reason"] == "broker_auth" and submits(broker) == []
    assert await severities(factory, "worker:broker_auth") == ["P1"]
    return [broker]


async def case_unfilled(factory):
    """A day order ends unfilled: recomputed next cycle, P3."""
    dep, broker = await post_close_book(factory)
    await seed_order(factory, DAY)
    result = await go(factory, "post_close", broker=broker)
    assert result["stopped_at"] is None, result
    assert await severities(factory, "worker:unfilled:SPY:2026-01-06") == ["P3"]
    assert await severities(factory, "worker:unfilled_streak:SPY") == []
    return [broker]


async def case_unfilled_three_sessions(factory):
    """Unfilled three sessions running (likely halted): P2."""
    dep, broker = await post_close_book(factory)
    for day in (dt.date(2026, 1, 2), PREV, DAY):
        await seed_order(factory, day)
    await go(factory, "post_close", broker=broker)
    assert await severities(factory, "worker:unfilled_streak:SPY") == ["P2"]
    assert await severities(factory, "worker:unfilled:SPY:2026-01-06") == []
    return [broker]


async def case_reject_buying_power(factory):
    """A buying-power reject: the remaining buys re-sized to the buying power left, P2, not frozen."""
    await snapshot(factory, PREV)
    dep = await deployment(factory, "A", weights={"SPY": 0.5, "QQQ": 0.3}, cash=10000)
    broker = broker_at()
    broker.reject_symbol("SPY", "insufficient buying power")
    broker.buying_power = 1050
    result = await go(factory, broker=broker)
    assert result["stopped_at"] is None, result
    assert [(r.symbol, r.qty) for r in submits(broker)] == [("SPY", Decimal(50)), ("QQQ", Decimal(20))]
    assert await severities(factory, "worker:reject:SPY") == ["P2"]
    assert "frozen" not in (await state_of(factory, dep))["risk"] or \
        str(SPY) not in (await state_of(factory, dep))["risk"]["frozen"]
    (resized,) = await rows(factory, QuantEvent, QuantEvent.kind == "buy_resized")
    assert Decimal(resized.payload["resized_qty"]) == 20
    return [broker]


async def case_reject_other(factory):
    """Not fractionable / halted: the symbol frozen (`order_rejected`), P2."""
    await snapshot(factory, PREV)
    dep = await deployment(factory, "A", weights={"SPY": 0.1}, cash=10000)
    broker = broker_at()
    broker.reject_symbol("SPY", "asset SPY is halted")
    await go(factory, broker=broker)
    assert (await state_of(factory, dep))["risk"]["frozen"][str(SPY)]["reason"] == "order_rejected"
    assert await severities(factory, "worker:reject:SPY") == ["P2"]
    return [broker]


async def case_reject_streak(factory):
    """A third reject in a row for a deployment pauses it, P2; an accepted order resets the count."""
    await snapshot(factory, PREV)
    a = await deployment(factory, "A", weights={"SPY": 0.1}, cash=10000, state={"risk": {"reject_streak": 2}})
    b = await deployment(factory, "B", weights={"QQQ": 0.1}, cash=10000, state={"risk": {"reject_streak": 2}})
    broker = broker_at()
    broker.reject_symbol("SPY", "asset SPY is not fractionable")
    await go(factory, broker=broker)
    rows_ = {d.id: d for d in await rows(factory, QuantDeployment)}
    assert (rows_[a].status, rows_[a].pause_reason) == ("paused", "reject_streak")
    assert rows_[b].status == "paper" and (await state_of(factory, b))["risk"]["reject_streak"] == 0
    assert await severities(factory, f"worker:reject_streak:{a}") == ["P2"]
    return [broker]


async def case_split(factory):
    """Split: ledger and `position_risk_state` scaled before reconciliation, P3."""
    dep, broker = await post_close_book(factory)
    broker.split("SPY", 2)
    result = await go(factory, "post_close", broker=broker, actions=[CorporateAction(SPY, "SPY", DAY, "split", ratio=2.0)])
    assert result["stopped_at"] is None, result
    assert await severities(factory, "worker:split:SPY") == ["P3"]
    return [broker]


async def case_spin_off(factory):
    """Spin-off: attributed pro rata, queued for sale unless in the universe, P2."""
    dep, broker = await post_close_book(factory)
    broker.spin_off("SPY", "SPYC", "0.5", 20)
    action = CorporateAction(SPY, "SPY", DAY, "spinoff", ratio=0.5, child_permaticker=SPYC, child_symbol="SPYC")
    result = await go(factory, "post_close", broker=broker, actions=[action])
    assert result["stopped_at"] is None, result
    assert (await state_of(factory, dep))["risk"]["pending_exits"][str(SPYC)]["rule"] == "spin_off"
    assert await severities(factory, "worker:spin_off:SPYC") == ["P2"]
    return [broker]


async def case_cash_merger(factory):
    """Cash merger / delisting: a sale at the credited amount, P2."""
    dep, broker = await post_close_book(factory)
    broker.cash_merger("SPY", 120)
    result = await go(factory, "post_close", broker=broker,
                      actions=[CorporateAction(SPY, "SPY", DAY, "cash_merger", cash_per_share=120.0)])
    assert result["stopped_at"] is None, result
    assert Decimal((await state_of(factory, dep))["paper"]["cash"]) == Decimal(10200)
    assert await severities(factory, "worker:cash_merger:SPY") == ["P2"]
    return [broker]


async def case_unknown_corporate_action(factory):
    """A broker quantity change with no ACTIONS record: the symbol frozen, P1 (the deployment not paused)."""
    dep, broker = await post_close_book(factory)
    broker.split("SPY", 2)
    result = await go(factory, "post_close", broker=broker)
    assert result["reason"] == "reconciliation_mismatch"
    assert (await state_of(factory, dep))["risk"]["frozen"][str(SPY)]["reason"] == "reconciliation"
    assert await severities(factory, "worker:unknown_corporate_action:SPY") == ["P1"]
    assert (await rows(factory, QuantDeployment))[0].status == "paper"
    return [broker]


async def case_ledger_mismatch(factory):
    """Unexplained quantity gap: affected deployments paused, the symbol frozen, P1."""
    dep, broker = await post_close_book(factory)
    broker.drop_position("SPY")
    result = await go(factory, "post_close", broker=broker)
    assert result["reason"] == "reconciliation_mismatch"
    row = (await rows(factory, QuantDeployment))[0]
    assert (row.status, row.pause_reason) == ("paused", "reconciliation_mismatch")
    assert await severities(factory, "worker:reconciliation:SPY") == ["P1"]
    return [broker]


async def case_ledger_cash_gap(factory):
    """A cash gap over 0.5% of equity: kill switch, P1."""
    dep, broker = await post_close_book(factory)
    async with factory() as session:
        session.add(QuantAccountNavDaily(session_date=PREV, equity=100000, cash=99000, gross_exposure=1000,
                                         detail={"unallocated_cash": "90000", "funded_total": "10000"}))
        await session.commit()
    broker.cash += 5000
    result = await go(factory, "post_close", broker=broker)
    assert result["reason"] == "cash_gap"
    assert (await rows(factory, QuantControls))[0].kill_switch_engaged
    assert await severities(factory, "worker:cash_gap") == ["P1"]
    return [broker]


async def case_worker_crash(factory):
    """A crash after the journal commit: the resumed cycle looks the order up, never resends; the API's
    heartbeat watcher raises the P1."""
    from server.services.quant import alerts as api_alerts

    await snapshot(factory, PREV)
    await deployment(factory, "A", weights={"SPY": 0.1}, cash=10000)
    broker = broker_at()
    cid = order_math.client_order_id("rebalance:2026-01-06", SPY, "buy")
    async with factory() as session:
        order = QuantOrder(cycle_id="rebalance:2026-01-06", client_order_id=cid, permaticker=SPY, symbol="SPY",
                           side="buy", order_type="limit", intent="rebalance", quantity=Decimal(10),
                           limit_price=Decimal(105), status="journalled")
        session.add(order)
        await session.commit()
    await go(factory, broker=broker)
    assert submits(broker) == [] and ("order_by_client_id", (cid,)) in broker.calls
    assert await api_alerts.check_heartbeat(factory, dt.datetime(2026, 1, 6, 15, 0, tzinfo=dt.timezone.utc))
    assert await severities(factory, "api:heartbeat") == ["P1"]
    return [broker]


async def case_database_down(factory, monkeypatch):
    """The journal write fails: no submit is possible (journal-before-submit)."""
    await snapshot(factory, PREV)
    await deployment(factory, "A", weights={"SPY": 0.1}, cash=10000)
    broker = broker_at()

    async def down(cy, planned):
        raise OperationalError("INSERT INTO orders", {}, Exception("connection refused"))

    monkeypatch.setattr(execution, "journal", down)
    with pytest.raises(OperationalError):
        await go(factory, broker=broker)
    assert submits(broker) == []
    return [broker]


async def case_clock_drift(factory):
    """Worker vs broker clock > 2 s: no batch, P2."""
    await snapshot(factory, PREV)
    await deployment(factory, "A", weights={"SPY": 0.1}, cash=10000)
    broker = FakeBroker(clock=default_clock(REBALANCE_AT + dt.timedelta(seconds=3)))
    broker.set_price("SPY", 100)
    result = await go(factory, broker=broker)
    assert result["reason"] == "clock_drift" and submits(broker) == []
    assert await severities(factory, "worker:clock_drift") == ["P2"]
    return [broker]


async def case_fat_finger(factory):
    """An allocation far over the env ceilings: bounded by them, P3."""
    await snapshot(factory, PREV)
    await deployment(factory, "A", weights={"SPY": 0.9}, cash=10000)
    broker = broker_at()
    cfg = replace(CFG, max_order_notional=Decimal(500))
    await go(factory, broker=broker, cfg=cfg)
    (req,) = submits(broker)
    assert req.qty * req.limit_price <= 500
    assert await severities(factory, "worker:env_ceiling:2026-01-06") == ["P3"]
    return [broker]


async def case_deploy_during_trading(factory):
    """Each cycle stamps the code version on every event it writes."""
    await snapshot(factory, PREV)
    await deployment(factory, "A", weights={"SPY": 0.1}, cash=10000)
    broker = broker_at(auto_fill=True)
    await go(factory, broker=broker)
    events = await rows(factory, QuantEvent)
    assert events and {e.code_version for e in events} == {"test-1"}
    return [broker]


FAILURES = {
    "vendor_late": case_vendor_late,
    "vendor_late_two_sessions": case_vendor_late_two_sessions,
    "vendor_failed": case_vendor_failed,
    "bad_print": case_bad_print,
    "vendor_broker_gap": case_vendor_broker_gap,
    "frozen_intraday_price": case_frozen_intraday_price,
    "duplicate_order": case_duplicate_order,
    "two_workers": case_two_workers,
    "submit_timeout": case_submit_timeout,
    "broker_5xx": case_broker_5xx,
    "broker_429": case_broker_429,
    "broker_down_window": case_broker_down_window,
    "auth_failure": case_auth_failure,
    "unfilled": case_unfilled,
    "unfilled_three_sessions": case_unfilled_three_sessions,
    "reject_buying_power": case_reject_buying_power,
    "reject_other": case_reject_other,
    "reject_streak": case_reject_streak,
    "split": case_split,
    "spin_off": case_spin_off,
    "cash_merger": case_cash_merger,
    "unknown_corporate_action": case_unknown_corporate_action,
    "ledger_mismatch": case_ledger_mismatch,
    "ledger_cash_gap": case_ledger_cash_gap,
    "worker_crash": case_worker_crash,
    "database_down": case_database_down,
    "clock_drift": case_clock_drift,
    "fat_finger": case_fat_finger,
    "deploy_during_trading": case_deploy_during_trading,
}


@pytest.mark.asyncio
@pytest.mark.parametrize("failure", list(FAILURES))
async def test_fault(factory, monkeypatch, failure):
    case = FAILURES[failure]
    brokers = await (case(factory, monkeypatch) if failure == "database_down" else case(factory))
    for broker in brokers:  # nothing is sent twice
        ids = [r.client_order_id for r in submits(broker)]
        assert len(ids) == len(set(ids)), ids


# --- CB1-CB12 ------------------------------------------------------------------------------------------------


async def cb_collar(factory, monkeypatch):
    """CB2: a rebalance limit outside ±5% of the last close never leaves; exits are marketable limits."""
    await snapshot(factory, PREV)
    await deployment(factory, "A", weights={"SPY": 0.1}, cash=10000)
    broker = broker_at()
    monkeypatch.setattr(order_math, "collar_limit", lambda close, side: (close * Decimal("1.10")).quantize(Decimal("0.01")))
    await go(factory, broker=broker)
    assert submits(broker) == []
    (event,) = await risk_events(factory, "price_collar")
    assert event.detail["dropped"] == [SPY]


async def cb_limits(factory, monkeypatch):
    """CB3: orders per cycle, orders per day and notional per cycle each stop the batch."""
    await snapshot(factory, PREV)
    await deployment(factory, "A", weights={"SPY": 0.1}, cash=10000)
    broker = broker_at()
    for name, value, reason in (("MAX_ORDERS_PER_CYCLE", 0, "max_orders"), ("MAX_ORDERS_PER_DAY", 0, "max_orders_day"),
                                ("MAX_CYCLE_NOTIONAL_FRACTION", Decimal("0.001"), "max_cycle_notional")):
        with monkeypatch.context() as m:
            m.setattr(order_math, name, value)
            result = await go(factory, broker=broker)
        assert (result["stopped_at"], result["reason"]) == ("pre_trade", reason)
    assert submits(broker) == []


async def cb_duplicate_guard(factory, monkeypatch):
    """CB4: an open broker order the journal does not know fails the gate, P1 (with the journal, the
    deterministic id and the advisory lock: `duplicate_order`, `two_workers`)."""
    await snapshot(factory, PREV)
    await deployment(factory, "A", weights={"SPY": 0.1}, cash=10000)
    broker = broker_at()
    await broker.submit_order(OrderRequest(client_order_id="stranger", symbol="QQQ", side="buy", qty=Decimal(1),
                                           order_type="limit", limit_price=Decimal(40)))
    result = await go(factory, broker=broker)
    assert result["reason"] == "unknown_open_order"
    assert await severities(factory, "worker:unknown_open_order") == ["P1"]
    assert [r.client_order_id for r in submits(broker)] == ["stranger"]
    await case_two_workers(factory)


async def cb_unknown_state(factory, monkeypatch):
    """CB5: `submit_unknown` freezes the symbol for every deployment."""
    await case_submit_timeout(factory)


async def cb_reconciliation_gate(factory, monkeypatch):
    """CB6: a quantity the sub-ledgers do not hold stops the batch before submit."""
    await snapshot(factory, PREV)
    dep = await deployment(factory, "A", weights={"SPY": 0.1}, cash=10000)
    broker = broker_at()
    broker.set_position("QQQ", 3, 50)
    result = await go(factory, broker=broker)
    assert (result["stopped_at"], result["reason"]) == ("pre_trade", "reconciliation_mismatch")
    assert submits(broker) == []
    assert (await state_of(factory, dep))["risk"]["frozen"][str(QQQ)]["reason"] == "reconciliation"


async def cb_error_streak(factory, monkeypatch):
    """CB7: the error streak and 429 stop the cycle (P2); 401/403 halts trading (P1)."""
    await case_broker_5xx(factory)
    broker = broker_at()
    broker.fail_next("account", BrokerAuthError("revoked", status=401))
    result = await go(factory, broker=broker)
    assert result["reason"] == "broker_auth" and submits(broker) == []
    assert await severities(factory, "worker:broker_auth") == ["P1"]


async def cb_account_loss(factory, monkeypatch):
    """CB8: an account drawdown past −25% engages the kill switch, P1; no buy goes out."""
    await snapshot(factory, PREV)
    await deployment(factory, "A", weights={"SPY": 0.1}, cash=10000)
    async with factory() as session:
        session.add(QuantAccountNavDaily(session_date=dt.date(2026, 1, 2), equity=140000, cash=140000,
                                         gross_exposure=0, detail={}))
        await session.commit()
    broker = broker_at()
    result = await go(factory, broker=broker)
    assert result["stopped_at"] is None, result
    controls = (await rows(factory, QuantControls))[0]
    assert controls.kill_switch_engaged and controls.engaged_by == "worker"
    assert await severities(factory, "worker:account_kill") == ["P1"]
    assert submits(broker) == []


async def cb_risk_budget(factory, monkeypatch):
    """CB9: the portfolio limits (C2) block a breaching order before submit."""
    await snapshot(factory, PREV)
    await deployment(factory, "A", weights={"SPY": 0.95}, cash=100000, capital=100000)
    broker = broker_at()
    await go(factory, broker=broker)
    events = await rows(factory, QuantRiskEvent, QuantRiskEvent.scope == "portfolio")
    assert [e.kind for e in events] == ["portfolio_limits"] and events[0].detail["blocked"]
    assert all(r.qty * r.limit_price < Decimal(95 * 105) for r in submits(broker))


async def cb_dead_man(factory, monkeypatch):
    """CB10: day orders only, and a stale heartbeat in market hours is the API's P1."""
    from server.services.quant import alerts as api_alerts

    await snapshot(factory, PREV)
    await deployment(factory, "A", weights={"SPY": 0.1, "QQQ": 0.1}, cash=10000)
    broker = broker_at()
    await go(factory, broker=broker)
    assert {r.time_in_force for r in submits(broker)} == {"day"}
    assert {o.time_in_force for o in await rows(factory, QuantOrder)} == {"day"}
    with pytest.raises(ValueError):
        OrderRequest(client_order_id="q", symbol="SPY", side="buy", qty=Decimal(1), order_type="limit",
                     limit_price=Decimal(1), time_in_force="gtc")
    assert await api_alerts.check_heartbeat(factory, dt.datetime(2026, 1, 6, 15, 0, tzinfo=dt.timezone.utc))
    assert await severities(factory, "api:heartbeat") == ["P1"]


async def cb_kill_switch(factory, monkeypatch):
    """CB11: engaged, the batch keeps its sells and drops its buys; nothing is liquidated."""
    await snapshot(factory, PREV)
    dep = await deployment(factory, "A", weights={"QQQ": 0.1}, cash=9000)
    await hold(factory, dep, SPY, "SPY", 10, 100)
    broker = broker_at()
    broker.set_position("SPY", 10, 100)
    broker.cash = Decimal(99000)
    async with factory() as session:
        controls = await session.get(QuantControls, 1)
        controls.kill_switch_engaged, controls.engaged_by = True, "owner"
        await session.commit()
    await go(factory, broker=broker)
    assert [(r.symbol, r.side) for r in submits(broker)] == [("SPY", "sell")]
    assert [a.severity for a in await rows(factory, QuantAlert) if a.incident_key.startswith("worker:kill_switch")] \
        == ["P1"]
    assert broker.holdings["SPY"].qty == 10  # a limit sell rests; no liquidation


async def cb_arming(factory, monkeypatch):
    """CB12: without the worker's flag no broker exists (P2); armed, exposure is × the ramp fraction."""
    await snapshot(factory, PREV)
    await deployment(factory, "A", weights={"SPY": 0.1}, cash=10000, ramp=0.1)
    off = replace(CFG, paper_trading_enabled=False)
    result = await go(factory, cfg=off, broker_factory=lambda: make_broker(off))
    assert result["stopped_at"] is None and result["orders_journalled"] == 0
    assert await severities(factory, "worker:paper_disabled") == ["P2"]
    broker = broker_at()
    await go(factory, broker=broker)
    (req,) = submits(broker)
    assert req.qty == Decimal(1)  # 10% of the 10 shares a full allocation buys


CIRCUIT_BREAKERS = {
    "CB1": lambda factory, mp: case_vendor_late(factory),
    "CB2": cb_collar,
    "CB3": cb_limits,
    "CB4": cb_duplicate_guard,
    "CB5": cb_unknown_state,
    "CB6": cb_reconciliation_gate,
    "CB7": cb_error_streak,
    "CB8": cb_account_loss,
    "CB9": cb_risk_budget,
    "CB10": cb_dead_man,
    "CB11": cb_kill_switch,
    "CB12": cb_arming,
}


@pytest.mark.asyncio
@pytest.mark.parametrize("cb", list(CIRCUIT_BREAKERS))
async def test_circuit_breaker(factory, monkeypatch, cb):
    await CIRCUIT_BREAKERS[cb](factory, monkeypatch)


# --- R61: a re-allocation is proposed, never applied ----------------------------------------------------------


async def seed_navs(factory, dep_id, returns, end: dt.date = PREV):
    days = sessions_ending(end, len(returns))
    async with factory() as session:
        for day, ret in zip(days, returns, strict=True):
            session.add(QuantDeploymentNavDaily(deployment_id=dep_id, session_date=day, nav=10000, cash=10000,
                                                gross_exposure=0, daily_return=float(ret), detail={"book": "paper"}))
        await session.commit()


@pytest.mark.asyncio
async def test_risk_drift_proposal(factory):
    await snapshot(factory, DAY)
    a = await deployment(factory, "A", cash=10000)
    b = await deployment(factory, "B", cash=10000)
    rng = np.random.default_rng(7)
    await seed_navs(factory, a, rng.normal(0, 0.03, 45))  # ~99% of the risk on half the capital
    await seed_navs(factory, b, rng.normal(0, 0.003, 45))
    broker = broker_at(POST_CLOSE_AT, closed=True)
    result = await go(factory, "post_close", broker=broker)
    assert result["stopped_at"] is None, result
    (event,) = await risk_events(factory, allocation.KIND)
    assert (event.scope, event.action, event.deployment_id, event.decision) == (
        "allocation", "propose_reallocation", a, None)
    detail = event.detail
    assert detail["budget_share"] == pytest.approx(0.5)
    assert detail["contribution"]["min"] > 1.5 * 0.5 and detail["sessions"] == 21
    assert Decimal(detail["current_capital"]) == 10000 and Decimal(detail["suggested_capital"]) < 10000 * Decimal("0.6")
    assert await severities(factory, f"worker:reallocation:{a}") == ["P3"]
    # Never a capital write.
    assert {r.allocated_capital for r in await rows(factory, QuantDeploymentLimits)} == {Decimal(10000)}
    # No second proposal while the first is undecided; one may follow once the owner decides.
    await go(factory, "post_close", broker=broker)
    assert len(await risk_events(factory, allocation.KIND)) == 1
    async with factory() as session:
        await session.execute(update(QuantRiskEvent).where(QuantRiskEvent.id == event.id).values(
            decision="dismissed", decided_at=POST_CLOSE_AT))
        await session.commit()
    await go(factory, "post_close", broker=broker)
    assert len(await risk_events(factory, allocation.KIND)) == 2


@pytest.mark.asyncio
async def test_no_proposal_inside_budget(factory):
    await snapshot(factory, DAY)
    a = await deployment(factory, "A", cash=10000)
    b = await deployment(factory, "B", cash=10000)
    rng = np.random.default_rng(11)
    await seed_navs(factory, a, rng.normal(0, 0.01, 45))
    await seed_navs(factory, b, rng.normal(0, 0.01, 45))
    await go(factory, "post_close", broker=broker_at(POST_CLOSE_AT, closed=True))
    assert await risk_events(factory, allocation.KIND) == []


# --- Q2/Q5: post_close records Alpaca's flags; a later rebalance sizes fractionally -------------------------


@pytest.mark.asyncio
async def test_post_close_refreshes_alpaca_flags(factory):
    async with factory() as session:  # unchecked, as `instruments` arrive from the snapshot refresh
        await session.execute(update(QuantInstrument).values(alpaca_fractionable=None, alpaca_tradable=None,
                                                             alpaca_checked_at=None))
        await session.commit()
    await snapshot(factory, PREV)
    await deployment(factory, "A", weights={"SPY": 0.1033}, cash=10000)
    broker = broker_at(POST_CLOSE_AT - dt.timedelta(days=1), closed=True)
    broker.add_asset("SPY", fractionable=True)
    broker.add_asset("QQQ", fractionable=False)
    result = await go(factory, "post_close", day=PREV, broker=broker, panel=closes(PREV),
                      clock=Clock(POST_CLOSE_AT - dt.timedelta(days=1)))
    assert result["stopped_at"] is None, result
    flags = {i.ticker: (i.alpaca_tradable, i.alpaca_fractionable, i.alpaca_checked_at is not None)
             for i in await rows(factory, QuantInstrument)}
    assert flags["SPY"] == (True, True, True) and flags["QQQ"] == (True, False, True)
    assert flags["SPYC"] == (None, None, False)  # neither a member ticker nor held
    (event,) = await rows(factory, QuantEvent, QuantEvent.kind == "alpaca_flags_refreshed")
    assert event.payload["checked"] == 2
    # Checked within 24 h: the next post_close does not ask again.
    broker.calls.clear()
    await go(factory, "post_close", day=PREV, broker=broker, panel=closes(PREV),
             clock=Clock(POST_CLOSE_AT - dt.timedelta(days=1) + dt.timedelta(hours=1)))
    assert not [c for c in broker.calls if c[0] == "asset"]
    # The next rebalance sizes SPY fractionally: 10.33 shares, not 10.
    broker.set_clock(is_open=True)
    await go(factory, broker=broker)
    (req,) = submits(broker)
    assert req.qty == Decimal("10.33000000")


@pytest.mark.asyncio
async def test_alpaca_flag_error_never_stops_the_cycle(factory):
    dep, broker = await post_close_book(factory)
    broker.fail_next("asset", BrokerUnavailable("503", status=503))
    result = await go(factory, "post_close", broker=broker)
    assert result["stopped_at"] is None, result
    (event,) = await rows(factory, QuantEvent, QuantEvent.kind == "alpaca_flags_failed")
    assert event.payload["error"] == "BrokerUnavailable"
    assert all(i.alpaca_checked_at is None for i in await rows(factory, QuantInstrument))


def test_constants_match_c3():
    assert (runner.BAD_PRINT_ETF, runner.BAD_PRINT_STOCK, runner.VENDOR_BROKER_GAP) == (0.25, 0.50, 0.01)
    assert runner.FROZEN_PRICE_AFTER == dt.timedelta(minutes=5)
    assert runner.EXECUTION_CUTOFF == dt.timedelta(minutes=2)
    assert runner.UNFILLED_SESSIONS == 3 and runner.STALE_P1_SESSIONS == 2 and execution.REJECT_STREAK == 3
