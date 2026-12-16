"""The validation protocol: one backtest through every B2 section, then the B3 grid (intent §7, B2, B3).

Pure computation (no I/O); `engine/research.py` wraps it in jobs.

**`run_backtest`** - the backtest job's half:

1. the main simulation of the version on the visible window (the research job
   builds the panel so the hidden holdout is not in it, R38);
2. benchmarks (`benchmarks.py`, R39) - which also supply the equity, 60/40,
   template and four-factor inputs - and `metrics.diagnostics(...)` with the
   cash series, the panel's closes (signal diagnostics), the asset classes and
   the trial family's N and trial-Sharpe variance - the family's other Sharpes
   and this run's own (DSR, R29/R30, R102);
3. walk-forward (`walkforward.py`), robustness (`robustness.py`, R34) and
   placebos (`placebos.py`, R33) - the last two skipped with `full=False`
   (the `walk_forward` job mode);
4. `gates.evaluate` with the thresholds of the version's pre-registration
   (R37): the sensitivity and PBO gates - and the DSR while its variance
   waits for the grid - are `pending` here because their inputs do not exist
   yet (`provisional_pending`, R133), as are the robustness and placebo gates
   of a walk-forward run, which never computes them. The stored gate results
   are provisional and the verdict is left for the grid.

**The grid** - the sensitivity job's half, in resumable pieces: `grid_plan`
(`sensitivity.build_grid` around the version's parameters), `run_point` (one
distinct configuration's daily net returns), then `finish_sensitivity`: the
plateau reading (`sensitivity.evaluate_plateau` with the pre-registered
plateau thresholds) as `diagnostics["sensitivity"]`, PBO by CSCV over the
grid's (T × configs) matrix of daily net excess returns at the default run
settings (the cost-multiplier points are a stress, not a trial: R107) as
`diagnostics["pbo"]` (`PboResult.as_dict()`), the DSR re-deflated from the same
points' Sharpes when the family left it unknown (R102, `grid_deflation`), the
final `gates.evaluate` and `gates.verdict`. `run_sensitivity` runs the whole grid in one call.

Every run records how its DSR was deflated as `significance.method` (`dsr_method`, R124):
the method's version, where the trial-Sharpe variance came from and how many Sharpes it
was taken over; `significance_metrics` copies it, SR0 and the variance into the headline
metrics the console prints.

Work is shared where it can be: every point of a grid runs on the same `Panel`
object, so the causal arrays the simulator and the templates memoise (marks,
returns, σ*, rule raws, month ends) are computed once; points that land on the
same parameters and settings share one `config_key` and run once
(`SensitivityGrid.configs()`); the robustness and placebo runs reuse the main
run wherever a stress equals it.

Job-scale defaults are the intent's numbers (`JOB_SETTINGS`: 10,000 bootstrap
paths, 1,000 random-signal portfolios, 200 subsamples, 200 joint draws);
tests pass a smaller `ProtocolSettings`. Every diagnostics value is plain JSON
(`metrics.jsonable`).
"""

from __future__ import annotations

import dataclasses
import math
from dataclasses import dataclass, field
from typing import Any, Iterable, Mapping, Optional, Sequence

import numpy as np

from server.quant_worker.catalog import registry
from server.quant_worker.catalog.context import Panel
from server.quant_worker.catalog.preregistration import Preregistration
from server.quant_worker.engine import metrics
from server.quant_worker.engine.result import SimResult
from server.quant_worker.engine.simulator import DeploymentConfig, simulate
from server.quant_worker.engine.validation import benchmarks, gates, pbo, placebos, robustness, sensitivity, walkforward


