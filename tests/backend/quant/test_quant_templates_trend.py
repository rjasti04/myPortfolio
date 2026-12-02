"""R18-R20 for the trend templates T1 `trend_ensemble`, T2 `sma_timing`, T3 `momentum_rotation`.

Every expected number is computed by hand in the comment next to it - none is read
back from the strategy under test. Panels come from `context.panel_from_closes`
(weekday sessions from Mon 2000-01-03, high = low = close, 1M shares a day, a flat
cash index, every symbol an equity ETF), so ETF liquidity is never the binding
rule while prices stay well above $5. Where an expectation needs σ* or a calendar
index it reads the contract's A0 primitives, never the strategy module.

Shared fixture numbers:

- **Slow-trend σ\\*.** A path whose daily log returns stay below 0.001 has
  σf <= √252 · 0.001 = 0.016, so σ* = max(blend, 0.04) is the 4% floor exactly and
  σd = 0.04/√252; then σd·√63 = 0.02, σd·√126 = 0.028284, σd·√252 = 0.04.
- **T1 golden** (one symbol, P_i = 1000 + i, t = 511, `scalar_mode="fixed"`,
  vol_target = 0.01, position_cap = 1.0). A seeded EMA of a linear series lags it by
  exactly (n−1)/2 steps, so EMA_f − EMA_s = (s − f)/2 and P_511 = 1511:
    EWMAC 16/64:  24 / (1511·σd) = 6.30  × 3.75 = 23.6 -> clip 20
    EWMAC 32/128: 48 / (1511·σd) = 12.6  × 2.65 = 33.4 -> 20
    EWMAC 64/256: 96 / (1511·σd) = 25.2  × 1.87 = 47.2 -> 20
    BO N: on a rising line P is the window max, so z = (hi − mid)/(hi − lo) = 0.5 and
          its EMA is 0.5: 0.5 × 37.0 / 38.3 / 39.2 = 18.5 / 19.15 / 19.6
    TS 63:  ln(1511/1448) / 0.02     = 2.13 × 12.533 = 26.7 -> 20
    TS 126: ln(1511/1385) / 0.028284 = 3.08 -> 20;  TS 252: ln(1511/1259) / 0.04 = 4.56 -> 20
  F = FDM · Σ f / 9 = 1 · (6·20 + 18.5 + 19.15 + 19.6) / 9 = 177.25/9 = 19.694444
  (FDM = 1: the first row where all nine raws exist is 511, so no pooled row <= t−1;
  IDM = 1: one instrument; w_bucket = 1.)
  base = 0.01/0.04 · 1 · 1 = 0.25;  x = 1.9694444 · 0.25 = 0.4923611
  h = 0, band = 0.10 · 0.25 = 0.025 -> target = x − band = 0.4673611.
"""

from __future__ import annotations

import datetime as dt
import json
import math

import numpy as np
import pytest

from server.quant_worker.catalog import primitives as A0
from server.quant_worker.catalog import registry
from server.quant_worker.catalog import trend_ensemble as T1
from server.quant_worker.catalog.context import SignalContext, panel_from_closes
from server.quant_worker.catalog.params import MomentumRotationParams, SmaTimingParams, TrendEnsembleParams

SD = 0.04 / math.sqrt(252)


def _run(key, panel, t, params, *, held=None, state=None, returns=None, members=None):
    strategy = registry.strategy(key)
    members = np.arange(panel.n_symbols) if members is None else np.asarray(members)
    held = np.zeros(panel.n_symbols) if held is None else np.asarray(held, dtype=float)
    returns = np.zeros(t + 1) if returns is None else np.asarray(returns, dtype=float)
    result = strategy.targets(SignalContext(panel, t, members, held, returns, dict(state or {})), params)
    json.dumps(result.state)  # JSON-serialisable, always
    return result


# --- T1 fixtures ---------------------------------------------------------------------------------------------

T1_T = 511
T1_GOLDEN = TrendEnsembleParams(scalar_mode="fixed", vol_target=0.01, position_cap=1.0)
T1_X = 1.9694444444444444 * 0.25


def _linear(n=520, start=1000.0, slope=1.0):
    return start + slope * np.arange(n, dtype=float)


def _t1_panel(close=None, **kw):
    return panel_from_closes(_linear() if close is None else close, **kw)


# --- T2 fixtures ---------------------------------------------------------------------------------------------


def _month_index(day: dt.date) -> int:
    return (day.year - 2000) * 12 + day.month - 1


def _t2_panel(series: dict[str, list[float]], *, end=dt.date(2001, 3, 9), young: dict[str, int] | None = None,
              march: dict[str, float] | None = None):
    """Weekday sessions from 2000-01-03 to `end`; each symbol's close is constant within a
    month at `series[name][month]` (month 0 = Jan 2000); `young[name]` = its first month
    (NaN before); `march[name]` overrides its price in March 2001 (month 14)."""
    days, day = [], dt.date(2000, 1, 3)
    while day <= end:
        if day.weekday() < 5:
            days.append(day)
        day += dt.timedelta(days=1)
    names = tuple(series)
    close = np.full((len(days), len(names)), np.nan)
    for j, name in enumerate(names):
        values = series[name]
        for i, d in enumerate(days):
            k = _month_index(d)
            if young and k < young.get(name, 0):
                continue
            close[i, j] = values[min(k, len(values) - 1)]
            if k == 14 and march and name in march:
                close[i, j] = march[name]
    return panel_from_closes(close, tickers=names, sessions=np.array(days, dtype="datetime64[D]"))


