"""R60, R62, R63: the dollar layers (`alloc/limits.py`), every C2 portfolio limit on the
netted combined book (`alloc/portfolio.py`), stress replay and the gap scenario, and
§9's account triggers (`alloc/account.py`)."""

import math
from types import SimpleNamespace

import numpy as np
import pytest

from server.quant_worker.alloc import account, budgets, limits, policy, portfolio, risk
from server.quant_worker.alloc.account import AccountInputs, account_actions
from server.quant_worker.alloc.limits import DollarCaps, DollarLimits, EnvCeilings
from server.quant_worker.alloc.portfolio import LimitTable, PortfolioState, SymbolInfo, check
from server.quant_worker.alloc.thresholds import Thresholds

# --- R60: dollar layers ------------------------------------------------------------------


def a0_order(delta, risk_exit=None):
    """A0's priority as the cycle applies it before the daily cap: risk exits → sells →
    buys, |delta $| descending within a class."""
    delta = np.asarray(delta, dtype=float)
    exits = np.zeros(delta.shape, bool) if risk_exit is None else np.asarray(risk_exit, bool)
    return np.lexsort((-np.abs(delta), delta > 0, ~exits))


def case_tightest_layer_binds():
    lim = DollarLimits(
        deployment=DollarCaps(capital=10_000, max_order=1_000, max_daily=5_000, max_position=3_000),
        account=DollarCaps(capital=50_000, max_order=800, max_daily=6_000),
        env=EnvCeilings(max_order_notional=1_200, max_daily_notional=4_000, max_gross=1.0),
    )
    assert (lim.order_cap, lim.daily_cap, lim.position_cap) == (800, 4_000, 3_000)
    assert lim.gross_limit(8_000) == 8_000  # equity binds below the deployment's capital
    assert lim.gross_limit(20_000) == 10_000


def case_env_ceiling_over_owner():
    # The owner's UI can only be tighter than the env: a looser owner value never wins.
    lim = DollarLimits(deployment=DollarCaps(max_order=5_000), env=EnvCeilings(max_order_notional=1_000))
    assert lim.order_cap == 1_000
    assert DollarLimits().order_cap == math.inf  # no layer set: no cap
    with pytest.raises(ValueError):
        DollarCaps(max_order=0)


def case_clip_and_carry():
    delta = np.array([1_500.0, -300.0, -2_500.0])
    sent, carried = limits.clip_order(delta, 1_000)
    assert sent.tolist() == [1_000, -300, -1_000]
    assert carried.tolist() == [500, 0, -1_500]  # the rest carries to the next cycle, never dropped
    assert (sent + carried).tolist() == delta.tolist()


def case_daily_cap_largest_gaps_first():
    delta = np.array([200.0, -900.0, 1_500.0, -100.0, 700.0])
    order = a0_order(delta)
    assert delta[order].tolist() == [-900, -100, 1_500, 700, 200]  # sells first, largest gaps first
    sent, deferred = limits.apply_daily_cap(delta[order], 1_500)
    assert sent.tolist() == [-900, -100, 500, 0, 0]
    assert deferred.tolist() == [0, 0, 1_000, 700, 200]  # waits whole, in the same order
    # A risk exit goes ahead of every other order.
    order = a0_order(delta, risk_exit=[False, False, False, True, False])
    assert delta[order][0] == -100


def case_increase_beyond_capital_refused():
    allowed, refused = limits.refuse_increases(np.array([3_000.0, 2_000.0]), np.array([4_000.0, 3_000.0]),
                                               gross_held=7_000, limit=10_000)
    assert allowed.tolist() == [3_000, 0] and refused.tolist() == [0, 2_000]  # refused, not carried


def case_increase_beyond_equity_refused():
    lim = DollarLimits(deployment=DollarCaps(capital=20_000), env=EnvCeilings(max_gross=1.0))
    room = lim.gross_limit(9_000)
    allowed, refused = limits.refuse_increases(np.array([1_000.0]), np.array([8_500.0]), gross_held=8_500, limit=room)
    assert allowed.tolist() == [500] and refused.tolist() == [500]


def case_increase_beyond_budget_refused():
    scale = risk.deployment_scale(Thresholds(), budget_vol=0.10, ex_ante=0.20, drawdown=0.0, vol_fast=0.1,
                                  vol_slow=0.1, vol_scaled=False).scale
    assert scale == pytest.approx(0.5)
    allowed, refused = limits.refuse_increases(np.array([2_000.0]), np.array([4_000.0]), gross_held=4_000,
                                               limit=scale * 10_000)
    assert allowed.tolist() == [1_000] and refused.tolist() == [1_000]


