"""Hard gates, thresholds that only tighten, and the verdict (intent §7, B2, B3; R36).

`GateThresholds` holds the §7 / B2 / B3 defaults. A pre-registration may set
any of them, but only **tighter**: a `min` threshold may rise, a `max` may
fall; `__post_init__` refuses anything looser (ValueError naming the field).
`max_drawdown_limit` has no intent default - it is the version's own
pre-registered number; while it is unset the max-DD gate fails (the default
answer is reject), and R37 makes a pre-registration a precondition of any
backtest anyway.

`evaluate(diagnostics, thresholds, family=...)` reads the diagnostics dict
(`metrics.diagnostics()` plus the sections step 9b's protocol adds) through
`GATE_KEYS`. A missing or non-numeric value fails an applicable gate - never
passes it. Family gating: `leave_one_out` and `average_exposure` apply to
trend templates; `subsamples`, `factor_alpha_t` and `ic_t` to factor ones.

Which diagnostics keys each gate reads (dotted paths; * = written by step 9b):

| Gate | Keys | Pass when |
| :--- | :--- | :--- |
| dsr | `significance.dsr` | ≥ dsr_min (0.95) |
| pbo | `pbo.pbo`* (`PboResult.as_dict()`) | ≤ pbo_max (0.20) |
| bootstrap_sharpe | `bootstrap.sharpe_p5` | > bootstrap_sharpe_lower_min (0) |
| break_even_costs | `implementation.break_even_cost_multiple` | ≥ break_even_multiple_min (3) |
| execution_lag | `robustness.lag2_sharpe_ratio`* (Sharpe lag 2 / lag 1) | ≥ lag2_ratio_min (0.70) |
| double_costs | `robustness.sharpe_cost_2x`* | > sharpe_at_2x_costs_min (0) |
| leave_one_out (trend) | `robustness.leave_one_out_min_sharpe`* (min over single-asset and asset-class removals) | > leave_one_out_min_sharpe (0) |
| subsamples (factor) | `robustness.subsample_positive_share`* | ≥ subsample_positive_share_min (0.90) |
| walk_forward | `walkforward.oos_positive_share`* | ≥ walkforward_positive_share_min (0.60) |
| factor_alpha_t (factor) | `benchmark.factor.alpha_t` | ≥ factor_alpha_t_min (2.0) |
| ic_t (factor) | `signal.ic_t_nw` | ≥ ic_t_min (2.0) |
| average_exposure (trend) | `benchmarks.beats_average_exposure`* (bool) | True |
| placebos | `placebos.behave`* (bool, (a)-(c)) and `placebos.random_signal_percentile`* | True and ≥ placebo_percentile_min (0.95) |
| max_drawdown | `drawdown.max_dd` | ≤ max_drawdown_limit (pre-registered) |
| plateau_one_at_a_time | `sensitivity.oat_min_r10`*, `.oat_min_r20`*, `.oat_max_step`*, `.oat_sign_change`* | r10 ≥ 0.7, r20 ≥ 0.5, step < 0.3, no sign change |
| plateau_heatmaps | `sensitivity.heatmap_min_share`* | ≥ heatmap_share_min (0.60) |
| plateau_joint | `sensitivity.joint_positive_share`*, `.joint_median_r`* | ≥ 0.90 and ≥ 0.70 |

The `sensitivity` section is `sensitivity.evaluate_plateau(...)`'s output; pass it
`thresholds.plateau_kwargs()` so a tightened cell threshold reaches the heatmaps.
B3 lists the plateau as three bold criteria, so it is three gates here.

Soft checks (`review_checks`): B2's non-bold gate column - ES99 monthly ≤ 3 × monthly
σ (`tail.es99_monthly_over_sigma`) and ex-top-10-months Sharpe > 0
(`concentration.ex_top10_months_sharpe`). They flag a review; they never count
toward the verdict.

Verdict (R36): every applicable gate passes → `validated`; exactly one fails →
`unvalidated`; two or more fail, or PBO > 0.5, → `rejected`.

Status (R133): each result carries `status` - `passed`, `failed`, `pending` or
`not_applicable`. The backtest's provisional table names the gates whose input this
run has not computed yet `pending` (`passed` None): the grid's (`GRID_GATES`), the
DSR while its trial-Sharpe variance waits for the grid, and in a walk-forward run the
robustness and placebo gates it never runs (`evaluate(..., pending=...)`). A pending
gate is not a failure, and `verdict` refuses a table that still holds one; the grid's
final evaluation names none pending, so there a missing value fails as before.
"""