@dataclass(frozen=True)
class ProtocolSettings:
    bootstrap_paths: int = 10_000
    mean_block: int = 20
    random_portfolios: int = placebos.N_PORTFOLIOS
    placebo_block: int = placebos.BLOCK
    lags: tuple[int, ...] = robustness.LAGS
    cost_multipliers: tuple[float, ...] = robustness.COST_MULTIPLIERS
    fundamentals_lags: tuple[int, ...] = robustness.FUNDAMENTALS_LAGS
    subsample_draws: int = robustness.SUBSAMPLE_DRAWS
    subsample_fraction: float = robustness.SUBSAMPLE_FRACTION
    walkforward_warmup: int = walkforward.WARMUP_SESSIONS
    walkforward_test: int = walkforward.TEST_SESSIONS
    n_joint: int = sensitivity.JOINT_DRAWS
    pbo_blocks: int = pbo.DEFAULT_BLOCKS
    seed: int = 0


JOB_SETTINGS = ProtocolSettings()


@dataclass(frozen=True)
class FamilyTrials:
    """The DSR inputs from the version's trial family (R30; `research.family_trials`).

    `sharpes` are the latest stored Sharpes of the family's *other* distinct config hashes;
    the run in hand adds its own (`variance_with`, R102). A `trial_sharpe_variance` given
    directly is used as it is (`variance_source` "declared")."""

    n_trials: int = 1
    trial_sharpe_variance: Optional[float] = None
    family_key: Optional[str] = None
    detail: Mapping[str, Any] = field(default_factory=dict)
    sharpes: tuple[float, ...] = ()

    def variance_with(self, own_sharpe: Optional[float]) -> tuple[Optional[float], Optional[str]]:
        """(variance of annual Sharpes, its source): "declared", "trials" (ddof 1 over the
        family's Sharpes and the run's own), or (None, None) below two finite values."""
        if self.trial_sharpe_variance is not None:
            return float(self.trial_sharpe_variance), "declared"
        variance = trial_variance((*self.sharpes, own_sharpe))
        return (variance, "trials") if variance is not None else (None, None)

    def variance_count(self, own_sharpe: Optional[float]) -> Optional[int]:
        """How many Sharpes `variance_with` takes its variance over (None when declared)."""
        if self.trial_sharpe_variance is not None:
            return None
        return len(_finite((*self.sharpes, own_sharpe)))


def _finite(sharpes: Iterable[Optional[float]]) -> list[float]:
    return [float(s) for s in sharpes if s is not None and math.isfinite(float(s))]


def trial_variance(sharpes: Iterable[Optional[float]]) -> Optional[float]:
    """Sample variance (ddof 1) of the finite values; None below two."""
    values = _finite(sharpes)
    return float(np.var(values, ddof=1)) if len(values) >= 2 else None


# R124. Version 1 (before R102, never recorded) read a missing trial-Sharpe variance as 0, so
# N trials deflated nothing (SR0 = 0, DSR = PSR); version 2 leaves the DSR unknown, and its gate
# failing, until a variance is found.
DSR_METHOD_VERSION = 2


def dsr_method(source: Optional[str], n_variance: Optional[int]) -> dict[str, Any]:
    """`significance.method` (R124): the method's version, where the trial-Sharpe variance came
    from ("declared", "trials", "grid", or None: not known, or not needed with one trial) and how
    many Sharpes it was taken over (None when declared)."""
    return {"version": DSR_METHOD_VERSION, "variance_source": source, "n_variance": n_variance}


def record_method(diagnostics: dict[str, Any], source: Optional[str], n_variance: Optional[int]) -> None:
    sig = diagnostics.get("significance")
    if isinstance(sig, dict):
        sig["method"] = dsr_method(source, n_variance)


def default_setting_keys(configs: Mapping[str, Mapping[str, Any]]) -> list[str]:
    """The grid configurations at the default run settings (cost multiplier 1): the
    parameter neighbourhood, without B3's cost stress (R102's grid variance, R107's PBO)."""
    return [k for k, entry in configs.items()
            if float((entry.get("settings") or {}).get("cost_multiplier", 1.0)) == 1.0]


@dataclass
class ProtocolResult:
    result: SimResult
    diagnostics: dict[str, Any]
    metrics: dict[str, Any]
    weekly_series: dict[str, Any]
    gate_results: list[dict[str, Any]]
    thresholds: gates.GateThresholds
    family: str