def case_position_cap():
    allowed, refused = limits.limit_position(np.array([2_000.0, -500.0]), np.array([2_500.0, 1_000.0]), 3_000)
    assert allowed.tolist() == [500, -500] and refused.tolist() == [1_500, 0]


def case_reductions_never_refused():
    delta, held = np.array([-1_000.0, 500.0, -4_000.0]), np.array([5_000.0, 0.0, 4_000.0])
    allowed, _ = limits.refuse_increases(delta, held, gross_held=20_000, limit=10_000)  # over even after the sells
    assert allowed.tolist() == [-1_000, 0, -4_000]
    allowed, _ = limits.limit_position(delta, held, 1_000)
    assert allowed.tolist() == [-1_000, 500, -4_000]
    # A sell through zero: the reduction passes, only the short part is refused.
    allowed, refused = limits.refuse_increases(np.array([-6_000.0]), np.array([5_000.0]), gross_held=10_000,
                                               limit=5_000)  # $5,000 more held elsewhere
    assert allowed.tolist() == [-5_000] and refused.tolist() == [-1_000]
    # A protective exit never sells more than held and is never a buy.
    assert limits.cap_protective_exit(np.array([10.0, 10.0, 0.0]), np.array([-15.0, 3.0, -2.0])).tolist() == [-10, 0, 0]


DOLLAR_CASES = {
    "tightest_layer_binds": case_tightest_layer_binds,
    "env_ceiling_over_owner": case_env_ceiling_over_owner,
    "clip_and_carry": case_clip_and_carry,
    "daily_cap_largest_gaps_first": case_daily_cap_largest_gaps_first,
    "increase_beyond_capital_refused": case_increase_beyond_capital_refused,
    "increase_beyond_equity_refused": case_increase_beyond_equity_refused,
    "increase_beyond_budget_refused": case_increase_beyond_budget_refused,
    "position_cap": case_position_cap,
    "reductions_never_refused": case_reductions_never_refused,
}


@pytest.mark.parametrize("case", list(DOLLAR_CASES))
def test_dollar_layers(case):
    DOLLAR_CASES[case]()


# --- R62: portfolio limits ---------------------------------------------------------------

E = 100_000.0


def stock(sector=None, **kw):
    return SymbolInfo(kind="stock", sector=sector, **kw)


COMMODITY = SymbolInfo(kind="broad_etf", asset_class="commodity")
BOND = SymbolInfo(kind="broad_etf", asset_class="fixed_income", beta=0.0)
CASH = SymbolInfo(kind="broad_etf", asset_class="cash")

_D = 0.20 / math.sqrt(252)  # a daily move that is exactly 20% annualised
_X = _D * np.where(np.arange(300) % 2 == 0, 1.0, -1.0)
VOL_RETURNS = np.column_stack([_X, -_X, np.zeros(300)])  # X, a perfect hedge of X, cash

SCENARIOS = {
    "oct_2008": {1: -0.30, 2: -0.10, 3: 0.05},
    "mar_2020": {1: -0.35, 2: -0.05, 3: 0.03},
    "y2022": {1: -0.20, 2: -0.25, 3: -0.15},
}

TOP = {s: stock() for s in range(101, 113)}


def spec(**case):
    return case


