"""R17 (the registry: six templates) and R25's cash-like refusal for the trend templates.

The registry, the specs and the parameter models are plain data the API (PR 3)
will import, so the catalog must load without NumPy, Polars or DuckDB - checked
in a fresh interpreter. Strategy modules are imported lazily by
`registry.strategy`; only the trend ones are asserted here (the factor modules are
step 7c's).
"""

from __future__ import annotations

import datetime as dt
import json
import subprocess
import sys
from pathlib import Path

import numpy as np
import pytest
from pydantic import BaseModel, ValidationError

from server.models.quant._base import TEMPLATES as MODEL_TEMPLATES
from server.quant_worker.catalog import base, params, registry

ROOT = Path(__file__).resolve().parents[3]
TREND = ("trend_ensemble", "sma_timing", "momentum_rotation")
FACTOR = ("multi_factor", "conservative_formula", "residual_momentum")

# Intent §6: list bounds (min, max; None = unbounded), universe kind, schedule.
EXPECTED = {
    "trend_ensemble": ("T1", "trend", "list", 1, 50, "daily"),
    "sma_timing": ("T2", "trend", "list", 2, 30, "monthly"),
    "momentum_rotation": ("T3", "trend", "list", 4, 30, "monthly"),
    "multi_factor": ("F1", "factor", "rule_or_list", 50, None, "monthly"),
    "conservative_formula": ("F2", "factor", "rule", 0, 0, "quarterly"),
    "residual_momentum": ("F3", "factor", "rule_or_list", 50, None, "monthly"),
}


def test_six_templates():
    assert tuple(registry.TEMPLATES) == MODEL_TEMPLATES
    assert len(registry.TEMPLATES) == 6
    all_rules = []
    for key, spec in registry.TEMPLATES.items():
        label, family, kind, lo, hi, schedule = EXPECTED[key]
        assert (spec.key, spec.label, spec.family) == (key, label, family)
        assert spec.universe_kind == kind and kind in base.UNIVERSE_KINDS
        assert (spec.min_tickers, spec.max_tickers) == (lo, hi)
        assert spec.schedule == schedule and schedule in base.SCHEDULES
        assert spec.family in base.FAMILIES
        assert spec.warmup_sessions >= 252
        assert spec.module == f"server.quant_worker.catalog.{key}"
        assert spec.edge_source and spec.persists_because and spec.fails_when
        # A Pydantic model whose published defaults validate, and that refuses an unknown key.
        assert issubclass(spec.params_model, BaseModel) and params.PARAMS_MODELS[key] is spec.params_model
        defaults = registry.defaults(key)
        assert registry.validate_params(key, defaults) == spec.params_model()
        json.dumps(defaults)
        with pytest.raises(ValidationError):
            registry.validate_params(key, {"no_such_field": 1})
        # Exactly three optional rules, X1/X2/Q1, each a boolean field that is off by default.
        assert [r.id for r in spec.optional_rules] == ["X1", "X2", "Q1"]
        for rule in spec.optional_rules:
            assert spec.params_model.model_fields[rule.param].annotation is bool
            assert defaults[rule.param] is False
            all_rules.append((key, rule.id))
        assert registry.enabled_optional_rules(key, {}) == ()
        assert registry.changed_from_default(key, {}) == ()
        assert registry.changed_from_default(key, defaults) == ()
        # Turning a rule on is a change from the default, and names that rule.
        first = spec.optional_rules[0]
        assert registry.changed_from_default(key, {first.param: True}) == (first.param,)
        assert registry.enabled_optional_rules(key, {first.param: True}) == ("X1",)
    assert len(all_rules) == 18 and len(set(all_rules)) == 18
    # Trend templates refuse cash-like members; only T1 and F1 have a backtest-only short variant.
    assert [s.refuses_cash_like for s in registry.TEMPLATES.values()] == [True, True, True, False, False, False]
    assert {k for k, s in registry.TEMPLATES.items() if s.backtest_only_short} == {"trend_ensemble", "multi_factor"}
    # A changed default is recorded (it is a trial, §6), including several at once.
    assert registry.changed_from_default("momentum_rotation", {"top_k": 2, "tranches": 4}) == ("top_k", "tranches")
    with pytest.raises(ValueError, match="unknown template"):
        registry.spec("nope")


def test_catalog_imports_no_numerics():
    script = (
        "import json, sys\n"
        "import server.quant_worker.catalog.registry, server.quant_worker.catalog.params\n"
        "print(json.dumps(sorted(m for m in ('numpy', 'polars', 'duckdb') if m in sys.modules)))\n"
    )
    result = subprocess.run([sys.executable, "-c", script], cwd=ROOT, capture_output=True, text=True, timeout=120,
                            env={"PYTHONPATH": str(ROOT), "PATH": "/usr/bin:/bin"})
    assert result.returncode == 0, result.stderr
    assert json.loads(result.stdout.strip().splitlines()[-1]) == []


@pytest.mark.parametrize("key", TREND)
def test_trend_strategies_load(key):
    strategy = registry.strategy(key)
    assert strategy.spec is registry.TEMPLATES[key]
    assert callable(strategy.signal_days) and callable(strategy.targets)


# --- R25 -----------------------------------------------------------------------------------------------------


