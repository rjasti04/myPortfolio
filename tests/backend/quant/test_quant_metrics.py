"""R28, R29: B2 diagnostics and the significance statistics (`engine/metrics.py`).

Reference values are hand-computed on short fixed series; the arithmetic is in
the comments next to each case, written as literal expressions so the
expected value does not come from the code under test.
"""

import json
import math
from statistics import NormalDist

import numpy as np
import pytest

from server.quant_worker.engine import metrics as M
from server.quant_worker.engine.result import RoundTrip, SimResult

PHI = NormalDist()

# r = [2%, -1%, 3%, -2%]; benchmark b = [1%, -2%, 2%, -1%]
R4 = [0.02, -0.01, 0.03, -0.02]
B4 = [0.01, -0.02, 0.02, -0.01]
# A one-year (4 periods/yr) path: wealth 1 -> 1.1 -> 0.88 -> 0.924 -> 1.0164.
CAL = [0.10, -0.20, 0.05, 0.10]
NAV5 = [1.0, 1.1, 0.88, 0.924, 1.0164]


def _sortino():
    # mean = 0.005; downside² = [0, 1e-4, 0, 4e-4] -> mean 1.25e-4 -> DD = √1.25e-4.
    # Annualised at 4/yr: (0.005 * 4) / (√1.25e-4 * √4)
    return M.sortino(R4, 4), (0.005 * 4) / (math.sqrt(1.25e-4) * 2)


def _calmar():
    # CAGR = 1.0164^(4/4) - 1 = 0.0164; max DD = 1 - 0.88/1.1 = 0.2 -> 0.082
    return M.calmar(CAL, 4), 0.0164 / 0.2


def _ulcer():
    # dd = [0, 0, 0.2, 1 - 0.924/1.1 = 0.16, 1 - 1.0164/1.1 = 0.076]
    return M.ulcer_index(NAV5), math.sqrt((0.2**2 + 0.16**2 + 0.076**2) / 5)


def _cdar95():
    # nav = 1 - 0.005·i, i = 0..39 -> dd_i = 0.005·i; ⌈40 · 5%⌉ = 2 worst: 0.195, 0.190
    nav = [1 - 0.005 * i for i in range(40)]
    return M.cdar(nav, 0.95), (0.195 + 0.190) / 2


def _var95():
    # r_i = (i - 20)/1000, i = 0..39; ⌈40 · 5%⌉ = 2 worst: -0.020, -0.019 -> VaR = 0.019
    return M.var_cvar([(i - 20) / 1000 for i in range(40)], 0.95)[0], 0.019


def _cvar95():
    return M.var_cvar([(i - 20) / 1000 for i in range(40)], 0.95)[1], (0.020 + 0.019) / 2


def _var_cvar99():
    # ⌈40 · 1%⌉ = 1 worst: VaR99 = CVaR99 = 0.020
    v, c = M.var_cvar([(i - 20) / 1000 for i in range(40)], 0.99)
    return (v, c), (0.020, 0.020)


def _lo_se():
    # r = [1%, 2%, -1%, 3%], q = 2, one lag. mean 0.0125; deviations -0.0025, 0.0075, -0.0225, 0.0175;
    # Σd² = 875e-6; sample var = 875e-6/3; ρ1 = (0.0075·-0.0025 + -0.0225·0.0075 + 0.0175·-0.0225)/875e-6
    # = -581.25/875. η(2) = 2 / √(2 + 2·(2-1)·ρ1). SR = 0.0125/√(875e-6/3); SE = η·√((1 + SR²/2)/4).
    sr = 0.0125 / math.sqrt(875e-6 / 3)
    eta = 2 / math.sqrt(2 + 2 * (-581.25 / 875))
    out = M.lo_sharpe([0.01, 0.02, -0.01, 0.03], q=2, lags=1)
    return (out["sharpe"], out["se"]), (eta * sr, eta * math.sqrt((1 + sr * sr / 2) / 4))


def _tail_ratio():
    # r = -0.05, -0.04, ..., 0.15 (21 values); linear p95 at position 19 = 0.14, p5 at 1 = -0.04
    return M.tail_ratio([(i - 5) / 100 for i in range(21)]), 0.14 / 0.04


def _capture():
    # up (b > 0): rows 0, 2: mean r 0.025 / mean b 0.015; down: rows 1, 3: -0.015 / -0.015
    return M.capture_ratios(R4, B4), (0.025 / 0.015, 1.0)