# Per limit: a book under it, an order that stays inside (`ok`), one that crosses the
# soft level only (`soft`), one that crosses the hard level (`hard`), a book beyond the
# hard level (`over`) where a risk-reducing order still passes (`reduce`), and growth
# that does not raise the measure (`neutral`) and so passes even there.
PORTFOLIO_CASES = {
    "gross_exposure": spec(
        symbols={1: stock(), 2: stock()}, book={1: 90_000}, ok={2: 4_000}, soft={2: 7_000}, hard={2: 12_000},
        over={1: 105_000}, reduce={1: -3_000}),
    "short_gross": spec(
        symbols={1: stock(), 2: stock(), 3: stock()}, book={1: 50_000, 2: -15_000}, ok={3: -4_000},
        soft={3: -8_000}, hard={3: -20_000}, over={1: 50_000, 2: -35_000}, reduce={2: 2_000}, neutral={1: 5_000}),
    "net_beta": spec(
        symbols={1: stock(beta=1.2), 2: stock(beta=1.0), 3: BOND}, book={1: 60_000}, ok={2: 10_000},
        soft={2: 15_000}, hard={2: 30_000}, over={1: 90_000}, reduce={1: -5_000}, neutral={3: 5_000}),
    "equity_asset_class": spec(
        symbols={1: stock(), 2: stock(), 3: COMMODITY}, book={1: 70_000, 3: 10_000}, ok={2: 8_000},
        soft={2: 15_000}, hard={2: 25_000}, over={1: 95_000}, reduce={1: -3_000}, neutral={3: 5_000}),
    "commodities": spec(
        symbols={1: stock(), 3: COMMODITY, 4: COMMODITY}, book={3: 15_000}, ok={4: 4_000}, soft={4: 8_000},
        hard={4: 12_000}, over={3: 30_000}, reduce={3: -2_000}, neutral={1: 5_000}),
    "single_country": spec(
        symbols={5: SymbolInfo(kind="sector_etf", country="JP"), 6: SymbolInfo(kind="sector_etf", country="JP"),
                 7: SymbolInfo(kind="sector_etf", country="DE"), 1: stock()},
        book={5: 10_000}, ok={6: 1_000}, soft={6: 3_000}, hard={6: 6_000}, over={5: 20_000}, reduce={5: -2_000},
        neutral={7: 5_000, 1: 5_000}),
    "ticker_broad_etf": spec(
        symbols={8: SymbolInfo(kind="broad_etf"), 1: stock()}, book={8: 12_000}, ok={8: 2_000}, soft={8: 5_000},
        hard={8: 10_000}, over={8: 25_000}, reduce={8: -3_000}, neutral={1: 2_000}),
    "ticker_sector_etf": spec(
        symbols={9: SymbolInfo(kind="sector_etf", sector="Technology"), 1: stock()}, book={9: 6_000},
        ok={9: 1_000}, soft={9: 3_000}, hard={9: 5_000}, over={9: 12_000}, reduce={9: -1_000},
        neutral={1: 1_000}),
    "ticker_stock": spec(
        symbols={1: stock(), 2: stock()}, book={1: 2_000}, ok={1: 300}, soft={1: 600}, hard={1: 1_500},
        over={1: 4_000}, reduce={1: -500}, neutral={2: 1_000}),
    "sector": spec(
        symbols={1: stock("Technology"), 2: stock("Technology"), 3: stock("Energy"),
                 9: SymbolInfo(kind="sector_etf", sector="Technology")},
        book={1: 15_000, 9: 5_000}, ok={2: 4_000}, soft={2: 7_000}, hard={2: 12_000}, over={1: 32_000},
        reduce={1: -1_000}, neutral={3: 5_000}),
    "top10": spec(
        symbols=TOP, book={**dict.fromkeys(range(101, 111), 4_000), 111: 1_000, 112: 1_000}, ok={101: 500},
        soft={101: 6_000}, hard={101: 12_000}, over=dict.fromkeys(range(101, 111), 5_500), reduce={101: -1_000},
        neutral={111: 1_000}),
    "order_adv": spec(
        symbols={1: stock(adv=10_000_000)}, book={}, ok={1: 50_000}, soft={1: 200_000}, hard={1: 600_000},
        over={1: 2_000_000}, reduce={1: -1_000_000}),
    "position_adv": spec(
        symbols={1: stock(adv=1_000_000), 2: stock(adv=1_000_000)}, book={1: 15_000}, ok={1: 3_000}, soft=None,
        hard={1: 10_000}, over={1: 30_000}, reduce={1: -5_000}, neutral={2: 5_000}),
    "ex_ante_vol": spec(
        symbols={1: stock(), 2: stock(), 3: CASH}, extra={"returns": VOL_RETURNS, "return_symbols": (1, 2, 3)},
        book={1: 40_000}, ok={1: 5_000}, soft={1: 12_000}, hard={1: 25_000}, over={1: 70_000}, reduce={1: -5_000},
        neutral={2: 10_000, 3: 5_000}),
    "stress_loss": spec(
        symbols={1: stock(), 2: stock(), 3: BOND}, extra={"scenarios": SCENARIOS}, book={1: 50_000},
        ok={2: 10_000}, soft={1: 10_000}, hard={1: 25_000}, over={1: 80_000}, reduce={1: -5_000},
        neutral={3: 5_000}),
    "gap_loss": spec(
        symbols={1: stock(), 2: stock(), 3: COMMODITY}, book={1: 50_000}, ok={2: 9_000}, soft={2: 15_000},
        hard={2: 30_000}, over={1: 80_000}, reduce={1: -2_000}, neutral={3: 5_000}),
}


