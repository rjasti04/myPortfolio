"""A version's pre-registration: hypothesis, metrics and pass/fail thresholds (intent §7, §8; R37).

Written once, before the version's first backtest, and never replaced:
`deployment_versions.preregistration` is frozen by a trigger for every role
(the trigger half of R37, proven on PostgreSQL by
`scripts/check_quant_worker_grants.py`); `write_once` is the service half the
API (PR 3) calls before it writes the column. The research jobs
(`engine/research.py`) refuse a version without one, or with one that has no
max-drawdown limit.

Fields:

- `hypothesis` - 20 to 4,000 characters (spec §2 `PreregistrationIn`).
- `metrics` - the diagnostics the owner commits to judging (B2 names, e.g.
  `return_risk.sharpe`); 1 to 40 distinct non-blank names of at most 100
  characters. Not checked against `metrics.B2_KEYS`: that table lives with
  NumPy, and this module must not.
- `gates` - gate thresholds that may only **tighten** the §7 / B2 / B3
  defaults (a `min` may rise, a `max` may fall); unknown names are refused.
- `max_drawdown_limit` - required, in (0, 1]: the version's own max-DD gate
  (the intent gives it no default).
- `published_sharpe` and `published_source` - optional, together: the
  annualised Sharpe the template's literature reports and where. §7 judges a
  version against 50% of it (publication decay, B1 row 12): the backtest's PSR
  against that haircut is reported only when the owner states one. The catalog
  holds no such number - it depends on the paper, universe and period the
  owner cites.

Standard library and Pydantic only - no NumPy - so the API can import it.
`GATE_DEFAULTS` and `GATE_DIRECTIONS` mirror
`engine.validation.gates.GateThresholds` and its `_DIRECTIONS` (which import
NumPy through `engine.metrics`); `test_quant_validation.py` holds the two
copies equal.
"""

from __future__ import annotations

import math
from typing import Any, Mapping, Optional

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

# Mirrors `gates.GateThresholds` (defaults) and `gates._DIRECTIONS`, minus
# `max_drawdown_limit`, which is its own required field here.
GATE_DEFAULTS: dict[str, float] = {
    "dsr_min": 0.95,
    "pbo_max": 0.20,
    "pbo_reject_above": 0.5,
    "bootstrap_sharpe_lower_min": 0.0,
    "break_even_multiple_min": 3.0,
    "lag2_ratio_min": 0.70,
    "sharpe_at_2x_costs_min": 0.0,
    "leave_one_out_min_sharpe": 0.0,
    "subsample_positive_share_min": 0.90,
    "walkforward_positive_share_min": 0.60,
    "factor_alpha_t_min": 2.0,
    "ic_t_min": 2.0,
    "placebo_percentile_min": 0.95,
    "plateau_r10_min": 0.7,
    "plateau_r20_min": 0.5,
    "plateau_max_step": 0.3,
    "heatmap_cell_r_min": 0.5,
    "heatmap_share_min": 0.6,
    "joint_positive_share_min": 0.9,
    "joint_median_r_min": 0.7,
    "es99_sigma_multiple_max": 3.0,
}
GATE_DIRECTIONS: dict[str, str] = {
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
    "plateau_r10_min": "min",
    "plateau_r20_min": "min",
    "plateau_max_step": "max",
    "heatmap_cell_r_min": "min",
    "heatmap_share_min": "min",
    "joint_positive_share_min": "min",
    "joint_median_r_min": "min",
    "es99_sigma_multiple_max": "max",
}
MAX_DRAWDOWN_KEY = "max_drawdown_limit"
HYPOTHESIS_MIN, HYPOTHESIS_MAX = 20, 4000
MAX_METRICS = 40
METRIC_NAME_MAX = 100
SOURCE_MAX = 500


class PreregistrationLocked(ValueError):
    """A pre-registration is already set; it is never replaced (R37)."""


