"""The validation protocol (`engine/validation/`): R31, R32, R35, R36 (step 9a).

Step 9b appends R30, R33, R34 and R37-R39 below the last section, with the
research jobs' refusals, trial families and holdout (on a tiny lake and an
in-memory database; the job tests themselves are in `test_quant_research.py`);
each section is self-contained (its own fixtures and helpers). Imports sit
here (E402).
"""

import asyncio
import dataclasses
import datetime as dt
import inspect
import json
import math
import subprocess
import sys
import uuid
from pathlib import Path

import numpy as np
import polars as pl
import pytest
import pytest_asyncio
from pydantic import ValidationError
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from sqlalchemy.pool import StaticPool

from server.db.schemas import HUNTER_SCHEMA, QUANT_SCHEMA
from server.models import Base
from server.models.quant import (
    QuantBacktestRun,
    QuantDataSnapshot,
    QuantDeployment,
    QuantDeploymentVersion,
    QuantHoldoutRun,
)
from server.quant_worker import jobs
from server.quant_worker.catalog import preregistration as prereg
from server.quant_worker.catalog import registry
from server.quant_worker.catalog.context import FundamentalsTable, TargetResult, panel_from_closes
from server.quant_worker.catalog.params import PARAMS_MODELS
from server.quant_worker.data.lake import LakeWriter
from server.quant_worker.engine import metrics, research
from server.quant_worker.engine.result import RoundTrip
from server.quant_worker.engine.simulator import DeploymentConfig, config_hash, simulate
from server.quant_worker.engine.validation import (
    benchmarks,
    bootstrap,
    gates,
    pbo,
    placebos,
    protocol,
    robustness,
    sensitivity,
    walkforward,
)

# --- R31: PBO via CSCV -----------------------------------------------------------------------------------------


def test_pbo_cscv():
    # (a) One config dominates every block: identical noise plus a higher constant, so every
    # subset ranks the configs the same way -> the IS winner (config 2) is OOS-best: rank 3 of 3,
    # ω = 3/4, logit ln 3, PBO 0.
    rng = np.random.default_rng(1)
    noise = rng.normal(0.0, 0.01, 320)
    dominant = np.column_stack([noise + mu for mu in (0.0, 0.001, 0.002)])
    res = pbo.cscv(dominant)
    assert res.n_splits == math.comb(16, 8) == 12_870 and res.n_blocks == 16
    assert res.pbo == 0.0 and set(res.winners) == {2}
    assert np.allclose(res.logits, math.log(3))

    # (b) IS winners always lose OOS: B = -A, and A's 16 block means m_b = (2^b - c)/2^16 with
    # c = (2^16 - 1)/16 sum to 0, while no 8 of them sum to 0 (Σ_S 2^b is an integer, 8c =
    # 32767.5 is not). The config with the positive IS mean wins; its OOS mean is the
    # negative of its IS mean, so it ranks 1 of 2 (ω = 1/3) every time -> PBO 1.
    c = (2**16 - 1) / 16
    eps = np.array([0.01, -0.01, 0.01, -0.01])
    a = np.concatenate([(2**b - c) / 2**16 + eps for b in range(16)])
    res = pbo.cscv(np.column_stack([a, -a]))
    assert res.pbo == 1.0
    assert np.allclose(res.logits, math.log(0.5))

    # (c) Mixed, hand-computed with 4 blocks (C(4,2) = 6 splits). Block means of A: 3, -1, -2, 2.5
    # (each block m ± 0.5, so every subset has a spread); B = -A. With two configs the IS winner
    # is the one with the positive IS sum; it stays the winner OOS iff the OOS sum (total 2.5
    # minus the IS sum) has the same sign:
    #   IS {1,2} 2 -> OOS 0.5 keep    IS {1,3} 1 -> OOS 1.5 keep    IS {1,4} 5.5 -> OOS -3 lose
    #   IS {2,3} -3 -> OOS 5.5 lose   IS {2,4} 1.5 -> OOS 1 keep    IS {3,4} 0.5 -> OOS 2 keep
    # PBO = 2/6; logits: four at ln(2) (ω = 2/3), two at ln(1/2) (ω = 1/3).
    a = np.concatenate([[m + 0.5, m - 0.5] for m in (3.0, -1.0, -2.0, 2.5)])
    res = pbo.cscv(np.column_stack([a, -a]), n_blocks=4)
    assert res.n_splits == 6
    assert res.pbo == pytest.approx(2 / 6)
    assert sorted(np.round(res.logits, 12)) == sorted(np.round([math.log(2)] * 4 + [math.log(0.5)] * 2, 12))
    summary = res.as_dict()
    assert summary["pbo"] == pytest.approx(1 / 3) and summary["n_configs"] == 2

    with pytest.raises(ValueError):
        pbo.cscv(np.zeros((40, 1)))
    with pytest.raises(ValueError):
        pbo.cscv(np.zeros((40, 3)), n_blocks=5)


# --- R32: bootstrap --------------------------------------------------------------------------------------------


def test_bootstrap_seeded():
    defaults = inspect.signature(bootstrap.bootstrap_statistics).parameters
    assert defaults["n_paths"].default == 10_000 and defaults["mean_block"].default == 20

    r = np.random.default_rng(2).normal(0.0005, 0.01, 1000)
    a = bootstrap.resample(r, 300, seed=42)
    assert np.array_equal(a, bootstrap.resample(r, 300, seed=42))
    assert not np.array_equal(a, bootstrap.resample(r, 300, seed=43))

    # Geometric blocks of mean 20: a new block starts where the next index is not the successor.
    idx = np.vstack(list(bootstrap.iter_index_chunks(1000, 600, 1000, seed=7)))
    breaks = (idx[:, 1:] != (idx[:, :-1] + 1) % 1000).sum()
    mean_block = idx.size / (breaks + idx.shape[0])
    assert 19.0 < mean_block < 21.0

    s1 = bootstrap.bootstrap_statistics(r, n_paths=500, seed=9)
    assert s1 == bootstrap.bootstrap_statistics(r, n_paths=500, seed=9)
    assert set(s1["p_loss"]) == {"1y", "3y", "5y"}
    assert s1["sharpe_p5"] < s1["sharpe_p50"] < s1["sharpe_p95"]
    assert 0.0 <= s1["max_dd_p5"] <= s1["max_dd_p95"] <= 1.0
    assert s1["p_loss"]["5y"] <= s1["p_loss"]["1y"]  # a positive drift: losses get rarer with time


def test_trade_resampling_scope():
    trips = [RoundTrip(0, 10 * i, 10 * i + 5, 0.01 * ((i % 4) - 1)) for i in range(30)]
    for template in ("sma_timing", "momentum_rotation"):
        out = bootstrap.trade_bootstrap(trips, template, n_paths=400, seed=1, position_weight=1 / 3)
        assert out["n_trades"] == 30 and out == bootstrap.trade_bootstrap(trips, template, n_paths=400, seed=1,
                                                                          position_weight=1 / 3)
    for template in ("trend_ensemble", "multi_factor", "conservative_formula", "residual_momentum"):
        with pytest.raises(ValueError, match="not independent trades"):
            bootstrap.trade_bootstrap(trips, template, n_paths=10)
    assert bootstrap.TRADE_RESAMPLING_TEMPLATES == {"sma_timing", "momentum_rotation"}


# --- R35: the B3 grid ------------------------------------------------------------------------------------------

M5 = (0.8, 0.9, 1.0, 1.1, 1.2)
ENTER = (0.16, 0.18, 0.20, 0.22, 0.24)
EXIT = (0.24, 0.27, 0.30, 0.33, 0.36)
# B3, transcribed independently of the module: one-at-a-time values and heatmap pairs.
B3 = {
    "trend_ensemble": (
        {"ewmac_multiplier": M5, "breakout_multiplier": M5, "tsmom_multiplier": M5,
         "vol_span": (28, 32, 35, 39, 42), "vol_blend": (0.56, 0.63, 0.70, 0.77, 0.84),
         "buffer": (0.08, 0.09, 0.10, 0.11, 0.12), "position_cap": (0.24, 0.27, 0.30, 0.33, 0.36),
         "idm_window_weeks": (83, 94, 104, 114, 125)},
        {("ewmac_multiplier", "tsmom_multiplier"): (M5, M5),
         ("buffer", "cost_multiplier"): ((0.08, 0.09, 0.10, 0.11, 0.12), (1.0, 1.5, 2.0, 2.5, 3.0))},
    ),
    "sma_timing": (
        {"sma_months": (8, 9, 10, 11, 12), "band": (0.016, 0.018, 0.020, 0.022, 0.024)},
        {("sma_months", "band"): ((8, 9, 10, 11, 12), (0.016, 0.018, 0.020, 0.022, 0.024))},
    ),
    "momentum_rotation": (
        {"window_multiplier": M5, "top_k": (2, 3, 4), "hold_buffer": (0, 1, 2)},
        {("top_k", "window_multiplier"): ((2, 3, 4), M5)},
    ),
    "multi_factor": (
        {"enter": ENTER, "exit": EXIT, "momentum_lookback": (202, 227, 252, 277, 302),
         "momentum_skip": (17, 19, 21, 23, 25), "lowvol_window": (202, 227, 252, 277, 302),
         "weight_value": M5, "weight_momentum": M5, "weight_quality": M5, "weight_lowvol": M5,
         "universe_top_n": (800, 900, 1000, 1100, 1200), "sector_slack": (0.04, 0.045, 0.05, 0.055, 0.06)},
        {("enter", "exit"): (ENTER, EXIT),
         ("momentum_lookback", "momentum_skip"): ((202, 227, 252, 277, 302), (17, 19, 21, 23, 25))},
    ),
    "conservative_formula": (
        {"keep_lowvol": (0.40, 0.45, 0.50, 0.55, 0.60), "n_hold": (80, 90, 100, 110, 120),
         "vol_months": (29, 32, 36, 40, 43), "momentum_months": (10, 11, 12, 13, 14)},
        {("keep_lowvol", "n_hold"): ((0.40, 0.45, 0.50, 0.55, 0.60), (80, 90, 100, 110, 120))},
    ),
    "residual_momentum": (
        {"regression_months": (29, 32, 36, 40, 43), "ranking_months": (9, 10, 11, 12, 13), "enter": ENTER,
         "exit": EXIT},
        {("regression_months", "ranking_months"): ((29, 32, 36, 40, 43), (9, 10, 11, 12, 13))},
    ),
}


