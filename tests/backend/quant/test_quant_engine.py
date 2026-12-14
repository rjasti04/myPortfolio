"""R19 (DELISTED), R22, R24, R26, R27, R40: the backtest engine - fills, the cost
identity, reproducibility, the shared risk layer, netting - and the panel builder.

The six strategy modules arrive in parallel steps, so these tests drive the
simulator with a test-local stub strategy (`Stub`). R21's perturbation test
and R25's vol-target test need the real templates and are added by step 9b.
"""

import datetime as dt
import math

import numpy as np
import polars as pl
import pytest

from server.quant_worker.alloc import budgets, limits, thresholds
from server.quant_worker.alloc.limits import DollarCaps, DollarLimits, EnvCeilings
from server.quant_worker.alloc.thresholds import Thresholds
from server.quant_worker.catalog import registry
from server.quant_worker.catalog.context import DELISTED, NEVER, FundamentalsTable, TargetResult, panel_from_closes
from server.quant_worker.catalog.primitives import status
from server.quant_worker.data.lake import LakeWriter
from server.quant_worker.engine import costs, fills
from server.quant_worker.engine.panel import build_panel
from server.quant_worker.engine.simulator import DeploymentConfig, config_hash, simulate, simulate_combined

START = dt.date(2015, 1, 5)  # outside every cost era: multipliers are 1
NO_RISK = Thresholds(drawdown_ladder=False, daily_loss_pct=None, vol_scaling=False)


class Stub:
    """A strategy that returns `plan[t]` (a dict column -> weight, or a callable of ctx) on its signal days."""

    spec = registry.spec("trend_ensemble")

    def __init__(self, plan, days=None):
        self.plan = plan
        self.days = sorted(plan) if days is None else list(days)
        self.calls = []

    def signal_days(self, panel, params):
        return np.asarray(self.days, dtype=np.int64)

    def targets(self, ctx, params):
        self.calls.append(ctx.t)
        entry = self.plan.get(ctx.t, self.plan.get("default", {}))
        w = np.zeros(ctx.panel.n_symbols)
        if callable(entry):
            w = entry(ctx)
        else:
            for col, weight in entry.items():
                w[col] = weight
        return TargetResult(weights=w, state={"calls": ctx.state.get("calls", 0) + 1}, signal=w.copy())


def cfg(name="d", **kwargs):
    return DeploymentConfig(name=name, template="trend_ensemble", **kwargs)


def ramp_panel(n=40, n_symbols=1, volume=1e9):
    """Distinct closes per session (100 + i), opens half a dollar lower, very deep volume."""
    close = (100.0 + np.arange(n, dtype=np.float64))[:, None] + 10.0 * np.arange(n_symbols)[None, :]
    panel = panel_from_closes(close, start=START, volume=np.full((n, n_symbols), volume))
    panel.open = close - 0.5
    return panel


def fill_rows(result):
    return [int(k) for k in np.nonzero(result.traded_notional)[0]]


# --- R22 ---------------------------------------------------------------------------------


def test_fill_conventions():
    panel = ramp_panel()
    # Rebalance: SIGNAL(5) fills at the close of 5 + lag.
    for lag in fills.LAGS:
        result = simulate(panel, cfg(lag=lag), strategy=Stub({5: {0: 0.5}}))
        assert fill_rows(result) == [5 + lag], lag
        shares = 0.5 * result.nav[5] / panel.close[5, 0]  # sized at SIGNAL(5)'s close
        assert result.traded_notional[5 + lag] == pytest.approx(shares * panel.close[5 + lag, 0])
        assert result.weights[5 + lag - 1, 0] == 0.0 and result.weights[5 + lag, 0] > 0
    with pytest.raises(ValueError):
        cfg(lag=3)
    assert fills.rebalance_fill_idx(7) == 8 and fills.rebalance_fill_idx(7, 10) == 17

    # Protective exit: a 10% stop hit at the close of 12 sells at the open of 13 with 3× the half-spread.
    close = np.full(40, 100.0)
    close[12:] = 85.0
    panel = panel_from_closes(close, start=START, volume=np.full((40, 1), 1e9))
    panel.open = panel.close - 0.5
    stop = Thresholds(stop_loss_pct=0.10, drawdown_ladder=False, daily_loss_pct=None, vol_scaling=False)
    result = simulate(panel, cfg(thresholds=stop), strategy=Stub({5: {0: 0.5}}))
    assert fill_rows(result) == [6, 13]
    held = result.traded_notional[6] / 100.0
    notional = held * panel.open[13, 0]
    assert result.traded_notional[13] == pytest.approx(notional)
    assert result.weights[13, 0] == 0.0
    model = costs.CostModel(panel)
    half = model.half_spread_bp(12, np.array([0]))[0]
    assert half == costs.ETF_LIQUID_BP  # $100 × 1e9 shares a day: far above $500M
    # The symbol's leg pays 3× its half-spread; the cash leg buys the safe asset at 1 bp.
    expected_spread = notional * (3 * half + costs.SAFE_ASSET_BP) * 1e-4
    assert result.cost_breakdown["spread"][13] == pytest.approx(expected_spread)
    assert [e["kind"] for e in result.events if e["kind"] in ("stop_loss", "protective_exit")] == ["stop_loss", "protective_exit"]


def test_unfillable_orders_are_dropped_and_recomputed():
    panel = ramp_panel()
    panel.volume[6, 0] = 0.0  # HALTED on the fill session
    panel.close[11, 0] = np.nan  # no bar (STALE) on the next fill session
    result = simulate(panel, cfg(), strategy=Stub({5: {0: 0.5}, 10: {0: 0.5}, 15: {0: 0.5}}))
    unfilled = [e["idx"] for e in result.events if e["kind"] == "unfilled"]
    assert unfilled == [6, 11]  # never re-sent the same session
    assert fill_rows(result) == [16]  # the next SIGNAL recomputed it


# --- R24 ---------------------------------------------------------------------------------


