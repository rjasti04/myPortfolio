"""The B2 robustness stresses (intent B2 "Robustness", B1 rows 3, 4, 6, 8; R34).

Each stress re-simulates the deployment on the same panel and window with one
setting changed, and reports its net Sharpe in excess of cash (the main run's
measure):

- **Execution lag** 1 / 2 / 5 / 10 sessions (`DeploymentConfig.lag`).
  `lag2_sharpe_ratio` = Sharpe(lag 2) / Sharpe(lag 1) - None (which fails the
  gate) when the lag-1 Sharpe is not positive.
- **Costs** ×1 / ×2 / ×3 the run's cost multiplier. `sharpe_cost_2x`.
- **Delisting** −30% (the default rule, `fills.delisting_exit_price`) and the
  −50% stress (`delisting_stress=True`); skipped (= the main run) when no
  column of the panel delists.
- **Fundamentals lag** 1 / 3 / 10 sessions (factor templates, the
  `fundamentals_lag` parameter).
- **Ex-sector-neutral** (B1 row 8, factor templates): F1 with `sector_neutral`
  flipped; F2 with the other `sector_cap` variant (both are reported, A5). F3
  has no sector-neutral switch and is not stressed here.
- **Leave-one-out** (trend templates): every single ticker removed, then every
  asset class removed (when the list has more than one class). A removal that
  leaves fewer tickers than the template's minimum, or that the template
  refuses (e.g. T3's `top_k <= floor(n/2)`), is listed under `skipped`, not
  run. A removal that runs but leaves a flat book (a non-finite Sharpe) counts
  as 0.0 and is listed under `flat` (R105): losing the strategy to one removal
  is exactly what the gate is for. `leave_one_out_min_sharpe` is the minimum over what ran - None, which
  fails the gate, when nothing could run (a one-ticker list cannot show that
  no single removal flips its Sharpe).
- **80% subsamples** (factor templates): `subsample_draws` (200) seeded random
  draws of `round(0.8·n)` of the candidate columns (the ticker list, or every
  common stock of a rule-universe panel), each run as the deployment's list.
  `subsample_positive_share` = share with Sharpe > 0.

- **Drawdown ladder** (§10, every template): the run again with the §10
  ladder alone (`LADDER_ONLY`), against the strategy alone; `keep` is False
  when the ladder lowers Calmar or lengthens the longest time under water -
  §10's rule for dropping it. Reported, not a gate.

A variant that raises ValueError (a configuration the template refuses) is
recorded as not runnable; its Sharpe is absent rather than invented.
"""

from __future__ import annotations

import dataclasses
import math
from typing import Any, Callable, Optional, Sequence

import numpy as np

from server.quant_worker.alloc.thresholds import Thresholds
from server.quant_worker.catalog import registry
from server.quant_worker.catalog.context import NEVER, Panel
from server.quant_worker.engine import metrics
from server.quant_worker.engine.result import SimResult
from server.quant_worker.engine.simulator import DeploymentConfig, simulate
from server.quant_worker.engine.validation.benchmarks import cash_returns

LAGS = (1, 2, 5, 10)
COST_MULTIPLIERS = (1.0, 2.0, 3.0)
FUNDAMENTALS_LAGS = (1, 3, 10)
SUBSAMPLE_DRAWS = 200
SUBSAMPLE_FRACTION = 0.8
NOT_RUNNABLE = "not runnable for this configuration"


def net_excess_sharpe(result: SimResult, cash: np.ndarray) -> float:
    return metrics.sharpe(np.asarray(result.returns, dtype=float)[1:] - cash[1:])


def _runner(panel: Panel, cash: np.ndarray, strategy) -> Callable[..., Optional[float]]:
    """None when the configuration is refused (`ValueError`); a non-finite Sharpe is None too,
    unless `finite_only=False`, which returns it as NaN (leave-one-out's flat book, R105)."""
    def run(config: DeploymentConfig, *, finite_only: bool = True) -> Optional[float]:
        try:
            value = net_excess_sharpe(simulate(panel, config, strategy=strategy), cash)
        except ValueError:
            return None
        if math.isfinite(value):
            return value
        return None if finite_only else math.nan
    return run