def _beta():
    # b̄ = 0, r̄ = 0.005; Σ(r-r̄)(b-b̄) = .015·.01 + -.015·-.02 + .025·.02 + -.025·-.01 = 0.0012;
    # Σ(b-b̄)² = 0.001 -> β = 1.2
    return M.beta(R4, B4), 0.0012 / 0.001


def _tracking():
    # active = [0.01, 0.01, 0.01, -0.01]; mean 0.005, sample sd = √((3·0.005² + 0.015²)/3) = 0.01
    # at 4/yr: TE = 0.01·2 = 0.02; IR = 0.005·4 / 0.02 = 1.0
    return M.tracking(R4, B4, 4), (1.0, 0.02)


def _newey_west_t():
    # x = 1..4, mean 2.5, e = -1.5, -0.5, 0.5, 1.5, Σe² = 5. Lag 1: Σ e_t e_{t-1} = 0.75 - 0.25 + 0.75
    # = 1.25, weight 1 - 1/2 -> S = 5 + 2·0.5·1.25 = 6.25; var(mean) = S/n² -> se = 2.5/4 -> t = 4.0.
    # Lag 0: se = √5/4 -> t = 2.5·4/√5.
    x = [1.0, 2.0, 3.0, 4.0]
    return (M.newey_west_t(x, lags=1), M.newey_west_t(x, lags=0)), (4.0, 2.5 * 4 / math.sqrt(5))


def _drawdown_episodes():
    # nav 1, 1.1, .88, .924, 1.0164, 1.2, 1.08, 1.2: episodes rows 2-4 (trough 0.2) and row 6 (0.1)
    nav = NAV5 + [1.2, 1.08, 1.2]
    return (M.average_drawdown(nav), M.longest_underwater(nav), M.max_drawdown(nav)), (0.15, 3, 0.2)


def _effective_n():
    # row 0: v = .5, .5 -> 1/.5 = 2; row 1: .36 + .04 + .04 = .44 -> 1/.44
    return tuple(M.effective_n([[0.5, 0.5, 0.0], [0.6, 0.2, 0.2]])), (2.0, 1 / 0.44)


def _break_even():
    # mean gross 0.002 / mean cost 0.0005 = 4
    return M.break_even_cost_multiple([0.002, 0.001, 0.003], [0.0005, 0.0005, 0.0005]), 4.0


def _spearman_ties():
    # x ranks 1, 2.5, 2.5, 4 (a shared average rank); y ranks 1..4. Pearson of the ranks:
    # dx = -1.5, 0, 0, 1.5; dy = -1.5, -.5, .5, 1.5 -> Σdx·dy = 4.5; Σdx² = 4.5; Σdy² = 5 -> 4.5/√22.5
    return M.spearman([1, 2, 2, 3], [1, 2, 3, 4]), 4.5 / math.sqrt(22.5)


def _monthly():
    # Two months: January +1% then -2% -> 1.01·0.98 - 1; February +3%
    s = np.array(["2024-01-30", "2024-01-31", "2024-02-01"], dtype="datetime64[D]")
    _, m = M.monthly_returns(s, [0.01, -0.02, 0.03])
    return tuple(m), (1.01 * 0.98 - 1, 0.03)


CASES = {
    "sortino": _sortino,
    "calmar": _calmar,
    "ulcer": _ulcer,
    "cdar95": _cdar95,
    "var95": _var95,
    "cvar95": _cvar95,
    "var_cvar99": _var_cvar99,
    "lo_sharpe_se": _lo_se,
    "tail_ratio": _tail_ratio,
    "capture_ratios": _capture,
    "beta": _beta,
    "ir_tracking_error": _tracking,
    "newey_west_t": _newey_west_t,
    "drawdown_episodes": _drawdown_episodes,
    "effective_n": _effective_n,
    "break_even_multiple": _break_even,
    "spearman_ties": _spearman_ties,
    "monthly_returns": _monthly,
}


@pytest.mark.parametrize("metric", sorted(CASES))
def test_reference_values(metric):
    actual, expected = CASES[metric]()
    assert np.allclose(np.asarray(actual, dtype=float), np.asarray(expected, dtype=float), rtol=1e-9, atol=1e-12)


# --- R28: the stored table -------------------------------------------------------------