def test_every_c2_exposure_limit_has_a_case():
    assert set(PORTFOLIO_CASES) == set(portfolio.CHECKED_LIMITS)
    assert set(portfolio.CHECKED_LIMITS) <= set(policy.PORTFOLIO_LIMIT_INDEX)


@pytest.mark.parametrize("limit", portfolio.CHECKED_LIMITS)
def test_portfolio_limit(limit):
    case = PORTFOLIO_CASES[limit]
    table = LimitTable.from_policy(keys=[limit])

    def state(book):
        return PortfolioState(equity=E, positions=book, symbols=case["symbols"], **case.get("extra", {}))

    base = state(case["book"])
    ok = check(base, case["ok"], table)
    assert ok.ok and ok.allowed == case["ok"], ok
    if case["soft"] is not None:
        (sym,) = case["soft"]
        r = check(base, case["soft"], table)
        assert r.blocked == [(sym, limit, "soft")] and r.allowed == {sym: 0}
        assert limit not in r.warnings  # the blocked growth never reached the book
    (sym,) = case["hard"]
    r = check(base, case["hard"], table)
    assert r.blocked == [(sym, limit, "hard")] and r.allowed == {sym: 0}

    over = state(case["over"])
    r = check(over, case["reduce"], table)
    assert r.ok and r.allowed == case["reduce"]  # a risk-reducing order always passes
    if limit != "order_adv":  # a per-order measure: there is no book to de-risk
        assert limit in r.warnings and limit in r.derisk
        r = check(over, case["hard"], table)
        assert r.blocked and r.blocked[0][1:] == (limit, "hard")  # no new risk while beyond hard
    if case.get("neutral"):
        r = check(over, case["neutral"], table)
        assert r.ok and r.allowed == case["neutral"]  # growth that does not raise the measure


def test_portfolio_check_details():
    syms = {1: stock(adv=1e9), 2: stock(adv=1e9), 3: stock(adv=1e9), 4: stock(adv=None)}
    # Orders are granted in priority order: the first one takes the headroom.
    st = PortfolioState(equity=E, positions={1: 90_000}, symbols=syms)
    r = check(st, {2: 4_000, 3: 4_000}, LimitTable.from_policy(keys=["gross_exposure"]))
    assert r.allowed == {2: 4_000, 3: 0} and r.blocked == [(3, "gross_exposure", "soft")]
    # A sell through zero: the reduction passes, the short part is checked.
    st = PortfolioState(equity=E, positions={1: 10_000, 2: -18_000}, symbols=syms)
    r = check(st, {1: -15_000}, LimitTable.from_policy(keys=["short_gross"]))
    assert r.allowed == {1: -10_000} and r.blocked == [(1, "short_gross", "soft")]
    # Unknown ADV leaves no liquidity headroom.
    st = PortfolioState(equity=E, positions={}, symbols=syms)
    r = check(st, {4: 100}, LimitTable.from_policy(keys=["order_adv"]))
    assert r.blocked == [(4, "order_adv", "hard")]
    # No equity: nothing new.
    r = check(PortfolioState(equity=0, positions={1: 5}, symbols=syms), {2: 1, 1: -5})
    assert r.allowed == {2: 0, 1: -5} and r.blocked == [(2, "gross_exposure", "hard")]
    with pytest.raises(ValueError):
        check(st, {99: 100})  # a symbol with no SymbolInfo
    with pytest.raises(ValueError):
        SymbolInfo(kind="mutual_fund")