def _with_params(config: DeploymentConfig, **changes: Any) -> Optional[DeploymentConfig]:
    try:
        return dataclasses.replace(config, params={**dict(config.params), **changes})
    except ValueError:  # pydantic's ValidationError is a ValueError
        return None


def _candidate_columns(panel: Panel, config: DeploymentConfig) -> np.ndarray:
    if config.members is not None:
        return np.array([panel.column(t) for t in config.members], dtype=np.int64)
    stocks = panel.common_stock if panel.common_stock is not None else ~np.asarray(panel.is_etf, dtype=bool)
    return np.nonzero(np.asarray(stocks, dtype=bool))[0]


def robustness(panel: Panel, config: DeploymentConfig, base: SimResult, *, strategy=None, seed: int = 0,
               lags: Sequence[int] = LAGS, cost_multipliers: Sequence[float] = COST_MULTIPLIERS,
               fundamentals_lags: Sequence[int] = FUNDAMENTALS_LAGS, subsample_draws: int = SUBSAMPLE_DRAWS,
               subsample_fraction: float = SUBSAMPLE_FRACTION) -> dict[str, Any]:
    """`diagnostics["robustness"]` for one run (module docstring). `base` is the main run of `config`."""
    spec = registry.spec(config.template)
    cash = cash_returns(panel, base.start, base.end)
    run = _runner(panel, cash, strategy)
    base_sharpe = net_excess_sharpe(base, cash)
    base_value = base_sharpe if math.isfinite(base_sharpe) else None
    out: dict[str, Any] = {"base_sharpe": base_value, "family": spec.family}

    lag_table = {str(lag): base_value if lag == config.lag else run(dataclasses.replace(config, lag=lag))
                 for lag in lags}
    out["execution_lag"] = lag_table
    one, two = lag_table.get("1"), lag_table.get("2")
    out["lag2_sharpe_ratio"] = two / one if one is not None and two is not None and one > 0 else None

    cost_table = {f"{m:g}": base_value if m == 1.0 else run(dataclasses.replace(
        config, cost_multiplier=config.cost_multiplier * m)) for m in cost_multipliers}
    out["costs"] = cost_table
    out["sharpe_cost_2x"] = cost_table.get("2")

    delists = bool(np.any(np.asarray(panel.delist_idx) != NEVER))
    stressed = (run(dataclasses.replace(config, delisting_stress=not config.delisting_stress)) if delists
                else base_value)
    out["delisting"] = {"-30%": base_value if not config.delisting_stress else stressed,
                        "-50%": stressed if not config.delisting_stress else base_value,
                        "panel_has_delistings": delists}

    if spec.family == "factor":
        params = registry.validate_params(config.template, config.params)
        current = int(params.fundamentals_lag)
        table = {}
        for lag in fundamentals_lags:
            if lag == current:
                table[str(lag)] = base_value
                continue
            variant = _with_params(config, fundamentals_lag=int(lag))
            table[str(lag)] = None if variant is None else run(variant)
        out["fundamentals_lag"] = table
        out["sector_neutral"] = _sector_variants(config, params, run, base_value)
        out["subsamples"] = _subsamples(panel, config, run, seed, subsample_draws, subsample_fraction)
        out["subsample_positive_share"] = out["subsamples"]["positive_share"]
        out["leave_one_out"] = {"applicable": False}
        out["leave_one_out_min_sharpe"] = None
    else:
        out["leave_one_out"] = _leave_one_out(panel, config, run, spec.min_tickers)
        out["leave_one_out_min_sharpe"] = out["leave_one_out"]["min_sharpe"]
        out["subsamples"] = {"applicable": False}
        out["subsample_positive_share"] = None
    out["drawdown_ladder"] = _ladder(panel, config, base, strategy)
    return metrics.jsonable(out)


# The ladder alone (§10): the other §10 rules are owner settings, not part of this comparison.
LADDER_ONLY = Thresholds(drawdown_ladder=True, daily_loss_pct=None, vol_scaling=False)


def _path_stats(result: SimResult) -> dict[str, Optional[float]]:
    r = np.asarray(result.returns, dtype=float)[1:]
    calmar = metrics.calmar(r)
    return {"calmar": calmar if math.isfinite(calmar) else None,
            "longest_underwater": int(metrics.longest_underwater(metrics.wealth(r)))}