def _sim(n=900, n_assets=6, start=60, seed=11):
    rng = np.random.default_rng(seed)
    sessions = np.busday_offset(np.datetime64("2019-01-02"), np.arange(n), roll="forward").astype("datetime64[D]")
    gross = rng.normal(0.0006, 0.008, n)
    gross[0] = 0.0
    cost_returns = np.where(np.arange(n) % 21 == 0, 0.0004, 0.0)
    cost_returns[0] = 0.0
    returns = gross - cost_returns
    nav = 1e6 * np.cumprod(1.0 + returns)
    weights = np.abs(rng.normal(0.15, 0.05, (n, n_assets)))
    weights[:, -1] = -0.05  # one short leg
    prices = 100 * np.cumprod(1 + rng.normal(0.0003, 0.01, (start + n + 300, n_assets)), axis=0)
    signals = {start + i: rng.normal(size=n_assets) + 0.1 * np.arange(n_assets) for i in range(0, n, 21)}
    trips = [RoundTrip(column=j % n_assets, entry_idx=start + 10 * j, exit_idx=start + 10 * j + 15 + j, ret=0.01 * (j % 5 - 1))
             for j in range(40)] + [RoundTrip(column=0, entry_idx=start + 800, exit_idx=start + n - 1, ret=0.02, open=True)]
    return SimResult(
        start=start, sessions=sessions, nav=nav, returns=returns, frictionless_nav=nav, gross_returns=gross,
        costs=cost_returns * 1e6, cost_returns=cost_returns, cost_breakdown={}, weights=weights,
        cash_weight=1 - weights.sum(axis=1), gross_exposure=np.abs(weights).sum(axis=1),
        traded_notional=np.full(n, 1e4), turnover=np.full(n, 0.01), signals=signals, round_trips=trips,
    ), prices, rng


def test_every_b2_diagnostic_is_stored():
    result, prices, rng = _sim()
    n = result.returns.size
    months, _ = M.monthly_returns(result.sessions, result.returns)
    factors = {name: rng.normal(0.005, 0.03, months.size) for name in ("MKT", "SMB", "HML", "MOM")}
    diag = M.diagnostics(
        result,
        benchmark_returns=rng.normal(0.0004, 0.01, n),
        sixty_forty_returns=rng.normal(0.0003, 0.006, n),
        factor_returns=factors,
        cash_returns=np.full(n, 0.0001),
        prices=prices,
        asset_classes=["equity", "equity", "bond", "bond", "commodity", "fx"],
        template="momentum_rotation",
        template_family="trend",
        published_sharpe=0.8,
        n_trials=10,
        trial_sharpe_variance=0.1,
        bootstrap_paths=300,
    )
    missing = [k for k in M.B2_KEYS if not M.has_path(diag, k)]
    assert missing == []
    empty = [k for k in M.B2_KEYS if M.get_path(diag, k) is None]
    assert empty == [], "every input was supplied, so every diagnostic has a value"
    json.dumps(diag, allow_nan=False)  # strict JSON: no NaN / Infinity, plain types only
    assert diag == json.loads(M.to_json(diag))
    assert set(diag["stability"]["subperiods"]) == {"full", "ex_2008", "pre_2021", "post_2021"}
    assert diag["stability"]["rolling36_sharpe"] and set(diag["signal"]["ic_decay"]) == {str(h) for h in range(1, 13)}
    assert diag["bootstrap"]["trades"]["n_trades"] == 40  # T3: trade-order resampling, closed trips only
    assert diag["implementation"]["holding_period"]["n_open"] == 1


def test_missing_inputs_leave_keys_present_as_none():
    result, _, _ = _sim(n=300)
    diag = M.diagnostics(result, bootstrap_paths=0)
    assert all(M.has_path(diag, k) for k in M.B2_KEYS)
    assert diag["benchmark"]["factor"]["alpha_t"] is None and diag["signal"]["ic_t_nw"] is None
    assert diag["bootstrap"]["sharpe_p5"] is None
    json.dumps(diag, allow_nan=False)


# --- R29: PSR, DSR, MinTRL ---------------------------------------------------------------