def _feb_2001_month_end(panel) -> int:
    me = A0.month_end_indices(panel)
    t = int(me[13])
    assert panel.session_date(t) == dt.date(2001, 2, 28)
    return t


# Month-end prices for months 0..13 (Jan 2000 .. Feb 2001); t = ME(Feb 2001), L = 10 -> months 4..13.
T2_SERIES = {
    # 100 + 0.2k: P = 102.6 > sma = mean(100.8 .. 102.6) = 101.7 -> on.
    "A": [100 + 0.2 * k for k in range(14)],
    # 100 − 0.2k: P = 97.4 < sma = 98.3 -> off.
    "B": [100 - 0.2 * k for k in range(14)],
    # 100 for months 0..12, 100.5 at 13: sma = (9·100 + 100.5)/10 = 100.05 < 100.5 -> on.
    "C": [100.0] * 13 + [100.5],
    # From month 8 only: 6 month-ends of history < 10 -> off; < 252 returns -> σ* NaN.
    "D": [100 + 0.3 * k for k in range(14)],
}


# --- T3 fixtures ---------------------------------------------------------------------------------------------


def _t3_day() -> int:
    """d = the first month-end at or after session 260 (enough history for the 252-day window)."""
    probe = panel_from_closes(np.ones(320))
    me = A0.month_end_indices(probe)
    return int(me[me >= 260][0])


T3_D = _t3_day()


def _segments(values, n, d=T3_D):
    """P = v0 up to d−252, v1 to d−126, v2 to d−63, v3 after: P[d−252] = v0, P[d−126] = v1,
    P[d−63] = v2, P[d] = v3, so S = mean(v3/v2 − 1, v3/v1 − 1, v3/v0 − 1)."""
    v0, v1, v2, v3 = values
    i = np.arange(n)
    return np.select([i <= d - 252, i <= d - 126, i <= d - 63], [v0, v1, v2], v3).astype(float)


# (P[d−252], P[d−126], P[d−63], P[d]) and S with a flat cash index (S_c = 0):
T3_PATHS = {
    "A": (100, 100, 100, 130),  # S = (0.3 + 0.3 + 0.3)/3 = 0.3
    "B": (100, 80, 120, 120),   # S = (0 + 0.5 + 0.2)/3 = 0.233333
    "C": (100, 100, 110, 121),  # S = (0.1 + 0.21 + 0.21)/3 = 0.173333
    "D": (120, 100, 100, 110),  # S = (0.1 + 0.1 − 0.083333)/3 = 0.038889
    "E": (100, 100, 100, 100),  # S = 0 = S_c -> ineligible
    "F": (100, 110, 100, 90),   # S = (−0.1 − 0.181818 − 0.1)/3 = −0.127273
}
T3_S = {"A": 0.3, "B": 0.7 / 3, "C": 0.52 / 3, "D": (0.1 + 0.1 - 1 / 12) / 3, "E": 0.0,
        "F": (-0.1 - 2 / 11 - 0.1) / 3}


def _t3_panel(paths=None, *, n=None, cash=None, volume=None, after=None):
    paths = paths or T3_PATHS
    n = n or T3_D + 6
    names = tuple(paths)
    close = np.column_stack([_segments(paths[k], n) for k in names])
    for name, (day, price) in (after or {}).items():  # price from session `day` onwards
        close[day:, names.index(name)] = price
    return panel_from_closes(close, tickers=names, cash=cash, volume=volume)


def _tranche(**weights):
    return {"tranches": [{"w": {str(c): w for c, w in weights.items()}, "last": T3_D}]}


# --- R18 golden ----------------------------------------------------------------------------------------------


def _golden_trend_ensemble():
    panel = _t1_panel()
    result = _run("trend_ensemble", panel, T1_T, T1_GOLDEN)
    assert result.notes["fdm"] == 1.0 and result.notes["idm"] == 1.0
    assert result.signal[0] == pytest.approx(177.25 / 9)
    assert result.weights[0] == pytest.approx(T1_X - 0.025)  # 0.4673611
    # Inside the band: h = 0.48, |0.4923611 − 0.48| = 0.0124 <= 0.025 -> stay at h.
    assert _run("trend_ensemble", panel, T1_T, T1_GOLDEN, held=[0.48]).weights[0] == pytest.approx(0.48)
    # Above it: h = 0.6 -> trade down to the band edge x + 0.025 = 0.5173611.
    assert _run("trend_ensemble", panel, T1_T, T1_GOLDEN, held=[0.6]).weights[0] == pytest.approx(T1_X + 0.025)
    # Default x_cap 0.30 binds: x = min(0.4923611, 0.30) = 0.30 -> 0.30 − 0.025 = 0.275.
    capped = TrendEnsembleParams(scalar_mode="fixed", vol_target=0.01)
    assert _run("trend_ensemble", panel, T1_T, capped).weights[0] == pytest.approx(0.275)
    # `estimated` scalars: 10 / mean|raw| over rows <= t−1 once a rule has 252 of them.
    # BO 40/80/160: z is 0.5 from row N−1 and its EMA_{N/4} is usable N/2 rows later (rows 58,
    # 118, 238), so 453/393/273 rows of exactly 0.5 -> k = 10/0.5 = 20. EWMAC 64/256 has no
    # raw before 511 -> its fixed 1.87 stays.
    estimated = TrendEnsembleParams(vol_target=0.01, position_cap=1.0)
    scalars = _run("trend_ensemble", panel, T1_T, estimated).notes["scalars"]
    assert scalars[2] == pytest.approx(1.87)
    assert scalars[3:6] == pytest.approx([20.0, 20.0, 20.0])


