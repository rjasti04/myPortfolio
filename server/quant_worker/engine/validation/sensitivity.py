"""B3 sensitivity grid and the plateau reading (intent Appendix B3; R35).

Three layers, on the same snapshot, at low job priority:

1. **One-at-a-time** sweeps: each parameter at {0.8, 0.9, 1.0, 1.1, 1.2} ×
   default, integers rounded half up, every value written out below in
   `params.py` field names. Two integer exceptions, stated in B3: T3 `top_k`
   ∈ {2, 3, 4} (±33%) and `hold_buffer` ∈ {0, 1, 2} (K+0/K+1/K+2) - a
   three-value sweep is judged on the ±20% thresholds only (it has no ±10%
   point).
2. **Heatmaps**, 5 × 5, for the pairs that interact. T1's `buffer ×
   cost_multiplier` crosses a parameter with a **run setting**: the cost
   multiplier {1, 1.5, 2, 2.5, 3} scales the cost table, it is not a field of
   the parameter model, so it lives in `GridPoint.settings`.
3. **Joint** perturbation: 200 Latin-hypercube draws (seeded), every
   one-at-a-time parameter independently in [0.8, 1.2] × its base value.

Choices the intent leaves open, stated here:

- **Base.** The sweep is around the version's own parameters (`base`,
  defaults when omitted). The explicit lists apply when the base value is the
  published default; otherwise the same factors (or ±1 steps for the two
  three-value sweeps) are applied to the base value.
- **Rules a sweep needs.** T2 `band` means something only with `q1_band`, so
  its one-at-a-time points and the `sma_months × band` heatmap switch
  `q1_band` on, and their R is relative to the q1_band point at the default
  band (each sweep's and heatmap's reference is its own centre point, not
  the base). The joint draws perturb `band` only when the base already has
  `q1_band` on - otherwise the parameter is inert.
- **Risk-only parameters** (T1 `position_cap`) are judged on Calmar
  (R = Calmar(p) / Calmar(reference)); max DD is reported beside it.
- **Validators.** Every point is validated against the template's parameter
  model. One coupling is repaired rather than refused: F3's
  `min_regression_obs` (30) exceeds a 29-month regression window, so
  `min_regression_obs` (and likewise `min_ranking_obs`) is clipped to the
  window. A heatmap or one-at-a-time point that still fails (F1/F3
  `exit < enter`) is **marked invalid and never run** (B3's enter × exit
  cells cannot reach it at the published defaults; a non-default base can).
  A joint draw that still fails is re-drawn from the same generator (each
  parameter uniform in [0.8, 1.2] × base, after the hypercube itself), up to
  100 times per row, so the grid stays a pure function of the seed.
- **Dedup.** Points that land on the same parameters and settings share one
  `config_key`; `SensitivityGrid.configs()` lists each once (the set PBO runs
  over).

Plateau (B3 "Reading the curve"), with R(p) = metric(p) / metric(reference):
R ≥ 0.7 at ±10% and ≥ 0.5 at ±20% for every parameter, no sign change, smooth
(adjacent |ΔR| < 0.3); each heatmap ≥ 60% of valid cells R ≥ 0.5; joint
≥ 90% of draws Sharpe > 0 and median R ≥ 0.7 (R vs the base). A missing
result, or a reference metric ≤ 0, fails its check - the default answer is
reject.
"""

from __future__ import annotations

import hashlib
import json
import math
from dataclasses import dataclass, field
from typing import Any, Mapping, Optional, Sequence

import numpy as np
from pydantic import ValidationError

from server.quant_worker.catalog.params import PARAMS_MODELS

FACTORS = (0.8, 0.9, 1.0, 1.1, 1.2)
COST_MULTIPLIERS = (1.0, 1.5, 2.0, 2.5, 3.0)
DEFAULT_SETTINGS: dict[str, float] = {"cost_multiplier": 1.0}
RUN_SETTINGS = tuple(DEFAULT_SETTINGS)
JOINT_DRAWS = 200
JOINT_LOW, JOINT_HIGH = 0.8, 1.2
MAX_REDRAWS = 100

R10_MIN, R20_MIN, MAX_STEP = 0.7, 0.5, 0.3
HEATMAP_CELL_MIN, HEATMAP_SHARE_MIN = 0.5, 0.6
JOINT_POSITIVE_MIN, JOINT_MEDIAN_R_MIN = 0.9, 0.7


