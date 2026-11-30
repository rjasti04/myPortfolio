"""R18-R20 for the factor templates F1-F3 (Appendix A4-A6), plus §19's residual-momentum reference.

Every expected weight below is worked out by hand in the comment beside it,
from fixtures built so the arithmetic stays small: metrics that rise
monotonically with the column index (F1), designed month-end returns (F2) and
residuals constructed orthogonal to the factor design (F3), so their scores
are known in closed form. None is re-derived by calling the implementation.
"""

from __future__ import annotations

import datetime as dt
import json

import numpy as np
import pytest

from server.quant_worker.catalog import conservative_formula as F2
from server.quant_worker.catalog import cross_section as X
from server.quant_worker.catalog import multi_factor as F1
from server.quant_worker.catalog import registry
from server.quant_worker.catalog import residual_momentum as F3
from server.quant_worker.catalog.context import FundamentalsTable, SignalContext, panel_from_closes
from server.quant_worker.catalog.params import (
    ConservativeFormulaParams,
    MultiFactorParams,
    ResidualMomentumParams,
)

FACTOR_KEYS = ("multi_factor", "conservative_formula", "residual_momentum")


# --- fixture builders -------------------------------------------------------------------


def _sessions(n: int, start: dt.date = dt.date(2000, 1, 3)) -> np.ndarray:
    days, day = [], start
    while len(days) < n:
        if day.weekday() < 5:
            days.append(day)
        day += dt.timedelta(days=1)
    return np.array(days, dtype="datetime64[D]")


def _sessions_through_month(last_month: int) -> np.ndarray:
    """Every weekday from 2000-01-03 to the end of month `last_month` (0 = January 2000)."""
    year, month = divmod(last_month + 1, 12)
    end = dt.date(2000 + year, month + 1, 1)
    days, day = [], dt.date(2000, 1, 3)
    while day < end:
        if day.weekday() < 5:
            days.append(day)
        day += dt.timedelta(days=1)
    return np.array(days, dtype="datetime64[D]")


def _month_of(sessions: np.ndarray) -> np.ndarray:
    """Month index of each session, 0 = January 2000."""
    return sessions.astype("datetime64[M]").astype(np.int64) - np.datetime64("2000-01", "M").astype(np.int64)


def _month_end_rows(sessions: np.ndarray) -> np.ndarray:
    months = _month_of(sessions)
    return np.nonzero(months[1:] != months[:-1])[0]


def _stock_panel(close, *, sectors, mcap, sessions=None, volume=None, fundamentals=None, **extra):
    close = np.asarray(close, dtype=np.float64)
    n_t, n_s = close.shape
    return panel_from_closes(
        close, sessions=sessions, volume=volume, is_etf=np.zeros(n_s, dtype=bool), sector=tuple(sectors),
        common_stock=np.ones(n_s, dtype=bool), marketcap=np.tile(np.asarray(mcap, dtype=np.float64), (n_t, 1)),
        fundamentals=fundamentals, **extra)


def _ctx(panel, t, *, held=None, returns=None, state=None):
    n = panel.n_symbols
    return SignalContext(
        panel=panel, t=t, members=np.arange(n, dtype=np.int64),
        held=np.zeros(n) if held is None else np.asarray(held, dtype=np.float64),
        returns=np.zeros(t + 1) if returns is None else np.asarray(returns, dtype=np.float64),
        state={} if state is None else state)


def _weights(mapping: dict[int, float], n: int) -> np.ndarray:
    w = np.zeros(n)
    for c, v in mapping.items():
        w[c] = v
    return w


# F1: 20 stocks, sectors of 5 (all n < 10, so every z is over Uv). Market caps
# in $bn: A = {17, 18, 19: 10; 0, 1: 5} = 40, B = {16: 10; 2-5: 5} = 30,
# C = {6-10: 3} = 15, D = {11-15: 3} = 15 -> Uv cap-weights .40/.30/.15/.15.
F1_N, F1_T = 20, 300
F1_SECTORS = tuple("A" if i in (0, 1, 17, 18, 19) else "B" if i in (2, 3, 4, 5, 16)
                   else "C" if i <= 10 else "D" for i in range(F1_N))
F1_MCAP = np.array([10e9 if i in (16, 17, 18, 19) else 5e9 if i <= 5 else 3e9 for i in range(F1_N)])


def _f1_close(calm_tail: tuple[int, ...] = ()) -> np.ndarray:
    """Daily log return of stock i: μ_i + a_i·(-1)^d, μ_i = .0002 + .0001 i (momentum rises
    with i: 231·.0001 = .023 per step against a .0005 step in the ±a_i term) and
    a_i = .02 - .0005 i (vol falls with i, so LV = -std rises with i). `calm_tail`
    stocks trade at ±.0001 over the last 21 sessions up to the golden t."""
    i = np.arange(F1_N)
    d = np.arange(F1_T)[:, None]
    r = 0.0002 + 0.0001 * i + (0.02 - 0.0005 * i) * np.where(d % 2 == 0, 1.0, -1.0)
    t = _f1_t()
    for c in calm_tail:
        r[t - 20:t + 1, c] = 0.0001 * np.where(np.arange(t - 20, t + 1) % 2 == 0, 1.0, -1.0)
    r[0] = 0.0
    return 100.0 * np.exp(np.cumsum(r, axis=0))


def _f1_t() -> int:
    ends = _month_end_rows(_sessions(F1_T))
    return int(ends[ends >= 252][-1])