def _wavy_panel(n=160, n_symbols=3, cash_rate=0.0002):
    t = np.arange(n)[:, None]
    k = np.arange(n_symbols)[None, :]
    close = 50.0 * np.exp(np.cumsum(0.012 * np.sin(0.9 * t + 1.7 * k) + 0.0004, axis=0))
    cash = (1.0 + cash_rate) ** np.arange(n)
    return panel_from_closes(close, start=START, cash=cash, volume=np.full((n, n_symbols), 2e5))


def _rotating(ctx):
    w = np.zeros(ctx.panel.n_symbols)
    w[(ctx.t // 7) % ctx.panel.n_symbols] = 0.6
    w[(ctx.t // 7 + 1) % ctx.panel.n_symbols] = 0.3
    return w


def test_cost_identity():
    panel = _wavy_panel()
    result = simulate(panel, cfg(start=3, end=150), strategy=Stub({"default": _rotating}, days=range(3, 160, 7)))
    assert result.costs.sum() > 0
    c = panel.cash[result.start:result.end + 1]
    compounded = float(np.sum(result.costs * c[-1] / c))
    assert result.frictionless_nav[-1] - result.nav[-1] == pytest.approx(compounded, rel=1e-9)
    assert compounded > result.costs.sum()  # cash is not flat here
    # The SimResult identities the metrics code relies on.
    assert result.returns[0] == 0.0
    assert result.returns[1:] == pytest.approx(result.nav[1:] / result.nav[:-1] - 1.0)
    assert result.gross_returns == pytest.approx(result.returns + result.cost_returns)
    for name in ("spread", "impact", "fees"):
        assert result.cost_breakdown[name].sum() > 0
    total = sum(result.cost_breakdown[name] for name in ("spread", "impact", "fees"))
    assert total == pytest.approx(result.costs)
    assert result.weights.sum(axis=1) + result.cash_weight == pytest.approx(np.ones(result.nav.size))
    assert result.end == 150 and result.sessions[0] == panel.sessions[3]

    flat = _wavy_panel(cash_rate=0.0)
    result = simulate(flat, cfg(), strategy=Stub({"default": _rotating}, days=range(3, 150, 7)))
    assert result.frictionless_nav[-1] - result.nav[-1] == pytest.approx(result.costs.sum(), rel=1e-9)


# --- R26 ---------------------------------------------------------------------------------


def test_reproducible():
    def run():
        panel = _wavy_panel()
        config = cfg(thresholds=Thresholds(stop_loss_pct=0.05), budget_vol=0.08,
                     limits=DollarLimits(deployment=DollarCaps(max_order=150_000, max_daily=400_000)))
        return simulate(panel, config, strategy=Stub({"default": _rotating}, days=range(3, 150, 7)))

    a, b = run(), run()
    assert a.config_hash == b.config_hash and len(a.config_hash) == 64
    for name in ("nav", "returns", "frictionless_nav", "costs", "weights", "traded_notional", "turnover", "cash_weight"):
        assert np.array_equal(getattr(a, name), getattr(b, name)), name
    assert a.events == b.events and a.round_trips == b.round_trips
    assert a.targets.keys() == b.targets.keys()
    assert all(np.array_equal(a.targets[k], b.targets[k]) for k in a.targets)

    # The hash is canonical: defaults applied, ticker order irrelevant, any change moves it.
    defaults = registry.defaults("sma_timing")
    h = config_hash("sma_timing", {}, ["SPY", "TLT"], "list")
    assert h == config_hash("sma_timing", defaults, ["TLT", "SPY"], "list")
    assert h != config_hash("sma_timing", {"sma_months": 12}, ["SPY", "TLT"], "list")
    assert h != config_hash("sma_timing", {}, ["SPY", "GLD"], "list")
    assert config_hash("multi_factor", {}, [], {"top_n": 1000}) != config_hash("multi_factor", {}, [], {"top_n": 500})


# --- R27 ---------------------------------------------------------------------------------


SPIED = {
    limits: ("clip_order", "apply_daily_cap", "limit_position", "refuse_increases", "skip_small", "cap_protective_exit"),
    thresholds: ("stop_loss_hit", "trailing_stop_hit", "ladder_exposure", "daily_loss_breached", "vol_scale",
                 "reentry_allowed", "realised_vol", "drawdown"),
    budgets: ("risk_scale", "ex_ante_vol"),
}


def test_simulator_shares_live_risk_code(monkeypatch):
    calls = {}
    for module, names in SPIED.items():
        for name in names:
            original = getattr(module, name)

            def spy(*args, _original=original, _key=f"{module.__name__}.{name}", **kwargs):
                calls[_key] = calls.get(_key, 0) + 1
                return _original(*args, **kwargs)

            monkeypatch.setattr(module, name, spy)

    n = 120
    close = np.full((n, 2), 100.0)
    close[:, 1] = 100.0 * np.exp(np.cumsum(0.01 * np.sin(np.arange(n))))
    close[30:, 0] = 80.0  # a 20% fall: the 10% stop fires
    panel = panel_from_closes(close, start=START, volume=np.full((n, 2), 1e6))
    panel.high, panel.low = close * 1.01, close * 0.99  # a real range, so ATR(20) > 0
    config = cfg(
        limits=DollarLimits(deployment=DollarCaps(max_order=100_000, max_daily=250_000, max_position=450_000)),
        thresholds=Thresholds(stop_loss_pct=0.10, trailing_stop_atr=3.0),
        budget_vol=0.10,
    )
    result = simulate(panel, config, strategy=Stub({"default": {0: 0.5, 1: 0.5}}, days=range(2, n, 5)))
    expected = {f"{module.__name__}.{name}" for module, names in SPIED.items() for name in names}
    assert expected <= set(calls), sorted(expected - set(calls))
    kinds = {e["kind"] for e in result.events}
    assert {"stop_loss", "protective_exit", "clipped"} <= kinds


# --- R40 ---------------------------------------------------------------------------------


def test_combined_nets():
    panel = ramp_panel(volume=1e6)
    a = cfg("A")
    b = cfg("B")
    plan_a = Stub({5: {0: 0.5}})
    plan_b = Stub({2: {0: 0.6}, 5: {0: 0.2}})
    combined = simulate_combined(panel, [a, b], strategies=[plan_a, plan_b])
    solo_a = simulate(panel, a, strategy=Stub({5: {0: 0.5}}))
    solo_b = simulate(panel, b, strategy=Stub({2: {0: 0.6}, 5: {0: 0.2}}))

    ca, cb = combined.components["A"], combined.components["B"]
    # A buys ~0.5M, B sells ~0.4M at the close of 6: one netted order of the difference.
    buy = ca.traded_notional[6]
    sell = cb.traded_notional[6]
    assert buy > 0 and sell > 0
    assert combined.traded_notional[6] == pytest.approx(buy - sell)
    assert combined.traded_notional.sum() <= ca.traded_notional.sum() + cb.traded_notional.sum()
    # Each deployment gets its whole intent back, and its own book matches its solo run's positions.
    assert ca.weights[6, 0] == pytest.approx(solo_a.weights[6, 0], rel=1e-3)
    assert cb.weights[6, 0] == pytest.approx(solo_b.weights[6, 0], rel=1e-3)
    # Netting saves cost; the combined book is the sum of its parts.
    assert combined.costs[6] < solo_a.costs[6] + solo_b.costs[6]
    assert combined.costs == pytest.approx(ca.costs + cb.costs)
    assert combined.nav == pytest.approx(ca.nav + cb.nav)
    assert combined.frictionless_nav[-1] - combined.nav[-1] == pytest.approx(combined.costs.sum(), rel=1e-9)
    assert {e["deployment"] for e in combined.events} <= {"A", "B"}
    assert combined.config_hash and combined.config_hash != ca.config_hash

    # The worked example: A buys 10 shares, B sells 4 -> one order for +6.
    panel = panel_from_closes(np.full(12, 100.0), start=START, volume=np.full((12, 1), 1e6))
    shares = lambda k: {0: k * 100.0 / 10_000.0}  # noqa: E731 - k shares of a $100 stock on a $10k book
    a = cfg("A", initial_nav=10_000.0)
    b = cfg("B", initial_nav=10_000.0)
    combined = simulate_combined(panel, [a, b], strategies=[Stub({3: shares(10)}), Stub({1: shares(4), 3: shares(0)})])
    assert combined.components["A"].traded_notional[4] == pytest.approx(1_000.0)
    assert combined.components["B"].traded_notional[4] == pytest.approx(400.0)
    assert combined.traded_notional[4] == pytest.approx(600.0)

    with pytest.raises(ValueError):
        simulate_combined(panel, [cfg("A"), cfg("A")], strategies=[Stub({}), Stub({})])
    capped = DollarLimits(max_active_deployments=1)
    with pytest.raises(ValueError):
        simulate_combined(panel, [cfg("A", limits=capped), cfg("B")], strategies=[Stub({}), Stub({})])


# --- R19 (DELISTED) ------------------------------------------------------------------------


@pytest.mark.parametrize(
    "reason,stress,expected",
    [("performance", False, -0.30), ("unknown", False, -0.30), ("merger", False, 0.0), ("performance", True, -0.50),
     ("merger", True, 0.0)],
)
def test_delisted_close_out(reason, stress, expected):
    n = 30
    close = np.full((n, 2), 50.0)
    close[11:, 0] = np.nan  # last bar at 10
    panel = panel_from_closes(close, start=START, volume=np.full((n, 2), 1e8))
    panel.delist_idx = np.array([10, NEVER], dtype=np.int64)
    panel.delisting_reason = (reason, None)
    result = simulate(panel, cfg(delisting_stress=stress), strategy=Stub({2: {0: 0.5}, 15: {0: 0.5}}))
    # R109: DELISTED from the last bar on (A0's "≤ t"); the close-out is still the session after it.
    assert status(panel, 10)[0] == DELISTED and status(panel, 9)[0] != DELISTED
    value = result.weights[10, 0] * result.nav[10]
    assert value > 0
    # Closed on the session after the last bar, at last close × (1 + delisting return), with no cost.
    assert result.weights[11, 0] == 0.0
    assert result.nav[11] - result.nav[10] == pytest.approx(value * expected, abs=1e-6)
    assert result.costs[11] == 0.0
    event = next(e for e in result.events if e["kind"] == "delisted")
    assert event["idx"] == 11 and event["delisting_return"] == expected and event["reason"] == reason
    trip = next(t for t in result.round_trips if t.column == 0)
    assert trip.exit_idx == 11 and not trip.open
    # The template asks for it again at 15: no buy of a DELISTED symbol.
    assert np.all(result.weights[11:, 0] == 0.0)
    assert result.targets[15][0] == 0.5


# --- the risk layer in the loop ---------------------------------------------------------


def test_dollar_limit_clip_and_carry():
    panel = ramp_panel()
    limit = DollarLimits(deployment=DollarCaps(max_order=100_000))
    result = simulate(panel, cfg(limits=limit), strategy=Stub({5: {0: 0.5}}))
    # ~$500k clipped to $100k per order; the rest carries and is re-sent each following session.
    rows = fill_rows(result)
    assert rows[:5] == [6, 7, 8, 9, 10]
    for row in rows[:4]:
        sent = result.traded_notional[row] / panel.close[row, 0] * panel.close[row - 1, 0]
        assert sent == pytest.approx(100_000.0)
    assert result.weights[12, 0] == pytest.approx(0.5, abs=0.03)  # fixed carried dollars on a rising price
    assert any(e["kind"] == "clipped" for e in result.events)
    # The env ceiling binds when it is tighter than the owner's cap.
    tighter = DollarLimits(deployment=DollarCaps(max_order=100_000), env=EnvCeilings(max_order_notional=40_000))
    assert tighter.order_cap == 40_000


def test_daily_cap_order():
    # Pure: priority order (largest first) spends the cap; the straddling order is cut; later ones wait.
    sent, deferred = limits.apply_daily_cap(np.array([-50.0, 400.0, 200.0, 100.0]), 300.0)
    assert sent.tolist() == [-50.0, 250.0, 0.0, 0.0]
    assert deferred.tolist() == [0.0, 150.0, 200.0, 100.0]

    # In the loop: sells before buys, then |delta$| descending.
    panel = ramp_panel(n_symbols=3)
    limit = DollarLimits(deployment=DollarCaps(max_daily=300_000))
    stub = Stub({2: {2: 0.25}, 8: {0: 0.4, 1: 0.2, 2: 0.0}})
    result = simulate(panel, cfg(limits=limit), strategy=stub)
    nav = result.nav[8]
    sold = result.weights[8, 2] * nav  # the sell goes first and spends part of the cap
    # Allow for the price moving between the order (close of 8) and the fill (close of 9).
    bought_0 = (result.weights[9, 0] * result.nav[9]) * panel.close[8, 0] / panel.close[9, 0]
    assert bought_0 == pytest.approx(300_000.0 - sold, rel=1e-6)
    assert result.weights[9, 1] == 0.0  # the smaller buy waits
    assert result.weights[9, 2] == 0.0
    assert any(e["kind"] == "deferred" and 1 in e["columns"] for e in result.events)


def test_refusals_are_not_carried():
    allowed, refused = limits.limit_position(np.array([300.0, -500.0]), np.array([800.0, 800.0]), 1_000.0)
    assert allowed.tolist() == [200.0, -500.0] and refused.tolist() == [100.0, 0.0]
    allowed, refused = limits.refuse_increases(np.array([-200.0, 500.0, 400.0]), np.array([300.0, 0.0, 0.0]),
                                               gross_held=900.0, limit=1_000.0)
    assert allowed.tolist() == [-200.0, 300.0, 0.0] and refused.tolist() == [0.0, 200.0, 400.0]
    # A flip: the reduction always passes, only the new side counts against the cap.
    allowed, _ = limits.limit_position(np.array([-1_500.0]), np.array([800.0]), 300.0)
    assert allowed.tolist() == [-1_100.0]
    assert limits.cap_protective_exit(np.array([10.0, 10.0, 0.0]), np.array([-12.0, 5.0, -3.0])).tolist() == [-10.0, 0.0, 0.0]

    panel = ramp_panel()
    limit = DollarLimits(deployment=DollarCaps(max_position=200_000))
    result = simulate(panel, cfg(limits=limit), strategy=Stub({5: {0: 0.5}}))
    assert fill_rows(result) == [6]  # refused, so nothing carries to 7
    assert result.traded_notional[6] / panel.close[6, 0] * panel.close[5, 0] == pytest.approx(200_000.0)
    assert any(e["kind"] == "refused" for e in result.events)


def _stop_panel(n=90):
    close = np.full(n, 100.0)
    close[10:] = 88.0  # -12%: a 10% stop fires at the close of 10, a losing stop
    return panel_from_closes(close, start=START, volume=np.full((n, 1), 1e9))


@pytest.mark.parametrize("account_type,cooldown", [("taxable", 31), ("ira", 5)])
def test_stop_and_reentry(account_type, cooldown):
    panel = _stop_panel()
    stop = Thresholds(stop_loss_pct=0.10, drawdown_ladder=False, daily_loss_pct=None, vol_scaling=False)
    # Target stays at 0.5 until 20, is 0 at 20 (the signal resets), and asks for 0.5 every 2 sessions after.
    plan = {t: {0: 0.5} for t in range(2, 90, 2)}
    plan[20] = {0: 0.0}
    result = simulate(panel, cfg(thresholds=stop, account_type=account_type), strategy=Stub(plan))
    # Material trades only: the template's every-other-session target also trims cost drift by a few dollars.
    trades = [int(r) for r in np.nonzero(result.traded_notional > 10_000)[0]]
    assert trades[:2] == [3, 11]  # entry, then the protective exit at the open of 11
    exit_fill = 11
    # No buy-back while the signal has not reset (12..18), nor before the cool-down passes.
    reentry = [r for r in trades if r > exit_fill][0]
    first_allowed = max(22, exit_fill + cooldown)  # signal days are even; the order fills a session later
    first_allowed += first_allowed % 2
    assert reentry == first_allowed + 1
    assert any(e["kind"] == "reentry_cleared" for e in result.events)
    exit_event = next(e for e in result.events if e["kind"] == "protective_exit")
    assert exit_event["losing"] is True


def test_drawdown_ladder_and_thresholds():
    t = Thresholds()
    for dd, exposure in ((0.0, 1.0), (-0.05, 1.0), (-0.10, 1.0), (-0.175, 0.625), (-0.25, 0.25), (-0.40, 0.25)):
        assert thresholds.ladder_exposure(dd, t) == pytest.approx(exposure)
    assert thresholds.ladder_exposure(-0.4, Thresholds(drawdown_ladder=False)) == 1.0
    assert thresholds.daily_loss_breached(-0.05, t) and not thresholds.daily_loss_breached(-0.049, t)
    assert thresholds.vol_scale(0.20, 0.20, 0.10, False, t) == (pytest.approx(0.5), True)  # 0.20 > 1.5 × 0.10
    assert thresholds.vol_scale(0.14, 0.20, 0.10, False, t) == (1.0, False)
    assert thresholds.vol_scale(0.12, 0.11, 0.10, True, t) == (pytest.approx(0.10 / 0.12), True)  # 63-day still high
    assert thresholds.vol_scale(0.12, 0.09, 0.10, True, t) == (1.0, False)  # restored
    assert thresholds.breakdown_breached(-0.26, -0.20, t) and not thresholds.breakdown_breached(-0.24, -0.20, t)
    assert thresholds.active_breakdown_breached(-0.13, -0.10, t)
    assert thresholds.cooldown_sessions(np.array([True, False]), "taxable", t).tolist() == [31, 5]
    assert thresholds.cooldown_sessions(np.array([True]), "ira", t).tolist() == [5]

    # In the loop: a steady fall walks the ladder down and scales holdings with it.
    n = 80
    close = 100.0 * np.exp(-0.01 * np.maximum(np.arange(n) - 5, 0))
    panel = panel_from_closes(close, start=START, volume=np.full((n, 1), 1e9))
    ladder = Thresholds(daily_loss_pct=None, vol_scaling=False)
    result = simulate(panel, cfg(thresholds=ladder), strategy=Stub({2: {0: 1.0}}))
    assert any(e["kind"] == "risk_rebalance" for e in result.events)
    scales = [e["scale"] for e in result.events if e["kind"] == "risk_rebalance"]
    assert scales == sorted(scales, reverse=True) and scales[-1] == pytest.approx(0.25, rel=0.05)  # to the floor
    assert 0.1 < result.weights[-1, 0] < 0.3  # held at the floor, drifting with the falling price


def test_budget_scaling_is_de_lever_only():
    rng_free = np.sin(np.arange(600)[:, None] * np.array([[0.7, 1.3]])) * 0.02
    weights = np.array([0.6, 0.4])
    cov = budgets.ewma_covariance(rng_free[-budgets.EWMA_WINDOW:])
    by_cov = math.sqrt(weights @ cov @ weights * 252)
    assert budgets.ex_ante_vol(rng_free[-budgets.EWMA_WINDOW:], weights) == pytest.approx(by_cov)
    assert budgets.risk_scale(0.10, 0.20) == 0.5
    assert budgets.risk_scale(0.10, 0.05) == 1.0  # never levers up
    assert budgets.risk_scale(0.10, math.nan) == 1.0 and budgets.risk_scale(None, 0.3) == 1.0

    n = 100
    close = 100.0 * np.exp(np.cumsum(0.03 * np.sin(np.arange(n) * 2.1)))  # ~45% annualised vol
    panel = panel_from_closes(close, start=START, volume=np.full((n, 1), 1e9))
    result = simulate(panel, cfg(budget_vol=0.10), strategy=Stub({60: {0: 1.0}}))
    assert 0 < result.weights[61, 0] < 0.5


def test_pause_blocks_new_buys():
    n = 40
    close = np.full(n, 100.0)
    close[8:] = 90.0  # a -10% day at 8 with the book fully invested: -5% daily loss
    panel = panel_from_closes(close, start=START, volume=np.full((n, 1), 1e9))
    pause = Thresholds(drawdown_ladder=False, vol_scaling=False, pause_sessions=5)
    result = simulate(panel, cfg(thresholds=pause), strategy=Stub({2: {0: 1.0}, 9: {0: 0.0}, 10: {0: 1.0}, 20: {0: 1.0}}))
    assert any(e["kind"] == "pause" and e["idx"] == 8 for e in result.events)
    assert result.weights[11, 0] == 0.0  # the buy at 10 was blocked (paused until 13)
    assert result.weights[21, 0] > 0.9  # resumed


def test_members_and_guards():
    panel = panel_from_closes(np.full((20, 3), 10.0), start=START, asset_class=("equity", "bond", "cash"),
                              tickers=("SPY", "TLT", "BIL"))
    with pytest.raises(ValueError, match="BIL"):
        simulate(panel, cfg(members=("SPY", "BIL")), strategy=Stub({}))
    with pytest.raises(ValueError, match="QQQ"):
        simulate(panel, cfg(members=("SPY", "QQQ")), strategy=Stub({}))
    with pytest.raises(ValueError, match="non-member"):
        simulate(panel, cfg(members=("SPY", "TLT")), strategy=Stub({3: {2: 0.5}}))
    stub = Stub({3: {0: 0.5}, 5: {0: 0.5}})
    result = simulate(panel, cfg(members=("SPY", "TLT"), end=15), strategy=stub)
    assert stub.calls == [3, 5]
    assert result.nav.size == 16
    # STALE at the signal: no buy.
    panel.close[3, 0] = np.nan
    result = simulate(panel, cfg(members=("SPY", "TLT")), strategy=Stub({3: {0: 0.5}}))
    assert fill_rows(result) == []
    assert any(e["kind"] == "blocked_increase" for e in result.events)


def test_performance_rule_universe_monthly():
    """A 500-stock × 2,500-session monthly run stays in seconds (vectorised per session)."""
    import time

    n_t, n_s = 2500, 500
    k = np.arange(n_t * n_s, dtype=np.float64).reshape(n_t, n_s)
    close = 100.0 * np.exp(np.cumsum(0.01 * np.sin(k * 0.7) + 0.0002, axis=0))
    panel = panel_from_closes(close, start=dt.date(2005, 1, 3), volume=np.full((n_t, n_s), 1e6))

    def top_half(ctx):
        w = np.zeros(ctx.panel.n_symbols)
        momentum = ctx.panel.close[ctx.t] / ctx.panel.close[max(ctx.t - 120, 0)]
        w[np.argsort(-momentum, kind="stable")[:250]] = 1.0 / 250
        return w

    from server.quant_worker.catalog import primitives

    days = primitives.month_end_indices(panel)
    began = time.perf_counter()
    result = simulate(panel, DeploymentConfig(name="f", template="multi_factor"), strategy=Stub({"default": top_half}, days))
    assert time.perf_counter() - began < 20.0
    assert len(result.targets) == len(days[days <= n_t - 2])


# --- the panel builder ----------------------------------------------------------------------


def _bdays(start, n):
    out, day = [], start
    while len(out) < n:
        if day.weekday() < 5:
            out.append(day)
        day += dt.timedelta(days=1)
    return out


def _bars(perma, ticker, days, close, *, volume, adj=1.0):
    close = [float(c) for c in close]
    return pl.DataFrame({
        "permaticker": [perma] * len(days), "ticker": [ticker] * len(days), "date": days,
        "open": [c - 0.1 for c in close], "high": [c + 0.2 for c in close], "low": [c - 0.3 for c in close],
        "close": close, "volume": [float(volume)] * len(days), "close_adj": [c * adj for c in close],
        "close_unadj": close, "last_updated": days,
    })


def _tickers(rows):
    return pl.DataFrame([{
        "permaticker": r["perma"], "ticker": r["ticker"], "table": r.get("table", "SEP"),
        "category": r.get("category", "Domestic Common Stock"), "exchange": "NYSE",
        "is_delisted": r.get("delisted", False), "cusips": r["cusips"], "sector": r.get("sector", "Tech"),
        "industry": "Software", "first_price_date": r["first"], "last_price_date": r["last"], "last_updated": r["last"],
    } for r in rows])


def test_panel_from_lake(tmp_path):
    s = _bdays(dt.date(2021, 1, 4), 30)
    sep = pl.concat([
        _bars(101, "AAA", s, [10 + i for i in range(30)], volume=2e6, adj=0.5),
        _bars(102, "AAB", s, [20.0] * 30, volume=1e6),  # AAA's second share class, less liquid
        _bars(103, "DED", s[:10], [5.0] * 10, volume=1e6),  # delisted after s[9] (acquired)
    ])
    sfp = pl.concat([
        _bars(201, "SPY", s, [300.0] * 30, volume=5e6),
        _bars(202, "BIL", s, [90.0 * 1.0001 ** i for i in range(30)], volume=1e6),
    ])
    tickers = _tickers([
        {"perma": 101, "ticker": "AAA", "cusips": "111111AA0", "first": s[0], "last": s[-1]},
        {"perma": 102, "ticker": "AAB", "cusips": "111111BB0", "first": s[0], "last": s[-1]},
        {"perma": 103, "ticker": "DED", "cusips": "333333AA0", "first": s[0], "last": s[9], "delisted": True, "sector": "Energy"},
        {"perma": 201, "ticker": "SPY", "cusips": "201201AA0", "first": s[0], "last": s[-1], "table": "SFP", "category": "ETF"},
        {"perma": 202, "ticker": "BIL", "cusips": "202202AA0", "first": s[0], "last": s[-1], "table": "SFP", "category": "ETF"},
    ])
    daily = pl.DataFrame({
        "permaticker": [101] * 30 + [102] * 30 + [103] * 10, "ticker": ["AAA"] * 30 + ["AAB"] * 30 + ["DED"] * 10,
        "date": s + s + s[:10], "marketcap": [3e9] * 30 + [1e9] * 30 + [2e9] * 10, "last_updated": s + s + s[:10],
    })
    actions = pl.DataFrame({"permaticker": [103], "ticker": ["DED"], "date": [s[9]], "action": ["acquisitionby"],
                            "value": [None], "contraticker": ["AAA"]},
                           schema={"permaticker": pl.Int64, "ticker": pl.String, "date": pl.Date, "action": pl.String,
                                   "value": pl.Float64, "contraticker": pl.String})
    saturday = s[4] + dt.timedelta(days=(5 - s[4].weekday()) % 7)  # a filing dated on a weekend
    sf1 = pl.DataFrame({
        "permaticker": [101, 101], "ticker": ["AAA", "AAA"], "dimension": ["ART", "ARQ"],
        "calendar_date": [dt.date(2020, 12, 31)] * 2, "datekey": [saturday, s[2]],
        "reportperiod": [dt.date(2020, 12, 31)] * 2, "last_updated": [saturday, s[2]],
        "netinccmn": [5.0, 1.0], "equity": [100.0, 90.0],
    })
    writer = LakeWriter(tmp_path, None, "fixture")
    for name, frame in {"sep": sep, "sfp": sfp, "tickers": tickers, "daily": daily, "actions": actions, "sf1": sf1}.items():
        writer.replace(name, frame)
    lake = writer.commit()

    panel = build_panel(lake, start=s[0], end=s[-1], tickers=["AAA", "SPY", "BIL"], with_factors=False,
                        asset_classes={"SPY": "equity"}, snapshot_id="snap-1")
    assert panel.tickers == ("AAA", "SPY", "BIL")
    assert panel.permatickers.tolist() == [101, 201, 202]
    assert panel.sessions.astype(object).tolist() == s
    assert panel.close[:, 0] == pytest.approx([(10 + i) * 0.5 for i in range(30)])  # P: adjusted
    assert panel.close_unadj[:, 0] == pytest.approx([10 + i for i in range(30)])  # U
    assert panel.open[:, 0] == pytest.approx([(10 + i - 0.1) * 0.5 for i in range(30)])  # on P's basis
    assert panel.high[0, 0] == pytest.approx(10.2 * 0.5) and panel.low[0, 0] == pytest.approx(9.7 * 0.5)
    assert panel.volume[:, 1].tolist() == [5e6] * 30
    assert panel.is_etf.tolist() == [False, True, True]
    assert panel.common_stock.tolist() == [True, False, False]
    assert panel.asset_class == ("equity", "equity", "cash")
    assert panel.sector[0] == "Tech"
    assert panel.cash == pytest.approx([1.0001 ** i for i in range(30)])  # BIL, rebased to 1.0
    assert panel.delist_idx.tolist() == [NEVER] * 3
    assert panel.marketcap[:, 0].tolist() == [3e9] * 30 and np.isnan(panel.marketcap[:, 1]).all()
    assert panel.cache["mcap_rank"][0, 0] == 1.0  # ranked among all common stocks, not the panel's
    assert panel.primary_class[:, 0].all()
    assert panel.snapshot_id == "snap-1" and panel.factors is None

    f = panel.fundamentals
    assert f.sym.tolist() == [0]  # the ART row only
    first_after = s.index(min(d for d in s if d >= saturday))
    assert f.available_idx.tolist() == [first_after]
    row = f.asof(panel.n_symbols, first_after + 3, panel.sessions[first_after + 3], lag=3)
    assert row["netinccmn"][0] == 5.0
    early = f.asof(panel.n_symbols, first_after + 2, panel.sessions[first_after + 2], lag=3)
    assert np.isnan(early["netinccmn"][0])

    universe = build_panel(lake, start=s[0], end=s[-1], tickers=["SPY"], rule_universe=True, with_factors=True)
    assert universe.tickers == ("SPY", "AAA", "AAB", "DED")
    aaa, aab, ded = 1, 2, 3
    assert universe.primary_class[:, aaa].all() and not universe.primary_class[:, aab].any()
    assert universe.primary_class[:, 0].all()  # funds are always "primary"
    assert universe.delist_idx[ded] == 9 and universe.delisting_reason[ded] == "merger"
    assert np.isnan(universe.close[10:, ded]).all()
    assert universe.cache["mcap_rank"][0, [aaa, aab, ded]].tolist() == [1.0, 3.0, 2.0]
    assert universe.cache["mcap_rank"][15, [aaa, aab]].tolist() == [1.0, 2.0]
    assert universe.month_end_idx.shape[0] == universe.factors.shape[0] == universe.rf_monthly.shape[0]
    assert universe.factors.shape[1] == 3

    with pytest.raises(ValueError, match="ZZZ"):
        build_panel(lake, start=s[0], end=s[-1], tickers=["ZZZ"])

    # The panel runs: a delisted stock held through its last bar is closed out at the merger price.
    stub = Stub({2: {ded: 0.3}})
    result = simulate(universe, DeploymentConfig(name="u", template="multi_factor"), strategy=stub)
    event = next(e for e in result.events if e["kind"] == "delisted")
    assert event["idx"] == 10 and event["delisting_return"] == 0.0


# --- R21: look-ahead perturbation (step 9b) ---------------------------------------------------


def _weekday_sessions(n, start=dt.date(2000, 1, 3)):
    return np.array(_bdays(start, n), dtype="datetime64[D]")


def _list_fixture(n_t=900):
    rng = np.random.default_rng(7)
    close = 100 * np.exp(np.cumsum(rng.normal(0.0003, 0.01, (n_t, 6)), axis=0))
    return panel_from_closes(close, cash=1.0001 ** np.arange(n_t), volume=rng.uniform(5e5, 2e6, (n_t, 6)),
                             asset_class=("equity", "equity", "bond", "bond", "commodity", "equity"))


FUNDAMENTAL_FIELDS = ("netinccmn", "equity", "ncfo", "capex", "ebit", "debt", "cashneq", "gp", "assets", "ncfdiv",
                      "ncfcommon", "fcf")


def _fundamentals(rng, n_s, available, sessions):
    """Quarterly rows per stock: available at `available` session indices, period ~45 days before."""
    sym = np.repeat(np.arange(n_s), available.size)
    avail = np.tile(available, n_s)
    period = sessions[np.maximum(avail - 30, 0)] - np.timedelta64(15, "D")
    k = sym.size
    fields = {name: rng.uniform(1e7, 5e8, k) for name in FUNDAMENTAL_FIELDS}
    fields["capex"] = -fields["capex"]
    fields["ncfdiv"] = -fields["ncfdiv"]
    fields["ncfcommon"] = -rng.uniform(0, 1e8, k)
    fields["assets"] = fields["assets"] * 10
    return FundamentalsTable(sym=sym, available_idx=avail, report_period=period, fields=fields)


def _stock_fixture(n_t=900, n_s=30, seed=11):
    rng = np.random.default_rng(seed)
    r = rng.normal(0.0003, 0.015, (n_t, n_s))
    r[0] = 0.0
    close = 50.0 * np.exp(np.cumsum(r, axis=0))
    sessions = _weekday_sessions(n_t)
    months = sessions.astype("datetime64[M]")
    month_ends = np.nonzero(months[1:] != months[:-1])[0]
    mcap = 1e9 * (1.0 + np.arange(n_s))[None, :] * close / close[0]
    return panel_from_closes(
        close, sessions=sessions, cash=1.0001 ** np.arange(n_t), volume=rng.uniform(5e5, 2e6, (n_t, n_s)),
        is_etf=np.zeros(n_s, dtype=bool), sector=tuple("ABC"[i % 3] for i in range(n_s)),
        common_stock=np.ones(n_s, dtype=bool), marketcap=mcap, primary_class=np.ones((n_t, n_s), dtype=bool),
        fundamentals=_fundamentals(rng, n_s, np.arange(0, n_t, 63), sessions),
        month_end_idx=month_ends, factors=rng.normal(0.0, 0.03, (month_ends.size, 3)),
        rf_monthly=np.full(month_ends.size, 0.002))


def _perturbed(panel, t, seed=99):
    """Every input after session t rewritten: prices, volumes, market caps, cash, fundamentals
    (values and availability of every row not yet available at t, plus new rows), factors."""
    rng = np.random.default_rng(seed)
    n_t = panel.n_sessions
    after = slice(t + 1, n_t)
    close = panel.close.copy()
    close[after] *= rng.uniform(0.5, 1.5, close[after].shape)
    volume = panel.volume.copy()
    volume[after] = rng.uniform(0.0, 3e6, volume[after].shape)
    cash = np.asarray(panel.cash, dtype=float).copy()
    cash[after] *= rng.uniform(0.9, 1.1, n_t - t - 1)
    changes = {"volume": volume, "cash": cash}
    if panel.marketcap is not None:
        mcap = panel.marketcap.copy()
        mcap[after] *= rng.uniform(0.2, 5.0, mcap[after].shape)
        changes["marketcap"] = mcap
    f = panel.fundamentals
    if f is not None:
        late = f.available_idx > t
        fields = {name: np.where(late, values * rng.uniform(-3.0, 3.0, values.size), values)
                  for name, values in f.fields.items()}
        avail = np.where(late, rng.integers(t + 1, n_t, f.available_idx.size), f.available_idx)
        extra = panel.n_symbols
        changes["fundamentals"] = FundamentalsTable(
            sym=np.r_[f.sym, np.arange(extra)], available_idx=np.r_[avail, np.full(extra, t + 1)],
            report_period=np.r_[f.report_period, np.full(extra, panel.sessions[t], dtype="datetime64[D]")],
            fields={name: np.r_[values, rng.uniform(-1e9, 1e9, extra)] for name, values in fields.items()})
    if panel.factors is not None:
        factors = panel.factors.copy()
        rf = panel.rf_monthly.copy()
        later = panel.month_end_idx > t
        factors[later] = rng.normal(0.0, 0.2, factors[later].shape)
        rf[later] = 0.05
        changes.update(factors=factors, rf_monthly=rf)
    return panel.with_prices(close, **changes)


R21_CASES = {
    "trend_ensemble": (_list_fixture, {}),
    "sma_timing": (_list_fixture, {}),
    "momentum_rotation": (_list_fixture, {}),
    "multi_factor": (_stock_fixture, {"tranches": 1}),
    "conservative_formula": (_stock_fixture, {"vol_months": 12, "n_hold": 10}),
    "residual_momentum": (_stock_fixture, {"regression_months": 12, "min_regression_obs": 12, "ranking_months": 5,
                                            "min_ranking_obs": 5}),
}


def _call(strategy, panel, t, params, held):
    from server.quant_worker.catalog.context import SignalContext

    ctx = SignalContext(panel=panel, t=t, members=np.arange(panel.n_symbols, dtype=np.int64), held=held.copy(),
                        returns=np.zeros(t + 1), state={})
    return strategy.targets(ctx, params)


@pytest.mark.parametrize("template", list(R21_CASES))
def test_lookahead_perturbation(template):
    """R21: rewriting every input after t changes nothing the template decides at t - targets,
    signal, state and (T1) its estimated forecast scalars, FDM and IDM."""
    import json

    build, overrides = R21_CASES[template]
    panel = build()
    params = registry.validate_params(template, overrides)
    strategy = registry.strategy(template)
    days = np.asarray(strategy.signal_days(panel, params))
    candidates = days[(days >= registry.spec(template).warmup_sessions) & (days <= 840)]
    held = np.zeros(panel.n_symbols)
    t, before = None, None
    for day in candidates[::-1]:  # the latest signal day at which the fixture actually trades
        result = _call(strategy, panel, int(day), params, held)
        if np.abs(result.weights).sum() > 0:
            t, before = int(day), result
            break
    assert t is not None, "the fixture must exercise the template"
    held = np.where(before.weights != 0, before.weights * 0.9, 0.0)
    before = _call(strategy, panel, t, params, held)
    after = _call(strategy, _perturbed(panel, t), t, params, held)
    np.testing.assert_array_equal(before.weights, after.weights)
    np.testing.assert_array_equal(np.asarray(before.signal, dtype=float), np.asarray(after.signal, dtype=float))
    assert json.dumps(before.state, sort_keys=True) == json.dumps(after.state, sort_keys=True)
    assert before.frozen == after.frozen
    if template == "trend_ensemble":
        for key in ("fdm", "idm", "scalars"):
            assert before.notes[key] == after.notes[key], key
        assert before.notes["fdm"] > 1.0 and before.notes["idm"] >= 1.0  # estimated, not their defaults
    assert json.dumps(before.notes, sort_keys=True, default=str) == json.dumps(after.notes, sort_keys=True, default=str)


# --- R25: T1's vol target and the σ* floor (step 9b) ------------------------------------------


def test_trend_vol_target():
    """T1 on one GBM with a strong drift (0.3%/day, σ 1%/day): with fixed scalars every rule's
    forecast and the combined F sit on a forecast cap of 10, so the position is exactly the
    base σ_tgt/σ* (one bucket, IDM 1). x_cap and the gross cap are 1.0 - slack, since
    σ_tgt/σ* ≈ 0.63. The run's realised vol must then be σ_tgt = 10% within 10% (the drift in
    σ*'s squared returns, the 10% buffer and sampling error; ~9.7% on this seed)."""
    n = 512 + 1000
    rng = np.random.default_rng(25)
    close = 100.0 * np.exp(np.cumsum(0.003 - 0.5e-4 + 0.01 * rng.standard_normal(n)))
    panel = panel_from_closes(close, start=START, volume=np.full(n, 1e8))
    params = {"scalar_mode": "fixed", "forecast_cap": 10.0, "position_cap": 1.0, "gross_cap": 1.0, "vol_target": 0.10}
    result = simulate(panel, DeploymentConfig(name="t1", template="trend_ensemble", params=params, start=511))
    forecasts = np.array([s[0] for s in result.signals.values()])
    assert np.mean(forecasts == 10.0) >= 0.95  # forecast strength held at the cap
    held = result.gross_exposure[:-1] > 0
    assert 0.5 < result.gross_exposure.max() < 1.0  # the caps never bind
    r = result.returns[1:][held]
    realised = r.std(ddof=1) * math.sqrt(252)
    assert realised == pytest.approx(0.10, rel=0.10)


def test_vol_floor():
    """σ* never goes below 4%: a near-constant price (σ ≈ 0.02% a year) sits on the floor."""
    from server.quant_worker.catalog import primitives

    n = 700
    close = 100.0 * np.exp(np.cumsum(1e-5 * np.random.default_rng(4).standard_normal(n)))
    sigma = primitives.sigma_star(close)
    finite = sigma[np.isfinite(sigma)]
    assert finite.size >= n - 260 and np.all(finite >= 0.04) and np.allclose(finite, 0.04)
    panel = panel_from_closes(close)
    assert np.nanmin(primitives.panel_sigma_star(panel)) == 0.04
    # On real noise the floor does not bind: σ* tracks the realised vol.
    noisy = 100.0 * np.exp(np.cumsum(0.01 * np.random.default_rng(5).standard_normal(n)))
    assert np.nanmin(primitives.sigma_star(noisy)) > 0.10


# --- R108: the short borrow fee ----------------------------------------------------------------------------------


@pytest.mark.parametrize("multiplier", [1.0, 2.0])
def test_short_pays_borrow(multiplier):
    """A short pays 100 bp a year on its value, accrued at each close and scaled by the cost multiplier;
    a long book pays none."""
    from server.quant_worker.engine import costs

    panel = ramp_panel(n=30, n_symbols=2)
    short = simulate(panel, cfg(thresholds=NO_RISK, cost_multiplier=multiplier),
                     strategy=Stub({2: {0: -0.4, 1: 0.2}}))
    borrow = short.cost_breakdown["borrow"]
    value = -np.where(short.weights < 0, short.weights, 0.0).sum(axis=1) * short.nav  # the short book at each close
    expected = value * costs.SHORT_BORROW_BP_YEAR * 1e-4 / 252 * multiplier
    assert borrow.sum() > 0 and borrow == pytest.approx(expected, rel=1e-9, abs=1e-12)
    assert borrow[:3].sum() == 0.0  # nothing is short before the fill
    total = sum(short.cost_breakdown[name] for name in ("spread", "impact", "fees", "borrow"))
    assert short.costs == pytest.approx(total)

    long = simulate(panel, cfg(thresholds=NO_RISK, cost_multiplier=multiplier), strategy=Stub({2: {0: 0.4, 1: 0.2}}))
    assert long.cost_breakdown["borrow"].sum() == 0.0
