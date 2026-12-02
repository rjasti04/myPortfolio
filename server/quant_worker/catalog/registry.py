"""The registry: exactly six templates (R17), the `portal_vendors.py` pattern.

Importable without NumPy: the specs and parameter models are plain data, and
`strategy()` imports a template's numerics only when the worker asks for them.
"""

from __future__ import annotations

import hashlib
import importlib
import json
from typing import Any, Mapping, Optional, Sequence

from server.quant_worker.catalog import params as P
from server.quant_worker.catalog.base import OptionalRule, Strategy, TemplateSpec

_R = OptionalRule

TEMPLATES: dict[str, TemplateSpec] = {
    spec.key: spec
    for spec in (
        TemplateSpec(
            key="trend_ensemble", label="T1", name="Trend ensemble", family="trend",
            universe_kind="list", min_tickers=1, max_tickers=50, schedule="daily", warmup_sessions=512,
            params_model=P.TrendEnsembleParams,
            optional_rules=(
                _R("X1", "x1_vol_brake", "Asymmetric vol brake",
                   "Scale every target by σ_tgt/σ20 when the 20-session vol exceeds 1.5×σ_tgt; restore once the 63-session vol is back"),
                _R("X2", "x2_fast_veto", "Fast-rule veto",
                   "Cap a long at half its base position when EWMAC(16,64) and BO(40) are both <= 0"),
                _R("Q1", "q1_dead_zone", "Forecast dead zone",
                   "No new position or increase unless |F| >= the dead zone; reductions always allowed"),
            ),
            edge_source="Time-series momentum: slow diffusion of macro news, underreaction, herding and flows that do not maximise profit.",
            persists_because="Returns arrive in rare bursts between multi-year droughts that drive capital out, so capacity is never saturated when it pays.",
            fails_when="Trendless or mean-reverting markets; V-reversals; slow choppy bears.",
            module="server.quant_worker.catalog.trend_ensemble",
            refuses_cash_like=True, backtest_only_short=True,
        ),
        TemplateSpec(
            key="sma_timing", label="T2", name="SMA timing", family="trend",
            universe_kind="list", min_tickers=2, max_tickers=30, schedule="monthly", warmup_sessions=252,
            params_model=P.SmaTimingParams,
            optional_rules=(
                _R("X1", "x1_weekly_exit", "Weekly exit check",
                   "Evaluate the rule at each week's last session for exits only; entries stay monthly"),
                _R("X2", "x2_atr_stop", "ATR trailing stop",
                   "Exit if the close falls below the highest close since entry minus k×ATR; re-enter only at a month-end that is on"),
                _R("Q1", "q1_band", "Hysteresis band",
                   "Enter only above the average by the band, exit only below it by the band"),
            ),
            edge_source="Volatility clustering: below-average regimes have high vol and low Sharpe, so stepping aside improves risk-adjusted return.",
            persists_because="It lags buy-and-hold in long bull markets and whipsaw years drive investors out.",
            fails_when="Whipsaw around the average; crashes inside a month.",
            module="server.quant_worker.catalog.sma_timing",
            refuses_cash_like=True,
        ),
        TemplateSpec(
            key="momentum_rotation", label="T3", name="Momentum rotation", family="trend",
            universe_kind="list", min_tickers=4, max_tickers=30, schedule="monthly", warmup_sessions=252,
            params_model=P.MomentumRotationParams,
            optional_rules=(
                _R("X1", "x1_slot_crash", "Slot crash exit",
                   "Move a slot to safe when its return since the rebalance is below -2·σ*·√(n/252)"),
                _R("X2", "x2_weekly_filter", "Weekly fast absolute filter",
                   "At each week-end, a holding whose 63-day return trails cash moves to safe"),
                _R("Q1", "q1_consistency", "Consistency filter",
                   "A candidate enters only if every window beats cash"),
            ),
            edge_source="Cross-asset momentum with an absolute filter: slow allocation committees and lagged performance chasing.",
            persists_because="Benchmarked capital cannot concentrate in three asset classes or sectors - tracking error is career risk.",
            fails_when="Turning points; concentration in three holdings.",
            module="server.quant_worker.catalog.momentum_rotation",
            refuses_cash_like=True,
        ),
        TemplateSpec(
            key="multi_factor", label="F1", name="Multi-factor", family="factor",
            universe_kind="rule_or_list", min_tickers=50, max_tickers=None, schedule="monthly", warmup_sessions=252,
            params_model=P.MultiFactorParams,
            optional_rules=(
                _R("X1", "x1_idio_crash", "Idiosyncratic crash exit",
                   "Sell when the 21-session sector-relative return is below -3·σ_idio·√(21/252)"),
                _R("X2", "x2_vol_managed", "Volatility-managed exposure",
                   "Exposure min(1, σ_ref/σ_21); restore when the 63-day vol <= σ_ref"),
                _R("Q1", "q1_deal_pinned", "Deal-pinned filter",
                   "Exclude a stock whose 21-day vol < 0.3× its 252-day vol and |21-day return| < 2%"),
            ),
            edge_source="Value, momentum, profitability/investment and low volatility: risk compensation, underreaction and leverage constraints.",
            persists_because="Much of the return is in the costly short leg; tracking-error budgets and long factor droughts force capitulation.",
            fails_when="Growth bubbles, junk rallies, risk-on rallies, rate shocks.",
            module="server.quant_worker.catalog.multi_factor",
            backtest_only_short=True,
        ),
        TemplateSpec(
            key="conservative_formula", label="F2", name="Conservative formula", family="factor",
            universe_kind="rule", min_tickers=0, max_tickers=0, schedule="quarterly", warmup_sessions=630,
            params_model=P.ConservativeFormulaParams,
            optional_rules=(
                _R("X1", "x1_idio_crash", "Idiosyncratic crash exit", "As F1 X1"),
                _R("X2", "x2_sector_drawdown", "Sector relative-drawdown cap",
                   "Cut a sector trailing the cap-weighted universe by > 15% over 63 sessions to its universe weight"),
                _R("Q1", "q1_payout_coverage", "Payout-coverage filter",
                   "Exclude if TTM payouts > 1.5× TTM free cash flow, or FCF <= 0 with a positive payout"),
            ),
            edge_source="Low volatility, net payout yield and momentum: leverage constraints, lottery preferences, capital discipline.",
            persists_because="A 100-stock low-vol book has high tracking error and lags speculative rallies, so benchmarked capital cannot hold it at scale.",
            fails_when="Speculative rallies, mega-cap tech leadership, rate shocks to bond proxies.",
            module="server.quant_worker.catalog.conservative_formula",
        ),
        TemplateSpec(
            key="residual_momentum", label="F3", name="Residual momentum", family="factor",
            universe_kind="rule_or_list", min_tickers=50, max_tickers=None, schedule="monthly", warmup_sessions=630,
            params_model=P.ResidualMomentumParams,
            optional_rules=(
                _R("X1", "x1_vol_scaling", "Momentum vol scaling",
                   "Exposure min(1, 0.12/σ_126) on the deployment's own returns"),
                _R("X2", "x2_panic_brake", "Panic-state brake",
                   "Cap exposure at 50% while the universe's 24-month return < 0 and its 21-day vol is above its 10-year 90th percentile"),
                _R("Q1", "q1_info_continuity", "Information-continuity filter",
                   "Require >= 7 of the 11 residual months to share the score's sign"),
            ),
            edge_source="Firm-specific momentum: underreaction to firm news, isolated from the factor moves that cause momentum crashes.",
            persists_because="Less known and less crowded than raw momentum, and it needs regression infrastructure.",
            fails_when="Violent junk rallies (milder than raw momentum); thin post-2011 evidence.",
            module="server.quant_worker.catalog.residual_momentum",
        ),
    )
}