def _f1_fundamentals(overrides: dict[str, dict[int, float]] | None = None) -> FundamentalsTable:
    """Current ART row (period 2000-12-31, usable from session 200) with every value
    metric rising in i: EP = .02 + .005 i, BP = .2 + .05 i, FCFP = .01 + .004 i
    (ncfo = FCF + 1e8, capex = -1e8), EBITEV = .03 + .005 i (no debt, no cash);
    GPA = .1 + .02 i; assets 1e10 against 1e10 / (1.30 - .01 i) a year earlier,
    so asset growth = .30 - .01 i and INV rises in i."""
    i = np.arange(F1_N, dtype=np.float64)
    m = F1_MCAP
    current = {
        "netinccmn": (0.02 + 0.005 * i) * m, "equity": (0.2 + 0.05 * i) * m,
        "ncfo": (0.01 + 0.004 * i) * m + 1e8, "capex": np.full(F1_N, -1e8),
        "ebit": (0.03 + 0.005 * i) * m, "debt": np.zeros(F1_N), "cashneq": np.zeros(F1_N),
        "gp": (0.1 + 0.02 * i) * 1e10, "assets": np.full(F1_N, 1e10),
    }
    for name, values in (overrides or {}).items():
        for c, v in values.items():
            current[name][c] = v
    prior = {k: np.full(F1_N, np.nan) for k in current}
    prior["assets"] = 1e10 / (1.30 - 0.01 * i)
    return FundamentalsTable(
        sym=np.r_[np.arange(F1_N), np.arange(F1_N)],
        available_idx=np.r_[np.full(F1_N, 200), np.zeros(F1_N, dtype=np.int64)],
        report_period=np.array(["2000-12-31"] * F1_N + ["1999-12-31"] * F1_N, dtype="datetime64[D]"),
        fields={k: np.r_[current[k], prior[k]] for k in current})


def _f1_panel(*, sectors=F1_SECTORS, calm_tail=(), overrides=None):
    return _stock_panel(_f1_close(calm_tail), sectors=sectors, mcap=F1_MCAP,
                        fundamentals=_f1_fundamentals(overrides))


F1_PARAMS = {"universe_top_n": 50, "tranches": 1}
# F1 golden: all eight metrics rise with i, so the composite ranks 19 > 18 > ... > 0.
# 20 eligible, enter .20 -> pct = rank/20 <= .20 -> ranks 1-4 = {19, 18, 17, 16}, 1/4 each.
# Cap max(.02, 1.5/4) = .375. A4.1, limits A .45, B .35:
#   round 1: A = .75 > .45 -> 17, 18, 19 scaled to .15; excess .30 spread to B's only
#            name 16, capped: .25 + min(.30, .375 - .25) = .375 (.175 to safe);
#   round 2: B = .375 > .35 -> 16 = .35; A sits at its limit, nobody under -> .025 to safe.
F1_GOLDEN = {16: 0.35, 17: 0.15, 18: 0.15, 19: 0.15}


# F2: 20 stocks with month-end returns g_i + b_i·(-1)^k (prices flat inside a month).
# i = 0-9: g = .03 - .003 i, b = .01 + .001 i (low vol, momentum falling with i);
# i = 10-19: g = .01, b = .05 + .001 i (high vol, a large NPY that must not matter).
F2_N = 20
F2_NPY = {0: 0.01, 1: 0.05, 2: 0.03, 3: 0.08, 4: 0.08, 5: 0.02, 6: 0.06, 7: 0.04, 8: 0.00, 9: 0.07}


def _f2_panel(extra_fundamentals: dict[str, dict[int, float]] | None = None):
    sessions = _sessions_through_month(15)  # through April 2001, so ME(March 2001) is complete
    months = _month_of(sessions)
    i = np.arange(F2_N)
    g = np.where(i < 10, 0.03 - 0.003 * i, 0.01)
    b = np.where(i < 10, 0.01 + 0.001 * i, 0.05 + 0.001 * i)
    levels = np.empty((16, F2_N))
    levels[0] = 100.0
    for k in range(1, 16):
        levels[k] = levels[k - 1] * (1.0 + g + b * (1.0 if k % 2 == 0 else -1.0))
    close = levels[months]
    npy = np.array([F2_NPY.get(c, 0.2) for c in range(F2_N)])
    fields = {"ncfdiv": -npy * 1e9, "ncfcommon": np.zeros(F2_N),
              "ncfo": np.full(F2_N, np.nan), "capex": np.full(F2_N, np.nan)}
    for name, values in (extra_fundamentals or {}).items():
        for c, v in values.items():
            fields[name][c] = v
    fundamentals = FundamentalsTable(sym=np.arange(F2_N), available_idx=np.zeros(F2_N, dtype=np.int64),
                                     report_period=np.array(["2000-12-31"] * F2_N, dtype="datetime64[D]"),
                                     fields=fields)
    panel = _stock_panel(close, sessions=sessions, sectors=("S",) * F2_N, mcap=np.full(F2_N, 1e9),
                         fundamentals=fundamentals)
    t = int(_month_end_rows(sessions)[14])  # ME(March 2001)
    return panel, t