def test_portfolio_default_table():
    # A diversified book inside every default C2 limit; one more small stock passes.
    sectors = ["Technology", "Health", "Energy", "Financials", "Industrials", "Utilities"]
    bond = SymbolInfo(kind="broad_etf", asset_class="fixed_income", beta=0.0, adv=1e9)
    syms = {1: SymbolInfo(kind="broad_etf", adv=1e9), 2: bond, 3: bond}
    book = {1: 10_000.0, 2: 10_000.0, 3: 10_000.0}
    for i in range(30):
        syms[100 + i] = stock(sectors[i % 6], adv=1e9)
        book[100 + i] = 1_500.0
    syms[200] = stock("Utilities", adv=1e9)
    scenarios = {
        "oct_2008": {1: -0.17, 2: 0.03, 3: 0.03},
        "mar_2020": {1: -0.12, 2: 0.0, 3: 0.0},
        "y2022": {1: -0.18, 2: -0.13, 3: -0.13},
    }
    fallback = {"oct_2008": -0.20, "mar_2020": -0.15, "y2022": -0.20}  # stocks: no per-name history here
    st = PortfolioState(equity=E, positions=book, symbols=syms, scenarios=scenarios, scenario_fallback=fallback)
    r = check(st, {200: 1_000})
    assert r.ok and r.allowed == {200: 1_000} and not r.warnings and not r.derisk
    assert r.values["gross_exposure"] == pytest.approx(0.76)
    assert r.values["equity_asset_class"] == pytest.approx(0.56)
    assert r.values["top10"] == pytest.approx((3 * 10_000 + 7 * 1_500) / E)
    assert r.values["gap_loss"] == pytest.approx(0.2 * 0.56)
    assert r.values["stress_loss"] == pytest.approx(0.018 + 0.46 * 0.20 + 0.2 * 0.13)
    # A larger buy is refused by every limit it would cross, each with its level.
    r = check(st, {200: 10_000})
    assert r.allowed == {200: 0}
    assert {(200, "ticker_stock", "hard"), (200, "gap_loss", "soft")} <= set(r.blocked)


def test_limit_table():
    default = LimitTable.from_policy()
    assert default.hard("gross_exposure") == 1.0 and default.soft("gross_exposure") == 0.95
    assert set(default.rows) == set(policy.PORTFOLIO_LIMIT_INDEX)
    # The owner can only tighten; a looser value is ignored; a disabled row is ignored.
    owner = {
        "ticker_stock": (0.02, 0.025),
        "sector": (0.40, 0.50),
        "top10": SimpleNamespace(soft=0.30, hard=0.35, enabled=False),
        "account_intraday_reduce_only": (None, -0.03),
        "position_adv": (0.01, None),
    }
    t = LimitTable.from_policy(owner, max_gross=0.90)
    assert (t.soft("ticker_stock"), t.hard("ticker_stock")) == (0.02, 0.025)
    assert (t.soft("sector"), t.hard("sector")) == (0.25, 0.30)
    assert (t.soft("top10"), t.hard("top10")) == (0.45, 0.50)
    assert t.hard("account_intraday_reduce_only") == -0.03  # a loss trigger tightens toward zero
    assert (t.soft("position_adv"), t.hard("position_adv")) == (0.01, 0.02)
    # QUANT_MAX_GROSS caps gross, and the soft level never sits above the hard one.
    assert (t.soft("gross_exposure"), t.hard("gross_exposure")) == (0.90, 0.90)
    assert LimitTable.from_policy(keys=["top10"]).rows.keys() == {"top10"}


def test_stress_replay():
    weights = {1: 0.5, 2: 0.3, 3: -0.1}
    scenarios = {
        "oct_2008": {1: -0.30, 2: -0.10, 3: -0.40},
        "mar_2020": {1: -0.35, 2: -0.05, 3: 0.10},
        "y2022": {1: -0.20, 2: -0.25, 3: -0.10},
    }
    losses = portfolio.stress_replay(weights, scenarios)
    assert losses == pytest.approx({"oct_2008": 0.14, "mar_2020": 0.20, "y2022": 0.165})
    assert set(portfolio.STRESS_WINDOWS) == set(scenarios)
    # A symbol a window lacks: the fallback, else the window's worst (best for a short).
    partial = {"mar_2020": {1: -0.35, 2: -0.05}}
    assert portfolio.stress_replay({1: 0.5, 4: 0.2}, partial) == pytest.approx({"mar_2020": 0.245})
    assert portfolio.stress_replay({1: 0.5, 4: -0.2}, partial) == pytest.approx({"mar_2020": 0.165})
    assert portfolio.stress_replay({1: 0.5, 4: 0.2}, partial, {"mar_2020": -0.10}) == pytest.approx({"mar_2020": 0.195})
    with pytest.raises(ValueError):
        portfolio.stress_replay({4: 0.1}, {"empty": {}})
    # The gap scenario: equities −20% together, the rest flat; shorts offset.
    assert portfolio.gap_loss([0.5, 0.3, 0.2], [True, True, False]) == pytest.approx(0.16)
    assert portfolio.gap_loss([0.5, -0.3], [True, True]) == pytest.approx(0.04)
    assert portfolio.gap_loss([], []) == 0.0
    # The book-level ex-ante vol is budgets.ex_ante_vol on equity weights.
    assert budgets.ex_ante_vol(VOL_RETURNS, np.array([0.4, 0.0, 0.0])) == pytest.approx(0.08)