def _golden_sma_timing():
    panel = _t2_panel(T2_SERIES, young={"D": 8})
    t = _feb_2001_month_end(panel)
    assert np.isnan(A0.panel_sigma_star(panel)[t, 3]) and np.isfinite(A0.panel_sigma_star(panel)[t, :3]).all()
    # equal: on = [1, 0, 1, 0], N = 4 -> 1/4 each for A and C.
    result = _run("sma_timing", panel, t, SmaTimingParams())
    np.testing.assert_allclose(result.weights, [0.25, 0, 0.25, 0])
    np.testing.assert_array_equal(result.signal, [1.0, 0.0, 1.0, 0.0])
    # invvol: A, B, C sit on the 4% floor (monthly steps of <= 0.5% keep σf near 0.02),
    # D's σ* is NaN and leaves the denominator: w = 25 / (25+25+25) = 1/3 for A and C.
    sigma = A0.panel_sigma_star(panel)[t]
    np.testing.assert_allclose(sigma[:3], 0.04)
    invvol = _run("sma_timing", panel, t, SmaTimingParams(weighting="invvol"))
    np.testing.assert_allclose(invvol.weights, [1 / 3, 0, 1 / 3, 0])
    assert A0.month_end_indices(panel).tolist() == registry.strategy("sma_timing").signal_days(
        panel, SmaTimingParams()).tolist()


def _golden_momentum_rotation():
    panel = _t3_panel()
    d = T3_D
    result = _run("momentum_rotation", panel, d, MomentumRotationParams())
    # E = A..D, F (E's S == S_c is out); top 3 that beat cash: A, B, C at 1/3 each.
    np.testing.assert_allclose(result.weights, [1 / 3, 1 / 3, 1 / 3, 0, 0, 0])
    np.testing.assert_allclose(result.signal[[0, 1, 2, 3, 5]], [T3_S[k] for k in "ABCDF"])
    assert result.signal[4] == 0.0 or np.isnan(result.signal[4])
    assert result.state["tranches"][0]["last"] == d
    # Hold buffer: D is held, rank 4 <= K + 1 and S = 0.0389 > 0 -> kept; fill = A, B.
    kept = _run("momentum_rotation", panel, d, MomentumRotationParams(), state=_tranche(**{"3": 1 / 3}))
    np.testing.assert_allclose(kept.weights, [1 / 3, 1 / 3, 0, 1 / 3, 0, 0])
    # hold_buffer = 0: rank 4 > K -> D is dropped for C.
    tight = _run("momentum_rotation", panel, d, MomentumRotationParams(hold_buffer=0), state=_tranche(**{"3": 1 / 3}))
    np.testing.assert_allclose(tight.weights, [1 / 3, 1 / 3, 1 / 3, 0, 0, 0])
    # invvol: (3/3) · (1/σ*) / Σ_{A,B,C} (1/σ*).
    sigma = A0.panel_sigma_star(panel)[d, :3]
    expected = (1 / sigma) / (1 / sigma).sum()
    invvol = _run("momentum_rotation", panel, d, MomentumRotationParams(weighting="invvol"))
    np.testing.assert_allclose(invvol.weights[:3], expected)
    assert invvol.weights[3:].sum() == 0
    # Two tranches: tranche 0 rebalances at ME; tranche 1 has not yet -> half the book.
    two = _run("momentum_rotation", panel, d, MomentumRotationParams(tranches=2))
    np.testing.assert_allclose(two.weights, [1 / 6, 1 / 6, 1 / 6, 0, 0, 0])


@pytest.mark.parametrize("template", ["trend_ensemble", "sma_timing", "momentum_rotation"])
def test_golden(template):
    {"trend_ensemble": _golden_trend_ensemble, "sma_timing": _golden_sma_timing,
     "momentum_rotation": _golden_momentum_rotation}[template]()