F2_PARAMS = {"universe_top_n": 50, "n_hold": 10, "vol_months": 12}
# F2 golden at ME(March 2001), month k = 14. vol36 over the last 12 returns (k = 3-14):
# six +b and six -b -> std = b·√(12/11), rising with b, so L = the 10 lowest = {0..9}
# (|V| = 20, ⌊.5·20⌋ = 10). MOM = Π(1 + g ± b) over k = 3..13 - 1 falls with i
# (11·.003 = .033 per step against .001 in b) -> rank_MOM = i + 1.
# NPY desc: 3 = 4 (.08, tied: 1.5 each), 9 = 3, 6 = 4, 1 = 5, 7 = 6, 2 = 7, 5 = 8, 0 = 9, 8 = 10.
# score = (rank_MOM + rank_NPY)/2: 3 -> 2.75, 4 -> 3.25, 1 -> 3.5, 0 -> 5, 2 -> 5, 6 -> 5.5,
# 9 -> 6.5, 5 -> 7, 7 -> 7, 8 -> 9.5. |V| = 20 < 50 -> hold round(10·20/50) = 4:
# 3, 4, 1, then 0 over 2 on the tie (lower vol36). 1/4 each, no sector cap.
F2_GOLDEN = {3: 0.25, 4: 0.25, 1: 0.25, 0: 0.25}


# F3: monthly excess return y = .005 + β·F_k + e_k with rf = 0. Over the 12
# regression months m-12..m-1 (j = 0..11) the factors are non-zero only for
# j = 0..4, and e is 0 there, -5μ at j = 5 (m-7), w_1..w_5 at j = 6..10 (the
# ranking months m-6..m-2) and 0 at j = 11. Σe = 0 and e is 0 wherever a factor
# is not, so e is orthogonal to [1, MKT, SMB, HML]: OLS returns β and ε = e
# exactly. With w = μ + d·(1, -1, 0, 1, -1): Σw = 5μ and std(w, ddof=1) = d,
# so score = 5μ/d.
F3_PATTERN = np.array([1.0, -1.0, 0.0, 1.0, -1.0])
F3_PATTERNS = [  # (μ, d) -> score
    (0.02, 0.01),  # S0: 10
    (0.03, 0.01),  # S1: 15
    (0.01, 0.02),  # S2: 2.5
    (-0.01, 0.015),  # S3: -10/3
    (0.04, 0.05),  # S4: 4
    (0.02, 0.005),  # S5: 20
    (0.001, 0.01),  # S6: 0.5
    (0.015, 0.01),  # S7: 7.5
    (0.01, 0.0),  # S8: constant residuals, std 0 -> dropped
    (-0.02, 0.01),  # S9: -10
]
F3_SCORES = [10.0, 15.0, 2.5, -10.0 / 3.0, 4.0, 20.0, 0.5, 7.5, np.nan, -10.0]
F3_FACTORS = np.array([[0.01, 0.00, 0.02], [-0.02, 0.01, 0.00], [0.03, -0.01, 0.01],
                       [0.00, 0.02, -0.01], [0.01, 0.00, 0.01]])
F3_PARAMS = {"universe_top_n": 50, "regression_months": 12, "min_regression_obs": 12, "ranking_months": 5,
                 "min_ranking_obs": 5}


def _f3_panel(patterns=F3_PATTERNS, *, betas=None, lead=0, volume=None, index_stock=False):
    """The F3 fixture: signal month m = 13 + `lead` (flat months are prepended)."""
    m = 13 + lead
    sessions = _sessions_through_month(m + 1)
    months = _month_of(sessions)
    n = len(patterns)
    betas = betas or [(1.0 + 0.1 * s, 0.3, -0.2) for s in range(n)]
    factors = np.zeros((m + 1, 3))
    factors[m - 12:m - 7] = F3_FACTORS
    factors[m] = 0.05  # month m itself: must not be used
    returns = np.zeros((m + 2, n))
    for s, (mu, d) in enumerate(patterns):
        e = np.zeros(12)
        e[5] = -5.0 * mu
        e[6:11] = mu + d * F3_PATTERN
        returns[m - 12:m, s] = 0.005 + factors[m - 12:m] @ np.asarray(betas[s]) + e
    returns[m] = 0.3  # month m: must not be used
    levels = 100.0 * np.cumprod(1.0 + returns, axis=0)
    close = levels[months]
    sectors = ["Tech"] * n
    mcap = [1e9] * n
    if index_stock:
        close = np.column_stack([close, _index_path(sessions, m)])
        sectors.append("Index")
        mcap.append(1e12)
    ends = _month_end_rows(sessions)[:m + 1]
    panel = _stock_panel(close, sessions=sessions, sectors=sectors, mcap=mcap, volume=volume,
                         month_end_idx=ends, factors=factors, rf_monthly=np.zeros(m + 1))
    return panel, int(ends[m])


def _index_path(sessions: np.ndarray, m: int) -> np.ndarray:
    """A $1tn stock priced near $1 (so outside Uv) that dominates the cap-weighted index:
    -.05% a day, then ±5% a day over the last 21 sessions up to ME(m)."""
    t = int(_month_end_rows(sessions)[m])
    r = np.full(sessions.size, -0.0005)
    r[t - 20:t + 1] = 0.05 * np.where(np.arange(21) % 2 == 0, 1.0, -1.0)
    r[0] = 0.0
    return np.cumprod(1.0 + r)


F3_HELD = {0: 1 / 3, 1: 1 / 3, 8: 1 / 3}
# F3 golden: 9 scored (S8 dropped). Ranked S5 (20), S1 (15), S0 (10), S7, S4, S2, S6, S3, S9.
# S5: pct 1/9 <= .20 -> enters. S1 (held): 2/9 = .22 <= .30 -> kept. S0 (held): 3/9 = .33 > .30
# -> sold; S8 (held) has no score -> sold. 1/2 each; cap max(.02, .75); one sector at
# cap-weight 1, limit 1.05 -> no cut.
F3_GOLDEN = {1: 0.5, 5: 0.5}