def _ladder(panel: Panel, config: DeploymentConfig, base: SimResult, strategy) -> dict[str, Any]:
    """§10: "the ladder is itself a rule with parameters: backtested with and without, and
    dropped if it worsens Calmar or time under water". `without` is the strategy alone (the
    research run applies no threshold); `keep` is False when the ladder lowers Calmar or
    lengthens the longest time under water."""
    without = base if config.thresholds is None else simulate(panel, dataclasses.replace(config, thresholds=None),
                                                               strategy=strategy)
    try:
        with_ladder = simulate(panel, dataclasses.replace(config, thresholds=LADDER_ONLY), strategy=strategy)
    except ValueError:
        return {"applicable": False, "note": NOT_RUNNABLE}
    off, on = _path_stats(without), _path_stats(with_ladder)
    worse_calmar = off["calmar"] is not None and (on["calmar"] is None or on["calmar"] < off["calmar"])
    longer = on["longest_underwater"] > off["longest_underwater"]
    return {"applicable": True, "without": off, "with": on, "keep": not (worse_calmar or longer)}


def _sector_variants(config: DeploymentConfig, params: Any, run, base_value: Optional[float]) -> dict[str, Any]:
    if config.template == "multi_factor":
        variants = {"sector_neutral": not params.sector_neutral}
    elif config.template == "conservative_formula":
        variants = {"sector_cap": "capweight_plus" if params.sector_cap == "none" else "none"}
    else:
        return {"applicable": False}
    variant = _with_params(config, **variants)
    sharpe = None if variant is None else run(variant)
    gap = None if sharpe is None or base_value is None else base_value - sharpe
    return {"applicable": True, "variant": variants, "base_sharpe": base_value, "sharpe": sharpe, "gap": gap}


def _leave_one_out(panel: Panel, config: DeploymentConfig, run, min_tickers: int) -> dict[str, Any]:
    if config.members is None:
        return {"applicable": False, "assets": {}, "asset_classes": {}, "skipped": [], "flat": [], "min_sharpe": None}
    members = list(config.members)
    assets: dict[str, Optional[float]] = {}
    classes: dict[str, Optional[float]] = {}
    skipped: list[str] = []
    flat: list[str] = []

    def remove(label: str, rest: tuple[str, ...], into: dict[str, Optional[float]], key: str) -> None:
        if len(rest) < max(1, min_tickers):
            skipped.append(label)
            return
        value = run(dataclasses.replace(config, members=rest), finite_only=False)
        if value is None:  # refused by the template
            skipped.append(label)
        elif not math.isfinite(value):  # ran, and left a book with no variance: no edge (R105)
            flat.append(label)
            into[key] = 0.0
        else:
            into[key] = value

    for ticker in members:
        remove(f"asset:{ticker}", tuple(t for t in members if t != ticker), assets, ticker)
    labels = {t: panel.asset_class[panel.column(t)] for t in members}
    if len(set(labels.values())) > 1:
        for label in sorted(set(labels.values())):
            remove(f"class:{label}", tuple(t for t in members if labels[t] != label), classes, label)
    values = list(assets.values()) + list(classes.values())
    return {"applicable": True, "assets": assets, "asset_classes": classes, "skipped": skipped, "flat": flat,
            "min_sharpe": float(min(values)) if values else None}


def _subsamples(panel: Panel, config: DeploymentConfig, run, seed: int, draws: int, fraction: float) -> dict[str, Any]:
    candidates = _candidate_columns(panel, config)
    k = max(1, int(round(fraction * candidates.size)))
    rng = np.random.default_rng(seed)
    sharpes: list[Optional[float]] = []
    for _ in range(int(draws)):
        cols = np.sort(rng.choice(candidates, size=k, replace=False)) if candidates.size else candidates
        members = tuple(panel.tickers[c] for c in cols)
        sharpes.append(run(dataclasses.replace(config, members=members)) if members else None)
    ran = [s for s in sharpes if s is not None]
    return {"applicable": True, "draws": int(draws), "fraction": fraction, "size": k, "seed": seed,
            "sharpes": sharpes, "n_ran": len(ran),
            "positive_share": (sum(1 for s in sharpes if s is not None and s > 0) / len(sharpes)) if sharpes else None}