@pytest.mark.parametrize("template", list(B3))
def test_sensitivity_grid(template):
    sweeps, heatmaps = B3[template]
    grid = sensitivity.build_grid(template, seed=7)
    model = PARAMS_MODELS[template]
    defaults = model().model_dump(mode="json")

    # Exactly the listed parameters and values, in params.py field names.
    assert grid.sweep_values == sweeps
    assert set(sweeps) <= set(model.model_fields)
    for name, values in sweeps.items():
        if len(values) == 5:  # the {0.8 .. 1.2} × default rule, integers rounded half up
            expected = [math.floor(defaults[name] * f + 0.5) if isinstance(defaults[name], int)
                        else defaults[name] * f for f in M5]
            assert np.allclose(values, expected), name
    assert {tuple(k.split(" x ")): v for k, v in grid.heatmap_axes.items()} == heatmaps

    # Layers: one default, every sweep value, 25 cells per 5x5 heatmap, 200 joint draws.
    assert len(grid.layer("default")) == 1
    assert len(grid.layer("oat")) == sum(len(v) for v in sweeps.values())
    assert len(grid.layer("heatmap")) == sum(len(x) * len(y) for x, y in heatmaps.values())
    assert len(grid.layer("joint")) == 200

    # Every runnable point validates against its params model; run settings stay outside it.
    for p in grid.points:
        assert p.valid, (p.label, p.reason)
        assert model.model_validate(p.params).model_dump(mode="json") == p.params
        assert set(p.settings) == {"cost_multiplier"}
    assert len(grid.configs()) <= len(grid.points)

    # Joint draws: every one-at-a-time parameter in [0.8, 1.2] × default (integers rounded),
    # Latin-hypercube stratified, reproducible from the seed.
    assert set(grid.joint_params) == set(sweeps) - ({"band"} if template == "sma_timing" else set())
    for name in grid.joint_params:
        drawn = [p.params[name] for p in grid.layer("joint")]
        base = defaults[name]
        lo, hi = (math.floor(base * 0.8 + 0.5), math.floor(base * 1.2 + 0.5)) if isinstance(base, int) \
            else (base * 0.8 - 1e-9, base * 1.2 + 1e-9)
        assert lo <= min(drawn) and max(drawn) <= hi, name
    floats = [n for n in grid.joint_params if not isinstance(defaults[n], int)]
    if floats:
        f = np.array([p.params[floats[0]] for p in grid.layer("joint")]) / defaults[floats[0]]
        assert np.bincount(((f - 0.8) / 0.4 * 10).astype(int), minlength=10).tolist() == [20] * 10
    again = sensitivity.build_grid(template, seed=7)
    assert [p.params for p in again.layer("joint")] == [p.params for p in grid.layer("joint")]
    other = sensitivity.build_grid(template, seed=8)
    assert [p.params for p in other.layer("joint")] != [p.params for p in grid.layer("joint")]


def test_sensitivity_grid_rules_and_invalid_cells():
    # T1: the cost multiplier is a run setting of the buffer heatmap, never a parameter.
    t1 = sensitivity.build_grid("trend_ensemble")
    cost_cells = [p for p in t1.layer("heatmap") if p.cell[0] == "buffer x cost_multiplier"]
    assert sorted({p.settings["cost_multiplier"] for p in cost_cells}) == [1.0, 1.5, 2.0, 2.5, 3.0]
    assert all("cost_multiplier" not in p.params for p in cost_cells)
    # T2: band switches q1_band on (it is inert without it).
    t2 = sensitivity.build_grid("sma_timing")
    band = [p for p in t2.layer("oat") if p.sweep == "band"]
    assert all(p.params["q1_band"] is True for p in band)
    assert all(p.params["q1_band"] is False for p in t2.layer("joint"))
    assert "band" in sensitivity.build_grid("sma_timing", {"q1_band": True}).joint_params
    # F3: a 29-month regression window clips min_regression_obs (30) to 29.
    f3 = sensitivity.build_grid("residual_momentum")
    p29 = next(p for p in f3.layer("oat") if p.label == "oat:regression_months=29")
    assert p29.params["min_regression_obs"] == 29 and p29.overrides == {"regression_months": 29, "min_regression_obs": 29}
    # F1 around a non-default base: enter x exit cells with exit < enter are marked, never run.
    f1 = sensitivity.build_grid("multi_factor", {"enter": 0.30, "exit": 0.30})
    bad = [p for p in f1.layer("heatmap") if not p.valid]
    assert bad and all(p.cell[0] == "enter x exit" and p.config_key is None and p.params is None for p in bad)
    assert all(p.overrides.get("exit", 0.30) < p.overrides.get("enter", 0.30) for p in bad)
    assert all(p.config_key is not None for p in f1.points if p.valid)
    assert None not in f1.configs()


def _results(grid, sharpe_of):
    return {p.config_key: {"sharpe": sharpe_of(p), "calmar": sharpe_of(p), "max_dd": 0.2}
            for p in grid.points if p.valid}


def test_plateau_reading():
    grid = sensitivity.build_grid("momentum_rotation", seed=3)
    flat = sensitivity.evaluate_plateau(grid, _results(grid, lambda p: 1.0))
    assert flat["plateau"] and flat["oat_min_r10"] == 1.0 and flat["heatmap_min_share"] == 1.0
    assert flat["joint_positive_share"] == 1.0 and flat["joint_median_r"] == 1.0

    # A spike at the default: window_multiplier ±10% drops R to 0.6 -> the one-at-a-time gate fails.
    def spike(p):
        w = p.params["window_multiplier"]
        return 1.0 if abs(w - 1.0) < 1e-9 else 0.6
    out = sensitivity.evaluate_plateau(grid, _results(grid, spike))
    assert not out["plateau_oat"] and out["oat_min_r10"] == pytest.approx(0.6)
    assert out["tornado"][0]["param"] == "window_multiplier"
    assert not out["plateau_joint"]  # median R of the joint draws is 0.6

    # A missing result fails its check (default reject).
    partial = _results(grid, lambda p: 1.0)
    partial.pop(next(p.config_key for p in grid.layer("joint")))
    assert not sensitivity.evaluate_plateau(grid, partial)["plateau_joint"]


# --- R36: gates and verdict ------------------------------------------------------------------------------------


def _passing_diagnostics():
    return {
        "significance": {"dsr": 0.97},
        "pbo": {"pbo": 0.1},
        "bootstrap": {"sharpe_p5": 0.1},
        "implementation": {"break_even_cost_multiple": 4.0},
        "robustness": {"lag2_sharpe_ratio": 0.9, "sharpe_cost_2x": 0.3, "leave_one_out_min_sharpe": 0.2,
                       "subsample_positive_share": 0.95},
        "walkforward": {"oos_positive_share": 0.7},
        "benchmark": {"factor": {"alpha_t": 2.5}},
        "signal": {"ic_t_nw": 2.4},
        "benchmarks": {"beats_average_exposure": True},
        "placebos": {"behave": True, "random_signal_percentile": 0.98},
        "drawdown": {"max_dd": 0.18},
        "sensitivity": {"oat_min_r10": 0.85, "oat_min_r20": 0.7, "oat_max_step": 0.1, "oat_sign_change": False,
                        "heatmap_min_share": 0.8, "joint_positive_share": 0.95, "joint_median_r": 0.9},
    }


def _fail(diag, *changes):
    for dotted, value in changes:
        node = diag
        *parents, leaf = dotted.split(".")
        for part in parents:
            node = node[part]
        node[leaf] = value
    return diag


VERDICT_CASES = {
    "all_pass": ("trend", (), 0.1, "validated"),
    "one_fails": ("trend", (("significance.dsr", 0.9),), 0.1, "unvalidated"),
    "two_fail": ("factor", (("signal.ic_t_nw", 1.5), ("benchmark.factor.alpha_t", 1.0)), 0.1, "rejected"),
    "pbo_above_half": ("trend", (("pbo.pbo", 0.6),), 0.6, "rejected"),
    "pbo_caution_band_one_failure": ("trend", (("pbo.pbo", 0.35),), 0.35, "unvalidated"),
    "missing_key_fails": ("trend", (("walkforward.oos_positive_share", None),), 0.1, "unvalidated"),
    "factor_gate_ignored_for_trend": ("trend", (("signal.ic_t_nw", 0.0),), 0.1, "validated"),
    "trend_gate_ignored_for_factor": ("factor", (("benchmarks.beats_average_exposure", False),), 0.1, "validated"),
    "placebo_percentile": ("factor", (("placebos.random_signal_percentile", 0.9),), 0.1, "unvalidated"),
    "plateau_sign_change": ("trend", (("sensitivity.oat_sign_change", True),), 0.1, "unvalidated"),
}


@pytest.mark.parametrize("case", list(VERDICT_CASES))
def test_verdict_rules(case):
    family, changes, pbo_value, expected = VERDICT_CASES[case]
    diag = _fail(_passing_diagnostics(), *changes)
    thresholds = gates.GateThresholds(max_drawdown_limit=0.25)
    results = gates.evaluate(diag, thresholds, family=family)
    assert [g.name for g in results] == [g.name for g in gates.GATES]
    assert gates.verdict(results, pbo_value) == expected


def test_verdict_counts_and_max_drawdown_needs_a_limit():
    diag = _passing_diagnostics()
    no_limit = gates.evaluate(diag, gates.GateThresholds(), family="trend")
    assert [g.name for g in gates.failures(no_limit)] == ["max_drawdown"]
    assert gates.verdict(no_limit, 0.1) == "unvalidated"
    over = gates.evaluate(diag, gates.GateThresholds(max_drawdown_limit=0.15), family="trend")
    assert gates.failures(over)[0].value == 0.18
    assert gates.verdict([], None) == "validated"
    assert gates.evaluate({}, gates.GateThresholds(max_drawdown_limit=0.2), family="factor")
    assert gates.verdict(gates.evaluate({}, gates.GateThresholds(max_drawdown_limit=0.2), family="factor"), None) == "rejected"
    assert set(gates.GATE_KEYS) == {g.name for g in gates.GATES}
    with pytest.raises(ValueError):
        gates.evaluate(diag, family="crypto")


def test_gates_only_tighten():
    t = gates.GateThresholds()
    assert (t.dsr_min, t.pbo_max, t.break_even_multiple_min, t.lag2_ratio_min) == (0.95, 0.20, 3.0, 0.70)
    assert gates.GateThresholds(dsr_min=0.99, pbo_max=0.1, max_drawdown_limit=0.3).dsr_min == 0.99
    for looser in ({"dsr_min": 0.9}, {"pbo_max": 0.3}, {"break_even_multiple_min": 2.0},
                   {"walkforward_positive_share_min": 0.5}, {"plateau_max_step": 0.4}, {"pbo_reject_above": 0.6},
                   {"bootstrap_sharpe_lower_min": -0.1}):
        with pytest.raises(ValueError, match="only be tightened"):
            gates.GateThresholds(**looser)
    with pytest.raises(ValueError):
        gates.GateThresholds(max_drawdown_limit=1.5)
    with pytest.raises(ValueError, match="unknown"):
        gates.GateThresholds.from_preregistration({"dsr": 0.99})
    pre = gates.GateThresholds.from_preregistration({"dsr_min": 0.97, "max_drawdown_limit": 0.25})
    with pytest.raises(ValueError, match="only be tightened"):
        pre.tighten(dsr_min=0.96)  # still above the default, but looser than what was registered
    with pytest.raises(ValueError, match="only be tightened"):
        pre.tighten(max_drawdown_limit=0.3)
    assert pre.tighten(max_drawdown_limit=0.2, dsr_min=0.98).max_drawdown_limit == 0.2
    assert pre.plateau_kwargs()["heatmap_cell_min"] == 0.5