def _crash_panel():
    """12 stocks in one sector, ±.5% noise; stock 0 falls 30% over the last 21 sessions."""
    rng = np.random.default_rng(7)
    r = rng.normal(0.0, 0.005, size=(300, 12))
    r[0] = 0.0
    close = 100.0 * np.exp(np.cumsum(r, axis=0))
    close[-21:, 0] = close[-22, 0] * np.linspace(1.0, 0.7, 22)[1:]
    return _stock_panel(close, sectors=("Tech",) * 12, mcap=np.full(12, 1e9))


# --- R18 golden fixtures ------------------------------------------------------------------


def _golden_multi_factor():
    panel, t = _f1_panel(), _f1_t()
    params = MultiFactorParams(**F1_PARAMS)
    assert t in F1.STRATEGY.signal_days(panel, params)
    result = F1.STRATEGY.targets(_ctx(panel, t), params)
    np.testing.assert_allclose(result.weights, _weights(F1_GOLDEN, F1_N), atol=1e-12)
    assert result.cash_weight == pytest.approx(0.20)
    assert int(np.nanargmax(result.signal)) == 19 and int(np.nanargmin(result.signal)) == 0
    # Four tranches, only tranche 0 due at ME(m): the other three hold the safe asset.
    four = MultiFactorParams(universe_top_n=50)
    result4 = F1.STRATEGY.targets(_ctx(panel, t), four)
    np.testing.assert_allclose(result4.weights, _weights(F1_GOLDEN, F1_N) / 4, atol=1e-12)
    assert set(result4.state["tranches"]) == {"0", "1", "2", "3"}
    assert result4.state["tranches"]["0"]["long"] == pytest.approx({str(c + 1): w for c, w in F1_GOLDEN.items()})
    json.dumps(result4.state)  # plain JSON, keyed by permaticker


def _golden_conservative_formula():
    panel, t = _f2_panel()
    params = ConservativeFormulaParams(**F2_PARAMS)
    assert t in F2.STRATEGY.signal_days(panel, params)
    result = F2.STRATEGY.targets(_ctx(panel, t), params)
    np.testing.assert_allclose(result.weights, _weights(F2_GOLDEN, F2_N), atol=1e-12)
    expected_signal = {3: -2.75, 4: -3.25, 1: -3.5, 0: -5.0, 2: -5.0, 6: -5.5, 9: -6.5, 5: -7.0, 7: -7.0, 8: -9.5}
    np.testing.assert_allclose(result.signal[:10], [expected_signal[c] for c in range(10)])
    assert np.isnan(result.signal[10:]).all()
    # Three tranches: March is tranche 0's month; the other two are not formed yet.
    three = F2.STRATEGY.targets(_ctx(panel, t), ConservativeFormulaParams(tranches=3, **F2_PARAMS))
    np.testing.assert_allclose(three.weights, _weights(F2_GOLDEN, F2_N) / 3, atol=1e-12)


def _golden_residual_momentum():
    panel, t = _f3_panel()
    params = ResidualMomentumParams(**F3_PARAMS)
    assert t in F3.STRATEGY.signal_days(panel, params)
    result = F3.STRATEGY.targets(_ctx(panel, t, held=_weights(F3_HELD, 10)), params)
    np.testing.assert_allclose(result.signal, F3_SCORES, rtol=1e-8, atol=1e-9)
    np.testing.assert_allclose(result.weights, _weights(F3_GOLDEN, 10), atol=1e-12)
    assert result.frozen == ()


GOLDEN = {
    "multi_factor": _golden_multi_factor,
    "conservative_formula": _golden_conservative_formula,
    "residual_momentum": _golden_residual_momentum,
}


@pytest.mark.parametrize("template", FACTOR_KEYS)
def test_golden(template):
    strategy = registry.strategy(template)
    assert strategy.spec is registry.TEMPLATES[template]
    GOLDEN[template]()


# --- R19 edge cases -----------------------------------------------------------------------


def _edge_winsorise():
    # 0..100: p1 = 1 and p99 = 99 exactly (linear interpolation on 101 points).
    out = X.winsorise(np.arange(101.0), np.ones(101, dtype=bool))
    assert (out[0], out[50], out[100]) == (1.0, 50.0, 99.0)


def _edge_small_sector_z_over_uv():
    # Sector A has 10 names (1..10): z within A, z(10) = 4.5/√8.25 = 1.566699.
    # Sector B has 3 (2, 4, 9) < 10: z over all 13, mean 70/13 = 5.384615,
    # var 486/13 - (70/13)² = 8.390533 -> z(9) = 3.615385/2.896642 = 1.248130.
    x = np.r_[np.arange(1.0, 11.0), 2.0, 4.0, 9.0]
    z = X.sector_zscore(x, np.ones(13, dtype=bool), ("A",) * 10 + ("B",) * 3)
    assert z[9] == pytest.approx(1.566699, abs=1e-6)
    assert z[12] == pytest.approx(1.248130, abs=1e-6)