def test_t1_rule_raws_by_hand():
    # EWMAC on a linear series P_i = 1000 + i: EMA_f − EMA_s = (s − f)/2 exactly once both are warm.
    P = _linear()
    sigma = np.full(P.shape, 0.04)
    raw = T1.ewmac_raw(P, sigma, 16, 64)
    assert raw[511] == pytest.approx(24 / (1511 * SD))
    assert np.isnan(raw[126])  # EMA_64 is usable after 128 values (index 127)
    assert raw[127] == pytest.approx(24 / (1127 * SD))
    # Breakout on a rising line: z = 0.5 from the first full window, EMA_10(0.5) = 0.5.
    bo = T1.breakout_raw(P, 40)
    assert np.isnan(bo[39 + 18]) and bo[39 + 19] == pytest.approx(0.5)  # usable after 2·10 z values
    # Step 100 -> 110 after a long flat: z = (110 − 105)/10 = 0.5 the first day, EMA_10 moves
    # α = 2/11 of the way from 0: 0.5 · 2/11 = 0.090909; day two: 0.090909 + (2/11)(0.5 − 0.090909) = 0.165289.
    step = np.r_[np.full(100, 100.0), np.full(5, 110.0)]
    bo_step = T1.breakout_raw(step, 40)
    assert bo_step[99] == 0.0
    assert bo_step[100] == pytest.approx(1 / 11) and bo_step[101] == pytest.approx(1 / 11 + (2 / 11) * (0.5 - 1 / 11))
    # TS: P = e^{0.001 i}, flat cash: (0.001 · 63) / (σd · √63) = 0.001·√63/σd.
    geo = np.exp(0.001 * np.arange(300))
    ts = T1.tsmom_raw(geo, np.ones(300), np.full(300, 0.04), 63)
    assert np.isnan(ts[62]) and ts[63] == pytest.approx(0.001 * math.sqrt(63) / SD)
    # ... and cash earning the same 0.1% a day leaves no excess return.
    assert T1.tsmom_raw(geo, geo, np.full(300, 0.04), 63)[200] == pytest.approx(0.0, abs=1e-12)


def test_t1_fixed_scalars():
    rules = T1.rule_set(TrendEnsembleParams())
    assert [(r.kind, r.a, r.b) for r in rules] == [
        ("ewmac", 16, 64), ("ewmac", 32, 128), ("ewmac", 64, 256),
        ("breakout", 40, 0), ("breakout", 80, 0), ("breakout", 160, 0),
        ("tsmom", 63, 0), ("tsmom", 126, 0), ("tsmom", 252, 0)]
    assert [r.fixed_scalar for r in rules] == pytest.approx([3.75, 2.65, 1.87, 37.0, 38.3, 39.2] + [12.5331] * 3,
                                                            rel=1e-4)
    # Driftless random walk, unit steps: a = 15/17, b = 63/65 for 16/64;
    # Var = b²/(1−b²) − 2ab/(1−ab) + a²/(1−a²) = 15.504 − 11.812 + 3.516 = 7.208; 10/(0.79788·2.6848) = 4.668.
    assert T1._rw_ewmac_scalar(16, 64) == pytest.approx(4.6685, rel=1e-4)
    # Multiplier 1.25: (20, 80); scalar 3.75 · rw(20,80)/rw(16,64) < 3.75 (slower rule, larger raw).
    scaled = T1.rule_set(TrendEnsembleParams(ewmac_multiplier=1.25))
    assert (scaled[0].a, scaled[0].b) == (20, 80)
    assert scaled[0].fixed_scalar < 3.75


def test_t1_properties():
    # Deterministic uptrend -> long; downtrend -> flat (long/flat) or short (short_mode="short").
    up = _run("trend_ensemble", _t1_panel(), T1_T, TrendEnsembleParams())
    assert up.weights[0] > 0 and up.signal[0] > 0
    down_panel = _t1_panel(_linear(start=2000.0, slope=-1.0))
    assert _run("trend_ensemble", down_panel, T1_T, TrendEnsembleParams()).weights[0] == 0.0
    short = _run("trend_ensemble", down_panel, T1_T, TrendEnsembleParams(short_mode="short"))
    assert short.weights[0] < 0 and short.signal[0] < 0
    # Before 512 sessions of history nothing is sized.
    early = _run("trend_ensemble", _t1_panel(), T1_T - 1, TrendEnsembleParams())
    assert early.weights[0] == 0.0 and np.isnan(early.signal[0])
    # Two uncorrelated-bucket instruments: equal risk per bucket, IDM >= 1.
    two = _t1_panel(np.column_stack([_linear(), _linear(start=1500.0)]), asset_class=("equity", "bond"))
    result = _run("trend_ensemble", two, T1_T, T1_GOLDEN)
    assert result.notes["idm"] >= 1.0
    assert result.weights[0] > 0 and result.weights[1] > 0
    assert registry.strategy("trend_ensemble").signal_days(_t1_panel(), TrendEnsembleParams())[0] == 511


@pytest.mark.parametrize("key", ["trend_ensemble", "sma_timing", "momentum_rotation"])
def test_targets_read_only_rows_up_to_t(key):
    # Six random walks, 900 sessions; t = 840 leaves T1 > 252 pooled rows (estimated scalars,
    # FDM and IDM all live). Rewriting every row after t must not move anything at t.
    rng = np.random.default_rng(7)
    close = 100 * np.exp(np.cumsum(rng.normal(0.0003, 0.01, (900, 6)), axis=0))
    panel = panel_from_closes(close, asset_class=("equity", "equity", "bond", "bond", "commodity", "equity"))
    t = int(A0.month_end_indices(panel)[A0.month_end_indices(panel) <= 840][-1])
    params = registry.spec(key).params_model()
    held = np.array([0.1, 0.0, 0.2, 0.0, 0.1, 0.0])
    before = _run(key, panel, t, params, held=held)
    future = close.copy()
    future[t + 1:] *= rng.uniform(0.5, 1.5, future[t + 1:].shape)
    after = _run(key, panel.with_prices(future), t, params, held=held)
    np.testing.assert_array_equal(before.weights, after.weights)
    np.testing.assert_array_equal(before.signal, after.signal)
    assert before.state == after.state
    if key == "trend_ensemble":
        assert 1.0 < before.notes["fdm"] <= 2.5 and 1.0 <= before.notes["idm"] <= 2.5
        assert before.notes["scalars"] != [r.fixed_scalar for r in T1.rule_set(params)]