assert tuple(TEMPLATES) == tuple(P.PARAMS_MODELS), "one parameter model per template, same order"


def spec(key: str) -> TemplateSpec:
    try:
        return TEMPLATES[key]
    except KeyError:
        raise ValueError(f"unknown template {key!r}") from None


def defaults(key: str) -> dict[str, Any]:
    """The template's published defaults, as plain JSON-able values."""
    return spec(key).params_model().model_dump(mode="json")


def validate_params(key: str, values: Mapping[str, Any] | None):
    """The template's parameter model built from `values` (missing keys take their defaults).

    Raises `pydantic.ValidationError` on an unknown key or an out-of-bounds value."""
    return spec(key).params_model.model_validate(dict(values or {}))


def _canonical(value: Any) -> bytes:
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False, allow_nan=False).encode("utf-8")


def config_hash(template: str, params: Optional[Mapping[str, Any]], tickers: Optional[Sequence[str]], universe: Any) -> str:
    """sha256 hex of the canonical JSON of (template, params, tickers, universe) - the bytes the
    API stores in `deployment_versions.config_hash` and the simulator stamps on a run (R81, A2:
    one definition, here, so the two can never drift).

    Canonical: `params` validated with every default applied (so `{}` and the
    published defaults hash alike), `tickers` sorted, keys sorted, no
    whitespace, UTF-8, NaN refused."""
    model = validate_params(template, params)
    payload = {
        "template": template,
        "params": model.model_dump(mode="json"),
        "tickers": sorted(str(t) for t in (tickers or ())),
        "universe": universe,
    }
    return hashlib.sha256(_canonical(payload)).hexdigest()


def changed_from_default(key: str, values: Mapping[str, Any] | None) -> tuple[str, ...]:
    """Fields set away from their published default - each one makes the run a trial (§6)."""
    model = validate_params(key, values)
    base = spec(key).params_model()
    return tuple(name for name in type(model).model_fields if getattr(model, name) != getattr(base, name))


def enabled_optional_rules(key: str, values: Mapping[str, Any] | None) -> tuple[str, ...]:
    model = validate_params(key, values)
    return tuple(rule.id for rule in spec(key).optional_rules if getattr(model, rule.param))


CASH_LIKE = "cash"


def refused_members(key: str, asset_classes: Sequence[str]) -> tuple[int, ...]:
    """Positions in `asset_classes` the template refuses: cash-like ETFs for the trend
    templates (§8, R25) - a T-bill fund has no trend to follow and its σ* sits on the
    vol floor, so it would soak up the risk budget. Empty for the factor templates."""
    if not spec(key).refuses_cash_like:
        return ()
    return tuple(i for i, kind in enumerate(asset_classes) if kind == CASH_LIKE)


def validate_members(key: str, tickers: Sequence[str], asset_classes: Sequence[str]) -> None:
    """Raise ValueError naming every refused ticker (the simulator calls this before a run)."""
    refused = refused_members(key, asset_classes)
    if refused:
        names = ", ".join(tickers[i] for i in refused)
        raise ValueError(f"{key} refuses cash-like tickers: {names}")


def strategy(key: str) -> Strategy:
    """The template's strategy object (worker only: this imports NumPy)."""
    module = importlib.import_module(spec(key).module)
    return module.STRATEGY