from __future__ import annotations

import dataclasses
import math
from dataclasses import dataclass
from typing import Any, Callable, Iterable, Mapping, Optional

from server.models.quant._base import VALIDATION_VERDICTS
from server.quant_worker.engine.metrics import get_path

FAMILIES = ("trend", "factor")
VALIDATED, UNVALIDATED, REJECTED = VALIDATION_VERDICTS
PBO_REJECT_ABOVE = 0.5

PASSED, FAILED, PENDING, NOT_APPLICABLE = "passed", "failed", "pending", "not_applicable"
GATE_STATUSES = (PASSED, FAILED, PENDING, NOT_APPLICABLE)
# The gates whose input only the B3 grid produces (R133): PBO over its configurations and the
# three plateau criteria.
GRID_GATES = frozenset({"pbo", "plateau_one_at_a_time", "plateau_heatmaps", "plateau_joint"})
# The gates a walk-forward run never computes an input for (`protocol.run_backtest(full=False)`
# skips robustness and placebos).
WALK_FORWARD_SKIPS = frozenset({"execution_lag", "double_costs", "leave_one_out", "subsamples", "placebos"})
PENDING_NOTES = {
    "dsr": "waits for the trial-Sharpe variance from the sensitivity grid",
    **dict.fromkeys(GRID_GATES, "waits for the sensitivity grid"),
    **dict.fromkeys(WALK_FORWARD_SKIPS, "not computed by a walk-forward run"),
}

# Direction per threshold: "min" (value must be >= / >) may only rise; "max" may only fall.
_DIRECTIONS: dict[str, str] = {
    "dsr_min": "min",
    "pbo_max": "max",
    "pbo_reject_above": "max",
    "bootstrap_sharpe_lower_min": "min",
    "break_even_multiple_min": "min",
    "lag2_ratio_min": "min",
    "sharpe_at_2x_costs_min": "min",
    "leave_one_out_min_sharpe": "min",
    "subsample_positive_share_min": "min",
    "walkforward_positive_share_min": "min",
    "factor_alpha_t_min": "min",
    "ic_t_min": "min",
    "placebo_percentile_min": "min",
    "max_drawdown_limit": "max",
    "plateau_r10_min": "min",
    "plateau_r20_min": "min",
    "plateau_max_step": "max",
    "heatmap_cell_r_min": "min",
    "heatmap_share_min": "min",
    "joint_positive_share_min": "min",
    "joint_median_r_min": "min",
    "es99_sigma_multiple_max": "max",
}