def _edge_missing_style_zero():
    # Column 4 lacks QUAL and column 5 has QUAL = 0 exactly; otherwise identical.
    # Both have 3+ styles (eligible) and a missing style counts as 0, so their
    # composites are equal. Column 6 has two styles: ineligible.
    styles = {
        "value": np.array([1.0, -1.0, 0.5, -0.5, 0.2, 0.2, 1.0]),
        "momentum": np.array([0.3, 0.1, -0.2, -0.4, 0.6, 0.6, 1.0]),
        "quality": np.array([0.0, 1.0, -1.0, 0.5, np.nan, 0.0, np.nan]),
        "lowvol": np.array([-1.0, 0.4, 0.4, 0.0, -0.3, -0.3, np.nan]),
    }
    weights = dict.fromkeys(F1.STYLES, 1.0)
    composite, eligible = F1.combine_styles(styles, weights, np.ones(7, dtype=bool))
    assert eligible.tolist() == [True] * 6 + [False]
    assert composite[4] == pytest.approx(composite[5], abs=1e-12)
    assert np.isnan(composite[6])
    # VALUE needs >= 2 value metrics present.
    value = X.mean_present([np.array([1.0, np.nan]), np.array([3.0, 2.0]), np.array([np.nan, np.nan])], 2)
    assert value[0] == 2.0 and np.isnan(value[1])


def _edge_cap_binding():
    # max(2%, 1.5/n): 1.5/4 = .375; 1.5/50 = .03; 1.5/100 = .015 -> the 2% floor.
    assert X.name_cap(4) == 0.375 and X.name_cap(50) == pytest.approx(0.03) and X.name_cap(100) == 0.02
    # Few names: A's three at .25 (limit .25 + .05 = .30) scale to .10; the .45 excess
    # can only go to B's one name, which stops at the cap: .25 + .125 = .375; .325 to safe.
    w = X.apply_sector_cap(np.full(4, 0.25), ("A", "A", "A", "B"), {"A": 0.25, "B": 0.75}, 0.05, X.name_cap(4))
    np.testing.assert_allclose(w, [0.1, 0.1, 0.1, 0.375])


def _edge_rank_buffer():
    # 60 stocks, market cap falling with the column; columns 0 and 1 trade at $4 (below
    # price_min) -> out, held or not. Column c then ranks c - 1. Top 50 = columns 2-51;
    # buffer round(50·1.1) = 55: held 54 (rank 53) stays, held 58 (rank 57) and the
    # unheld 52 (rank 51) do not.
    close = np.full((70, 60), 10.0)
    close[:, :2] = 4.0
    panel = _stock_panel(close, sectors=("S",) * 60, mcap=np.arange(60, 0, -1) * 1e9)
    params = MultiFactorParams(universe_top_n=50)
    held = np.zeros(60, dtype=bool)
    held[[1, 54, 58]] = True
    uni = X.stock_universe(panel, 69, params, holdings=held)
    assert uni.mask[2:52].all() and uni.mask[54]
    assert not uni.mask[[0, 1, 52, 53, 55, 58]].any()
    # A name inside the buffer only because the deployment holds it is not entered by a
    # tranche that does not: best-ranked but not enterable.
    order = np.r_[54, np.arange(2, 52)]
    chosen = X.hysteresis(order, np.zeros(60, dtype=bool), uni.enterable, enter=0.2, exit=0.3)
    assert 54 not in chosen and 2 in chosen


def _edge_ev_nonpositive():
    # Column 5: cash 2× mcap -> EV = -mcap <= 0 -> EBITEV missing. Column 6: debt = mcap,
    # cash = .5 mcap -> EV = 1.5 mcap, EBITEV = (.03 + .005·6)/1.5 = .04. Column 7 is a
    # financial: no EBITEV and no GPA. Column 8: GPA = .1 + .02·8 = .26; FCFP = .01 + .004·8.
    sectors = list(F1_SECTORS)
    sectors[7] = "Financial Services"
    overrides = {"cashneq": {5: 2 * F1_MCAP[5], 6: 0.5 * F1_MCAP[6]}, "debt": {6: F1_MCAP[6]}}
    panel = _f1_panel(sectors=tuple(sectors), overrides=overrides)
    metrics = F1.raw_metrics(panel, _f1_t(), MultiFactorParams(**F1_PARAMS), np.ones(F1_N, dtype=bool), F1_MCAP)
    assert np.isnan(metrics["ebitev"][5]) and np.isnan(metrics["ebitev"][7]) and np.isnan(metrics["gpa"][7])
    assert metrics["ebitev"][6] == pytest.approx(0.04)
    assert metrics["gpa"][8] == pytest.approx(0.26)
    assert metrics["fcfp"][8] == pytest.approx(0.042)


def _edge_rank_ties():
    # S5 copies S1 exactly (score 15 each, same prices, same σ*) but trades 2M shares a
    # day, not 1M: A0 puts the higher dollar volume first, so S5 is rank 1 of 9 and the
    # only entry (rank 2 = .22 > .20); ticker order would have picked S001.
    patterns = list(F3_PATTERNS)
    patterns[5] = patterns[1]
    betas = [(1.0 + 0.1 * s, 0.3, -0.2) for s in range(10)]
    betas[5] = betas[1]
    volume = np.full((_sessions_through_month(14).size, 10), 1e6)
    volume[:, 5] = 2e6
    panel, t = _f3_panel(patterns, betas=betas, volume=volume)
    held = _weights({0: 0.5, 8: 0.5}, 10)
    result = F3.STRATEGY.targets(_ctx(panel, t, held=held), ResidualMomentumParams(**F3_PARAMS))
    assert result.signal[1] == pytest.approx(result.signal[5])
    np.testing.assert_allclose(result.weights, _weights({5: 1.0}, 10), atol=1e-12)