@dataclass
class SensitivityOutcome:
    sensitivity: dict[str, Any]  # evaluate_plateau's output (also diagnostics["sensitivity"])
    pbo: dict[str, Any]
    diagnostics: dict[str, Any]
    gate_results: list[dict[str, Any]]
    verdict: str
    grid: dict[str, Any]  # what `backtest_runs.sensitivity` stores


# --- inputs -----------------------------------------------------------------------------------


def thresholds_from(preregistration: Any) -> gates.GateThresholds:
    """Gate thresholds from a pre-registration (model or stored JSON), or the defaults."""
    if preregistration is None:
        return gates.GateThresholds()
    if isinstance(preregistration, gates.GateThresholds):
        return preregistration
    if not isinstance(preregistration, Preregistration):
        preregistration = Preregistration.model_validate(dict(preregistration))
    return gates.GateThresholds.from_preregistration(preregistration.gate_values())


def published_sharpe_from(preregistration: Any) -> Optional[float]:
    """The literature Sharpe a pre-registration states (§7's prior: the PSR against 50% of it), or None."""
    if preregistration is None or isinstance(preregistration, gates.GateThresholds):
        return None
    if isinstance(preregistration, Mapping):
        value = preregistration.get("published_sharpe")
    else:
        value = getattr(preregistration, "published_sharpe", None)
    return float(value) if value is not None else None


def trading_start(panel: Panel, template: str, params: Optional[Mapping[str, Any]] = None) -> int:
    """The first signal day at or after the template's warm-up (`TemplateSpec.warmup_sessions`):
    the research runs start there, so the months before any position can exist do not
    dilute the statistics. Raises ValueError when the panel is shorter than that."""
    spec = registry.spec(template)
    model = registry.validate_params(template, params)
    days = np.asarray(registry.strategy(template).signal_days(panel, model), dtype=np.int64)
    days = days[(days >= spec.warmup_sessions - 1) & (days < panel.n_sessions - 1)]
    if days.size == 0:
        raise ValueError("the panel is shorter than the template's warm-up")
    return int(days[0])


def window(panel: Panel, config: DeploymentConfig) -> tuple[int, int]:
    return config.start, config.end if config.end is not None else panel.n_sessions - 1


def weekly_series(result: SimResult) -> dict[str, Any]:
    """NAV, frictionless NAV and drawdown at each week's last session (charts)."""
    days = np.asarray(result.sessions).astype("datetime64[D]")
    week = (days - np.datetime64("1970-01-05")).astype(np.int64) // 7  # Monday-based weeks
    last = np.r_[np.nonzero(week[1:] != week[:-1])[0], days.size - 1] if days.size else np.array([], dtype=int)
    nav = np.asarray(result.nav, dtype=float)
    dd = metrics.drawdown_series(nav)
    return metrics.jsonable({
        "dates": [str(d) for d in days[last]], "nav": nav[last], "frictionless_nav": np.asarray(result.frictionless_nav)[last],
        "drawdown": dd[last] if dd.size else [],
    })


def significance_metrics(diagnostics: Mapping[str, Any]) -> dict[str, Any]:
    """The headline DSR numbers: the DSR and PSR, N, SR0 (annualised expected maximum Sharpe of N
    trials), the trial-Sharpe variance and the method (R124). The grid's deflation (R102) writes
    them again."""
    g = metrics.get_path
    return metrics.jsonable({
        "dsr": g(diagnostics, "significance.dsr"), "psr_zero": g(diagnostics, "significance.psr_zero"),
        "n_trials": g(diagnostics, "significance.n_trials"),
        "sr0": g(diagnostics, "significance.expected_max_sharpe"),
        "trial_sharpe_variance": g(diagnostics, "significance.trial_sharpe_variance"),
        "dsr_method": g(diagnostics, "significance.method"),
    })