@dataclass(frozen=True)
class GateThresholds:
    dsr_min: float = 0.95
    pbo_max: float = 0.20
    pbo_reject_above: float = PBO_REJECT_ABOVE
    bootstrap_sharpe_lower_min: float = 0.0
    break_even_multiple_min: float = 3.0
    lag2_ratio_min: float = 0.70
    sharpe_at_2x_costs_min: float = 0.0
    leave_one_out_min_sharpe: float = 0.0
    subsample_positive_share_min: float = 0.90
    walkforward_positive_share_min: float = 0.60
    factor_alpha_t_min: float = 2.0
    ic_t_min: float = 2.0
    placebo_percentile_min: float = 0.95
    max_drawdown_limit: Optional[float] = None  # pre-registered; no intent default
    plateau_r10_min: float = 0.7
    plateau_r20_min: float = 0.5
    plateau_max_step: float = 0.3
    heatmap_cell_r_min: float = 0.5
    heatmap_share_min: float = 0.6
    joint_positive_share_min: float = 0.9
    joint_median_r_min: float = 0.7
    es99_sigma_multiple_max: float = 3.0  # review only

    def __post_init__(self) -> None:
        defaults = {f.name: f.default for f in dataclasses.fields(self)}
        for name, direction in _DIRECTIONS.items():
            value = getattr(self, name)
            if value is None:
                continue
            if not isinstance(value, (int, float)) or isinstance(value, bool) or not math.isfinite(value):
                raise ValueError(f"{name} must be a finite number")
            default = defaults[name]
            if default is None:
                if not (0.0 < value <= 1.0):
                    raise ValueError(f"{name} must be in (0, 1]")
                continue
            if direction == "min" and value < default:
                raise ValueError(f"{name} may only be tightened: {value} < {default}")
            if direction == "max" and value > default:
                raise ValueError(f"{name} may only be tightened: {value} > {default}")

    @classmethod
    def from_preregistration(cls, values: Optional[Mapping[str, Any]]) -> "GateThresholds":
        """Thresholds from a pre-registration's `thresholds` mapping; unknown keys refused."""
        values = dict(values or {})
        unknown = set(values) - set(_DIRECTIONS)
        if unknown:
            raise ValueError(f"unknown gate thresholds: {sorted(unknown)}")
        return cls(**values)

    def tighten(self, **changes: Any) -> "GateThresholds":
        """A copy with `changes`; refuses anything looser than *this* object, not only the defaults."""
        for name, value in changes.items():
            if name not in _DIRECTIONS:
                raise ValueError(f"unknown gate threshold {name!r}")
            current = getattr(self, name)
            if current is None or value is None:
                if current is not None:
                    raise ValueError(f"{name} may not be unset once set")
                continue
            if _DIRECTIONS[name] == "min" and value < current or _DIRECTIONS[name] == "max" and value > current:
                raise ValueError(f"{name} may only be tightened: {value} vs {current}")
        return dataclasses.replace(self, **changes)

    def plateau_kwargs(self) -> dict[str, float]:
        """Keyword arguments for `sensitivity.evaluate_plateau`."""
        return {
            "r10_min": self.plateau_r10_min, "r20_min": self.plateau_r20_min, "max_step": self.plateau_max_step,
            "heatmap_cell_min": self.heatmap_cell_r_min, "heatmap_share_min": self.heatmap_share_min,
            "joint_positive_min": self.joint_positive_share_min, "joint_median_r_min": self.joint_median_r_min,
        }


@dataclass(frozen=True)
class GateResult:
    name: str
    value: Any
    threshold: Any
    passed: Optional[bool]  # None while the gate is pending (R133)
    applicable: bool = True
    keys: tuple[str, ...] = ()
    note: Optional[str] = None
    status: str = ""  # derived from `applicable` and `passed` when not given

    def __post_init__(self) -> None:
        status = self.status or (NOT_APPLICABLE if not self.applicable else PENDING if self.passed is None
                                 else PASSED if self.passed else FAILED)
        if status not in GATE_STATUSES:
            raise ValueError(f"status must be one of {GATE_STATUSES}")
        object.__setattr__(self, "status", status)

    def as_dict(self) -> dict[str, Any]:
        return dataclasses.asdict(self) | {"keys": list(self.keys)}


def _number(value: Any) -> Optional[float]:
    if isinstance(value, bool) or value is None:
        return None
    try:
        out = float(value)
    except (TypeError, ValueError):
        return None
    return out if math.isfinite(out) else None


@dataclass(frozen=True)
class _Gate:
    name: str
    keys: tuple[str, ...]
    families: tuple[str, ...]
    check: Callable[[Mapping[str, Any], GateThresholds], tuple[Any, Any, bool, Optional[str]]]


def _ge(key: str, attr: str) -> Callable:
    def check(d: Mapping[str, Any], t: GateThresholds):
        v, th = _number(get_path(d, key)), getattr(t, attr)
        return v, th, v is not None and v >= th, None
    return check


def _gt(key: str, attr: str) -> Callable:
    def check(d: Mapping[str, Any], t: GateThresholds):
        v, th = _number(get_path(d, key)), getattr(t, attr)
        return v, th, v is not None and v > th, None
    return check