def test_cash_like_refused():
    kinds = ("equity", "cash", "bond", "cash")
    tickers = ("SPY", "BIL", "IEF", "SHV")
    for key in TREND:
        assert registry.refused_members(key, kinds) == (1, 3)
        with pytest.raises(ValueError, match="BIL, SHV"):
            registry.validate_members(key, tickers, kinds)
        registry.validate_members(key, ("SPY", "IEF"), ("equity", "bond"))
    for key in FACTOR:
        assert registry.refused_members(key, kinds) == ()
        registry.validate_members(key, tickers, kinds)

    # And if one reaches a trend strategy anyway, it is never given a weight - even as the
    # strongest trend in the list.
    from server.quant_worker.catalog import primitives as A0
    from server.quant_worker.catalog.context import SignalContext, panel_from_closes

    def run(key, panel, t, held=None):
        n = panel.n_symbols
        ctx = SignalContext(panel, t, np.arange(n), np.zeros(n) if held is None else np.asarray(held),
                            np.zeros(t + 1), {})
        return registry.strategy(key).targets(ctx, registry.spec(key).params_model())

    # T1: two identical uptrends, the second labelled cash.
    line = 1000.0 + np.arange(520.0)
    t1 = run("trend_ensemble", panel_from_closes(np.column_stack([line, line]), asset_class=("equity", "cash")),
             511, held=[0.0, 0.3])
    assert t1.weights[0] > 0 and t1.weights[1] == 0.0 and np.isnan(t1.signal[1])

    # T2: monthly sessions to Feb 2001; the cash-like column rises fastest.
    days, day = [], dt.date(2000, 1, 3)
    while day <= dt.date(2001, 3, 9):
        if day.weekday() < 5:
            days.append(day)
        day += dt.timedelta(days=1)
    k = np.array([(d.year - 2000) * 12 + d.month - 1 for d in days], dtype=float)
    monthly = np.column_stack([100 + 0.2 * k, 100 + 0.5 * k])
    t2_panel = panel_from_closes(monthly, sessions=np.array(days, dtype="datetime64[D]"),
                                 asset_class=("equity", "cash"))
    t = int(A0.month_end_indices(t2_panel)[13])
    t2 = run("sma_timing", t2_panel, t, held=[0.0, 0.5])
    assert t2.weights[0] == 1.0 and t2.weights[1] == 0.0  # N excludes the cash-like member

    # T3: seven members, the cash-like one with the best score; K = 3 <= floor(6/2).
    rng = np.arange(400.0)
    closes = np.column_stack([100 * (1 + g) ** (rng / 252) for g in (0.3, 0.2, 0.1, 0.05, -0.1, -0.2, 0.9)])
    t3_panel = panel_from_closes(closes, asset_class=("equity",) * 6 + ("cash",))
    t3 = run("momentum_rotation", t3_panel, int(A0.month_end_indices(t3_panel)[-2]))
    assert t3.weights[6] == 0.0
    np.testing.assert_allclose(t3.weights[:6], [1 / 3, 1 / 3, 1 / 3, 0, 0, 0])


# --- Follow-up 2026-12-14: the review's catalog fixes (R103, R106, R109) -------------------------------------------


def _split_panel():
    """Two sessions before a 2:1 split and two after, on the vendor's split-adjusted basis."""
    from server.quant_worker.catalog.context import panel_from_closes

    split_close = np.array([[50.0], [50.0], [50.0], [50.0]])  # SEP `close`: split-adjusted
    volume = np.array([[2e6], [2e6], [2e6], [2e6]])  # SEP `volume`: split-adjusted shares
    panel = panel_from_closes(split_close, volume=volume)
    panel.close_unadj = np.array([[100.0], [100.0], [50.0], [50.0]])  # as traded: halved by the split
    panel.close_split = split_close
    return panel


def test_dollar_volume_ignores_a_later_split():
    """R103: dollars traded before the split are the same $100M a day as after it (close × volume on one basis)."""
    from server.quant_worker.catalog import primitives

    panel = _split_panel()
    assert primitives.dollar_volume(panel)[:, 0].tolist() == [1e8] * 4
    # The old basis - the as-traded close × split-adjusted volume - doubled the pre-split sessions.
    assert (panel.close_unadj * panel.volume)[:2, 0].tolist() == [2e8, 2e8]
    # A synthetic panel (no `close_split`) uses its adjusted close.
    plain = _split_panel()
    plain.close_split = None
    plain.cache.clear()
    assert primitives.dollar_volume(plain)[:, 0].tolist() == [1e8] * 4


def test_median_dollar_volume_counts_missing_bars_as_zero():
    """R106: a session with no bar is $0 in the median (pit's rule); no bar at all stays NaN."""
    from server.quant_worker.catalog import primitives
    from server.quant_worker.catalog.context import panel_from_closes

    close = np.full((10, 3), 10.0)
    close[:7, 0] = np.nan  # 3 bars in 10 sessions
    close[:, 2] = np.nan  # none
    panel = panel_from_closes(close, volume=np.full((10, 3), 1e6))
    out = primitives.median_dollar_volume(panel, 9, window=10)
    assert out[0] == 0.0  # median of seven zeros and three $10M sessions
    assert out[1] == 1e7 and np.isnan(out[2])


def test_delisted_on_its_last_bar():
    """R109: DELISTED from the last bar on (A0's "≤ t"), not only after it."""
    from server.quant_worker.catalog import primitives
    from server.quant_worker.catalog.context import DELISTED, NEVER, OK, panel_from_closes

    panel = panel_from_closes(np.full((10, 2), 10.0))
    panel.delist_idx = np.array([6, NEVER], dtype=np.int64)
    assert primitives.status(panel, 5).tolist() == [OK, OK]
    assert primitives.status(panel, 6)[0] == DELISTED and primitives.status(panel, 7)[0] == DELISTED
    assert primitives.status(panel, 9)[1] == OK