def _edge_stale_halted_frozen():
    # S0 has no bar at t (STALE), S1 trades zero volume (HALTED): neither is re-scored.
    # Scored: S5, S7, S4, S2, S6, S3, S9 (7); S5 enters (1/7). hold' = {S5} + frozen {S0, S1}
    # -> 1/3 each; S0 and S1 carry their held 1/3. S8 (no score) is sold.
    panel, t = _f3_panel()
    panel.close[t, 0] = np.nan
    panel.volume[t, 1] = 0.0
    panel.cache.clear()
    result = F3.STRATEGY.targets(_ctx(panel, t, held=_weights(F3_HELD, 10)), ResidualMomentumParams(**F3_PARAMS))
    np.testing.assert_allclose(result.weights, _weights({0: 1 / 3, 1: 1 / 3, 5: 1 / 3}, 10), atol=1e-12)
    assert result.frozen == (0, 1)


def _edge_non_ok_streak():
    # S0 has had no bar for 6 sessions (> 5): target 0, not frozen. Scored: S5, S1, S7, S4,
    # S2, S6, S3, S9 (8): S5 enters (1/8), S1 is kept (2/8 = .25 <= .30) -> 1/2 each.
    panel, t = _f3_panel()
    panel.close[t - 5:t + 1, 0] = np.nan
    panel.cache.clear()
    result = F3.STRATEGY.targets(_ctx(panel, t, held=_weights(F3_HELD, 10)), ResidualMomentumParams(**F3_PARAMS))
    np.testing.assert_allclose(result.weights, _weights({1: 0.5, 5: 0.5}, 10), atol=1e-12)
    assert result.frozen == ()


def _edge_sector_cap_converges():
    # The F1 golden's two rounds on their own (limits A .45, B .35, cap .375):
    # A .75 -> .45 (three at .15), 16 takes .125 up to the cap; then B .375 -> .35.
    w = X.apply_sector_cap(np.full(4, 0.25), ("A", "A", "A", "B"),
                           {"A": 0.40, "B": 0.30, "C": 0.15, "D": 0.15}, 0.05, 0.375)
    np.testing.assert_allclose(w, [0.15, 0.15, 0.15, 0.35])
    # A cascade over three sectors still ends inside every limit.
    rng = np.random.default_rng(3)
    weights = np.full(30, 1 / 30)
    sectors = tuple(rng.choice(["A", "B", "C"], size=30, p=[0.6, 0.3, 0.1]))
    capweights = {"A": 0.2, "B": 0.3, "C": 0.5}
    out = X.apply_sector_cap(weights, sectors, capweights, 0.05, X.name_cap(30))
    for k, cw in capweights.items():
        assert out[np.array(sectors) == k].sum() <= cw + 0.05 + 1e-12
    assert (out <= X.name_cap(30) + 1e-12).all() and out.sum() <= 1.0


EDGE_CASES = {
    "winsorise_p1_p99": _edge_winsorise,
    "sector_n_below_10_z_over_uv": _edge_small_sector_z_over_uv,
    "missing_style_zero": _edge_missing_style_zero,
    "cap_max_2pct_1p5_over_n": _edge_cap_binding,
    "rank_buffer": _edge_rank_buffer,
    "ev_nonpositive_ebitev_missing": _edge_ev_nonpositive,
    "rank_ties_a0": _edge_rank_ties,
    "stale_halted_frozen": _edge_stale_halted_frozen,
    "non_ok_streak_over_5_zero": _edge_non_ok_streak,
    "sector_cap_converges": _edge_sector_cap_converges,
}


@pytest.mark.parametrize("case", list(EDGE_CASES))
def test_edge_case(case):
    EDGE_CASES[case]()


# --- R20 optional exits and filters --------------------------------------------------------


@pytest.mark.parametrize("template", FACTOR_KEYS)
def test_optional_default_off(template):
    spec = registry.TEMPLATES[template]
    model = spec.params_model()
    assert tuple(rule.id for rule in spec.optional_rules) == ("X1", "X2", "Q1")
    assert all(getattr(model, rule.param) is False for rule in spec.optional_rules)
    assert registry.enabled_optional_rules(template, {}) == ()


def _rule_f1_x1():
    # Stock 0 is down 30% in 21 sessions against a sector whose equal-weight mean holds it
    # down by ~2.5%: relative ~-27% vs -3·σ_idio·√(21/252) ≈ -3·.08·.29 ≈ -.07 -> sold
    # off-cycle from every tranche; the rest keep their held weights.
    panel = _crash_panel()
    t = 299
    held = _weights(dict.fromkeys(range(5), 0.2), 12)
    state = {"tranches": {"0": {"long": X.encode_weights(panel, held), "short": {}}}}
    on = MultiFactorParams(universe_top_n=50, tranches=1, x1_idio_crash=True)
    assert t not in F1.tranche_schedule(panel, 1)
    assert np.array_equal(F1.STRATEGY.signal_days(panel, on), np.arange(F1.STRATEGY.signal_days(
        panel, MultiFactorParams(universe_top_n=50, tranches=1))[0], 300))
    result = F1.STRATEGY.targets(_ctx(panel, t, held=held, state=state), on)
    np.testing.assert_allclose(result.weights, _weights(dict.fromkeys(range(1, 5), 0.2), 12))
    assert "1" not in result.state["tranches"]["0"]["long"]
    off = F1.STRATEGY.targets(_ctx(panel, t, held=held, state=state), MultiFactorParams(universe_top_n=50, tranches=1))
    np.testing.assert_allclose(off.weights, held)