def _le(key: str, attr: str) -> Callable:
    def check(d: Mapping[str, Any], t: GateThresholds):
        v, th = _number(get_path(d, key)), getattr(t, attr)
        if th is None:
            return v, None, False, "no pre-registered limit"
        return v, th, v is not None and v <= th, None
    return check


def _is_true(key: str) -> Callable:
    def check(d: Mapping[str, Any], t: GateThresholds):
        v = get_path(d, key)
        return v, True, v is True, None
    return check


def _placebos(d: Mapping[str, Any], t: GateThresholds):
    behave = get_path(d, "placebos.behave")
    pct = _number(get_path(d, "placebos.random_signal_percentile"))
    ok = behave is True and pct is not None and pct >= t.placebo_percentile_min
    return pct, t.placebo_percentile_min, ok, None if behave is True else "placebos (a)-(c) did not behave"


def _plateau_oat(d: Mapping[str, Any], t: GateThresholds):
    r10 = _number(get_path(d, "sensitivity.oat_min_r10"))
    r20 = _number(get_path(d, "sensitivity.oat_min_r20"))
    step = _number(get_path(d, "sensitivity.oat_max_step"))
    sign = get_path(d, "sensitivity.oat_sign_change")
    # Every template has a five-value sweep, so r10 always exists (three-value sweeps only feed r20).
    ok = r10 is not None and r10 >= t.plateau_r10_min and r20 is not None and r20 >= t.plateau_r20_min and step is not None \
        and step < t.plateau_max_step and sign is False
    return {"r10": r10, "r20": r20, "max_step": step, "sign_change": sign}, {
        "r10": t.plateau_r10_min, "r20": t.plateau_r20_min, "max_step": t.plateau_max_step}, ok, None


def _plateau_joint(d: Mapping[str, Any], t: GateThresholds):
    share = _number(get_path(d, "sensitivity.joint_positive_share"))
    med = _number(get_path(d, "sensitivity.joint_median_r"))
    ok = share is not None and share >= t.joint_positive_share_min and med is not None and med >= t.joint_median_r_min
    return {"positive_share": share, "median_r": med}, {
        "positive_share": t.joint_positive_share_min, "median_r": t.joint_median_r_min}, ok, None


_BOTH = FAMILIES
GATES: tuple[_Gate, ...] = (
    _Gate("dsr", ("significance.dsr",), _BOTH, _ge("significance.dsr", "dsr_min")),
    _Gate("pbo", ("pbo.pbo",), _BOTH, _le("pbo.pbo", "pbo_max")),
    _Gate("bootstrap_sharpe", ("bootstrap.sharpe_p5",), _BOTH,
          _gt("bootstrap.sharpe_p5", "bootstrap_sharpe_lower_min")),
    _Gate("break_even_costs", ("implementation.break_even_cost_multiple",), _BOTH,
          _ge("implementation.break_even_cost_multiple", "break_even_multiple_min")),
    _Gate("execution_lag", ("robustness.lag2_sharpe_ratio",), _BOTH,
          _ge("robustness.lag2_sharpe_ratio", "lag2_ratio_min")),
    _Gate("double_costs", ("robustness.sharpe_cost_2x",), _BOTH,
          _gt("robustness.sharpe_cost_2x", "sharpe_at_2x_costs_min")),
    _Gate("leave_one_out", ("robustness.leave_one_out_min_sharpe",), ("trend",),
          _gt("robustness.leave_one_out_min_sharpe", "leave_one_out_min_sharpe")),
    _Gate("subsamples", ("robustness.subsample_positive_share",), ("factor",),
          _ge("robustness.subsample_positive_share", "subsample_positive_share_min")),
    _Gate("walk_forward", ("walkforward.oos_positive_share",), _BOTH,
          _ge("walkforward.oos_positive_share", "walkforward_positive_share_min")),
    _Gate("factor_alpha_t", ("benchmark.factor.alpha_t",), ("factor",),
          _ge("benchmark.factor.alpha_t", "factor_alpha_t_min")),
    _Gate("ic_t", ("signal.ic_t_nw",), ("factor",), _ge("signal.ic_t_nw", "ic_t_min")),
    _Gate("average_exposure", ("benchmarks.beats_average_exposure",), ("trend",),
          _is_true("benchmarks.beats_average_exposure")),
    _Gate("placebos", ("placebos.behave", "placebos.random_signal_percentile"), _BOTH, _placebos),
    _Gate("max_drawdown", ("drawdown.max_dd",), _BOTH, _le("drawdown.max_dd", "max_drawdown_limit")),
    _Gate("plateau_one_at_a_time", ("sensitivity.oat_min_r10", "sensitivity.oat_min_r20",
                                    "sensitivity.oat_max_step", "sensitivity.oat_sign_change"), _BOTH, _plateau_oat),
    _Gate("plateau_heatmaps", ("sensitivity.heatmap_min_share",), _BOTH,
          _ge("sensitivity.heatmap_min_share", "heatmap_share_min")),
    _Gate("plateau_joint", ("sensitivity.joint_positive_share", "sensitivity.joint_median_r"), _BOTH, _plateau_joint),
)
GATE_KEYS: dict[str, tuple[str, ...]] = {g.name: g.keys for g in GATES}