def summary_metrics(result: SimResult, diagnostics: Mapping[str, Any], config_hash: Optional[str]) -> dict[str, Any]:
    """The headline numbers `backtest_runs.metrics` stores (the full table is the diagnostics)."""
    g = metrics.get_path
    nav = np.asarray(result.nav, dtype=float)
    return metrics.jsonable({
        "config_hash": config_hash,
        "start": g(diagnostics, "start"), "end": g(diagnostics, "end"), "n_sessions": g(diagnostics, "n_sessions"),
        "sharpe": g(diagnostics, "return_risk.sharpe"), "cagr": g(diagnostics, "return_risk.cagr"),
        "vol": g(diagnostics, "return_risk.vol"), "sortino": g(diagnostics, "return_risk.sortino"),
        "calmar": g(diagnostics, "return_risk.calmar"), "max_dd": g(diagnostics, "drawdown.max_dd"),
        **significance_metrics(diagnostics),
        "turnover_annual_one_way": g(diagnostics, "implementation.turnover_annual_one_way"),
        "cost_drag_bp": g(diagnostics, "implementation.cost_drag_bp"),
        "break_even_cost_multiple": g(diagnostics, "implementation.break_even_cost_multiple"),
        "total_return": float(nav[-1] / nav[0] - 1.0) if nav.size and nav[0] > 0 else None,
        "final_nav": float(nav[-1]) if nav.size else None,
    })


# --- the backtest -------------------------------------------------------------------------------


def run_backtest(panel: Panel, config: DeploymentConfig, *, template: Optional[str] = None,
                 family_trials: Optional[FamilyTrials] = None, preregistration: Any = None,
                 settings: ProtocolSettings = JOB_SETTINGS, strategy=None, published_sharpe: Optional[float] = None,
                 full: bool = True, config_hash: Optional[str] = None) -> ProtocolResult:
    """The backtest half of the protocol (module docstring)."""
    template = template or config.template
    if template != config.template:
        raise ValueError("template does not match the configuration")
    family = registry.spec(template).family
    thresholds = thresholds_from(preregistration)
    if published_sharpe is None:
        published_sharpe = published_sharpe_from(preregistration)
    trials = family_trials or FamilyTrials()
    params = registry.validate_params(template, config.params)

    result = simulate(panel, config, strategy=strategy)
    cash = benchmarks.cash_returns(panel, result.start, result.end)
    n_trials = max(1, int(trials.n_trials))
    own = own_sharpe(result, cash)
    variance, source = trials.variance_with(own)
    bench_section, inputs = benchmarks.benchmarks(panel, result, template=template, params=params,
                                                  members=config.members, cash=cash)
    diag = metrics.diagnostics(
        result, benchmark_returns=inputs["benchmark_returns"], sixty_forty_returns=inputs["sixty_forty_returns"],
        template_benchmark_returns=inputs["template_benchmark_returns"], factor_returns=inputs["factor_returns"],
        cash_returns=cash, prices=panel.close[:result.end + 1], asset_classes=panel.asset_class, template=template,
        template_family=family, published_sharpe=published_sharpe, n_trials=n_trials,
        trial_sharpe_variance=variance, bootstrap_paths=settings.bootstrap_paths,
        bootstrap_seed=settings.seed, mean_block=settings.mean_block,
    )
    record_method(diag, source, trials.variance_count(own))
    diag["benchmarks"] = bench_section
    diag["walkforward"] = walkforward.walk_forward(result, cash, warmup_sessions=settings.walkforward_warmup,
                                                   test_sessions=settings.walkforward_test)
    if full:
        diag["robustness"] = robustness.robustness(
            panel, config, result, strategy=strategy, seed=settings.seed, lags=settings.lags,
            cost_multipliers=settings.cost_multipliers, fundamentals_lags=settings.fundamentals_lags,
            subsample_draws=settings.subsample_draws, subsample_fraction=settings.subsample_fraction)
        diag["placebos"] = placebos.placebos(panel, config, result, strategy=strategy, seed=settings.seed,
                                             n_portfolios=settings.random_portfolios, block=settings.placebo_block)
    diag["trials"] = trials_section(trials, n_trials, variance, source)
    diag["thresholds"] = dataclasses.asdict(thresholds)
    diag["review"] = [g.as_dict() for g in gates.review_checks(diag, thresholds)]
    diag = metrics.jsonable(diag)
    waiting = provisional_pending(diag, full=full)
    gate_results = metrics.jsonable([g.as_dict() for g in gates.evaluate(diag, thresholds, family=family,
                                                                         pending=waiting)])
    hash_ = config_hash or result.config_hash
    return ProtocolResult(result=result, diagnostics=diag, metrics=summary_metrics(result, diag, hash_),
                          weekly_series=weekly_series(result), gate_results=gate_results, thresholds=thresholds,
                          family=family)


