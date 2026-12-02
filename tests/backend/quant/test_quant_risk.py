"""R64-R66: the live wrappers over the shared §10 thresholds (`alloc/risk.py`) - position
stops, re-entry, the ladder, breakdowns, daily loss, vol scaling - protective exits, and
the kill switch's effect on open orders. R27: they call the same `thresholds` /
`budgets` / `clusters` functions the simulator does, through the module attribute."""

import datetime as dt
from decimal import Decimal
from types import SimpleNamespace

import numpy as np
import pytest

from server.quant_worker.alloc import account, budgets, clusters, limits, policy, risk, thresholds
from server.quant_worker.alloc.risk import PositionRisk, evaluate_position
from server.quant_worker.alloc.thresholds import Thresholds

D = Decimal
T0 = dt.datetime(2026, 11, 30, 15, 0, tzinfo=dt.timezone.utc)


# --- R64: one case per §10 rule ----------------------------------------------------------


def rule_stop_loss():
    thr = Thresholds(stop_loss_pct=0.10)
    pos = PositionRisk(entry_price=100.0)
    hit = evaluate_position(90.0, 5, pos, thr)  # equality fires
    assert hit.exit and hit.rule == "stop_loss" and hit.risk.stop_price == pytest.approx(90.0)
    assert not evaluate_position(90.01, 5, pos, thr).exit
    assert not evaluate_position(50.0, 0, pos, thr).exit  # nothing held, nothing to stop
    assert not evaluate_position(50.0, -5, pos, thr).exit  # a short carries no stop
    assert not evaluate_position(50.0, 5, pos, Thresholds()).exit  # off by default


def rule_trailing_pct():
    thr = Thresholds(trailing_stop_pct=0.10)
    pos = PositionRisk(entry_price=100.0, high_water_price=120.0)
    hit = evaluate_position(108.0, 5, pos, thr)
    assert hit.exit and hit.rule == "trailing_stop"
    up = evaluate_position(125.0, 5, pos, thr)
    assert not up.exit and up.risk.high_water_price == 125.0 and up.risk.trailing_stop_price == pytest.approx(112.5)
    # An intraday price does not move the peak: it is the highest *close* since entry.
    intraday = evaluate_position(130.0, 5, pos, thr, update_high_water=False)
    assert intraday.risk.high_water_price == 120.0
    # Both stops on: the stop loss wins a tie, as in the simulator.
    both = evaluate_position(90.0, 5, pos, Thresholds(stop_loss_pct=0.10, trailing_stop_pct=0.10))
    assert both.rule == "stop_loss"


def rule_trailing_atr():
    thr = Thresholds(trailing_stop_atr=3.0)
    pos = PositionRisk(entry_price=100.0, high_water_price=120.0)
    hit = evaluate_position(114.0, 5, pos, thr, atr=2.0)  # 120 − 3 x 2
    assert hit.exit and hit.rule == "trailing_stop" and hit.risk.trailing_stop_price == pytest.approx(114.0)
    assert not evaluate_position(114.01, 5, pos, thr, atr=2.0).exit
    assert not evaluate_position(50.0, 5, pos, thr, atr=0.0).exit  # a zero range never fires
    assert not evaluate_position(50.0, 5, pos, thr, atr=None).exit


def rule_reentry_5():
    thr = Thresholds()
    assert risk.cooldown_after_stop(False, thr) == 5
    assert risk.cooldown_after_stop(True, thr, account_type="ira") == 5  # not taxable: no wash-sale wait
    assert risk.reentry_ok(True, 5, False, thr)
    assert not risk.reentry_ok(True, 4, False, thr)
    assert not risk.reentry_ok(False, 50, False, thr)  # the signal must reset too


def rule_reentry_31_taxable():
    thr = Thresholds()
    assert risk.PAPER_ACCOUNT_TYPE == "taxable"
    assert risk.cooldown_after_stop(True, thr) == 31  # the paper account's type is the default
    assert not risk.reentry_ok(True, 30, True, thr)
    assert risk.reentry_ok(True, 31, True, thr)
    assert risk.reentry_ok(True, 5, True, thr, account_type="ira")