# === Step 9b ====================================================================================================
# Fixtures: synthetic panels (`panel_from_closes`), a test-local stub strategy, and - for the jobs - a tiny lake of
# five funds plus an in-memory SQLite database of the `quant` models.

SMALL = protocol.ProtocolSettings(bootstrap_paths=100, random_portfolios=60, subsample_draws=4, n_joint=3,
                                  walkforward_warmup=126, walkforward_test=63)
PREREG = {"hypothesis": "SMA timing on two trending funds beats holding them.", "metrics": ["return_risk.sharpe"],
          "max_drawdown_limit": 0.6}


def _trending(n=1500, n_assets=3, seed=3, regime=250, drift=0.0015, vol=0.01):
    """Daily log returns in regimes of `regime` sessions with a ±drift per asset: a trend to follow."""
    rng = np.random.default_rng(seed)
    signs = np.repeat(rng.choice([-1.0, 1.0], size=(n // regime + 1, n_assets)), regime, axis=0)[:n]
    r = signs * drift + rng.normal(0.0, vol, (n, n_assets))
    r[0] = 0.0
    return 100.0 * np.exp(np.cumsum(r, axis=0))


def _trend_panel(n=1500, seed=3, with_benchmarks=True):
    close = _trending(n, 3, seed)
    tickers = ("A", "B", "C")
    classes = ("equity", "bond", "commodity")
    if with_benchmarks:
        rng = np.random.default_rng(seed + 100)
        spy = 100 * np.exp(np.cumsum(rng.normal(0.0003, 0.01, n)))
        ief = 100 * np.exp(np.cumsum(rng.normal(0.0001, 0.004, n)))
        close = np.column_stack([close, spy, ief])
        tickers, classes = tickers + ("SPY", "IEF"), classes + ("equity", "bond")
    return panel_from_closes(close, tickers=tickers, asset_class=classes, start=dt.date(2010, 1, 4),
                             cash=1.00005 ** np.arange(n))


class PlanStub:
    """A strategy that weights `pick(ctx)` (column -> weight) on month ends; its signal is `score(ctx)`."""

    spec = registry.spec("momentum_rotation")

    def __init__(self, pick, score=None):
        self.pick, self.score = pick, score

    def signal_days(self, panel, params):
        months = panel.sessions.astype("datetime64[M]")
        return np.nonzero(months[1:] != months[:-1])[0].astype(np.int64)

    def targets(self, ctx, params):
        w = np.zeros(ctx.panel.n_symbols)
        for col, weight in self.pick(ctx).items():
            w[col] = weight
        signal = None if self.score is None else np.asarray(self.score(ctx), dtype=float)
        return TargetResult(weights=w, state={}, signal=signal)


def _forward(ctx, h=21):
    """A deliberate look-ahead: each column's return over the next `h` sessions."""
    p = ctx.panel.close
    end = min(ctx.t + h, p.shape[0] - 1)
    return p[end] / p[ctx.t] - 1.0


def _best(k, worst=False):
    def pick(ctx):
        f = _forward(ctx)
        order = np.argsort(f if worst else -f, kind="stable")[:k]
        return {int(c): 1.0 / k for c in order}
    return pick


def _walk_panel(n=600, n_assets=10, seed=9):
    rng = np.random.default_rng(seed)
    close = 100 * np.exp(np.cumsum(rng.normal(0.0002, 0.012, (n, n_assets)), axis=0))
    return panel_from_closes(close, start=dt.date(2012, 1, 2))


# --- R33: placebos ---------------------------------------------------------------------------------------------


def _placebo_random_walk():
    # Bar patterns survive (a late inception, a stale gap); vol is matched per column; seeded.
    panel = _trend_panel(n=900, with_benchmarks=False)
    close = panel.close.copy()
    close[:300, 2] = np.nan
    close[400:406, 1] = np.nan
    panel = panel.with_prices(close)
    walk = placebos.random_walk_panel(panel, seed=1)
    assert np.array_equal(np.isnan(walk.close), np.isnan(panel.close))
    assert np.array_equal(walk.close, placebos.random_walk_panel(panel, seed=1).close, equal_nan=True)
    original, simulated = placebos._log_returns(panel.close), placebos._log_returns(walk.close)
    ratio = np.nanstd(simulated, axis=0) / np.nanstd(original, axis=0)
    assert np.all((ratio > 0.85) & (ratio < 1.15))
    # T2 on the walks: gross excess Sharpe within 3 standard errors of 0.
    config = DeploymentConfig(name="t2", template="sma_timing", members=("A", "B", "C"), start=259)
    result = simulate(panel, config)
    out = placebos.placebos(panel, config, result, n_portfolios=40)
    a = out["random_walk"]
    assert a["applicable"] and a["behaves"] and abs(a["gross_sharpe"]) <= a["tolerance"]
    assert a["tolerance"] == pytest.approx(3 * math.sqrt(252 / a["n_sessions"]))
    assert out["block_shuffle"]["applicable"] and not out["shuffled_scores"]["applicable"]
    json.dumps(out, allow_nan=False)


def _placebo_block_shuffle():
    # T1's edge on a trending fixture is significant, and gone once 20-session blocks are shuffled.
    panel = _trend_panel(seed=4, with_benchmarks=False)
    a = placebos._log_returns(panel.close)[1:]
    raw = placebos._log_returns(placebos.block_shuffled_panel(panel, seed=2, demean=False).close)[1:]
    assert np.allclose(np.sort(a, axis=0), np.sort(raw, axis=0))  # the same returns, reordered
    j = int(np.nonzero(np.isclose(a[:, 0], raw[0, 0]))[0][0])
    assert np.allclose(raw[:placebos.BLOCK], a[j:j + placebos.BLOCK])  # a block moves whole, every column together
    shuffled = placebos.block_shuffled_panel(panel, seed=2)
    b = placebos._log_returns(shuffled.close)[1:]
    drift = math.log(1.00005) - 0.5 * a.var(axis=0, ddof=1)  # the asset's drift replaced by the cash drift
    assert np.allclose(b.mean(axis=0), drift, atol=1e-12)
    assert np.allclose(b.std(axis=0), a.std(axis=0))
    config = DeploymentConfig(name="t1", template="trend_ensemble", members=("A", "B", "C"), start=511)
    cash = benchmarks.cash_returns(panel, 511, panel.n_sessions - 1)
    edge, n = placebos.gross_excess_sharpe(simulate(panel, config), cash)
    gone, _ = placebos.gross_excess_sharpe(simulate(shuffled, config), cash)
    tol = placebos.tolerance(n)
    assert edge > tol and gone <= tol and gone < edge / 2


def _placebo_shuffled_scores():
    # Scores that see the future (a look-ahead) have a large spread; permuted across names, none.
    panel = _walk_panel()
    stub = PlanStub(_best(3), score=_forward)
    result = simulate(panel, DeploymentConfig(name="la", template="momentum_rotation", members=panel.tickers),
                      strategy=stub)
    out = placebos.shuffled_scores(result, panel.close, seed=4)
    assert out["n_dates"] >= 20 and out["real_spread_t"] > 3.0 and out["real_spread_mean"] > 0.05
    assert out["behaves"] and abs(out["spread_t"]) <= 3.0 and abs(out["spread_mean"]) < out["real_spread_mean"] / 3


def _placebo_random_signal():
    # 1,000 random books with the strategy's holdings count, exposure and turnover form the comparison set.
    panel = _walk_panel()
    config = DeploymentConfig(name="s", template="momentum_rotation", members=panel.tickers)
    cash = benchmarks.cash_returns(panel, 0, panel.n_sessions - 1)
    good = simulate(panel, config, strategy=PlanStub(_best(3)))
    bad = simulate(panel, config, strategy=PlanStub(_best(3, worst=True)))
    high = placebos.random_signal_portfolios(good, panel, panel.tickers, cash, n_portfolios=1000, seed=5)
    low = placebos.random_signal_portfolios(bad, panel, panel.tickers, cash, n_portfolios=1000, seed=5)
    assert high["n_portfolios"] == 1000 and high["trading_sessions"] > 20
    assert high["percentile"] >= 0.95 and low["percentile"] <= 0.05
    assert high["p5"] < high["p50"] < high["p95"] and high["cost_per_turnover"] > 0
    assert high == placebos.random_signal_portfolios(good, panel, panel.tickers, cash, n_portfolios=1000, seed=5)
    # The gate reads a fraction in [0, 1].
    diag = {"placebos": {"behave": True, "random_signal_percentile": high["percentile"]}}
    gate = next(g for g in gates.evaluate(diag, family="trend") if g.name == "placebos")
    assert gate.passed


PLACEBO_CASES = {"a_random_walk": _placebo_random_walk, "b_block_shuffle": _placebo_block_shuffle,
                 "c_shuffled_scores": _placebo_shuffled_scores, "d_random_signal": _placebo_random_signal}


@pytest.mark.parametrize("case", list(PLACEBO_CASES))
def test_placebos(case):
    PLACEBO_CASES[case]()


# --- R34: robustness --------------------------------------------------------------------------------------------


def _stock_panel(n_t=600, n_s=30, seed=11):
    rng = np.random.default_rng(seed)
    r = rng.normal(0.0004, 0.015, (n_t, n_s))
    r[0] = 0.0
    close = 50.0 * np.exp(np.cumsum(r, axis=0))
    days, day = [], dt.date(2005, 1, 3)
    while len(days) < n_t:
        if day.weekday() < 5:
            days.append(day)
        day += dt.timedelta(days=1)
    sessions = np.array(days, dtype="datetime64[D]")
    months = sessions.astype("datetime64[M]")
    month_ends = np.nonzero(months[1:] != months[:-1])[0]
    available = np.arange(0, n_t, 63)
    sym = np.repeat(np.arange(n_s), available.size)
    avail = np.tile(available, n_s)
    k = sym.size
    fields = {name: rng.uniform(1e7, 5e8, k) for name in ("netinccmn", "equity", "ncfo", "ebit", "gp", "fcf")}
    fields.update(capex=-rng.uniform(1e6, 1e8, k), debt=rng.uniform(0, 1e8, k), cashneq=rng.uniform(0, 1e8, k),
                  assets=rng.uniform(1e9, 5e9, k), ncfdiv=-rng.uniform(0, 1e8, k), ncfcommon=-rng.uniform(0, 1e8, k))
    fundamentals = FundamentalsTable(sym=sym, available_idx=avail,
                                     report_period=sessions[avail] - np.timedelta64(45, "D"), fields=fields)
    return panel_from_closes(
        close, sessions=sessions, cash=1.0001 ** np.arange(n_t), volume=np.full((n_t, n_s), 1e6),
        is_etf=np.zeros(n_s, dtype=bool), sector=tuple("ABC"[i % 3] for i in range(n_s)),
        common_stock=np.ones(n_s, dtype=bool), marketcap=1e9 * (1.0 + np.arange(n_s))[None, :] * close / close[0],
        primary_class=np.ones((n_t, n_s), dtype=bool), fundamentals=fundamentals, month_end_idx=month_ends,
        factors=rng.normal(0.0, 0.03, (month_ends.size, 3)), rf_monthly=np.full(month_ends.size, 0.002))


def test_robustness_suite():
    """R34: every B2 stress runs, and its outputs are what `gates.evaluate` reads."""
    panel = _trend_panel()
    config = DeploymentConfig(name="t2", template="sma_timing", members=("A", "B", "C"), start=259)
    base = simulate(panel, config)
    out = robustness.robustness(panel, config, base)
    assert set(out["execution_lag"]) == {"1", "2", "5", "10"} and set(out["costs"]) == {"1", "2", "3"}
    assert out["execution_lag"]["1"] == out["base_sharpe"] == out["costs"]["1"]  # the main run, reused
    assert out["lag2_sharpe_ratio"] == pytest.approx(out["execution_lag"]["2"] / out["execution_lag"]["1"])
    assert out["sharpe_cost_2x"] == out["costs"]["2"] < out["costs"]["1"] and out["costs"]["3"] < out["costs"]["2"]
    assert out["delisting"] == {"-30%": out["base_sharpe"], "-50%": out["base_sharpe"], "panel_has_delistings": False}
    loo = out["leave_one_out"]
    assert set(loo["assets"]) == {"A", "B", "C"} and set(loo["asset_classes"]) == {"equity", "bond", "commodity"}
    assert out["leave_one_out_min_sharpe"] == min([*loo["assets"].values(), *loo["asset_classes"].values()])
    assert out["subsamples"] == {"applicable": False} and out["subsample_positive_share"] is None
    # A trend template's gates read the robustness section.
    results = {g.name: g for g in gates.evaluate({"robustness": out}, family="trend")}
    assert results["execution_lag"].value == out["lag2_sharpe_ratio"]
    assert results["double_costs"].value == out["sharpe_cost_2x"]
    assert results["leave_one_out"].value == out["leave_one_out_min_sharpe"]
    assert results["leave_one_out"].passed == (out["leave_one_out_min_sharpe"] > 0)
    # T3 refuses a list too short for its K: those removals are skipped, never invented.
    t3 = DeploymentConfig(name="t3", template="momentum_rotation", members=("A", "B", "C", "SPY", "IEF"), start=259,
                          params={"top_k": 2})
    t3_out = robustness.robustness(panel, t3, simulate(panel, t3), lags=(1,), cost_multipliers=(1.0,))
    assert t3_out["leave_one_out"]["skipped"] and all(k.startswith(("asset:", "class:"))
                                                      for k in t3_out["leave_one_out"]["skipped"])

    # Factor templates: fundamentals lag, ex-sector-neutral, 80% subsamples.
    stocks = _stock_panel()
    f1 = DeploymentConfig(name="f1", template="multi_factor", params={"tranches": 1}, start=260)
    f1_base = simulate(stocks, f1)
    factor = robustness.robustness(stocks, f1, f1_base, lags=(1, 2), cost_multipliers=(1.0, 2.0), subsample_draws=5)
    assert set(factor["fundamentals_lag"]) == {"1", "3", "10"} and factor["fundamentals_lag"]["3"] == factor["base_sharpe"]
    assert factor["sector_neutral"]["variant"] == {"sector_neutral": False} and factor["sector_neutral"]["sharpe"] is not None
    sub = factor["subsamples"]
    assert sub["draws"] == 5 and sub["size"] == 24 and len(sub["sharpes"]) == 5
    assert factor["subsample_positive_share"] == sum(1 for s in sub["sharpes"] if s and s > 0) / 5
    assert factor["leave_one_out_min_sharpe"] is None
    f_results = {g.name: g for g in gates.evaluate({"robustness": factor}, family="factor")}
    assert f_results["subsamples"].value == factor["subsample_positive_share"]
    assert not f_results["leave_one_out"].applicable
    f2 = DeploymentConfig(name="f2", template="conservative_formula", params={"vol_months": 12, "n_hold": 10}, start=260)
    f2_out = robustness.robustness(stocks, f2, simulate(stocks, f2), lags=(1,), cost_multipliers=(1.0,),
                                   fundamentals_lags=(3,), subsample_draws=1)
    assert f2_out["sector_neutral"]["variant"] == {"sector_cap": "capweight_plus"}
    json.dumps(factor, allow_nan=False)


# --- R39: benchmarks ---------------------------------------------------------------------------------------------


def _bench_trend_equal_weight():
    n = 30
    a = 100 * 1.001 ** np.arange(n)
    b = np.where(np.arange(n) < 5, np.nan, 50 * 1.002 ** np.arange(n))
    panel = panel_from_closes(np.column_stack([a, b]), tickers=("A", "B"))
    got = benchmarks.equal_weight_buy_and_hold(panel, np.array([0, 1]), 2, 20)
    rows = np.arange(2, 21)
    value = 0.5 * a[rows] / a[2] + 0.5 * np.where(rows < 5, 1.0, b[rows] / b[5])  # B's half waits in cash
    expected = np.r_[0.0, value[1:] / value[:-1] - 1.0]
    assert got == pytest.approx(expected)


def _bench_sixty_forty():
    panel = _trend_panel(n=60)
    got = benchmarks.sixty_forty(panel, 10, 50)
    spy, ief = panel.close[10:51, 3], panel.close[10:51, 4]
    expected = np.r_[0.0, 0.6 * (spy[1:] / spy[:-1] - 1) + 0.4 * (ief[1:] / ief[:-1] - 1)]
    assert got == pytest.approx(expected)
    no_bonds = _trend_panel(n=60, with_benchmarks=False)
    assert benchmarks.sixty_forty(no_bonds, 10, 50) is None  # recorded as unavailable, never invented
    assert benchmarks.summary(None, None)["available"] is False


def _bench_average_exposure():
    panel = _trend_panel(n=400)
    config = DeploymentConfig(name="half", template="momentum_rotation", members=("A", "B", "C"), start=21)
    result = simulate(panel, config, strategy=PlanStub(lambda ctx: {0: 0.25, 1: 0.25}))
    cash = benchmarks.cash_returns(panel, result.start, result.end)
    section, inputs = benchmarks.benchmarks(panel, result, template="momentum_rotation",
                                            params=registry.validate_params("momentum_rotation", {}),
                                            members=config.members, cash=cash)
    ew = benchmarks.equal_weight_buy_and_hold(panel, np.array([0, 1, 2]), result.start, result.end)
    a_bar = float(np.mean(result.gross_exposure))
    assert 0.3 < a_bar < 0.55 and section["average_exposure"]["average_gross_exposure"] == pytest.approx(a_bar)
    avg = a_bar * ew + (1 - a_bar) * cash
    avg[0] = 0.0
    assert section["average_exposure"]["cagr"] == pytest.approx(metrics.cagr(avg[1:]))
    assert section["average_exposure"]["sharpe"] == pytest.approx(metrics.sharpe(avg[1:] - cash[1:]))
    assert section["beats_average_exposure"] == (section["strategy_sharpe"] > section["average_exposure"]["sharpe"])
    assert inputs["template_benchmark_returns"] is not None and inputs["sixty_forty_returns"] is not None
    assert section["equity"]["available"] and section["sixty_forty"]["available"]


def _growth_stock_panel(n_t=130):
    g = np.array([0.001, 0.002, 0.003])
    close = 20.0 * (1 + g)[None, :] ** np.arange(n_t)[:, None]
    mcap = np.tile([1e9, 2e9, 7e9], (n_t, 1))
    return panel_from_closes(close, volume=np.full((n_t, 3), 1e7), is_etf=np.zeros(3, dtype=bool),
                             common_stock=np.ones(3, dtype=bool), marketcap=mcap,
                             primary_class=np.ones((n_t, 3), dtype=bool), sector=("A", "B", "C")), g


def _bench_factor_cap_weighted():
    panel, g = _growth_stock_panel()
    params = registry.validate_params("multi_factor", {"universe_top_n": 50})
    cap, eq, detail = benchmarks.universe_benchmarks(panel, params, None, 70, 120)
    assert detail["available"] and detail["mean_names"] == 3
    assert cap[1] == pytest.approx((1 * g[0] + 2 * g[1] + 7 * g[2]) / 10)  # cap weights at reconstitution
    assert cap[0] == 0.0 and np.all(cap[1:] > g[0])


def _bench_factor_equal_weighted():
    panel, g = _growth_stock_panel()
    params = registry.validate_params("multi_factor", {"universe_top_n": 50})
    _, eq, _ = benchmarks.universe_benchmarks(panel, params, None, 70, 120)
    assert eq[1] == pytest.approx(g.mean())
    _, eq_two, _ = benchmarks.universe_benchmarks(panel, params, np.array([1, 2]), 70, 120)
    assert eq_two[1] == pytest.approx((g[1] + g[2]) / 2)  # Uv restricted to the deployment's list


def _bench_factor_regression():
    # 12 stocks growing at rates rising with the column: 12-1 momentum ranks them by column, so UMD
    # for month m+1 = VW return of the top 3 (cols 9-11) minus the bottom 3 (cols 0-2) over month m+1.
    n_t, n_s = 640, 12
    g = 0.0002 * (1 + np.arange(n_s))
    close = 20.0 * (1 + g)[None, :] ** np.arange(n_t)[:, None]
    days, day = [], dt.date(2001, 1, 1)
    while len(days) < n_t:
        if day.weekday() < 5:
            days.append(day)
        day += dt.timedelta(days=1)
    sessions = np.array(days, dtype="datetime64[D]")
    months = sessions.astype("datetime64[M]")
    me = np.nonzero(months[1:] != months[:-1])[0]
    rng = np.random.default_rng(1)
    factors = rng.normal(0, 0.03, (me.size, 3))
    mcap = np.tile(1e9 * (1 + np.arange(n_s)), (n_t, 1))
    panel = panel_from_closes(close, sessions=sessions, volume=np.full((n_t, n_s), 1e7), is_etf=np.zeros(n_s, bool),
                              common_stock=np.ones(n_s, bool), marketcap=mcap, primary_class=np.ones((n_t, n_s), bool),
                              sector=("S",) * n_s, month_end_idx=me, factors=factors, rf_monthly=np.zeros(me.size))
    params = registry.validate_params("multi_factor", {"universe_top_n": 50})
    umd = benchmarks.momentum_factor(panel, params)
    assert np.isnan(umd[:13]).all() and np.isfinite(umd[13:]).all()
    k = 20
    days_in = me[k] - me[k - 1]
    nxt = (1 + g) ** days_in - 1
    top, bottom = np.arange(9, 12), np.arange(0, 3)
    expected = np.average(nxt[top], weights=mcap[0, top]) - np.average(nxt[bottom], weights=mcap[0, bottom])
    assert umd[k] == pytest.approx(expected)

    config = DeploymentConfig(name="f", template="multi_factor", start=0)
    result = simulate(panel, config, strategy=PlanStub(lambda ctx: {11: 1.0}))
    cash = benchmarks.cash_returns(panel, result.start, result.end)
    section, inputs = benchmarks.benchmarks(panel, result, template="multi_factor", params=params, members=None,
                                            cash=cash)
    matrix = inputs["factor_returns"]
    assert list(matrix) == ["MKT", "SMB", "HML", "UMD"]
    result_months, _ = metrics.monthly_returns(result.sessions, result.returns)
    month_of = {m: i for i, m in enumerate(result_months)}
    i = month_of[sessions[me[k]].astype("datetime64[M]")]
    assert matrix["MKT"][i] == factors[k, 0] and matrix["HML"][i] == factors[k, 2] and matrix["UMD"][i] == umd[k]
    assert np.isnan(matrix["MKT"][-1])  # the run's last month is partial
    diag = metrics.diagnostics(result, factor_returns=matrix, cash_returns=cash, bootstrap_paths=0)
    assert set(diag["benchmark"]["factor"]["betas"]) == {"MKT", "SMB", "HML", "UMD"}
    assert diag["benchmark"]["factor"]["n"] == section["factor_regression"]["months_with_all_factors"]
    assert section["cap_weighted"]["available"] and section["equal_weighted"]["available"]


BENCHMARK_CASES = {
    "trend_equal_weight": _bench_trend_equal_weight, "sixty_forty": _bench_sixty_forty,
    "average_exposure": _bench_average_exposure, "factor_cap_weighted": _bench_factor_cap_weighted,
    "factor_equal_weighted": _bench_factor_equal_weighted, "factor_regression": _bench_factor_regression,
}


@pytest.mark.parametrize("case", list(BENCHMARK_CASES))
def test_benchmarks(case):
    BENCHMARK_CASES[case]()


def test_walk_forward_windows():
    assert walkforward.windows(1000, warmup_sessions=756, test_sessions=252) == [(756, 1000)]
    assert walkforward.windows(1100, warmup_sessions=756, test_sessions=252) == [(756, 1008)]  # 92 < 126: dropped
    assert walkforward.windows(700) == []
    panel = _trend_panel(n=900)
    config = DeploymentConfig(name="t2", template="sma_timing", members=("A", "B", "C"), start=259)
    result = simulate(panel, config)
    cash = benchmarks.cash_returns(panel, result.start, result.end)
    out = walkforward.walk_forward(result, cash, warmup_sessions=126, test_sessions=126)
    assert out["n_windows"] == len(out["windows"]) == 4 and out["fitted_parameters"] == []
    excess = result.returns[1:] - cash[1:]
    assert out["windows"][0]["sharpe"] == pytest.approx(metrics.sharpe(excess[126:252]))
    assert out["oos_positive_share"] == sum(w["sharpe"] > 0 for w in out["windows"]) / 4


def test_protocol_fills_every_gate_input():
    """The protocol writes every section the gates read; the grid then completes them and sets the verdict."""
    panel = _trend_panel(n=1100)
    config = DeploymentConfig(name="t2", template="sma_timing", members=("A", "B", "C"), start=259)
    pre = prereg.Preregistration(**PREREG)
    out = protocol.run_backtest(panel, config, preregistration=pre, settings=SMALL,
                                family_trials=protocol.FamilyTrials(n_trials=4, trial_sharpe_variance=0.2))
    d = out.diagnostics
    json.dumps(d, allow_nan=False)
    assert d["significance"]["n_trials"] == 4 and d["thresholds"]["max_drawdown_limit"] == 0.6
    pending = {"pbo", "plateau_one_at_a_time", "plateau_heatmaps", "plateau_joint"}
    for name, keys in gates.GATE_KEYS.items():
        if name in pending or name in ("subsamples", "factor_alpha_t", "ic_t"):
            continue
        assert all(metrics.has_path(d, k) for k in keys), name
    assert {g["name"] for g in out.gate_results if g["status"] == "pending"} == pending  # R133
    grid = protocol.run_sensitivity(panel, config, diagnostics=d, preregistration=pre, settings=SMALL)
    assert set(grid.diagnostics) >= {"sensitivity", "pbo"} and grid.pbo["n_configs"] == grid.grid["n_configs"]
    assert grid.verdict in gates.VALIDATION_VERDICTS
    expected = gates.verdict(gates.evaluate(grid.diagnostics, protocol.thresholds_from(pre), family="trend"),
                             grid.pbo["pbo"])
    assert grid.verdict == expected
    json.dumps(grid.grid, allow_nan=False)


def test_provisional_gates_are_pending():
    """R133: before the grid, the gates whose input only the grid makes - and the DSR while its
    variance waits for it - are `pending` with no value and `passed` None; a walk-forward run's
    skipped robustness and placebo gates too. A pending gate is no failure, and no verdict is
    formed while one is pending."""
    panel = _trend_panel(n=1100)
    config = DeploymentConfig(name="t2", template="sma_timing", members=("A", "B", "C"), start=259)
    pre = prereg.Preregistration(**PREREG)

    def table(trials, *, full=True):
        out = protocol.run_backtest(panel, config, preregistration=pre, settings=SMALL, full=full,
                                    family_trials=trials)
        return {g["name"]: g for g in out.gate_results}

    known = table(protocol.FamilyTrials(n_trials=4, trial_sharpe_variance=0.2))
    assert {n for n, g in known.items() if g["status"] == "pending"} == set(gates.GRID_GATES)
    for name in gates.GRID_GATES:
        g = known[name]
        assert g["passed"] is None and g["value"] is None and g["applicable"]
        assert g["note"] == "waits for the sensitivity grid" and g["threshold"] is not None
    assert known["dsr"]["status"] in ("passed", "failed") and isinstance(known["dsr"]["passed"], bool)
    assert {g["status"] for g in known.values()} <= set(gates.GATE_STATUSES)
    assert all(g["status"] == "not_applicable" for g in known.values() if not g["applicable"])

    waiting = table(protocol.FamilyTrials(n_trials=3))  # N > 1, no variance yet: the grid gives it
    assert waiting["dsr"]["status"] == "pending"
    assert waiting["dsr"]["note"] == "waits for the trial-Sharpe variance from the sensitivity grid"
    assert table(protocol.FamilyTrials(n_trials=1))["dsr"]["status"] != "pending"  # nothing to deflate

    walk = table(protocol.FamilyTrials(n_trials=4, trial_sharpe_variance=0.2), full=False)
    skipped = {n for n in gates.WALK_FORWARD_SKIPS if walk[n]["applicable"]}
    assert skipped and all(walk[n]["status"] == "pending" for n in skipped)
    assert {"leave_one_out", "placebos"} <= skipped  # trend: subsamples is a factor gate

    results = gates.evaluate({}, gates.GateThresholds(max_drawdown_limit=0.2), family="trend",
                             pending=gates.GRID_GATES)
    assert not {g.name for g in gates.failures(results)} & gates.GRID_GATES
    with pytest.raises(ValueError, match="pending"):
        gates.verdict(results, None)
    with pytest.raises(ValueError, match="unknown gates"):
        gates.evaluate({}, family="trend", pending={"no_such_gate"})


def test_final_gates_unchanged():
    """R133: the grid's final table names nothing pending - a missing value still fails, as it
    always has - and the verdict is the same rule over the same results."""
    thresholds = gates.GateThresholds(max_drawdown_limit=0.25)
    diag = _passing_diagnostics()
    for name in ("pbo", "sensitivity"):
        diag.pop(name, None)
    final = gates.evaluate(diag, thresholds, family="trend")
    assert not [g for g in final if g.status == "pending"]
    missing = {g.name for g in gates.failures(final)}
    assert missing == set(gates.GRID_GATES)  # absent inputs fail the final table
    assert all(g.passed is False and g.status == "failed" for g in final if g.name in missing)
    assert gates.verdict(final, None) == "rejected"
    passing = gates.evaluate(_passing_diagnostics(), thresholds, family="trend")
    assert gates.verdict(passing, 0.1) == "validated" and all(g.status == "passed" for g in passing if g.applicable)


# --- R37: pre-registration -------------------------------------------------------------------------------------


def test_preregistration_write_once():
    stored = prereg.write_once(None, {**PREREG, "gates": {"dsr_min": 0.97, "pbo_max": 0.1}})
    assert stored["gates"] == {"dsr_min": 0.97, "pbo_max": 0.1} and stored["max_drawdown_limit"] == 0.6
    with pytest.raises(prereg.PreregistrationLocked):
        prereg.write_once(stored, PREREG)  # never replaced, not even by the same text
    with pytest.raises(prereg.PreregistrationLocked):
        prereg.write_once({"anything": 1}, {**PREREG, "hypothesis": "a different hypothesis entirely"})
    for bad in ({**PREREG, "gates": {"dsr_min": 0.9}},  # looser than the default
                {**PREREG, "gates": {"pbo_max": 0.3}},
                {**PREREG, "gates": {"made_up": 1.0}},
                {**PREREG, "gates": {"max_drawdown_limit": 0.2}},
                {k: v for k, v in PREREG.items() if k != "max_drawdown_limit"},
                {**PREREG, "max_drawdown_limit": 0.0}, {**PREREG, "max_drawdown_limit": 1.5},
                {**PREREG, "hypothesis": "too short"}, {**PREREG, "metrics": []},
                {**PREREG, "metrics": ["a", "a"]}, {**PREREG, "extra": True}):
        with pytest.raises(ValidationError):
            prereg.write_once(None, bad)
    # The thresholds reach the gates, tightened.
    t = protocol.thresholds_from(stored)
    assert (t.dsr_min, t.pbo_max, t.max_drawdown_limit) == (0.97, 0.1, 0.6)
    # The NumPy-free mirror holds the gates' defaults and directions exactly.
    defaults = {f.name: f.default for f in dataclasses.fields(gates.GateThresholds)}
    defaults.pop("max_drawdown_limit")
    assert prereg.GATE_DEFAULTS == defaults
    directions = dict(gates._DIRECTIONS)
    directions.pop("max_drawdown_limit")
    assert prereg.GATE_DIRECTIONS == directions
    # Importable by the API without NumPy.
    code = "import sys, server.quant_worker.catalog.preregistration; print('numpy' in sys.modules)"
    out = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, timeout=60,
                         cwd=Path(__file__).resolve().parents[3])
    assert out.stdout.strip() == "False", out.stderr


# --- the research jobs: a tiny lake and database -------------------------------------------------------------


@pytest_asyncio.fixture
async def quant_db():
    engine = create_async_engine(
        "sqlite+aiosqlite://", poolclass=StaticPool, connect_args={"check_same_thread": False}
    ).execution_options(schema_translate_map={HUNTER_SCHEMA: None, QUANT_SCHEMA: None})
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    yield async_sessionmaker(engine, expire_on_commit=False)
    await engine.dispose()


FUNDS = ((301, "AAA"), (302, "BBB"), (303, "SPY"), (304, "IEF"), (305, "BIL"))


def _lake(path: Path, snapshot_id: uuid.UUID, n: int = 1300, seed: int = 5) -> list[dt.date]:
    """Five funds over n weekday sessions, written as the lake version named by the snapshot id."""
    days, day = [], dt.date(2012, 1, 2)
    while len(days) < n:
        if day.weekday() < 5:
            days.append(day)
        day += dt.timedelta(days=1)
    rng = np.random.default_rng(seed)
    frames = []
    for perma, ticker in FUNDS:
        if ticker == "BIL":
            close = 90 * 1.0001 ** np.arange(n)
        else:
            drift = np.repeat(rng.choice([-1, 1], size=n // 200 + 1), 200)[:n] * 0.001
            close = 50 * np.exp(np.cumsum(drift + rng.normal(0, 0.01, n)))
        c = [float(x) for x in close]
        frames.append(pl.DataFrame({
            "permaticker": [perma] * n, "ticker": [ticker] * n, "date": days, "open": c, "high": c, "low": c,
            "close": c, "volume": [2e6] * n, "close_adj": c, "close_unadj": c, "last_updated": days}))
    tickers = pl.DataFrame([{
        "permaticker": p, "ticker": t, "table": "SFP", "category": "ETF", "exchange": "NYSE", "is_delisted": False,
        "cusips": f"{p:06d}AA0", "sector": None, "industry": None, "first_price_date": days[0],
        "last_price_date": days[-1], "last_updated": days[-1]} for p, t in FUNDS],
        schema_overrides={"sector": pl.String, "industry": pl.String})
    writer = LakeWriter(path, None, str(snapshot_id))
    writer.replace("sfp", pl.concat(frames))
    writer.replace("tickers", tickers)
    writer.commit()
    return days


async def _snapshot(factory, snapshot_id, session_date, status="passed"):
    async with factory() as session:
        session.add(QuantDataSnapshot(id=snapshot_id, kind="daily", session_date=session_date, status=status,
                                      checksum="0" * 64))
        await session.commit()


async def _version(factory, *, name="d1", template="sma_timing", params=None, tickers=("AAA", "BBB"),
                   preset=None, preregistration=PREREG, offline=0, deployment_id=None, version=1):
    """A deployment (unless `deployment_id` is given) and one version; returns (deployment id, version id, hash)."""
    params = dict(params or {})
    universe = "list"
    digest = config_hash(template, params, list(tickers), universe)
    async with factory() as session:
        if deployment_id is None:
            deployment_id = uuid.uuid4()
            session.add(QuantDeployment(id=deployment_id, template=template, name=name,
                                        universe_kind="preset" if preset else "custom", universe_preset=preset,
                                        schedule=registry.spec(template).schedule))
            await session.flush()
        version_id = uuid.uuid4()
        session.add(QuantDeploymentVersion(
            id=version_id, deployment_id=deployment_id, version=version, params=params, tickers=list(tickers),
            universe=universe, config_hash=digest, offline_trials=offline, preregistration=preregistration,
            preregistered_at=dt.datetime.now(dt.timezone.utc) if preregistration is not None else None))
        await session.commit()
    return deployment_id, version_id, digest


async def _world(tmp_path, factory, **version):
    snapshot_id = uuid.uuid4()
    days = _lake(tmp_path, snapshot_id)
    await _snapshot(factory, snapshot_id, days[-1])
    _, version_id, digest = await _version(factory, **version)
    return days, snapshot_id, version_id, digest


async def _backtest(factory, tmp_path, version_id, **payload):
    return await research.run_backtest_job({"deployment_version_id": str(version_id), **payload}, data_dir=tmp_path,
                                           session_factory=factory, code_version="test", settings=SMALL)


# --- R30: trial families ----------------------------------------------------------------------------------------


_FINISHED = iter(range(1, 10_000))


async def _run_row(factory, version_id, snapshot_id, digest, sharpe, status="succeeded"):
    finished = dt.datetime(2026, 11, 1, tzinfo=dt.timezone.utc) + dt.timedelta(minutes=next(_FINISHED))
    async with factory() as session:
        session.add(QuantBacktestRun(deployment_version_id=version_id, snapshot_id=snapshot_id, config_hash=digest,
                                     status=status, metrics={"sharpe": sharpe}, finished_at=finished))
        await session.commit()


@pytest.mark.asyncio
async def test_trial_family_counting(quant_db):
    snapshot_id = uuid.uuid4()
    await _snapshot(quant_db, snapshot_id, dt.date(2026, 11, 27))
    dep1, v1, h1 = await _version(quant_db, name="trend one", preset="multi_asset")
    _, v2, h2 = await _version(quant_db, name="trend two", preset="multi_asset", params={"sma_months": 12}, offline=3)
    _, other, h_other = await _version(quant_db, name="other", preset="sectors", params={"sma_months": 8})
    _, custom_ab, _ = await _version(quant_db, name="custom ab", tickers=("AAA", "BBB"))
    _, custom_ba, h_ba = await _version(quant_db, name="custom ba", tickers=("BBB", "AAA"), params={"sma_months": 9})
    await _run_row(quant_db, v1, snapshot_id, h1, 0.5)
    await _run_row(quant_db, v1, snapshot_id, h1, 0.7)  # the same config again: still one trial, latest Sharpe 0.7
    await _run_row(quant_db, v2, snapshot_id, h2, 0.1)
    await _run_row(quant_db, v2, snapshot_id, "f" * 64, 9.0, status="failed")  # not counted
    await _run_row(quant_db, v1, snapshot_id, "c" * 64, 0.4)  # a combined run stored on a member: a trial
    await _run_row(quant_db, other, snapshot_id, h_other, 2.0)  # another family
    async with quant_db() as session:
        info = await research.load_version(session, v1)
        trials = await research.family_trials(session, info, current_hash=h1)
    # {h1, h2, combined} + 3 offline trials + no holdout beyond the first.
    assert trials.n_trials == 3 + 3 and trials.family_key == "sma_timing|preset:multi_asset"
    # R102: the other hashes' latest Sharpes; the run in hand (h1) adds its own at run time.
    assert trials.trial_sharpe_variance is None and sorted(trials.sharpes) == [0.1, 0.4]
    variance, source = trials.variance_with(0.7)
    assert variance == pytest.approx(np.var([0.7, 0.1, 0.4], ddof=1)) and source == "trials"
    assert trials.detail == {"distinct_configs": 3, "offline_trials": 3, "holdouts": 0, "grid_trials": 0,
                             "versions": 2}

    # Renaming or recreating the deployment does not reset N: the family is template + preset.
    _, v3, h3 = await _version(quant_db, name="trend one, recreated", preset="multi_asset")
    assert h3 == h1
    async with quant_db() as session:
        again = await research.family_trials(session, await research.load_version(session, v3), current_hash=h3)
        new_config = await research.family_trials(session, await research.load_version(session, v3),
                                                  current_hash="e" * 64)
        holdout = await research.family_trials(session, await research.load_version(session, v3), current_hash=h3,
                                               holdout_in_hand=True)
        custom = await research.family_trials(session, await research.load_version(session, custom_ab),
                                              current_hash=h_ba)
    assert again.n_trials == 6 and new_config.n_trials == 7 and holdout.n_trials == 6  # the first holdout is free
    # A custom list's family is the canonical sorted ticker set: the order does not matter.
    assert custom.family_key == "sma_timing|custom:AAA,BBB" and custom.detail["versions"] == 2
    assert research.family_key("t", "custom", None, (), {"top_n": 500}) != research.family_key(
        "t", "custom", None, (), {"top_n": 1000})
    assert research.count_trials(["a", "b"], [2, 1], 3, "c") == 3 + 3 + 2


# --- R37: a backtest needs a pre-registration ------------------------------------------------------------------


@pytest.mark.asyncio
async def test_backtest_requires_preregistration(tmp_path, quant_db):
    _, snapshot_id, bare, _ = await _world(tmp_path, quant_db, preregistration=None)
    with pytest.raises(jobs.JobRejected) as refused:
        await _backtest(quant_db, tmp_path, bare)
    assert str(refused.value) == research.R_NO_PREREG
    _, no_limit, _ = await _version(quant_db, name="no limit",
                                    preregistration={k: v for k, v in PREREG.items() if k != "max_drawdown_limit"})
    with pytest.raises(jobs.JobRejected, match="max-drawdown"):
        await _backtest(quant_db, tmp_path, no_limit)
    _, invalid, _ = await _version(quant_db, name="invalid", preregistration={**PREREG, "gates": {"dsr_min": 0.5}})
    with pytest.raises(jobs.JobRejected) as refused:
        await _backtest(quant_db, tmp_path, invalid)
    assert str(refused.value) == research.R_BAD_PREREG
    # A combined run needs every member's, and so does a holdout.
    _, good, _ = await _version(quant_db, name="good")
    with pytest.raises(jobs.JobRejected, match="no pre-registration"):
        await _backtest(quant_db, tmp_path, good, mode="combined", deployment_version_ids=[str(bare)])
    with pytest.raises(jobs.JobRejected, match="no pre-registration"):
        await _backtest(quant_db, tmp_path, bare, mode="holdout")
    async with quant_db() as session:
        assert (await session.scalars(select(QuantBacktestRun))).all() == []
        assert (await session.scalars(select(QuantHoldoutRun))).all() == []
    # Every other refusal is a fixed sentence too, and writes nothing.
    for payload, reason in (({"mode": "monthly"}, research.R_PAYLOAD), ({"extra": 1}, research.R_PAYLOAD),
                            ({"snapshot_id": str(uuid.uuid4())}, research.R_SNAPSHOT_UNKNOWN),
                            ({"mode": "combined", "deployment_version_ids": []}, research.R_COMBINED)):
        with pytest.raises(jobs.JobRejected) as refused:
            await _backtest(quant_db, tmp_path, good, **payload)
        assert str(refused.value) == reason
    with pytest.raises(jobs.JobRejected) as refused:
        await _backtest(quant_db, tmp_path, uuid.uuid4())
    assert str(refused.value) == research.R_VERSION
    failed = uuid.uuid4()
    await _snapshot(quant_db, failed, dt.date(2020, 1, 1), status="failed")
    with pytest.raises(jobs.JobRejected) as refused:
        await _backtest(quant_db, tmp_path, good, snapshot_id=str(failed))
    assert str(refused.value) == research.R_SNAPSHOT_FAILED
    pruned = uuid.uuid4()  # a passed snapshot whose lake version is gone
    await _snapshot(quant_db, pruned, dt.date(2030, 1, 1))
    with pytest.raises(jobs.JobRejected) as refused:
        await _backtest(quant_db, tmp_path, good)
    assert str(refused.value) == research.R_PRUNED
    async with quant_db() as session:
        assert (await session.scalars(select(QuantBacktestRun))).all() == []


# --- R38: the locked holdout ------------------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_holdout_hidden(tmp_path, quant_db):
    days, snapshot_id, version_id, digest = await _world(tmp_path, quant_db)
    cutoff = days[-1 - research.HOLDOUT_SESSIONS]
    async with quant_db() as session:
        info = await research.load_version(session, version_id)
    snapshot = research.SnapshotInfo(snapshot_id, days[-1])
    prepared = await asyncio.to_thread(research.prepare, tmp_path, snapshot, [info])
    assert prepared.panel.session_date(prepared.panel.n_sessions - 1) == cutoff  # nothing later is even loaded
    assert prepared.panel.tickers[:2] == ("AAA", "BBB") and {"SPY", "IEF", "BIL"} <= set(prepared.panel.tickers)

    out = await _backtest(quant_db, tmp_path, version_id)
    async with quant_db() as session:
        run = await session.get(QuantBacktestRun, uuid.UUID(out["backtest_run_ids"][0]))
    assert run.end_date == cutoff and run.metrics["end"] == cutoff.isoformat()
    assert run.diagnostics["walkforward"]["windows"][-1]["test_end"] <= cutoff.isoformat()

    held = await _backtest(quant_db, tmp_path, version_id, mode="holdout")
    assert held["holdout_start"] == days[-research.HOLDOUT_SESSIONS].isoformat()
    assert held["holdout_end"] == days[-1].isoformat()
    async with quant_db() as session:
        row = (await session.scalars(select(QuantHoldoutRun))).one()
    assert (row.holdout_start, row.holdout_end) == (days[-research.HOLDOUT_SESSIONS], days[-1])
    assert row.backtest_run_id == run.id and row.snapshot_id == snapshot_id and row.code_version == "test"
    assert row.passed == (row.metrics["summary"]["sharpe"] > 0 and row.metrics["summary"]["max_dd"] <= 0.6)
    with pytest.raises(jobs.JobRejected) as refused:  # one holdout per version, ever
        await _backtest(quant_db, tmp_path, version_id, mode="holdout")
    assert str(refused.value) == research.R_HOLDOUT_DONE
    # A snapshot shorter than the holdout plus the warm-up is refused.
    short = uuid.uuid4()
    short_days = _lake(tmp_path, short, n=900)
    await _snapshot(quant_db, short, short_days[-1])
    with pytest.raises(jobs.JobRejected) as refused:
        await _backtest(quant_db, tmp_path, version_id, snapshot_id=str(short))
    assert str(refused.value) == research.R_SHORT


@pytest.mark.asyncio
async def test_holdout_rerun_counts(tmp_path, quant_db):
    _, _, v1, _ = await _world(tmp_path, quant_db, preset="pair")
    async with quant_db() as session:
        dep = (await session.get(QuantDeploymentVersion, v1)).deployment_id
    first = await _backtest(quant_db, tmp_path, v1, mode="holdout")
    assert first["n_trials"] == 1
    # The owner edits the config after seeing the holdout: a new version, its own one-time holdout - a trial.
    _, v2, _ = await _version(quant_db, deployment_id=dep, version=2, params={"sma_months": 12})
    second = await _backtest(quant_db, tmp_path, v2, mode="holdout")
    assert second["n_trials"] == 2
    async with quant_db() as session:
        rows = (await session.scalars(select(QuantHoldoutRun).order_by(QuantHoldoutRun.created_at))).all()
    assert len(rows) == 2 and rows[-1].metrics["trials"]["holdouts"] == 2
    assert research.count_trials([], [], 2, "h") == 2 and research.count_trials([], [], 1, "h") == 1


# --- B3: a grid counts as trials once the owner edits after seeing it -------------------------------------------


def test_grid_trial_points_rule():
    t0 = dt.datetime(2026, 11, 1, 12, 0)  # naive, as SQLite returns it
    grid = sensitivity.build_grid("sma_timing", {}, seed=0, n_joint=3)
    results = {key: {"sharpe": 0.1} for key in grid.configs()}
    complete = {"status": "complete", "n_run": len(results), "default_key": grid.default_key, "results": results}
    records = [research.GridRecord(complete, t0, {}), research.GridRecord({"status": "in_progress", "done": 3}, t0, {}),
               research.GridRecord(None, t0, {}), research.GridRecord(complete, None, {})]
    # No configuration new to the family after the grid: diagnostic only.
    assert research.grid_trial_points(records, [t0 - dt.timedelta(days=1)], template="sma_timing").count == 0
    # One created after it (aware or naive timestamps alike): its points count once, less the default point.
    later = (t0 + dt.timedelta(hours=1)).replace(tzinfo=dt.timezone.utc)
    points = research.grid_trial_points(records, [t0 - dt.timedelta(days=1), later], template="sma_timing")
    assert points.count == len(results) - 1 and grid.default_key not in points.sharpes
    # A grid stored without its results cannot be deduplicated: its points count, less the default.
    bare = research.grid_trial_points([research.GridRecord({"status": "complete", "n_run": 40}, t0, {})], [later],
                                      template="sma_timing")
    assert bare.count == 39 and bare.sharpes == {}
    assert research.count_trials(["a"], [0], 0, None, 39) == 40
    assert research.first_seen([("a", t0), ("a", later), ("b", later)]) == [
        t0.replace(tzinfo=dt.timezone.utc), later]
    assert research.offline_by_hash([("a", 2), ("a", 5), ("b", None)]) == [5, 0]


@pytest.mark.asyncio
async def test_grid_counts_as_trials_after_an_edit(quant_db):
    snapshot_id = uuid.uuid4()
    await _snapshot(quant_db, snapshot_id, dt.date(2026, 11, 27))
    _, v1, h1 = await _version(quant_db, name="grid one", preset="grid_family")
    finished = dt.datetime.now(dt.timezone.utc) + dt.timedelta(minutes=5)
    async with quant_db() as session:
        session.add(QuantBacktestRun(deployment_version_id=v1, snapshot_id=snapshot_id, config_hash=h1,
                                     status="succeeded", metrics={"sharpe": 0.5}, finished_at=finished,
                                     sensitivity={"status": "complete", "n_run": 12}, updated_at=finished))
        await session.commit()
        before = await research.family_trials(session, await research.load_version(session, v1), current_hash=h1)
    assert before.n_trials == 1 and before.detail["grid_trials"] == 0
    # The owner edits a parameter after the grid: a new version in the same family, created later.
    _, v2, h2 = await _version(quant_db, name="grid two", preset="grid_family", params={"sma_months": 11})
    async with quant_db() as session:
        await session.execute(update(QuantDeploymentVersion).where(QuantDeploymentVersion.id == v2)
                              .values(created_at=finished + dt.timedelta(minutes=1)))
        await session.commit()
        after = await research.family_trials(session, await research.load_version(session, v2), current_hash=h2)
    assert after.detail["grid_trials"] == 11 and after.n_trials == 2 + 11


# --- §7 prior: the published Sharpe a pre-registration states ----------------------------------------------------


def test_published_sharpe_prior():
    with pytest.raises(ValueError):
        prereg.Preregistration(**PREREG, published_sharpe=0.8)  # a figure needs its source
    with pytest.raises(ValueError):
        prereg.Preregistration(**PREREG, published_source="Faber (2007)")
    stated = prereg.Preregistration(**PREREG, published_sharpe=0.8, published_source="Faber (2007), table 3")
    assert protocol.published_sharpe_from(stated) == 0.8
    assert protocol.published_sharpe_from(stated.model_dump(mode="json")) == 0.8
    assert protocol.published_sharpe_from(prereg.Preregistration(**PREREG)) is None
    panel = _trend_panel(n=1100)
    config = DeploymentConfig(name="t2", template="sma_timing", members=("A", "B", "C"), start=259)
    with_prior = protocol.run_backtest(panel, config, preregistration=stated, settings=SMALL, full=False)
    without = protocol.run_backtest(panel, config, preregistration=prereg.Preregistration(**PREREG), settings=SMALL,
                                    full=False)
    assert with_prior.diagnostics["significance"]["haircut_sharpe"] == pytest.approx(0.4)  # 50% of 0.8
    assert with_prior.diagnostics["significance"]["psr_haircut"] is not None
    assert without.diagnostics["significance"]["psr_haircut"] is None


# --- §10: the drawdown ladder, backtested with and without -------------------------------------------------------


def test_drawdown_ladder_with_and_without():
    panel = _trend_panel()
    config = DeploymentConfig(name="t2", template="sma_timing", members=("A", "B", "C"), start=259)
    base = simulate(panel, config)
    out = robustness.robustness(panel, config, base, lags=(1,), cost_multipliers=(1.0,))["drawdown_ladder"]
    assert out["applicable"] and set(out["with"]) == set(out["without"]) == {"calmar", "longest_underwater"}
    on = simulate(panel, dataclasses.replace(config, thresholds=robustness.LADDER_ONLY))
    stats_on = robustness._path_stats(on)
    assert out["with"] == pytest.approx(stats_on) and out["without"] == pytest.approx(robustness._path_stats(base))
    worse = (out["without"]["calmar"] is not None
             and (out["with"]["calmar"] is None or out["with"]["calmar"] < out["without"]["calmar"]))
    assert out["keep"] == (not worse and out["with"]["longest_underwater"] <= out["without"]["longest_underwater"])


# --- Follow-up 2026-12-14: the statistical review's fixes (R102, R104, R105, R107) ---------------------------------


def test_trial_variance_includes_the_run():
    """R102: the run's own Sharpe joins the family's; N > 1 with under two Sharpes leaves the DSR unknown (it fails)."""
    panel = _trend_panel(n=1100)
    config = DeploymentConfig(name="t2", template="sma_timing", members=("A", "B", "C"), start=259)
    pre = prereg.Preregistration(**PREREG)

    def run(trials):
        out = protocol.run_backtest(panel, config, preregistration=pre, settings=SMALL, full=False,
                                    family_trials=trials)
        return out.diagnostics, {g["name"]: g for g in out.gate_results}

    with_family, _ = run(protocol.FamilyTrials(n_trials=3, sharpes=(0.2,)))
    own = with_family["return_risk"]["sharpe"]
    assert with_family["trials"]["variance_source"] == "trials"
    assert with_family["trials"]["trial_sharpe_variance"] == pytest.approx(np.var([0.2, own], ddof=1))
    assert with_family["significance"]["dsr"] is not None
    assert with_family["significance"]["dsr"] < with_family["significance"]["psr_zero"]

    unknown, gate = run(protocol.FamilyTrials(n_trials=3))
    assert unknown["trials"]["variance_source"] is None and unknown["trials"]["trial_sharpe_variance"] is None
    assert unknown["significance"]["dsr"] is None and unknown["significance"]["expected_max_sharpe"] is None
    # Unknown until the grid supplies the variance: pending, not failed (R133); the final table fails it.
    assert gate["dsr"]["status"] == "pending" and gate["dsr"]["passed"] is None

    single, _ = run(protocol.FamilyTrials(n_trials=1))
    assert single["significance"]["dsr"] == single["significance"]["psr_zero"]  # nothing to deflate

    declared, _ = run(protocol.FamilyTrials(n_trials=3, trial_sharpe_variance=0.2, sharpes=(9.0,)))
    assert declared["trials"]["variance_source"] == "declared"
    assert declared["trials"]["trial_sharpe_variance"] == 0.2


def test_significance_records_its_method():
    """R124: every run stores how its DSR was deflated (`significance.method`), and its headline
    metrics carry SR0, the trial-Sharpe variance and the method beside the DSR; a DSR the grid
    deflates records the grid as its source. Nothing about the values changes."""
    panel = _trend_panel(n=1100)
    config = DeploymentConfig(name="t2", template="sma_timing", members=("A", "B", "C"), start=259)
    pre = prereg.Preregistration(**PREREG)

    def run(trials):
        return protocol.run_backtest(panel, config, preregistration=pre, settings=SMALL, full=False,
                                     family_trials=trials)

    def method(source, n_variance):
        return {"version": protocol.DSR_METHOD_VERSION, "variance_source": source, "n_variance": n_variance}

    family = run(protocol.FamilyTrials(n_trials=3, sharpes=(0.2, float("nan"))))
    declared = run(protocol.FamilyTrials(n_trials=3, trial_sharpe_variance=0.2))
    unknown = run(protocol.FamilyTrials(n_trials=3))
    single = run(protocol.FamilyTrials(n_trials=1))
    assert protocol.DSR_METHOD_VERSION == 2
    assert family.diagnostics["significance"]["method"] == method("trials", 2)  # 0.2 and the run's own
    assert declared.diagnostics["significance"]["method"] == method("declared", None)
    assert unknown.diagnostics["significance"]["method"] == method(None, 1)
    assert single.diagnostics["significance"]["method"] == method(None, 1)

    for out in (family, declared, unknown, single):
        sig, headline = out.diagnostics["significance"], out.metrics
        assert headline["sr0"] == sig["expected_max_sharpe"]
        assert headline["trial_sharpe_variance"] == sig["trial_sharpe_variance"]
        assert headline["dsr_method"] == sig["method"]
        assert headline["dsr"] == sig["dsr"] and headline["psr_zero"] == sig["psr_zero"]
    assert family.metrics["sr0"] > 0 and family.metrics["dsr"] < family.metrics["psr_zero"]
    assert unknown.metrics["sr0"] is None and unknown.metrics["dsr"] is None
    assert single.metrics["sr0"] == 0.0 and single.metrics["dsr"] == single.metrics["psr_zero"]

    grid = protocol.run_sensitivity(panel, config, diagnostics=unknown.diagnostics, preregistration=pre,
                                    settings=SMALL)
    keys = protocol.default_setting_keys(protocol.grid_plan(config, SMALL).configs())
    finite = [k for k in keys if np.isfinite(grid.grid["results"][k]["sharpe"])]
    assert grid.diagnostics["significance"]["method"] == method("grid", len(finite))
    headline = protocol.significance_metrics(grid.diagnostics)
    assert headline["sr0"] == grid.diagnostics["significance"]["expected_max_sharpe"] > 0
    assert headline["dsr_method"]["variance_source"] == "grid"
    # A family that already had a variance keeps its method: the grid does not replace it.
    again = protocol.run_sensitivity(panel, config, diagnostics=family.diagnostics, preregistration=pre,
                                     settings=SMALL)
    assert again.diagnostics["significance"]["method"] == method("trials", 2)


def test_grid_supplies_the_trial_variance():
    """R102: a DSR left unknown by the family is deflated by the grid's default-settings points before the verdict."""
    panel = _trend_panel(n=1100)
    config = DeploymentConfig(name="t2", template="sma_timing", members=("A", "B", "C"), start=259)
    pre = prereg.Preregistration(**PREREG)
    out = protocol.run_backtest(panel, config, preregistration=pre, settings=SMALL, full=False,
                                family_trials=protocol.FamilyTrials(n_trials=5))
    assert out.diagnostics["significance"]["dsr"] is None
    grid = protocol.run_sensitivity(panel, config, diagnostics=out.diagnostics, preregistration=pre, settings=SMALL)
    keys = protocol.default_setting_keys(protocol.grid_plan(config, SMALL).configs())
    expected = protocol.trial_variance(grid.grid["results"][k]["sharpe"] for k in keys)
    sig = grid.diagnostics["significance"]
    assert grid.diagnostics["trials"]["variance_source"] == "grid"
    assert grid.diagnostics["trials"]["trial_sharpe_variance"] == pytest.approx(expected)
    assert sig["dsr"] is not None and sig["trial_sharpe_variance"] == pytest.approx(expected)
    sr0 = metrics.expected_max_sharpe(5, expected / metrics.PERIODS_PER_YEAR)
    assert sig["dsr"] == pytest.approx(metrics.psr(sig["sharpe_period"], sr0, sig["n_obs"], sig["skew"],
                                                   sig["kurtosis"]))
    dsr_gate = next(g for g in grid.gate_results if g["name"] == "dsr")
    assert dsr_gate["value"] == sig["dsr"]
    # A family that already had a variance keeps it: the grid does not replace it.
    known = protocol.run_backtest(panel, config, preregistration=pre, settings=SMALL, full=False,
                                  family_trials=protocol.FamilyTrials(n_trials=5, sharpes=(0.1, 0.3)))
    again = protocol.run_sensitivity(panel, config, diagnostics=known.diagnostics, preregistration=pre,
                                     settings=SMALL)
    assert again.diagnostics["significance"] == known.diagnostics["significance"]


def test_pbo_leaves_out_cost_points():
    """R107: T1's buffer × cost-multiplier heatmap stays in the grid, not in the PBO matrix."""
    config = DeploymentConfig(name="t1", template="trend_ensemble", members=("A", "B", "C"), start=600)
    grid = protocol.grid_plan(config, SMALL)
    configs = grid.configs()
    keys = protocol.default_setting_keys(configs)
    costly = [k for k in configs if k not in keys]
    assert costly and all(configs[k]["settings"]["cost_multiplier"] != 1.0 for k in costly)
    rng = np.random.default_rng(11)
    returns = {k: rng.normal(0.0003, 0.01, 400) for k in configs}
    out = protocol.finish_sensitivity(grid, returns, cash=np.zeros(400), diagnostics={},
                                      thresholds=protocol.thresholds_from(None), family="trend", settings=SMALL)
    assert out.pbo["n_configs"] == len(keys) < len(configs)
    assert out.grid["n_run"] == len(configs)  # the heatmap and the plateau still read every point
    expected = pbo.cscv(np.column_stack([returns[k][1:] for k in keys]), n_blocks=SMALL.pbo_blocks).as_dict()["pbo"]
    assert out.pbo["pbo"] == pytest.approx(expected)


def test_leave_one_out_counts_a_flat_removal():
    """R105: a removal that runs but leaves a flat book is a Sharpe of 0 (the gate fails); a refused one is skipped."""
    panel = panel_from_closes(np.full((40, 3), 50.0), tickers=("A", "B", "C"))
    config = DeploymentConfig(name="t", template="sma_timing", members=("A", "B", "C"), start=5)
    seen = []

    def run(cfg, *, finite_only=True):
        seen.append(finite_only)
        if "A" not in cfg.members:
            return math.nan  # everything rode on A
        if "B" not in cfg.members:
            return None  # the template refuses this list
        return 0.8

    out = robustness._leave_one_out(panel, config, run, min_tickers=1)
    assert out["assets"] == {"A": 0.0, "C": 0.8} and out["flat"] == ["asset:A"] and out["skipped"] == ["asset:B"]
    assert out["min_sharpe"] == 0.0 and seen == [False, False, False]
    result = {g.name: g for g in gates.evaluate({"robustness": {"leave_one_out_min_sharpe": out["min_sharpe"]}},
                                                family="trend")}["leave_one_out"]
    assert result.applicable and not result.passed


@pytest.mark.asyncio
async def test_holdout_boundary_is_pinned(tmp_path, quant_db):
    """R104: a newer snapshot does not move the family's boundary; the holdout grows instead."""
    days, _, version_id, _ = await _world(tmp_path, quant_db)
    cutoff = days[-1 - research.HOLDOUT_SESSIONS]
    first = await _backtest(quant_db, tmp_path, version_id, mode="walk_forward")
    newer = uuid.uuid4()
    newer_days = _lake(tmp_path, newer, n=1400)
    await _snapshot(quant_db, newer, newer_days[-1])
    async with quant_db() as session:
        info = await research.load_version(session, version_id)
        window = await research.family_window(session, info)
    assert window == research.FamilyWindow(pin=cutoff, seen=cutoff)
    snapshot = research.SnapshotInfo(newer, newer_days[-1])
    unpinned = await asyncio.to_thread(research.prepare, tmp_path, snapshot, [info])
    assert unpinned.panel.session_date(unpinned.panel.n_sessions - 1) == newer_days[-1 - research.HOLDOUT_SESSIONS]

    second = await _backtest(quant_db, tmp_path, version_id, mode="walk_forward", snapshot_id=str(newer))
    async with quant_db() as session:
        runs = {r.id: r for r in (await session.scalars(select(QuantBacktestRun))).all()}
    assert runs[uuid.UUID(first["backtest_run_ids"][0])].end_date == cutoff
    assert runs[uuid.UUID(second["backtest_run_ids"][0])].end_date == cutoff  # cut at the pin, not 100 days later
    held = await _backtest(quant_db, tmp_path, version_id, mode="holdout", snapshot_id=str(newer))
    assert held["holdout_start"] == newer_days[newer_days.index(cutoff) + 1].isoformat()
    assert held["holdout_end"] == newer_days[-1].isoformat()


@pytest.mark.asyncio
async def test_holdout_refused_when_its_window_was_seen(tmp_path, quant_db):
    """R104: a family run that saw past the snapshot's last 756 sessions leaves no blind holdout."""
    days, snapshot_id, version_id, digest = await _world(tmp_path, quant_db)
    async with quant_db() as session:
        session.add(QuantBacktestRun(deployment_version_id=version_id, snapshot_id=snapshot_id, config_hash=digest,
                                     status="succeeded", end_date=days[-100], metrics={"sharpe": 0.4},
                                     finished_at=dt.datetime.now(dt.timezone.utc)))
        await session.commit()
    with pytest.raises(jobs.JobRejected) as refused:
        await _backtest(quant_db, tmp_path, version_id, mode="holdout")
    assert str(refused.value) == research.R_HOLDOUT_SEEN
    async with quant_db() as session:
        assert (await session.scalars(select(QuantHoldoutRun))).first() is None