def provisional_pending(diagnostics: Mapping[str, Any], *, full: bool) -> frozenset[str]:
    """The gates the backtest's provisional table names `pending` (R133): the grid's own, the
    DSR when the family left its variance unknown over N > 1 trials (the grid supplies it,
    `grid_deflation`), and without `full` the gates whose sections a walk-forward run skips."""
    waiting = set(gates.GRID_GATES)
    trials = diagnostics.get("trials") or {}
    if int(trials.get("n_trials") or 1) > 1 and trials.get("trial_sharpe_variance") is None:
        waiting.add("dsr")
    if not full:
        waiting |= gates.WALK_FORWARD_SKIPS
    return frozenset(waiting)


def own_sharpe(result: SimResult, cash: np.ndarray) -> float:
    """The run's net excess Sharpe, as `return_risk.sharpe` and the stored `metrics.sharpe` read it."""
    return metrics.sharpe(np.asarray(result.returns, dtype=float)[1:] - np.asarray(cash, dtype=float)[1:])


def trials_section(trials: FamilyTrials, n_trials: int, variance: Optional[float],
                   source: Optional[str]) -> dict[str, Any]:
    return {"family_key": trials.family_key, "n_trials": n_trials, "trial_sharpe_variance": variance,
            "variance_source": source, "family_sharpes": len(trials.sharpes), **dict(trials.detail)}


def grid_deflation(diagnostics: Mapping[str, Any], results: Mapping[str, Mapping[str, Any]],
                   keys: Sequence[str]) -> dict[str, Any]:
    """R102: a run whose family left the DSR unknown (N > 1, under two Sharpes) takes its
    trial-Sharpe variance from the grid's default-settings points. Otherwise unchanged."""
    diag = dict(diagnostics)
    trials = dict(diag.get("trials") or {})
    sig = diag.get("significance")
    if (not isinstance(sig, Mapping) or int(trials.get("n_trials") or 1) <= 1
            or trials.get("trial_sharpe_variance") is not None):
        return diag
    sharpes = [results[k].get("sharpe") for k in keys if k in results]
    variance = trial_variance(sharpes)
    if variance is None:
        return diag
    deflated = metrics.deflate(sig, variance)
    if deflated.get("trial_sharpe_variance") is not None:  # recomputed (deflate leaves it unchanged without inputs)
        deflated["method"] = dsr_method("grid", len(_finite(sharpes)))
    diag["significance"] = deflated
    trials.update({"trial_sharpe_variance": variance, "variance_source": "grid"})
    diag["trials"] = trials
    return diag


# --- the grid -------------------------------------------------------------------------------------


def grid_plan(config: DeploymentConfig, settings: ProtocolSettings = JOB_SETTINGS) -> sensitivity.SensitivityGrid:
    return sensitivity.build_grid(config.template, dict(config.params), seed=settings.seed, n_joint=settings.n_joint)


def point_config(config: DeploymentConfig, entry: Mapping[str, Any]) -> DeploymentConfig:
    """`config` at one grid configuration (`SensitivityGrid.configs()` value)."""
    scale = float(entry["settings"].get("cost_multiplier", 1.0))
    return dataclasses.replace(config, params=dict(entry["params"]), cost_multiplier=config.cost_multiplier * scale)