@dataclass(frozen=True)
class Sweep:
    """One one-at-a-time parameter: values at the published default, low to high."""

    param: str
    values: tuple[Any, ...]
    judged_on: str = "sharpe"  # "calmar" for risk-only parameters
    requires: Mapping[str, Any] = field(default_factory=dict)
    steps: Optional[tuple[int, ...]] = None  # integer ±step sweeps (T3 top_k, hold_buffer)
    note: Optional[str] = None


@dataclass(frozen=True)
class Axis:
    name: str
    values: tuple[Any, ...]
    setting: bool = False  # a run setting (cost multiplier), not a parameter


@dataclass(frozen=True)
class HeatmapSpec:
    x: Axis
    y: Axis
    requires: Mapping[str, Any] = field(default_factory=dict)

    @property
    def name(self) -> str:
        return f"{self.x.name} x {self.y.name}"


@dataclass(frozen=True)
class TemplateGrid:
    template: str
    sweeps: tuple[Sweep, ...]
    heatmaps: tuple[HeatmapSpec, ...]
    notes: tuple[str, ...] = ()

    def sweep(self, param: str) -> Sweep:
        return next(s for s in self.sweeps if s.param == param)


_M = (0.8, 0.9, 1.0, 1.1, 1.2)  # multipliers whose default is 1.0
_ENTER = (0.16, 0.18, 0.20, 0.22, 0.24)
_EXIT = (0.24, 0.27, 0.30, 0.33, 0.36)
_Q1_BAND = {"q1_band": True}

GRIDS: dict[str, TemplateGrid] = {
    "trend_ensemble": TemplateGrid(
        "trend_ensemble",
        (
            Sweep("ewmac_multiplier", _M),
            Sweep("breakout_multiplier", _M),
            Sweep("tsmom_multiplier", _M),
            Sweep("vol_span", (28, 32, 35, 39, 42)),
            Sweep("vol_blend", (0.56, 0.63, 0.70, 0.77, 0.84)),
            Sweep("buffer", (0.08, 0.09, 0.10, 0.11, 0.12)),
            Sweep("position_cap", (0.24, 0.27, 0.30, 0.33, 0.36), judged_on="calmar",
                  note="x_cap only scales risk: judged on Calmar and max DD, not Sharpe"),
            Sweep("idm_window_weeks", (83, 94, 104, 114, 125)),
        ),
        (
            HeatmapSpec(Axis("ewmac_multiplier", _M), Axis("tsmom_multiplier", _M)),
            HeatmapSpec(Axis("buffer", (0.08, 0.09, 0.10, 0.11, 0.12)), Axis("cost_multiplier", COST_MULTIPLIERS, True)),
        ),
        ("cost_multiplier is a run setting (B2 stress), crossed with buffer only in the heatmap",),
    ),
    "sma_timing": TemplateGrid(
        "sma_timing",
        (
            Sweep("sma_months", (8, 9, 10, 11, 12)),
            Sweep("band", (0.016, 0.018, 0.020, 0.022, 0.024), requires=_Q1_BAND,
                  note="band only acts with q1_band: these points switch q1_band on"),
        ),
        (HeatmapSpec(Axis("sma_months", (8, 9, 10, 11, 12)), Axis("band", (0.016, 0.018, 0.020, 0.022, 0.024)),
                     requires=_Q1_BAND),),
        ("band is meaningful only with q1_band; its sweep and heatmap switch q1_band on",),
    ),
    "momentum_rotation": TemplateGrid(
        "momentum_rotation",
        (
            Sweep("window_multiplier", _M),
            Sweep("top_k", (2, 3, 4), steps=(-1, 0, 1), note="integer: ±33%, judged at the ±20% thresholds"),
            Sweep("hold_buffer", (0, 1, 2), steps=(-1, 0, 1), note="K+0 / K+1 / K+2"),
        ),
        (HeatmapSpec(Axis("top_k", (2, 3, 4)), Axis("window_multiplier", _M)),),
        ("top_k is an integer: {2, 3, 4} is ±33%, stated",),
    ),
    "multi_factor": TemplateGrid(
        "multi_factor",
        (
            Sweep("enter", _ENTER),
            Sweep("exit", _EXIT),
            Sweep("momentum_lookback", (202, 227, 252, 277, 302)),
            Sweep("momentum_skip", (17, 19, 21, 23, 25)),
            Sweep("lowvol_window", (202, 227, 252, 277, 302)),
            Sweep("weight_value", _M),
            Sweep("weight_momentum", _M),
            Sweep("weight_quality", _M),
            Sweep("weight_lowvol", _M),
            Sweep("universe_top_n", (800, 900, 1000, 1100, 1200)),
            Sweep("sector_slack", (0.04, 0.045, 0.05, 0.055, 0.06)),
        ),
        (
            HeatmapSpec(Axis("enter", _ENTER), Axis("exit", _EXIT)),
            HeatmapSpec(Axis("momentum_lookback", (202, 227, 252, 277, 302)), Axis("momentum_skip", (17, 19, 21, 23, 25))),
        ),
        ("style weights are renormalised by the template", "an enter x exit cell with exit < enter is invalid and not run"),
    ),
    "conservative_formula": TemplateGrid(
        "conservative_formula",
        (
            Sweep("keep_lowvol", (0.40, 0.45, 0.50, 0.55, 0.60)),
            Sweep("n_hold", (80, 90, 100, 110, 120)),
            Sweep("vol_months", (29, 32, 36, 40, 43)),
            Sweep("momentum_months", (10, 11, 12, 13, 14)),
        ),
        (HeatmapSpec(Axis("keep_lowvol", (0.40, 0.45, 0.50, 0.55, 0.60)), Axis("n_hold", (80, 90, 100, 110, 120))),),
    ),
    "residual_momentum": TemplateGrid(
        "residual_momentum",
        (
            Sweep("regression_months", (29, 32, 36, 40, 43)),
            Sweep("ranking_months", (9, 10, 11, 12, 13)),
            Sweep("enter", _ENTER),
            Sweep("exit", _EXIT),
        ),
        (HeatmapSpec(Axis("regression_months", (29, 32, 36, 40, 43)), Axis("ranking_months", (9, 10, 11, 12, 13))),),
        ("min_regression_obs / min_ranking_obs are clipped to a shorter window (29 < 30)",),
    ),
}