# --- R19 edge cases ------------------------------------------------------------------------------------------


def _edge_t1_flat_breakout():
    flat = np.full(520, 1000.0)
    assert T1.breakout_raw(flat, 40)[200] == 0.0  # hi == lo -> z = 0
    assert T1.ewmac_raw(flat, np.full(520, 0.04), 16, 64)[200] == 0.0


def _edge_t1_f_zero_no_dust():
    # Flat price: every raw is 0 -> F = 0 -> target 0 even though 0.2 is held (no buffer dust).
    result = _run("trend_ensemble", _t1_panel(np.full(520, 1000.0)), T1_T, T1_GOLDEN, held=[0.2])
    assert result.signal[0] == 0.0 and result.weights[0] == 0.0


def _stale(close, rows, col=0):
    close = np.array(close, dtype=float, copy=True)
    if close.ndim == 1:
        close = close[:, None]
    close[rows, col] = np.nan
    return close


def _edge_t1_stale_freeze():
    panel = _t1_panel(_stale(_linear(), [T1_T]))
    result = _run("trend_ensemble", panel, T1_T, T1_GOLDEN, held=[0.3])
    assert result.weights[0] == 0.3 and result.frozen == (0,)


def _edge_t1_halted_freeze():
    volume = np.full((520, 1), 1e6)
    volume[T1_T, 0] = 0.0
    result = _run("trend_ensemble", _t1_panel(volume=volume), T1_T, T1_GOLDEN, held=[0.3])
    assert result.weights[0] == 0.3 and result.frozen == (0,)


def _edge_t1_non_ok_over_five():
    # Six consecutive missing bars (t−5 .. t) > 5 -> target 0, not frozen.
    panel = _t1_panel(_stale(_linear(), slice(T1_T - 5, T1_T + 1)))
    result = _run("trend_ensemble", panel, T1_T, T1_GOLDEN, held=[0.3])
    assert result.weights[0] == 0.0 and result.frozen == ()
    # Five (t−4 .. t) is still a freeze.
    panel5 = _t1_panel(_stale(_linear(), slice(T1_T - 4, T1_T + 1)))
    assert _run("trend_ensemble", panel5, T1_T, T1_GOLDEN, held=[0.3]).weights[0] == 0.3


def _edge_t2_equality_off():
    # All month-ends 100: P = 100 == sma = 100 -> off (strict >), held or not.
    panel = _t2_panel({"A": [100.0] * 14, "B": [100 + 0.2 * k for k in range(14)]})
    t = _feb_2001_month_end(panel)
    for held in ([0, 0], [0.5, 0.5]):
        result = _run("sma_timing", panel, t, SmaTimingParams(), held=held)
        assert result.signal[0] == 0.0 and result.weights[0] == 0.0
        assert result.weights[1] == 0.5  # B is on: 1/N, N = 2


def _edge_t2_stale_freeze():
    panel = _t2_panel(T2_SERIES, young={"D": 8})
    t = _feb_2001_month_end(panel)
    close = panel.close.copy()
    close[t, 0] = np.nan  # A has no bar at ME(Feb 2001)
    stale = panel.with_prices(close)
    result = _run("sma_timing", stale, t, SmaTimingParams(), held=[0.2, 0, 0, 0])
    assert result.weights[0] == 0.2 and result.frozen == (0,)
    assert result.weights[2] == 0.25  # C is decided as usual
    close[t - 5:t + 1, 0] = np.nan  # six non-OK sessions -> 0
    assert _run("sma_timing", panel.with_prices(close), t, SmaTimingParams(), held=[0.2, 0, 0, 0]).weights[0] == 0


def _edge_t3_tie_sigma():
    # X and Y share C's path (S = 0.173333, third place). X has an early 50% blip, so its
    # long-run σ* is higher: A0 ranks the lower σ* first -> Y takes the third slot.
    paths = {"A": T3_PATHS["A"], "B": T3_PATHS["B"], "X": T3_PATHS["C"], "Y": T3_PATHS["C"],
             "D": T3_PATHS["D"], "F": T3_PATHS["F"]}
    panel = _t3_panel(paths)
    close = panel.close.copy()
    close[100, 2] *= 1.5
    panel = panel.with_prices(close)
    sigma = A0.panel_sigma_star(panel)[T3_D]
    assert sigma[2] > sigma[3]
    result = _run("momentum_rotation", panel, T3_D, MomentumRotationParams())
    np.testing.assert_allclose(result.weights, [1 / 3, 1 / 3, 0, 1 / 3, 0, 0])