def run_point(panel: Panel, config: DeploymentConfig, entry: Mapping[str, Any], *, strategy=None) -> np.ndarray:
    """One grid configuration's daily net returns (row-aligned with the main run)."""
    return np.asarray(simulate(panel, point_config(config, entry), strategy=strategy).returns, dtype=float)


def point_metrics(returns: np.ndarray, cash: np.ndarray) -> dict[str, Optional[float]]:
    r = np.asarray(returns, dtype=float)[1:]
    return metrics.jsonable({"sharpe": metrics.sharpe(r - cash[1:]), "calmar": metrics.calmar(r),
                             "max_dd": metrics.max_drawdown(metrics.wealth(r))})


def finish_sensitivity(grid: sensitivity.SensitivityGrid, returns_by_key: Mapping[str, np.ndarray], *,
                       cash: np.ndarray, diagnostics: Mapping[str, Any], thresholds: gates.GateThresholds,
                       family: str, settings: ProtocolSettings = JOB_SETTINGS) -> SensitivityOutcome:
    """Plateau, PBO, the final gates and the verdict from every grid point's returns."""
    configs = grid.configs()
    results = {key: point_metrics(returns_by_key[key], cash) for key in configs if key in returns_by_key}
    plateau = metrics.jsonable(sensitivity.evaluate_plateau(grid, results, **thresholds.plateau_kwargs()))
    # R107: PBO and the grid's trial variance over the parameter neighbourhood only; the cost
    # multiplier is a stress (B3), and its points stay in the heatmap and the plateau.
    keys = [key for key in default_setting_keys(configs) if key in returns_by_key]
    try:
        matrix = np.column_stack([np.asarray(returns_by_key[k], dtype=float)[1:] - cash[1:] for k in keys])
        pbo_section = metrics.jsonable(pbo.cscv(matrix, n_blocks=settings.pbo_blocks).as_dict())
    except ValueError:
        pbo_section = {"pbo": None, "n_configs": len(keys), "note": "PBO needs at least two configurations and "
                       f"{2 * settings.pbo_blocks} sessions"}
    diag = grid_deflation(diagnostics, results, keys)
    diag["sensitivity"] = plateau
    diag["pbo"] = pbo_section
    diag = metrics.jsonable(diag)
    results_gates = gates.evaluate(diag, thresholds, family=family)
    verdict = gates.verdict(results_gates, pbo_section.get("pbo"), pbo_reject_above=thresholds.pbo_reject_above)
    grid_summary = metrics.jsonable({
        "status": "complete", "template": grid.template, "seed": grid.seed, "n_points": len(grid.points),
        "n_configs": len(configs), "n_run": len(results), "joint_params": list(grid.joint_params),
        "default_key": grid.default_key, "results": results, "plateau": plateau,
    })
    return SensitivityOutcome(sensitivity=plateau, pbo=pbo_section, diagnostics=diag,
                              gate_results=metrics.jsonable([g.as_dict() for g in results_gates]), verdict=verdict,
                              grid=grid_summary)


def run_sensitivity(panel: Panel, config: DeploymentConfig, *, diagnostics: Mapping[str, Any],
                    preregistration: Any = None, settings: ProtocolSettings = JOB_SETTINGS, strategy=None,
                    done: Optional[Mapping[str, np.ndarray]] = None) -> SensitivityOutcome:
    """The whole grid in one call (the job runs `run_point` one at a time to yield between points)."""
    family = registry.spec(config.template).family
    grid = grid_plan(config, settings)
    returns = dict(done or {})
    for key, entry in grid.configs().items():
        if key not in returns:
            returns[key] = run_point(panel, config, entry, strategy=strategy)
    start, end = window(panel, config)
    cash = benchmarks.cash_returns(panel, start, end)
    return finish_sensitivity(grid, returns, cash=cash, diagnostics=diagnostics,
                              thresholds=thresholds_from(preregistration), family=family, settings=settings)