def _rule_f1_x2():
    # Returns at ±.5% then ±2% over the last 21 sessions: σ_ref (median 63-session vol up
    # to t-1, ≈ .005·√252) / σ_21 (≈ .0205·√252) ≈ .246 -> every golden weight × that.
    panel, t = _f1_panel(), _f1_t()
    r = 0.005 * np.where(np.arange(t + 1) % 2 == 0, 1.0, -1.0)
    r[-21:] *= 4.0
    result = F1.STRATEGY.targets(_ctx(panel, t, returns=r), MultiFactorParams(x2_vol_managed=True, **F1_PARAMS))
    exposure = result.notes["x2_exposure"]
    assert 0.24 < exposure < 0.25
    np.testing.assert_allclose(result.weights, _weights(F1_GOLDEN, F1_N) * exposure, atol=1e-12)
    # Restore only when the 63-day vol is back under σ_ref: calm 21 days after a storm stay cut.
    calm = 0.005 * np.where(np.arange(400) % 2 == 0, 1.0, -1.0)
    stormy = calm.copy()
    stormy[-61:-21] *= 6.0
    stormy[-21:] *= 0.2
    assert F1.vol_managed_exposure(stormy, 0.5)[0] == 0.5
    # All calm: σ_63 <= σ_ref, so it restores, to σ_ref/σ_21. Odd windows of ±a have
    # std a·√((63 - 1/63)/62) = 1.007905a and a·√((21 - 1/21)/20) = 1.023533a -> .984731.
    assert F1.vol_managed_exposure(calm, 0.5)[0] == pytest.approx(0.984731, abs=1e-6)


def _rule_f1_q1():
    # Stock 19 goes quiet (±.01% a day) for its last 21 sessions: 21-day vol < .3 × its
    # 252-day vol and |21-day return| < 2% -> excluded. 19 eligible: ranks 1-3 (3/19 = .16;
    # 4/19 = .21 > .20) = {18, 17, 16}, 1/3 each, cap max(.02, .5). A4.1: A (17, 18) .667 ->
    # .45 (.225 each), 16 takes up to the cap: .5; then B .5 -> .35. Safe .20.
    panel, t = _f1_panel(calm_tail=(19,)), _f1_t()
    on = F1.STRATEGY.targets(_ctx(panel, t), MultiFactorParams(q1_deal_pinned=True, **F1_PARAMS))
    np.testing.assert_allclose(on.weights, _weights({16: 0.35, 17: 0.225, 18: 0.225}, F1_N), atol=1e-12)
    assert on.notes["q1_excluded"] == 1
    off = F1.STRATEGY.targets(_ctx(panel, t), MultiFactorParams(**F1_PARAMS))
    np.testing.assert_allclose(off.weights, _weights(F1_GOLDEN, F1_N), atol=1e-12)


def _rule_f2_x1():
    # As F1 X1, off the quarterly cycle.
    panel = _crash_panel()
    t = 299
    held = _weights(dict.fromkeys(range(5), 0.2), 12)
    params = {"universe_top_n": 50}
    assert t not in F2.quarter_schedule(panel, 1)
    result = F2.STRATEGY.targets(_ctx(panel, t, held=held), ConservativeFormulaParams(x1_idio_crash=True, **params))
    np.testing.assert_allclose(result.weights, _weights(dict.fromkeys(range(1, 5), 0.2), 12))
    off = F2.STRATEGY.targets(_ctx(panel, t, held=held), ConservativeFormulaParams(**params))
    np.testing.assert_allclose(off.weights, held)


def _rule_f2_x2():
    # 10 stocks of $1bn; sector U = {0, 1} (cap-weight .2) falls 20% over 63 sessions, the
    # rest is flat: Uv's cap-weighted return = (2·.8 + 8·1)/10 - 1 = -4%, U's holdings -20%:
    # trailing by 16% > 15% -> U (held .4) cut to .2, i.e. .1 each.
    close = np.full((300, 10), 100.0)
    close[-64:, :2] = np.linspace(100.0, 80.0, 64)[:, None]
    panel = _stock_panel(close, sectors=("U", "U") + ("T",) * 8, mcap=np.full(10, 1e9))
    held = _weights(dict.fromkeys(range(5), 0.2), 10)
    on = F2.STRATEGY.targets(_ctx(panel, 299, held=held),
                             ConservativeFormulaParams(universe_top_n=50, x2_sector_drawdown=True))
    np.testing.assert_allclose(on.weights, _weights({0: 0.1, 1: 0.1, 2: 0.2, 3: 0.2, 4: 0.2}, 10))
    assert on.state["x2_cut"] == ["U"]
    off = F2.STRATEGY.targets(_ctx(panel, 299, held=held), ConservativeFormulaParams(universe_top_n=50))
    np.testing.assert_allclose(off.weights, held)


def _rule_f2_q1():
    # Stock 3 pays out .08·$1bn = $80M against FCF = 50M - 10M = $40M; 80 > 1.5·40 -> out
    # (after the low-vol cut, so L keeps 0-9). Left: 0, 1, 2, 4..9; rank_MOM in that order
    # 1..9; NPY desc 4, 9, 6, 1, 7, 2, 5, 0, 8. Scores: 4 -> 2.5, 1 -> 3, 0/2/6 -> 4.5
    # (vol36 puts 0 then 2 first) -> {4, 1, 0, 2}, 1/4 each.
    panel, t = _f2_panel({"ncfo": {3: 5e7}, "capex": {3: -1e7}})
    on = F2.STRATEGY.targets(_ctx(panel, t), ConservativeFormulaParams(q1_payout_coverage=True, **F2_PARAMS))
    np.testing.assert_allclose(on.weights, _weights({4: 0.25, 1: 0.25, 0: 0.25, 2: 0.25}, F2_N), atol=1e-12)
    off = F2.STRATEGY.targets(_ctx(panel, t), ConservativeFormulaParams(**F2_PARAMS))
    np.testing.assert_allclose(off.weights, _weights(F2_GOLDEN, F2_N), atol=1e-12)