def test_dsr_published_example():
    """R125: Bailey & López de Prado (2014), "The Deflated Sharpe Ratio: Correcting for Selection
    Bias, Backtest Overfitting and Non-Normality", J. Portfolio Management 40(5), numerical
    example: N = 100 trials whose annualised Sharpe ratios have variance 1/2; the selected
    strategy's annualised SR is 2.5 over T = 1,250 daily observations (5 years of 250
    days), skew -3, kurtosis 10. The paper reports SR0 ≈ 0.1132 (daily; ≈ 1.79 annualised)
    and DSR ≈ 0.9004 - a 2.5 Sharpe that is not significant at 95% after 100 trials. Checked on
    the per-period functions and again through the annual-unit path a stored run takes
    (`deflate`, as the grid's deflation calls it), which stores SR0 annualised."""
    sr = 2.5 / math.sqrt(250)
    var = 0.5 / 250
    assert M.expected_max_sharpe(100, var) == pytest.approx(0.1132, abs=5e-5)
    assert M.dsr(sr, 1250, -3.0, 10.0, 100, var) == pytest.approx(0.9004, abs=5e-5)

    stored = M.deflate({"sharpe_period": sr, "n_obs": 1250, "skew": -3.0, "kurtosis": 10.0, "n_trials": 100}, 0.5,
                       periods_per_year=250)
    assert stored["expected_max_sharpe"] / math.sqrt(250) == pytest.approx(0.1132, abs=5e-5)
    assert stored["dsr"] == pytest.approx(0.9004, abs=5e-5)
    assert stored["trial_sharpe_variance"] == 0.5 and stored["n_trials"] == 100


def test_dsr_psr_mintrl():
    """PSR and MinTRL by hand; one trial deflates nothing; the diagnostics wrapper converts
    annual inputs to per-period units (the published DSR example: `test_dsr_published_example`)."""
    var = 0.5 / 250
    sr0 = M.expected_max_sharpe(100, var)

    # Hand check, PSR: SR = 0.1 per period vs 0, T = 101, normal returns (skew 0, kurtosis 3):
    # z = 0.1·√100 / √(1 + (3-1)/4·0.01) = 1 / √1.005.
    assert M.psr(0.1, 0.0, 101, 0.0, 3.0) == pytest.approx(PHI.cdf(1 / math.sqrt(1.005)), rel=1e-12)
    # MinTRL = 1 + 1.005 · (Φ⁻¹(0.95) / 0.1)² ≈ 272.9; PSR at T = MinTRL is exactly 0.95.
    trl = M.min_trl(0.1, 0.0, 0.0, 3.0)
    assert trl == pytest.approx(1 + 1.005 * (PHI.inv_cdf(0.95) / 0.1) ** 2, rel=1e-12)
    assert trl == pytest.approx(272.907, abs=1e-3)
    assert M.psr(0.1, 0.0, trl, 0.0, 3.0) == pytest.approx(0.95, abs=1e-12)
    assert M.min_trl(0.1, 0.1, 0.0, 3.0) == math.inf
    # One trial: nothing to deflate, DSR = PSR vs 0.
    assert M.dsr(0.1, 101, 0.0, 3.0, 1, var) == M.psr(0.1, 0.0, 101, 0.0, 3.0)

    # The diagnostics wrapper: annual inputs converted to per-period units.
    rng = np.random.default_rng(5)
    r = rng.normal(0.0008, 0.01, 1260)
    sig = M.significance(r, published_sharpe=1.0, n_trials=100, trial_sharpe_variance=0.5, periods_per_year=250)
    assert sig["expected_max_sharpe"] == pytest.approx(sr0 * math.sqrt(250), rel=1e-12)
    assert sig["haircut_sharpe"] == 0.5
    assert sig["dsr"] < sig["psr_zero"]
    assert sig["psr_haircut"] < sig["psr_zero"]


def test_dsr_is_unknown_without_a_variance():
    """R102: with more than one trial and no trial-Sharpe variance the DSR is None - never PSR(0) - and
    `deflate` fills it in once a variance is known; one trial needs none."""
    rng = np.random.default_rng(9)
    r = rng.normal(0.0006, 0.01, 1000)
    unknown = M.significance(r, n_trials=20)
    assert unknown["dsr"] is None and unknown["expected_max_sharpe"] is None and unknown["psr_zero"] is not None
    one = M.significance(r, n_trials=1)
    assert one["dsr"] == one["psr_zero"] and one["expected_max_sharpe"] == 0.0
    known = M.significance(r, n_trials=20, trial_sharpe_variance=0.3)
    assert M.deflate(unknown, 0.3) == known
    assert M.deflate({**unknown, "skew": None}, 0.3) == {**unknown, "skew": None}  # a missing input: unchanged
