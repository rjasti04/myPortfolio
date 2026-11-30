"""R41: A7 kill-criteria statistics and their tiers (`monitor/kill.py`)."""

import math

import numpy as np
import pytest

from server.models.quant._base import KILL_ACTIONS, KILL_TIERS
from server.quant_worker.monitor import kill as K

# Synthetic bootstrap distributions with known quantiles (linear, NumPy's default rule):
# max DD on [0, 0.2] -> p95 0.19, p99 0.198; time under water on [0, 100] -> p95 95, p99 99;
# cumulative return on [-0.5, 0.5] -> p5 -0.45, p1 -0.49.
DISTS = {
    "max_dd": np.linspace(0.0, 0.2, 1001),
    "longest_underwater": np.linspace(0.0, 100.0, 1001),
    "cum_return": np.linspace(-0.5, 0.5, 1001),
}


def _env(observed):
    return K.envelope_from_distributions(DISTS, observed)


QUIET_ENV = [0.001, -0.001] * 10  # DD 0.1%, 1 session under water at a time, ~flat
DEPTH_95 = [0.0, -0.195]  # DD 0.195: beyond p95 (0.19), inside p99 (0.198)
DEPTH_99 = [0.0, -0.199]  # beyond p99
DURATION_99 = [-0.0005] * 120  # 120 sessions under water > p99 (99); DD ≈ 5.8%, cum ≈ -5.8%
BENIGN_MECH = K.MechanismResult(t_36=1.5, rolling_t=(1.5,), negative_months=0, n_months=36)


def _cusum(alarm):
    # Backtest monthly mean 2%, σ 4% -> H0 mean 1%; ten months at -10% alarm, at +2% they do not.
    paper = [-0.10] * 10 if alarm else [0.02] * 10
    return K.cusum(paper, backtest_mean=0.02, backtest_std=0.04)


def _te(breach):
    paper = np.random.default_rng(1).normal(0, 0.01, 60)
    shadow = paper + (np.random.default_rng(2).normal(0, 0.01, 60) if breach else 0.0)
    return K.tracking_error_stat(paper, shadow, expected_band=0.02)  # breach: TE ≈ 16% > 2 × 2%


CASES = {
    # A7 row 1: an implementation statistic beyond 2× its band -> pause (and edge evidence ignored).
    "implementation_te": (K.KillEvidence(implementation=(_te(True),), envelope=_env(DEPTH_99)), "pause", "implementation"),
    "implementation_cost": (K.KillEvidence(implementation=(K.cost_stat([30.0], [10_000.0], table_cost_per_turnover=0.001),)),
                            "pause", "implementation"),  # 30 bp realised vs 10 bp table: > 2x
    # A7 row 2: any envelope statistic beyond its 95th percentile, or mechanism t < 0 for 12 months -> halve.
    "envelope_95": (K.KillEvidence(envelope=_env(DEPTH_95), mechanism=BENIGN_MECH), "halve", "envelope"),
    "mechanism_negative_12_months": (
        K.KillEvidence(mechanism=K.MechanismResult(t_36=-0.4, rolling_t=(-0.4,) * 12, negative_months=12, n_months=40)),
        "halve", "mechanism"),
    # A7 row 3: envelope beyond 99th on depth or duration, a CUSUM alarm, or mechanism t <= -1 -> stop.
    "envelope_99_depth": (K.KillEvidence(envelope=_env(DEPTH_99)), "stop", "envelope"),
    "envelope_99_duration": (K.KillEvidence(envelope=_env(DURATION_99)), "stop", "envelope"),
    "cusum_alarm": (K.KillEvidence(cusum=_cusum(True), envelope=_env(DEPTH_95)), "stop", "cusum"),
    "mechanism_t_below_minus_one": (
        K.KillEvidence(mechanism=K.MechanismResult(t_36=-1.0, rolling_t=(-1.0,), negative_months=3, n_months=36)),
        "stop", "mechanism"),
    # Construction sanity check (A7's second table): breach = review.
    "construction_breach": (K.KillEvidence(construction_breach=True, mechanism=BENIGN_MECH), "review", "mechanism"),
    # Nothing fired.
    "normal_drawdown": (K.KillEvidence(implementation=(_te(False),), envelope=_env(QUIET_ENV), cusum=_cusum(False),
                                       mechanism=BENIGN_MECH), "none", None),
}


@pytest.mark.parametrize("case", list(CASES))
def test_kill_tiers(case):
    evidence, action, tier = CASES[case]
    decision = K.classify(evidence)
    assert decision.action in KILL_ACTIONS and (decision.tier is None or decision.tier in KILL_TIERS)
    assert (decision.action, decision.tier) == (action, tier)
    if case == "implementation_te":
        # The envelope's stop is reported but not acted on while the plumbing is suspect.
        assert not decision.edge_evidence_counted
        assert ("envelope", "stop") in {(f[0], f[1]) for f in decision.findings}


def test_envelope_statistics():
    env = _env(DEPTH_95)
    assert env.max_dd.observed == pytest.approx(0.195) and env.max_dd.p95 == pytest.approx(0.19)
    assert env.max_dd.beyond_95 and not env.max_dd.beyond_99 and not env.beyond_99_depth_or_duration
    assert env.cum_return.p95 == pytest.approx(-0.45) and not env.cum_return.beyond_95
    low = _env([-0.01] * 50)  # DD ≈ 39.5% > p99 0.198 (depth stop); cum ≈ -39.5% is inside p5 -45%
    assert low.beyond_99_depth_or_duration and not low.cum_return.beyond_95
    worse = _env([-0.02] * 40)  # cum ≈ -55%: beyond the 1% quantile on the return side
    assert worse.cum_return.beyond_99 and worse.cum_return.percentile == 1.0

    # From backtest returns: seeded, horizon = the observed length.
    backtest = np.random.default_rng(4).normal(0.0004, 0.01, 2000)
    a = K.envelope(backtest, [-0.002] * 63, n_paths=600, seed=5)
    b = K.envelope(backtest, [-0.002] * 63, n_paths=600, seed=5)
    assert a == b and a.horizon == 63 and a.n_paths == 600
    assert 0.0 <= a.max_dd.percentile <= 1.0