def _rule_f3_x1():
    # Returns ±2% a day: σ_126 = .02·√(126/125)·√252 = .318758 -> exposure .12/.318758 = .376462.
    panel, t = _f3_panel()
    r = 0.02 * np.where(np.arange(t + 1) % 2 == 0, 1.0, -1.0)
    result = F3.STRATEGY.targets(_ctx(panel, t, held=_weights(F3_HELD, 10), returns=r),
                                 ResidualMomentumParams(x1_vol_scaling=True, **F3_PARAMS))
    np.testing.assert_allclose(result.weights, _weights(F3_GOLDEN, 10) * 0.376462, rtol=1e-5)


def _rule_f3_x2():
    # A $1tn index stock (outside Uv: priced near $1) falls .05% a day, then swings ±5% a day
    # for 21 sessions: the 24-month return is negative and the 21-day vol tops its 10-year
    # 90th percentile -> exposure capped at 50%: the golden's two halves become .25 each.
    panel, t = _f3_panel(lead=14, index_stock=True)
    held = _weights(F3_HELD, 11)
    on = F3.STRATEGY.targets(_ctx(panel, t, held=held), ResidualMomentumParams(x2_panic_brake=True, **F3_PARAMS))
    np.testing.assert_allclose(on.weights, _weights({1: 0.25, 5: 0.25}, 11), atol=1e-12)
    assert on.state["x2_panic"] is True
    off = F3.STRATEGY.targets(_ctx(panel, t, held=held), ResidualMomentumParams(**F3_PARAMS))
    np.testing.assert_allclose(off.weights, _weights({1: 0.5, 5: 0.5}, 11), atol=1e-12)


def _rule_f3_q1():
    # Need ceil(7·5/11) = 4 of 5 residual months with the score's sign. S2 (.03, -.01, .01,
    # .03, -.01), S3, S4 and S6 have 3 -> dropped. Left S5 (20), S1, S0, S7, S9: S5 enters at
    # 1/5 = .20; S1 (held) at 2/5 = .40 > .30 is sold -> S5 alone at 1.
    panel, t = _f3_panel()
    assert F3.continuity_needed(11) == 7 and F3.continuity_needed(5) == 4
    on = F3.STRATEGY.targets(_ctx(panel, t, held=_weights(F3_HELD, 10)),
                             ResidualMomentumParams(q1_info_continuity=True, **F3_PARAMS))
    np.testing.assert_allclose(on.weights, _weights({5: 1.0}, 10), atol=1e-12)
    assert on.notes["q1_excluded"] == 4


OPTIONAL_RULES = {
    "F1-X1": _rule_f1_x1, "F1-X2": _rule_f1_x2, "F1-Q1": _rule_f1_q1,
    "F2-X1": _rule_f2_x1, "F2-X2": _rule_f2_x2, "F2-Q1": _rule_f2_q1,
    "F3-X1": _rule_f3_x1, "F3-X2": _rule_f3_x2, "F3-Q1": _rule_f3_q1,
}


@pytest.mark.parametrize("rule_id", list(OPTIONAL_RULES))
def test_optional_rule(rule_id):
    OPTIONAL_RULES[rule_id]()


# --- §19 reference ------------------------------------------------------------------------


def test_residual_momentum_matches_reference():
    """F3's scores equal a plain normal-equations computation written here, on random data
    with missing month ends (one stock loses enough months to fall under 30 observations)."""
    rng = np.random.default_rng(11)
    n_months, n = 41, 30
    sessions = _sessions_through_month(n_months)
    ends = _month_end_rows(sessions)[:n_months]
    r = rng.normal(0.0003, 0.01, size=(sessions.size, n))
    r[0] = 0.0
    close = 100.0 * np.exp(np.cumsum(r, axis=0))
    close[ends[[30, 33, 36, 38]], 0] = np.nan  # 8 lost returns -> 28 < 30 observations
    close[ends[35], 1] = np.nan  # two lost returns, one inside the ranking window
    factors = rng.normal(0.0, 0.03, size=(n_months, 3))
    rf = np.full(n_months, 0.001)
    panel = _stock_panel(close, sessions=sessions, sectors=("S",) * n, mcap=np.full(n, 1e9),
                         month_end_idx=ends, factors=factors, rf_monthly=rf)
    m = n_months - 1
    t = int(ends[m])

    expected = np.full(n, np.nan)
    for s in range(n):
        ys, xs, months = [], [], []
        for k in range(m - 36, m):
            ret = close[ends[k], s] / close[ends[k - 1], s] - 1.0
            if np.isfinite(ret):
                ys.append(ret - rf[k])
                xs.append([1.0, *factors[k]])
                months.append(k)
        if len(ys) < 30:
            continue
        xm, ym = np.array(xs), np.array(ys)
        beta = np.linalg.solve(xm.T @ xm, xm.T @ ym)
        resid = ym - xm @ beta
        e = np.array([resid[i] for i, k in enumerate(months) if m - 12 <= k <= m - 2])
        if e.size >= 9:
            expected[s] = e.sum() / e.std(ddof=1)

    result = F3.STRATEGY.targets(_ctx(panel, t), ResidualMomentumParams())
    assert np.isnan(expected[0]) and np.isfinite(expected[1])
    np.testing.assert_allclose(result.signal, expected, rtol=1e-8, atol=1e-10, equal_nan=True)