assert tuple(GRIDS) == tuple(PARAMS_MODELS), "one grid per template, same order"


# --- points ----------------------------------------------------------------------------


@dataclass(frozen=True)
class GridPoint:
    layer: str  # "default" | "oat" | "heatmap" | "joint"
    label: str
    overrides: dict[str, Any]  # fields changed from the base (repairs included)
    settings: dict[str, float]  # run settings (cost multiplier)
    params: Optional[dict[str, Any]]  # the full validated parameters; None when invalid
    config_key: Optional[str]  # None when invalid
    valid: bool = True
    reason: Optional[str] = None
    sweep: Optional[str] = None  # one-at-a-time parameter
    cell: Optional[tuple[str, int, int]] = None  # (heatmap name, x index, y index)


@dataclass(frozen=True)
class SensitivityGrid:
    template: str
    seed: int
    base: dict[str, Any]
    default_key: str
    points: tuple[GridPoint, ...]
    spec: TemplateGrid
    joint_params: tuple[str, ...]
    sweep_values: dict[str, tuple[Any, ...]]  # one-at-a-time values actually used, per parameter
    heatmap_axes: dict[str, tuple[tuple[Any, ...], tuple[Any, ...]]]  # heatmap name -> (x values, y values)

    def configs(self) -> dict[str, dict[str, Any]]:
        """Each distinct runnable configuration once: config_key -> {params, settings}."""
        out: dict[str, dict[str, Any]] = {}
        for p in self.points:
            if p.valid and p.config_key not in out:
                out[p.config_key] = {"params": p.params, "settings": p.settings}
        return out

    def layer(self, name: str) -> list[GridPoint]:
        return [p for p in self.points if p.layer == name]


def _is_int(value: Any) -> bool:
    return isinstance(value, int) and not isinstance(value, bool)


def _round_half_up(x: float) -> int:
    return int(math.floor(x + 0.5))


def _scaled(value: Any, factor: float) -> Any:
    return _round_half_up(value * factor) if _is_int(value) else round(float(value) * factor, 10)