def evaluate(diagnostics: Mapping[str, Any], thresholds: Optional[GateThresholds] = None, *,
             family: str, pending: Iterable[str] = ()) -> list[GateResult]:
    """Every hard gate, in `GATES` order; gates outside `family` come back with
    `applicable=False, passed=True` and never count. A gate named in `pending` - one whose
    input this run has not computed yet - comes back `pending` with no value and
    `passed=None` (R133); the provisional table names them, the final one never does."""
    if family not in FAMILIES:
        raise ValueError(f"family must be one of {FAMILIES}")
    waiting = frozenset(pending)
    unknown = waiting - set(GATE_KEYS)
    if unknown:
        raise ValueError(f"unknown gates: {sorted(unknown)}")
    t = thresholds or GateThresholds()
    out = []
    for gate in GATES:
        if family not in gate.families:
            out.append(GateResult(gate.name, None, None, True, False, gate.keys, f"{family} template: not applicable"))
            continue
        value, threshold, passed, note = gate.check(diagnostics, t)
        if gate.name in waiting:
            out.append(GateResult(gate.name, None, threshold, None, True, gate.keys,
                                  PENDING_NOTES.get(gate.name, "not computed yet"), PENDING))
            continue
        out.append(GateResult(gate.name, value, threshold, bool(passed), True, gate.keys, note))
    return out


def review_checks(diagnostics: Mapping[str, Any], thresholds: Optional[GateThresholds] = None) -> list[GateResult]:
    """B2's soft checks (a breach means review, not a failed gate)."""
    t = thresholds or GateThresholds()
    es = _number(get_path(diagnostics, "tail.es99_monthly_over_sigma"))
    ex10 = _number(get_path(diagnostics, "concentration.ex_top10_months_sharpe"))
    return [
        GateResult("fat_tail", es, t.es99_sigma_multiple_max, es is not None and es <= t.es99_sigma_multiple_max,
                   True, ("tail.es99_monthly_over_sigma",)),
        GateResult("ex_top10_months", ex10, 0.0, ex10 is not None and ex10 > 0, True,
                   ("concentration.ex_top10_months_sharpe",)),
    ]


def failures(gate_results: list[GateResult]) -> list[GateResult]:
    """The gates that failed. A pending gate has not failed: it has not been computed."""
    return [g for g in gate_results if g.status == FAILED]


def verdict(gate_results: list[GateResult], pbo: Optional[float], *, pbo_reject_above: float = PBO_REJECT_ABOVE) -> str:
    """`validated` (all pass), `unvalidated` (exactly one fails), `rejected` (two or more,
    or PBO > `pbo_reject_above`). Refuses (ValueError) a table that still holds a pending
    gate: a verdict counts only gates that were computed (R133)."""
    waiting = [g.name for g in gate_results if g.status == PENDING]
    if waiting:
        raise ValueError(f"no verdict while gates are pending: {waiting}")
    value = _number(pbo)
    if value is not None and value > pbo_reject_above:
        return REJECTED
    failed = len(failures(gate_results))
    if failed == 0:
        return VALIDATED
    return UNVALIDATED if failed == 1 else REJECTED