# --- R63: account triggers ---------------------------------------------------------------


def act(prior=None, limits=None, **inputs):
    return account_actions(AccountInputs(**inputs), limits, prior)


def case_intraday_reduce_only():
    a = act(intraday_return=-0.04)  # equality fires
    assert a.reduce_only and not a.kill and a.reasons == ("account_intraday_reduce_only",)
    assert not act(intraday_return=-0.039).reduce_only
    assert act(intraday_return=-0.03, limits={"account_intraday_reduce_only": -0.03}).reduce_only  # owner tighter


def case_intraday_kill():
    a = act(intraday_return=-0.07)
    assert a.kill and a.reduce_only
    assert a.reasons == ("account_intraday_reduce_only", "account_intraday_kill")
    assert not act(intraday_return=-0.069).kill


def case_rolling_21d():
    a = act(rolling_21d_return=-0.12)
    assert a.budget_multiplier == 0.5 and a.reasons == ("account_rolling_21d",)
    held = act(prior=a.state, rolling_21d_return=-0.08)
    assert held.budget_multiplier == 0.5  # held until the loss recovers above −6%
    held = act(prior=held.state, rolling_21d_return=-0.06)
    assert held.budget_multiplier == 0.5
    held = act(prior=held.state, rolling_21d_return=None)
    assert held.budget_multiplier == 0.5  # a missing input keeps the hold
    released = act(prior=held.state, rolling_21d_return=-0.059)
    assert released.budget_multiplier == 1.0 and released.reasons == ()
    assert act(rolling_21d_return=-0.119).budget_multiplier == 1.0


def case_drawdown_75():
    a = act(drawdown=-0.15)
    assert a.budget_multiplier == 0.75 and not a.kill and a.reasons == ("account_drawdown_75",)
    assert act(drawdown=-0.149).budget_multiplier == 1.0


def case_drawdown_50():
    a = act(drawdown=-0.20)
    assert a.budget_multiplier == 0.5 and not a.kill
    assert a.reasons == ("account_drawdown_75", "account_drawdown_50")


def case_drawdown_kill():
    a = act(drawdown=-0.25)
    assert a.kill and a.reduce_only and a.budget_multiplier == 0.5
    assert "account_drawdown_kill" in a.reasons


def case_realised_vol_degross():
    assert act(realised_vol_20d=0.18).degross_to is None  # "> 18%"
    a = act(realised_vol_20d=0.181)
    assert a.degross_to == pytest.approx(0.10) and a.reasons == ("realised_vol_degross",)


def case_pairwise_correlation():
    assert not act(mean_pairwise_corr=0.70, n_deployments=4).one_cluster  # "> 0.7"
    a = act(mean_pairwise_corr=0.71, n_deployments=4)
    assert a.one_cluster and a.budget_multiplier == pytest.approx(0.5)  # budgets x 1/√4
    # Multipliers compose by min: the 21-day halving and the drawdown x0.75 with 1/√2.
    b = act(rolling_21d_return=-0.13, drawdown=-0.16, mean_pairwise_corr=0.9, n_deployments=2)
    assert b.budget_multiplier == 0.5
    # A LimitTable works as the limits, and NaN fires nothing.
    t = LimitTable.from_policy({"pairwise_correlation": (None, 0.5)})
    assert act(limits=t, mean_pairwise_corr=0.6, n_deployments=4).one_cluster
    assert act(mean_pairwise_corr=math.nan, intraday_return=math.nan) == account.AccountAction(
        state={account.STATE_KEY: False})


ACCOUNT_CASES = {
    "intraday_reduce_only": case_intraday_reduce_only,
    "intraday_kill": case_intraday_kill,
    "rolling_21d": case_rolling_21d,
    "drawdown_75": case_drawdown_75,
    "drawdown_50": case_drawdown_50,
    "drawdown_kill": case_drawdown_kill,
    "realised_vol_degross": case_realised_vol_degross,
    "pairwise_correlation": case_pairwise_correlation,
}


@pytest.mark.parametrize("trigger", list(ACCOUNT_CASES))
def test_account_trigger(trigger):
    ACCOUNT_CASES[trigger]()


def test_account_keys_match_policy():
    assert set(account.KEYS) <= set(policy.PORTFOLIO_LIMIT_INDEX)
    assert {k for k in policy.PORTFOLIO_LIMIT_INDEX if k.startswith("account_")} <= set(account.KEYS)