def _edge_t3_tie_volume_then_ticker():
    paths = {"A": T3_PATHS["A"], "B": T3_PATHS["B"], "X": T3_PATHS["C"], "Y": T3_PATHS["C"],
             "D": T3_PATHS["D"], "F": T3_PATHS["F"]}
    # Same σ*, same volume -> ticker ascending: X before Y.
    same = _run("momentum_rotation", _t3_panel(paths), T3_D, MomentumRotationParams())
    np.testing.assert_allclose(same.weights, [1 / 3, 1 / 3, 1 / 3, 0, 0, 0])
    # Y trades twice the shares -> higher 63-day median dollar volume wins.
    volume = np.full((T3_D + 6, 6), 1e6)
    volume[:, 3] = 2e6
    louder = _run("momentum_rotation", _t3_panel(paths, volume=volume), T3_D, MomentumRotationParams())
    np.testing.assert_allclose(louder.weights, [1 / 3, 1 / 3, 0, 1 / 3, 0, 0])


def _edge_t3_s_equals_cash():
    # Cash (100, 100, 100, 120): S_c = (0.2 + 0.2 + 0.2)/3 = 0.2. G has the same path: S = S_c
    # -> ineligible. Only A (0.3) and B (0.2333) beat cash: fewer than K -> 1/3 each, 1/3 to safe.
    n = T3_D + 6
    cash = _segments((100, 100, 100, 120), n)
    paths = {k: T3_PATHS[k] for k in "ABCD"} | {"G": (100, 100, 100, 120), "F": T3_PATHS["F"]}
    result = _run("momentum_rotation", _t3_panel(paths, cash=cash), T3_D, MomentumRotationParams())
    np.testing.assert_allclose(result.weights, [1 / 3, 1 / 3, 0, 0, 0, 0])
    assert result.notes["S_c"] == pytest.approx(0.2)
    # A held G is not kept either.
    held_g = _run("momentum_rotation", _t3_panel(paths, cash=cash), T3_D, MomentumRotationParams(),
                  state=_tranche(**{"4": 1 / 3}))
    assert held_g.weights[4] == 0.0


def _edge_t3_frozen_slot():
    # The tranche holds A, B, D; D has no bar at d. D keeps its slot and its held weight;
    # A and B are kept (ranks 1, 2); slots left = 3 − 2 − 1 = 0, so C is not bought.
    panel = _t3_panel()
    close = panel.close.copy()
    close[T3_D, 3] = np.nan
    result = _run("momentum_rotation", panel.with_prices(close), T3_D, MomentumRotationParams(),
                  held=[0.33, 0.34, 0, 0.31, 0, 0], state=_tranche(**{"0": 1 / 3, "1": 1 / 3, "3": 1 / 3}))
    np.testing.assert_allclose(result.weights, [1 / 3, 1 / 3, 0, 0.31, 0, 0])
    assert result.frozen == (3,)
    assert result.state["tranches"][0]["w"]["3"] == pytest.approx(1 / 3)


def _edge_t3_k_refused():
    with pytest.raises(ValueError, match="floor"):
        _run("momentum_rotation", _t3_panel(), T3_D, MomentumRotationParams(top_k=4))  # 4 > ⌊6/2⌋


EDGE_CASES = {
    "t1_flat_breakout": _edge_t1_flat_breakout,
    "t1_f_zero_no_dust": _edge_t1_f_zero_no_dust,
    "t1_stale_freeze": _edge_t1_stale_freeze,
    "t1_halted_freeze": _edge_t1_halted_freeze,
    "t1_non_ok_over_five": _edge_t1_non_ok_over_five,
    "t2_equality_off": _edge_t2_equality_off,
    "t2_stale_freeze": _edge_t2_stale_freeze,
    "t3_tie_sigma": _edge_t3_tie_sigma,
    "t3_tie_volume_then_ticker": _edge_t3_tie_volume_then_ticker,
    "t3_s_equals_cash": _edge_t3_s_equals_cash,
    "t3_frozen_slot": _edge_t3_frozen_slot,
    "t3_k_refused": _edge_t3_k_refused,
}


@pytest.mark.parametrize("case", list(EDGE_CASES))
def test_edge_case(case):
    EDGE_CASES[case]()


# --- R20 optional rules --------------------------------------------------------------------------------------

TREND_KEYS = ("trend_ensemble", "sma_timing", "momentum_rotation")


def test_optional_default_off():
    for key in TREND_KEYS:
        spec = registry.spec(key)
        defaults = spec.params_model()
        assert [getattr(defaults, rule.param) for rule in spec.optional_rules] == [False, False, False]
        assert registry.enabled_optional_rules(key, {}) == ()
    # Off by default means the schedules are the plain ones: month-ends for T2 and T3.
    t2 = _t2_panel(T2_SERIES)
    me = A0.month_end_indices(t2).tolist()
    assert registry.strategy("sma_timing").signal_days(t2, SmaTimingParams()).tolist() == me
    assert registry.strategy("momentum_rotation").signal_days(t2, MomentumRotationParams()).tolist() == me
    # ... and T1 without X1 carries no brake state.
    assert _run("trend_ensemble", _t1_panel(), T1_T, T1_GOLDEN).state == {}