def scale(thr=None, **kw):
    args = {"budget_vol": None, "ex_ante": 0.1, "drawdown": 0.0, "vol_fast": 0.1, "vol_slow": 0.1,
            "vol_scaled": False, **kw}
    return risk.deployment_scale(thr or Thresholds(), **args)


def rule_ladder():
    assert scale(drawdown=-0.10).ladder == 1.0
    assert scale(drawdown=-0.175).ladder == pytest.approx(0.625)  # halfway down: 100% → 25%
    assert scale(drawdown=-0.25).scale == pytest.approx(0.25)
    assert scale(drawdown=-0.40).scale == pytest.approx(0.25)  # the floor
    assert scale(drawdown=-0.05).scale == 1.0  # restored the same way it was cut
    assert scale(Thresholds(drawdown_ladder=False), drawdown=-0.40).scale == 1.0


def rule_active_breakdown():
    thr = Thresholds()
    kw = {"day_return": 0.0, "worst_active_dd": -0.10}
    assert risk.deployment_triggers(thr, active_drawdown=-0.13, **kw) == ["active_breakdown"]  # beyond −12.5%
    assert risk.deployment_triggers(thr, active_drawdown=-0.12, **kw) == []
    assert risk.deployment_triggers(thr, active_drawdown=-0.13, active_breakdown=False, **kw) == []


def rule_breakdown_multiple():
    thr = Thresholds()
    assert risk.deployment_triggers(thr, day_return=0.0, drawdown=-0.26, worst_backtest_dd=-0.20) == [
        "breakdown_multiple"]
    assert risk.deployment_triggers(thr, day_return=0.0, drawdown=-0.25, worst_backtest_dd=-0.20) == []
    assert risk.deployment_triggers(thr, day_return=0.0, drawdown=-0.9, worst_backtest_dd=None) == []


def rule_daily_loss():
    thr = Thresholds()
    assert risk.deployment_triggers(thr, day_return=-0.05) == ["daily_loss"]  # equality fires
    assert risk.deployment_triggers(thr, day_return=-0.049) == []
    # C2's deployment_daily_loss binds when the owner made it tighter than §10's.
    assert risk.deployment_triggers(thr, day_return=-0.035, portfolio_daily_loss=-0.03) == ["daily_loss"]
    assert risk.deployment_triggers(thr, day_return=-0.06, portfolio_daily_loss=-0.10) == ["daily_loss"]
    assert risk.deployment_triggers(Thresholds(daily_loss_pct=None), day_return=-0.5) == []


def rule_vol_scaling():
    thr = Thresholds()
    first = scale(budget_vol=0.10, ex_ante=0.05, vol_fast=0.16, vol_slow=0.12)
    assert first.vol_scaled and first.vol == pytest.approx(0.625) and first.risk == 1.0
    held = scale(budget_vol=0.10, ex_ante=0.05, vol_fast=0.12, vol_slow=0.11, vol_scaled=True)
    assert held.vol_scaled and held.vol == pytest.approx(0.10 / 0.12)  # until the 63-day vol is back in budget
    restored = scale(budget_vol=0.10, ex_ante=0.05, vol_fast=0.12, vol_slow=0.10, vol_scaled=True)
    assert not restored.vol_scaled and restored.vol == 1.0
    assert not scale(thr, budget_vol=0.10, vol_fast=0.15).vol_scaled  # 1.5x exactly does not trigger


THRESHOLD_RULES = {
    "stop_loss": rule_stop_loss,
    "trailing_pct": rule_trailing_pct,
    "trailing_atr": rule_trailing_atr,
    "reentry_5": rule_reentry_5,
    "reentry_31_taxable": rule_reentry_31_taxable,
    "ladder": rule_ladder,
    "active_breakdown": rule_active_breakdown,
    "breakdown_multiple": rule_breakdown_multiple,
    "daily_loss": rule_daily_loss,
    "vol_scaling": rule_vol_scaling,
}