def _config_key(params: Mapping[str, Any], settings: Mapping[str, Any]) -> str:
    blob = json.dumps({"params": params, "settings": settings}, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(blob.encode()).hexdigest()[:16]


def params_key(template: str, params: Optional[Mapping[str, Any]]) -> Optional[str]:
    """The key `params` take at the default run settings - the key a grid built around them gives
    its default point (R127). None when the template is unknown or the parameters do not validate."""
    model = PARAMS_MODELS.get(template)
    if model is None:
        return None
    try:
        validated = model.model_validate(dict(params or {})).model_dump(mode="json")
    except ValidationError:
        return None
    return _config_key(validated, DEFAULT_SETTINGS)


def stress_keys(template: str, base: Optional[Mapping[str, Any]]) -> frozenset[str]:
    """The keys of the grid around `base` that run at a non-default setting: B3's cost stress,
    never a selection trial (R127). They come from the heatmaps alone, so the joint draws (the
    only part that depends on the seed) are not built."""
    grid = build_grid(template, base, n_joint=0)
    return frozenset(p.config_key for p in grid.points if p.valid and p.settings != DEFAULT_SETTINGS)


def _repair(template: str, values: dict[str, Any]) -> dict[str, Any]:
    """The one documented coupling: F3's minimum observations never exceed their window."""
    if template == "residual_momentum":
        for window, minimum in (("regression_months", "min_regression_obs"), ("ranking_months", "min_ranking_obs")):
            if values[minimum] > values[window]:
                values[minimum] = values[window]
    return values


def _build(
    template: str, base: Mapping[str, Any], overrides: Mapping[str, Any]
) -> tuple[Optional[dict[str, Any]], dict[str, Any], Optional[str]]:
    """(validated params or None, effective overrides, reason)."""
    values = _repair(template, {**base, **overrides})
    effective = {k: v for k, v in values.items() if base.get(k) != v}
    try:
        model = PARAMS_MODELS[template].model_validate(values)
    except ValidationError as exc:
        return None, effective, "; ".join(e["msg"] for e in exc.errors())
    return model.model_dump(mode="json"), effective, None


def _point(template: str, base: Mapping[str, Any], overrides: Mapping[str, Any], settings: Mapping[str, float],
           layer: str, label: str, **extra: Any) -> GridPoint:
    params, effective, reason = _build(template, base, overrides)
    full_settings = {**DEFAULT_SETTINGS, **settings}
    if params is None:
        return GridPoint(layer, label, effective, full_settings, None, None, False, reason, **extra)
    return GridPoint(layer, label, effective, full_settings, params, _config_key(params, full_settings), **extra)


def sweep_values(sweep: Sweep, base_value: Any, default_value: Any) -> tuple[Any, ...]:
    """The explicit list at the published default; the same factors (or steps) on another base."""
    if base_value == default_value:
        return sweep.values
    if sweep.steps is not None:
        return tuple(base_value + s for s in sweep.steps)
    return tuple(_scaled(base_value, f) for f in FACTORS)


def _axis_values(axis: Axis, base: Mapping[str, Any], defaults: Mapping[str, Any], grid: TemplateGrid) -> tuple:
    if axis.setting:
        return axis.values
    sweep = grid.sweep(axis.name)
    return sweep_values(sweep, base[axis.name], defaults[axis.name])


def joint_parameters(grid: TemplateGrid, base: Mapping[str, Any]) -> tuple[str, ...]:
    """Every one-at-a-time parameter, except one whose required rule the base has off (inert)."""
    return tuple(
        s.param for s in grid.sweeps if all(base.get(k) == v for k, v in s.requires.items())
    )


def build_grid(template: str, base: Optional[Mapping[str, Any]] = None, *, seed: int = 0,
               n_joint: int = JOINT_DRAWS) -> SensitivityGrid:
    """B3's grid for one template around `base` (defaults when None); see the module docstring."""
    if template not in GRIDS:
        raise ValueError(f"unknown template {template!r}")
    grid = GRIDS[template]
    model = PARAMS_MODELS[template]
    defaults = model().model_dump(mode="json")
    base_params = model.model_validate(dict(base or {})).model_dump(mode="json")
    points: list[GridPoint] = []

    default_point = _point(template, base_params, {}, {}, "default", "default")
    points.append(default_point)

    used: dict[str, tuple[Any, ...]] = {}
    for sweep in grid.sweeps:
        used[sweep.param] = sweep_values(sweep, base_params[sweep.param], defaults[sweep.param])
        for value in used[sweep.param]:
            overrides = {**sweep.requires, sweep.param: value}
            points.append(_point(template, base_params, overrides, {}, "oat", f"oat:{sweep.param}={value}",
                                 sweep=sweep.param))

    axes: dict[str, tuple[tuple[Any, ...], tuple[Any, ...]]] = {}
    for hm in grid.heatmaps:
        xs = _axis_values(hm.x, base_params, defaults, grid)
        ys = _axis_values(hm.y, base_params, defaults, grid)
        axes[hm.name] = (xs, ys)
        for i, xv in enumerate(xs):
            for j, yv in enumerate(ys):
                overrides: dict[str, Any] = dict(hm.requires)
                settings: dict[str, float] = {}
                for axis, value in ((hm.x, xv), (hm.y, yv)):
                    if axis.setting:
                        settings[axis.name] = float(value)
                    else:
                        overrides[axis.name] = value
                points.append(_point(template, base_params, overrides, settings, "heatmap",
                                     f"heatmap:{hm.name}[{i},{j}]", cell=(hm.name, i, j)))

    names = joint_parameters(grid, base_params)
    rng = np.random.default_rng(seed)
    d = len(names)
    strata = np.column_stack([rng.permutation(n_joint) for _ in range(d)]) if d else np.zeros((n_joint, 0))
    factors = JOINT_LOW + (JOINT_HIGH - JOINT_LOW) * (strata + rng.random((n_joint, d))) / n_joint
    for row in range(n_joint):
        f = factors[row]
        for _attempt in range(MAX_REDRAWS + 1):
            overrides = {name: _scaled(base_params[name], float(f[k])) for k, name in enumerate(names)}
            point = _point(template, base_params, overrides, {}, "joint", f"joint:{row:03d}")
            if point.valid:
                break
            f = rng.uniform(JOINT_LOW, JOINT_HIGH, size=d)
        else:  # pragma: no cover - unreachable with the B3 ranges
            raise ValueError(f"joint draw {row} found no valid parameters in {MAX_REDRAWS} re-draws")
        points.append(point)

    return SensitivityGrid(template, seed, base_params, default_point.config_key, tuple(points), grid, names, used, axes)


# --- plateau ---------------------------------------------------------------------------


def _metric(results: Mapping[str, Mapping[str, Any]], key: Optional[str], metric: str) -> Optional[float]:
    if key is None or key not in results:
        return None
    value = results[key].get(metric)
    try:
        value = float(value)
    except (TypeError, ValueError):
        return None
    return value if math.isfinite(value) else None


def _ratio(value: Optional[float], ref: Optional[float]) -> Optional[float]:
    if value is None or ref is None or not (ref > 0):
        return None
    return value / ref


def _min(values: Sequence[Optional[float]]) -> Optional[float]:
    if not values or any(v is None for v in values):
        return None
    return float(min(values))


def evaluate_plateau(
    grid: SensitivityGrid,
    results: Mapping[str, Mapping[str, Any]],
    *,
    r10_min: float = R10_MIN,
    r20_min: float = R20_MIN,
    max_step: float = MAX_STEP,
    heatmap_cell_min: float = HEATMAP_CELL_MIN,
    heatmap_share_min: float = HEATMAP_SHARE_MIN,
    joint_positive_min: float = JOINT_POSITIVE_MIN,
    joint_median_r_min: float = JOINT_MEDIAN_R_MIN,
) -> dict[str, Any]:
    """The plateau reading over `results` (config_key -> {"sharpe", "calmar", "max_dd", ...}).

    Returns the gate booleans (`plateau_oat`, `plateau_heatmaps`, `plateau_joint`), the raw
    numbers the gates compare (`oat_min_r10`, `oat_min_r20`, `oat_max_step`,
    `oat_sign_change`, `heatmap_min_share`, `joint_positive_share`, `joint_median_r`), and
    the tornado and heatmap data. JSON-able."""
    spec = grid.spec
    tornado = []
    for sweep in spec.sweeps:
        pts = [p for p in grid.layer("oat") if p.sweep == sweep.param]
        metric = sweep.judged_on
        values = [_metric(results, p.config_key, metric) for p in pts]
        mid = len(pts) // 2
        ref = values[mid]
        r = [_ratio(v, ref) for v in values]
        outer = [r[0], r[-1]]
        inner = [r[1], r[-2]] if len(pts) == 5 else []
        steps = [None if a is None or b is None else abs(b - a) for a, b in zip(r[:-1], r[1:], strict=True)]
        sign_change = ref is None or not (ref > 0) or any(v is None or v <= 0 for v in values)
        r10 = _min(inner) if inner else None
        r20 = _min(outer)
        step = None if any(s is None for s in steps) else float(max(steps))
        passed = (
            not sign_change and r20 is not None and r20 >= r20_min and step is not None and step < max_step
            and (not inner or (r10 is not None and r10 >= r10_min))
        )
        swing = max((abs(1.0 - x) for x in r if x is not None), default=None)
        tornado.append({
            "param": sweep.param, "metric": metric, "values": list(grid.sweep_values[sweep.param]), "r": r, "metric_values": values, "max_dd": [_metric(results, p.config_key, "max_dd") for p in pts],
            "r10_min": r10, "r20_min": r20, "max_step": step, "sign_change": sign_change, "passed": passed,
            "swing": swing, "valid": [p.valid for p in pts],
        })
    tornado.sort(key=lambda t: -1.0 if t["swing"] is None else -t["swing"])

    r10_all = [t["r10_min"] for t in tornado if len(t["values"]) == 5]
    oat_min_r10 = _min(r10_all) if r10_all else None
    oat_min_r20 = _min([t["r20_min"] for t in tornado])
    oat_max_step = None if any(t["max_step"] is None for t in tornado) else max(t["max_step"] for t in tornado)
    oat_sign_change = any(t["sign_change"] for t in tornado)
    plateau_oat = all(t["passed"] for t in tornado)

    heatmaps = []
    for hm in spec.heatmaps:
        cells = [p for p in grid.layer("heatmap") if p.cell and p.cell[0] == hm.name]
        xs, ys = grid.heatmap_axes[hm.name]
        nx, ny = len(xs), len(ys)
        sharpe = {(p.cell[1], p.cell[2]): _metric(results, p.config_key, "sharpe") for p in cells}
        ref_x = nx // 2
        ref_y = 0 if hm.y.setting else ny // 2  # cost axis: the reference is 1x
        ref = sharpe[(ref_x, ref_y)]
        matrix = [[None] * ny for _ in range(nx)]
        invalid, hits, total = [], 0, 0
        for p in cells:
            i, j = p.cell[1], p.cell[2]
            if not p.valid:
                invalid.append([i, j])
                continue
            total += 1
            rr = _ratio(sharpe[(i, j)], ref)
            matrix[i][j] = rr
            hits += int(rr is not None and rr >= heatmap_cell_min)
        share = hits / total if total else None
        heatmaps.append({
            "name": hm.name, "x": hm.x.name, "y": hm.y.name, "x_values": list(xs), "y_values": list(ys), "r": matrix, "invalid": invalid, "share": share, "passed": share is not None and share >= heatmap_share_min,
        })
    heatmap_min_share = _min([h["share"] for h in heatmaps]) if heatmaps else None
    plateau_heatmaps = all(h["passed"] for h in heatmaps)

    base_sharpe = _metric(results, grid.default_key, "sharpe")
    draws = grid.layer("joint")
    joint_sharpes = [_metric(results, p.config_key, "sharpe") for p in draws]
    positive = sum(1 for v in joint_sharpes if v is not None and v > 0)
    joint_positive_share = positive / len(draws) if draws else None
    ratios = [_ratio(v, base_sharpe) for v in joint_sharpes]
    joint_median_r = None if not ratios or any(x is None for x in ratios) else float(np.median(ratios))
    plateau_joint = (
        joint_positive_share is not None and joint_positive_share >= joint_positive_min
        and joint_median_r is not None and joint_median_r >= joint_median_r_min
    )

    return {
        "template": grid.template,
        "seed": grid.seed,
        "plateau_oat": plateau_oat,
        "plateau_heatmaps": plateau_heatmaps,
        "plateau_joint": plateau_joint,
        "plateau": plateau_oat and plateau_heatmaps and plateau_joint,
        "oat_min_r10": oat_min_r10,
        "oat_min_r20": oat_min_r20,
        "oat_max_step": oat_max_step,
        "oat_sign_change": oat_sign_change,
        "heatmap_min_share": heatmap_min_share,
        "joint_positive_share": joint_positive_share,
        "joint_median_r": joint_median_r,
        "joint_n": len(draws),
        "base_sharpe": base_sharpe,
        "tornado": tornado,
        "heatmaps": heatmaps,
    }