def _opt_t1_x1():
    # 20 returns alternating ±0.02: sample sd = √(20·0.0004/19) = 0.0205196, × √252 = 0.325742
    # > 1.5 · 0.01 -> brake. Scale = 0.01/0.325742 = 0.0306991; target = x · scale, buffer ignored.
    returns = np.zeros(T1_T + 1)
    returns[-20:] = [0.02, -0.02] * 10
    params = T1_GOLDEN.model_copy(update={"x1_vol_brake": True})
    result = _run("trend_ensemble", _t1_panel(), T1_T, params, returns=returns)
    assert result.state == {"braking": True}
    assert result.weights[0] == pytest.approx(T1_X * 0.01 / (math.sqrt(20 * 0.0004 / 19) * math.sqrt(252)))
    # Restore: braking, but the last 63 returns are 0 -> σ63 = 0 <= σ_tgt -> normal target.
    calm = _run("trend_ensemble", _t1_panel(), T1_T, params, state={"braking": True})
    assert calm.state == {"braking": False} and calm.weights[0] == pytest.approx(T1_X - 0.025)


def _opt_t1_x2():
    # Rises to 1480 at i = 480, then falls 1/day: at t = 511 EWMAC(16,64) and BO(40) are both < 0
    # while the slow rules keep F > 5. Veto caps x at 0.5 · base = 0.125 -> target 0.125 − 0.025 = 0.1.
    i = np.arange(520.0)
    panel = _t1_panel(np.where(i <= 480, 1000 + i, 1480 - (i - 480)))
    sigma = A0.panel_sigma_star(panel)[:, 0]
    assert T1.ewmac_raw(panel.close[:, 0], sigma, 16, 64)[T1_T] < 0
    assert T1.breakout_raw(panel.close[:, 0], 40)[T1_T] < 0
    off = _run("trend_ensemble", panel, T1_T, T1_GOLDEN)
    assert off.signal[0] > 5 and off.weights[0] > 0.1
    on = _run("trend_ensemble", panel, T1_T, T1_GOLDEN.model_copy(update={"x2_fast_veto": True}))
    assert on.weights[0] == pytest.approx(0.1)


def _opt_t1_q1():
    # Dead zone 20 > F = 19.69: no new position (h = 0 -> 0), no increase (h = 0.2 -> 0.2),
    # but a reduction is allowed (h = 0.6 -> band edge 0.5173611).
    params = T1_GOLDEN.model_copy(update={"q1_dead_zone": True, "dead_zone": 20.0})
    panel = _t1_panel()
    assert _run("trend_ensemble", panel, T1_T, params).weights[0] == 0.0
    assert _run("trend_ensemble", panel, T1_T, params, held=[0.2]).weights[0] == 0.2
    assert _run("trend_ensemble", panel, T1_T, params, held=[0.6]).weights[0] == pytest.approx(T1_X + 0.025)
    # At the default dead zone of 5 the golden target is unchanged.
    default_zone = T1_GOLDEN.model_copy(update={"q1_dead_zone": True})
    assert _run("trend_ensemble", panel, T1_T, default_zone).weights[0] == pytest.approx(T1_X - 0.025)


def _first_march_week_end(panel) -> int:
    t = next(int(i) for i in A0.week_end_indices(panel) if panel.session_date(int(i)) >= dt.date(2001, 3, 1))
    assert panel.session_date(t) == dt.date(2001, 3, 2)
    return t


def _opt_t2_x1():
    # Fri 2001-03-02, not a month-end. A falls to 101.0: sma = (Σ ME months 5..13 of A + P)/10
    # = (101.0 + 101.2 + ... + 102.6 = 916.2, + 101.0)/10 = 101.72 > 101.0 -> exit.
    # C is held at 100.5: (8·100 + 100.5 + 100.5)/10 = 100.1 < 100.5 -> stays (held weight).
    # B is not held and its price jumps: no entry between month-ends.
    panel = _t2_panel(T2_SERIES, march={"A": 101.0, "B": 120.0, "C": 100.5})
    t = _first_march_week_end(panel)
    params = SmaTimingParams(x1_weekly_exit=True)
    assert t in registry.strategy("sma_timing").signal_days(panel, params).tolist()
    held = [0.26, 0, 0.24, 0]
    result = _run("sma_timing", panel, t, params, held=held)
    np.testing.assert_allclose(result.weights, [0, 0, 0.24, 0])
    assert result.state["out"] == [0]
    # Off: the week-end leaves everything as held.
    np.testing.assert_allclose(_run("sma_timing", panel, t, SmaTimingParams(), held=held).weights, held)


def _opt_t2_x2():
    # The last 21 closes alternate 101/100 ending at 100 on t: every true range is 1 -> ATR20 = 1.
    # Peak 103.5 (from state): 100 < 103.5 − 3·1 = 100.5 -> stop. Peak 103: 100 < 100.0 is false -> hold.
    panel0 = _t2_panel(T2_SERIES)
    me = set(A0.month_end_indices(panel0).tolist())
    t = next(i for i in range(260, panel0.n_sessions - 1) if i not in me and i + 1 not in me)
    close = np.full((panel0.n_sessions, 1), 100.0)
    for i in range(t - 25, panel0.n_sessions):
        close[i, 0] = 100.0 + ((t - i) % 2)
    panel = panel_from_closes(close, sessions=panel0.sessions)
    assert close[t, 0] == 100.0 and close[t - 1, 0] == 101.0
    params = SmaTimingParams(x2_atr_stop=True)
    assert registry.strategy("sma_timing").signal_days(panel, params).tolist() == list(range(panel.n_sessions))
    stopped = _run("sma_timing", panel, t, params, held=[0.5], state={"peak": {"0": 103.5}})
    assert stopped.weights[0] == 0.0 and stopped.state["out"] == [0]
    kept = _run("sma_timing", panel, t, params, held=[0.5], state={"peak": {"0": 103.0}})
    assert kept.weights[0] == 0.5 and kept.state["peak"] == {"0": 103.0}
    # Out until the next month-end: the next session (101, back above the stop) stays at 0.
    after = _run("sma_timing", panel, t + 1, params, held=[0.5], state=stopped.state)
    assert after.weights[0] == 0.0