@pytest.mark.parametrize("rule", list(THRESHOLD_RULES))
def test_threshold(rule):
    THRESHOLD_RULES[rule]()


def test_thresholds_from_settings():
    default = risk.thresholds_from_settings()
    assert default == Thresholds()
    assert policy.THRESHOLD_DEFAULTS["reentry_cooldown_sessions"] == default.reentry_cooldown
    custom = risk.thresholds_from_settings({
        "stop_loss_pct": D("0.10"), "trailing_stop_kind": "atr", "trailing_stop_value": D("3"),
        "drawdown_ladder": False, "breakdown_multiple": D("1.5"), "daily_loss_pct": None,
    })
    assert custom.stop_loss_pct == 0.10 and custom.trailing_stop_atr == 3.0 and custom.trailing_stop_pct is None
    assert not custom.drawdown_ladder and custom.daily_loss_pct is None
    assert custom.breakdown_multiple == custom.active_breakdown_multiple == 1.5
    pct = risk.thresholds_from_settings({"trailing_stop_kind": "pct", "trailing_stop_value": 0.08}, pause_sessions=0)
    assert pct.trailing_stop_pct == 0.08 and pct.pause_sessions == 0


def test_live_wrappers_call_shared_code(monkeypatch):
    """R27: the live wrappers reach the simulator's functions through the module attribute."""
    calls = []
    spied = {
        thresholds: ("stop_loss_hit", "trailing_stop_hit", "reentry_allowed", "cooldown_sessions", "ladder_exposure",
                     "vol_scale", "daily_loss_breached", "breakdown_breached", "active_breakdown_breached"),
        budgets: ("risk_scale", "ex_ante_vol"),
        clusters: ("correlation_rule",),
    }
    for module, names in spied.items():
        for name in names:
            original = getattr(module, name)

            def spy(*args, _original=original, _key=f"{module.__name__}.{name}", **kwargs):
                calls.append(_key)
                return _original(*args, **kwargs)

            monkeypatch.setattr(module, name, spy)
    thr = Thresholds(stop_loss_pct=0.1, trailing_stop_pct=0.1)
    evaluate_position(95.0, 1, PositionRisk(entry_price=100.0), thr)
    risk.reentry_ok(True, 10, True, thr)
    risk.cooldown_after_stop(True, thr)
    scale(thr, budget_vol=0.1)
    risk.deployment_triggers(thr, day_return=-0.01, drawdown=-0.1, worst_backtest_dd=-0.2, active_drawdown=-0.1,
                             worst_active_dd=-0.2)
    account.account_actions(account.AccountInputs(mean_pairwise_corr=0.9, n_deployments=2))
    from server.quant_worker.alloc import portfolio

    st = portfolio.PortfolioState(equity=1.0, positions={1: 0.1}, symbols={1: portfolio.SymbolInfo()},
                                  returns=np.zeros((10, 1)), return_symbols=(1,))
    portfolio.check(st, {1: 0.01}, portfolio.LimitTable.from_policy(keys=["ex_ante_vol"]))
    expected = {f"{m.__name__}.{n}" for m, names in spied.items() for n in names}
    assert expected <= set(calls), sorted(expected - set(calls))


# --- R65: protective exits ---------------------------------------------------------------