class Preregistration(BaseModel):
    """One version's pre-registration (module docstring)."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    hypothesis: str = Field(min_length=HYPOTHESIS_MIN, max_length=HYPOTHESIS_MAX)
    metrics: tuple[str, ...] = Field(min_length=1, max_length=MAX_METRICS)
    gates: dict[str, float] = Field(default_factory=dict)
    max_drawdown_limit: float = Field(gt=0.0, le=1.0)
    published_sharpe: Optional[float] = Field(None, gt=0.0, le=5.0)
    published_source: Optional[str] = Field(None, min_length=1, max_length=SOURCE_MAX)

    @model_validator(mode="after")
    def _published_with_source(self):
        if (self.published_sharpe is None) != (self.published_source is None):
            raise ValueError("published_sharpe and published_source are given together or not at all")
        return self

    @field_validator("hypothesis")
    @classmethod
    def _hypothesis_not_blank(cls, value: str) -> str:
        if len(value.strip()) < HYPOTHESIS_MIN:
            raise ValueError(f"the hypothesis needs at least {HYPOTHESIS_MIN} non-blank characters")
        return value

    @field_validator("metrics")
    @classmethod
    def _metric_names(cls, value: tuple[str, ...]) -> tuple[str, ...]:
        names = tuple(v.strip() for v in value)
        if any(not n or len(n) > METRIC_NAME_MAX for n in names):
            raise ValueError(f"each metric name must be 1-{METRIC_NAME_MAX} characters")
        if len(set(names)) != len(names):
            raise ValueError("metric names must be distinct")
        return names

    @field_validator("gates")
    @classmethod
    def _gates_only_tighten(cls, value: dict[str, float]) -> dict[str, float]:
        if MAX_DRAWDOWN_KEY in value:
            raise ValueError(f"{MAX_DRAWDOWN_KEY} is its own field, not a gate override")
        unknown = sorted(set(value) - set(GATE_DIRECTIONS))
        if unknown:
            raise ValueError(f"unknown gate thresholds: {unknown}")
        for name, raw in value.items():
            if isinstance(raw, bool) or not isinstance(raw, (int, float)) or not math.isfinite(raw):
                raise ValueError(f"{name} must be a finite number")
            default = GATE_DEFAULTS[name]
            if GATE_DIRECTIONS[name] == "min" and raw < default:
                raise ValueError(f"{name} may only be tightened: {raw} < {default}")
            if GATE_DIRECTIONS[name] == "max" and raw > default:
                raise ValueError(f"{name} may only be tightened: {raw} > {default}")
        return {name: float(raw) for name, raw in value.items()}

    def gate_values(self) -> dict[str, float]:
        """The mapping `gates.GateThresholds.from_preregistration` takes."""
        return {**self.gates, MAX_DRAWDOWN_KEY: self.max_drawdown_limit}


def parse(value: Optional[Mapping[str, Any]]) -> Preregistration:
    """A stored pre-registration (JSON) as the model; raises `pydantic.ValidationError`
    or ValueError when it is missing or invalid."""
    if value is None:
        raise ValueError("no pre-registration")
    return Preregistration.model_validate(dict(value))


def has_max_drawdown_limit(value: Optional[Mapping[str, Any]]) -> bool:
    """Whether a stored pre-registration names a max-drawdown limit at all (the research
    job refuses one that does not with its own fixed sentence)."""
    return isinstance(value, Mapping) and value.get(MAX_DRAWDOWN_KEY) is not None


def write_once(current: Optional[Mapping[str, Any]], new: Mapping[str, Any] | Preregistration) -> dict[str, Any]:
    """The JSON to store as a version's pre-registration - only when there is none yet.

    Raises `PreregistrationLocked` when `current` is set (even to an identical
    value: a pre-registration is written once, not re-confirmed), and
    `pydantic.ValidationError` when `new` is invalid."""
    if current is not None:
        raise PreregistrationLocked("this version's pre-registration is already set and cannot be replaced")
    model = new if isinstance(new, Preregistration) else Preregistration.model_validate(dict(new))
    return model.model_dump(mode="json")