def _opt_t2_q1():
    # C: P = 100.5, sma = 100.05. Band 2%: not held -> needs P > 102.051: off;
    # held -> exits only below 98.049: stays on (1/N = 0.25).
    panel = _t2_panel(T2_SERIES, young={"D": 8})
    t = _feb_2001_month_end(panel)
    params = SmaTimingParams(q1_band=True)
    assert _run("sma_timing", panel, t, params).weights[2] == 0.0
    assert _run("sma_timing", panel, t, params, held=[0, 0, 0.2, 0]).weights[2] == 0.25


def _opt_t3_x1():
    # Tranche holds A and B since d. A falls from 130 to 91 at d+5 (−30%); the threshold is
    # −2·σ*·√(5/252), σ* well under 1 -> A's slot goes to safe; B (unchanged) keeps its held weight.
    t = T3_D + 5
    panel = _t3_panel(after={"A": (t, 91.0)})
    sigma = A0.panel_sigma_star(panel)[t, 0]
    assert 91 / 130 - 1 < -2 * sigma * math.sqrt(5 / 252)
    params = MomentumRotationParams(x1_slot_crash=True)
    assert t in registry.strategy("momentum_rotation").signal_days(panel, params).tolist()
    held = [0.30, 0.35, 0, 0, 0, 0]
    result = _run("momentum_rotation", panel, t, params, held=held, state=_tranche(**{"0": 1 / 3, "1": 1 / 3}))
    np.testing.assert_allclose(result.weights, [0, 0.35, 0, 0, 0, 0])
    assert result.state["tranches"][0]["w"] == {"1": pytest.approx(1 / 3)}
    off = _run("momentum_rotation", panel, t, MomentumRotationParams(), held=held,
               state=_tranche(**{"0": 1 / 3, "1": 1 / 3}))
    np.testing.assert_allclose(off.weights, held)


def _opt_t3_x2():
    # First week-end after d. B drops 120 -> 110 after d: 63-day return 110/120 − 1 < 0 = cash -> safe.
    # A stays at 130: 130/130 − 1 = 0, not < 0 -> kept (strict).
    panel0 = _t3_panel(n=T3_D + 10)
    me = set(A0.month_end_indices(panel0).tolist())
    t = next(int(i) for i in A0.week_end_indices(panel0) if i > T3_D and i not in me)
    panel = _t3_panel(n=T3_D + 10, after={"B": (T3_D + 1, 110.0)})
    params = MomentumRotationParams(x2_weekly_filter=True)
    assert t in registry.strategy("momentum_rotation").signal_days(panel, params).tolist()
    held = [0.30, 0.31, 0, 0, 0, 0]
    result = _run("momentum_rotation", panel, t, params, held=held, state=_tranche(**{"0": 1 / 3, "1": 1 / 3}))
    np.testing.assert_allclose(result.weights, [0.30, 0, 0, 0, 0, 0])


def _opt_t3_q1():
    # B: P[d]/P[d−63] = 120/120 = 1, not > cash's 1 -> fails; D: P[d]/P[d−252] = 110/120 < 1 -> fails.
    # Only A and C beat cash in every window: two slots filled, the third to safe.
    result = _run("momentum_rotation", _t3_panel(), T3_D, MomentumRotationParams(q1_consistency=True))
    np.testing.assert_allclose(result.weights, [1 / 3, 0, 1 / 3, 0, 0, 0])
    # A held B is still kept (Q1 is an entry filter).
    kept = _run("momentum_rotation", _t3_panel(), T3_D, MomentumRotationParams(q1_consistency=True),
                state=_tranche(**{"1": 1 / 3}))
    np.testing.assert_allclose(kept.weights, [1 / 3, 1 / 3, 1 / 3, 0, 0, 0])


OPTIONAL_RULES = {
    "T1-X1": _opt_t1_x1, "T1-X2": _opt_t1_x2, "T1-Q1": _opt_t1_q1,
    "T2-X1": _opt_t2_x1, "T2-X2": _opt_t2_x2, "T2-Q1": _opt_t2_q1,
    "T3-X1": _opt_t3_x1, "T3-X2": _opt_t3_x2, "T3-Q1": _opt_t3_q1,
}


def test_optional_rules_cover_the_catalog():
    ids = {f"{registry.spec(k).label}-{r.id}" for k in TREND_KEYS for r in registry.spec(k).optional_rules}
    assert ids == set(OPTIONAL_RULES)


@pytest.mark.parametrize("id", list(OPTIONAL_RULES))
def test_optional_rule(id):
    OPTIONAL_RULES[id]()