def test_protective_exits():
    later = T0 + dt.timedelta(seconds=30)
    # Two polls at least 30 s apart, within 2% of each other: the later one wins.
    assert risk.confirm_price([(T0, 100.0), (later, 101.0)]) == 101.0
    assert risk.confirm_price([(later, D("102")), (T0, D("100"))]) == D("102")  # order-free, Decimal kept
    assert risk.confirm_price([(0, 100.0), (30, 98.0)]) == 98.0  # epoch seconds work too
    assert risk.confirm_price([(T0, 100.0), (T0 + dt.timedelta(seconds=29), 100.0)]) is None  # too close
    assert risk.confirm_price([(T0, 100.0), (later, 103.0)]) is None  # 3% apart
    assert risk.confirm_price([(T0, 100.0)]) is None  # one poll is not a confirmation
    assert risk.confirm_price([(T0, 100.0), (later, None), (later, 0.0)]) is None  # bad prints are ignored
    # The latest poll must be the confirmed one; an older agreeing pair does not count.
    assert risk.confirm_price([(0, 100.0), (40, 100.5), (80, 110.0)]) is None
    # The comparison is with the most recent poll at least 30 s earlier.
    assert risk.confirm_price([(0, 100.0), (40, 107.0), (55, 101.0), (80, 107.5)]) == 107.5  # 55 is too recent
    with pytest.raises(ValueError):
        risk.confirm_price([(T0.replace(tzinfo=None), 1.0), (later, 1.0)])

    # A marketable limit 2% through the confirmed price, rounded down to the tick.
    assert risk.exit_limit_price(D("100")) == D("98.00")
    assert risk.exit_limit_price(101.0) == D("98.98")
    assert risk.exit_limit_price(D("50.555")) == D("49.54")
    assert risk.exit_limit_price(D("0.5")) == D("0.4900")
    with pytest.raises(ValueError):
        risk.exit_limit_price(0)

    # Never more than held, never a buy.
    assert risk.protective_exit_qty(D("10"), D("15")) == D("10")
    assert risk.protective_exit_qty(D("10"), D("4")) == D("4")
    assert risk.protective_exit_qty(D("0.12345678"), 1.0) == D("0.12345678")
    assert risk.protective_exit_qty(0, 5) == 0
    assert risk.protective_exit_qty(-5, 5) == 0
    assert risk.protective_exit_qty(10, -3) == 0

    polls = [(T0, D("100.00")), (later, D("101.00"))]
    plan = risk.protective_exit(D("12.5"), polls)
    assert plan == risk.ProtectiveExit(qty=D("12.5"), limit_price=D("98.98"), confirmed=D("101.00"))
    assert risk.protective_exit(D("12.5"), polls, requested=D("3")).qty == D("3")
    assert risk.protective_exit(D("12.5"), polls[:1]) is None  # unconfirmed: no exit
    assert risk.protective_exit(0, polls) is None
    # It takes no dollar limits at all: a $1M exit is sized by shares held only (§10).
    assert risk.protective_exit(D("10000"), polls).qty == D("10000")
    # Same rule as the simulator's `limits.cap_protective_exit`.
    assert limits.cap_protective_exit(np.array([10.0]), np.array([-15.0])).tolist() == [-10.0]


# --- R66: kill switch --------------------------------------------------------------------


def test_kill_switch():
    side = SimpleNamespace(value="buy")
    open_orders = [
        {"client_order_id": "q1", "side": "buy"},
        SimpleNamespace(client_order_id="q2", side="sell"),
        {"client_order_id": "q3", "side": "sell"},
        SimpleNamespace(client_order_id="q4", side=side),  # an enum-like side
    ]
    to_cancel, keep = risk.kill_switch_effects(open_orders)
    assert [o["client_order_id"] if isinstance(o, dict) else o.client_order_id for o in to_cancel] == ["q1", "q4"]
    assert [o["client_order_id"] if isinstance(o, dict) else o.client_order_id for o in keep] == ["q2", "q3"]
    assert len(to_cancel) + len(keep) == len(open_orders)  # nothing generated: no liquidation
    assert risk.kill_switch_effects([]) == ([], [])
    with pytest.raises(ValueError):
        risk.kill_switch_effects([{"side": "short"}])
    # The account triggers that engage it also stop new risk; releasing is not theirs to do.
    action = account.account_actions(account.AccountInputs(drawdown=-0.30))
    assert action.kill and action.reduce_only
    calm = account.account_actions(account.AccountInputs(drawdown=0.0), prior_state=action.state)
    assert not calm.kill  # nothing here "releases": the switch is a database flag only the owner clears