def test_cusum_arl():
    """Seeded simulation under H0: the calibrated threshold gives a mean run length of
    240 months within ±10% (Siegmund's approximation is a few percent off for normal
    increments; 2,000 paths put the Monte Carlo error near 2%). The reported detection
    delay under H1 is checked the same way."""
    backtest_mean, backtest_std = 0.008, 0.04  # monthly: Sharpe ≈ 0.69 annualised
    k = 0.5 * backtest_mean / (2 * backtest_std)
    h = K.calibrate_threshold(k, 240)
    assert K.siegmund_arl(-k, h) == pytest.approx(240, rel=1e-9)
    arl0 = K.simulate_arl(k, h, n_paths=2_000, seed=3)
    assert 216 <= arl0 <= 264, arl0
    result = K.cusum([0.0] * 6, backtest_mean=backtest_mean, backtest_std=backtest_std)
    assert result.threshold == pytest.approx(h) and result.reference == pytest.approx(k)
    delay = K.simulate_arl(k, h, shift=2 * k, n_paths=2_000, seed=4)  # H1: z has mean (μ0 - 0)/σ = 2k
    assert result.expected_delay == pytest.approx(delay, rel=0.10)
    assert result.expected_delay < 240


def test_cusum_path_by_hand():
    # Backtest mean 2%, σ 4%: μ0 = 1%, k = 0.01 / (2 · 0.04) = 0.125.
    # x = 1%, -3%, 5% -> z = (0.01 - x)/0.04 = 0, 1, -1
    # S = max(0, 0 - .125) = 0; max(0, 0 + 1 - .125) = .875; max(0, .875 - 1 - .125) = 0
    out = K.cusum([0.01, -0.03, 0.05], backtest_mean=0.02, backtest_std=0.04)
    assert np.allclose(out.statistic, [0.0, 0.875, 0.0]) and not out.alarm
    assert not K.cusum([0.01], backtest_mean=-0.01, backtest_std=0.04).applicable
    via = K.cusum_from_backtest([0.01], [0.01, 0.03])
    assert via.h0_mean == pytest.approx(0.01)


def test_mechanism_statistic():
    # 36 months alternating +3 / -1: mean 1, NW t > 0. Then 12 months of -2 make the trailing t
    # negative month after month.
    good = [3.0, -1.0] * 18
    res = K.mechanism(good)
    assert res.t_36 is not None and res.t_36 > 0 and res.negative_months == 0
    assert res.rolling_t[:11] == (None,) * 11 and res.rolling_t[11] is not None  # from 12 months
    bad = K.mechanism(good + [-4.0] * 30)
    assert bad.negative_months >= 12 and bad.t_36 < -1.0
    assert K.classify(K.KillEvidence(mechanism=bad)).action == "stop"
    assert K.mechanism([1.0] * 20).t_36 is None  # fewer than 36 months: no stop rule yet
    # Hand check of one window: x = 1, 2, 3, 4 with lags 1 -> t = 4.0 (see test_quant_metrics).
    assert K.mechanism([1.0, 2.0, 3.0, 4.0], window=4, min_months=4, lags=1).t_36 == pytest.approx(4.0)
    # F2: the CAPM intercept's t against the market.
    m = np.random.default_rng(6).normal(0.01, 0.04, 36)
    port = 0.002 + 0.6 * m + np.random.default_rng(7).normal(0, 0.002, 36)
    assert K.mechanism(port, market=m).t_36 > 2.0
    # The per-template statistics.
    assert K.on_minus_off([True, True, False], [0.03, 0.01, -0.01]) == pytest.approx(0.03)
    assert K.top_k_minus_universe([True, False, False, False], [0.04, 0.0, 0.0, 0.0]) == pytest.approx(0.03)
    assert K.pooled_ic([1, 2, 3, 4], [0.1, 0.2, 0.3, 0.4]) == pytest.approx(1.0)
    assert math.isnan(K.on_minus_off([True, True], [0.01, 0.02]))
    assert set(K.MECHANISM_STATISTICS) == {
        "trend_ensemble", "sma_timing", "momentum_rotation", "multi_factor", "conservative_formula", "residual_momentum"}


def test_implementation_statistics():
    # Costs: 10 bp realised vs a 10 bp table -> no breach; band 5 bp, 2x band = 10 bp deviation.
    ok = K.cost_stat([10.0], [10_000.0], table_cost_per_turnover=0.001)
    assert ok.value == pytest.approx(0.001) and not ok.breach
    edge = K.cost_stat([20.0], [10_000.0], table_cost_per_turnover=0.001)  # deviation = 2 x band: not beyond
    assert not edge.breach
    te = K.tracking_error_stat([0.01, -0.01, 0.01, -0.01], [0.0, 0.0, 0.0, 0.0], expected_band=0.05)
    # sd of ±1% (ddof 1) = √(4·1e-4/3); annualised √252
    assert te.value == pytest.approx(math.sqrt(4e-4 / 3) * math.sqrt(252)) and te.breach  # ≈ 18% > 10%
