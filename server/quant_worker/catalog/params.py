"""Parameter schemas for the six templates (R17, R20).

Every default is the published value from Appendix A; the bounds are what the
API accepts (PR 3) and what the B3 sensitivity grid may reach (±20%, with some
room). Every optional exit and filter is a boolean that is **off by default**
(R20); turning one on, or changing any default, counts as a trial (§6).

Pydantic only - no NumPy - so the API can validate a deployment's parameters
without loading the worker's numerics. `extra="forbid"`: an unknown key is an
error, not a silently ignored typo.

Sensitivity (B3) names fields of these models; `server.quant_worker.engine.
validation.sensitivity` holds the grid. Constants a template does not expose
here (the base EWMAC pairs, breakout windows, momentum windows) are in its
strategy module and are scaled through the `*_multiplier` fields.
"""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator


class TemplateParams(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)


# --- trend ---------------------------------------------------------------------------


class TrendEnsembleParams(TemplateParams):
    """T1 `trend_ensemble` (A1)."""

    # Scale the base rule sets together: EWMAC (16,64), (32,128), (64,256);
    # breakout 40/80/160; excess-return momentum 63/126/252 (B3: 0.8-1.2).
    ewmac_multiplier: float = Field(1.0, ge=0.5, le=1.5)
    breakout_multiplier: float = Field(1.0, ge=0.5, le=1.5)
    tsmom_multiplier: float = Field(1.0, ge=0.5, le=1.5)
    # A0 volatility: EWMA span, blend weight on the fast estimate, floor.
    vol_span: int = Field(35, ge=10, le=100)
    vol_blend: float = Field(0.7, ge=0.0, le=1.0)
    vol_floor: float = Field(0.04, ge=0.01, le=0.20)
    vol_target: float = Field(0.10, gt=0.0, le=0.25)  # σ_tgt
    forecast_cap: float = Field(20.0, gt=0.0, le=40.0)
    fdm_cap: float = Field(2.5, ge=1.0, le=5.0)
    idm_cap: float = Field(2.5, ge=1.0, le=5.0)
    idm_window_weeks: int = Field(104, ge=26, le=260)
    position_cap: float = Field(0.30, gt=0.0, le=1.0)  # x_cap
    gross_cap: float = Field(1.0, gt=0.0, le=1.0)
    buffer: float = Field(0.10, ge=0.0, le=0.5)
    # `estimated`: expanding reference-set scalars from data <= t-1; `fixed`:
    # literature values (B1 row 10's check).
    scalar_mode: Literal["estimated", "fixed"] = "estimated"
    # `short` is a backtest-and-paper option only (§II non-goals).
    short_mode: Literal["flat", "short"] = "flat"
    x1_vol_brake: bool = False
    x2_fast_veto: bool = False
    q1_dead_zone: bool = False
    dead_zone: float = Field(5.0, ge=0.0, le=20.0)


class SmaTimingParams(TemplateParams):
    """T2 `sma_timing` (A2)."""

    sma_months: int = Field(10, ge=3, le=24)
    weighting: Literal["equal", "invvol"] = "equal"
    vol_span: int = Field(35, ge=10, le=100)
    vol_blend: float = Field(0.7, ge=0.0, le=1.0)
    vol_floor: float = Field(0.04, ge=0.01, le=0.20)
    x1_weekly_exit: bool = False
    x2_atr_stop: bool = False
    atr_multiple: float = Field(3.0, gt=0.0, le=10.0)
    atr_window: int = Field(20, ge=5, le=100)
    q1_band: bool = False
    band: float = Field(0.02, ge=0.0, le=0.10)


class MomentumRotationParams(TemplateParams):
    """T3 `momentum_rotation` (A3). `top_k <= floor(N/2)` is checked against the list (R46)."""

    top_k: int = Field(3, ge=1, le=15)
    window_multiplier: float = Field(1.0, ge=0.5, le=1.5)  # scales 63/126/252
    hold_buffer: int = Field(1, ge=0, le=5)  # keep while rank <= K + hold_buffer
    weighting: Literal["equal", "invvol"] = "equal"
    tranches: Literal[1, 2, 4] = 1
    vol_span: int = Field(35, ge=10, le=100)
    vol_blend: float = Field(0.7, ge=0.0, le=1.0)
    vol_floor: float = Field(0.04, ge=0.01, le=0.20)
    x1_slot_crash: bool = False
    x2_weekly_filter: bool = False
    q1_consistency: bool = False


# --- factor --------------------------------------------------------------------------


class _StockUniverseParams(TemplateParams):
    """A4's Uv: common stock, one class per company, price and liquidity floors, top N by cap."""

    universe_top_n: int = Field(1000, ge=50, le=3000)
    price_min: float = Field(5.0, ge=0.0)
    adv_min: float = Field(5e6, ge=0.0)  # 63-day median dollar volume
    fundamentals_lag: int = Field(3, ge=0, le=30)  # sessions (B2 stress: 1/3/10)
    stale_months: int = Field(15, ge=3, le=36)
    vol_span: int = Field(35, ge=10, le=100)
    vol_blend: float = Field(0.7, ge=0.0, le=1.0)
    vol_floor: float = Field(0.04, ge=0.01, le=0.20)


class _HysteresisParams(_StockUniverseParams):
    """Top-20% entry, 30% exit, cap `max(cap_floor, cap_multiple / n_hold)`, sector cap (A4, A6)."""

    rank_buffer_ratio: float = Field(1.1, ge=1.0, le=2.0)  # holdings kept to rank 1,100 of 1,000
    enter: float = Field(0.20, gt=0.0, le=1.0)
    exit: float = Field(0.30, gt=0.0, le=1.0)
    cap_floor: float = Field(0.02, gt=0.0, le=1.0)
    cap_multiple: float = Field(1.5, gt=0.0, le=10.0)
    sector_slack: float = Field(0.05, ge=0.0, le=1.0)

    @model_validator(mode="after")
    def _exit_not_tighter_than_entry(self):
        if self.exit < self.enter:
            raise ValueError("exit must be >= enter")
        return self


class MultiFactorParams(_HysteresisParams):
    """F1 `multi_factor` (A4)."""

    tranches: int = Field(4, ge=1, le=4)
    momentum_lookback: int = Field(252, ge=100, le=400)  # sessions: P[d-skip] / P[d-lookback]
    momentum_skip: int = Field(21, ge=0, le=63)
    lowvol_window: int = Field(252, ge=100, le=400)
    weight_value: float = Field(1.0, ge=0.0, le=5.0)  # style weights, renormalised
    weight_momentum: float = Field(1.0, ge=0.0, le=5.0)
    weight_quality: float = Field(1.0, ge=0.0, le=5.0)
    weight_lowvol: float = Field(1.0, ge=0.0, le=5.0)
    sector_neutral: bool = True  # B1 row 8: also run without
    long_short: bool = False  # backtest-only
    x1_idio_crash: bool = False
    x2_vol_managed: bool = False
    q1_deal_pinned: bool = False

    @model_validator(mode="after")
    def _some_style_weight(self):
        if self.weight_value + self.weight_momentum + self.weight_quality + self.weight_lowvol <= 0:
            raise ValueError("at least one style weight must be positive")
        return self


class ConservativeFormulaParams(_StockUniverseParams):
    """F2 `conservative_formula` (A5). No rank buffer: the published rule has none."""

    keep_lowvol: float = Field(0.5, gt=0.0, le=1.0)
    n_hold: int = Field(100, ge=10, le=500)
    vol_months: int = Field(36, ge=12, le=60)
    momentum_months: int = Field(12, ge=3, le=24)  # P[ME(m-1)] / P[ME(m-momentum_months)]
    tranches: Literal[1, 3] = 1
    sector_cap: Literal["none", "capweight_plus"] = "none"  # both are reported (A5)
    sector_slack: float = Field(0.10, ge=0.0, le=1.0)
    x1_idio_crash: bool = False
    x2_sector_drawdown: bool = False
    q1_payout_coverage: bool = False


class ResidualMomentumParams(_HysteresisParams):
    """F3 `residual_momentum` (A6)."""

    regression_months: int = Field(36, ge=12, le=60)
    min_regression_obs: int = Field(30, ge=6, le=60)
    ranking_months: int = Field(11, ge=3, le=24)  # months m-12 .. m-2 by default
    min_ranking_obs: int = Field(9, ge=2, le=24)
    x1_vol_scaling: bool = False
    x2_panic_brake: bool = False
    q1_info_continuity: bool = False

    @model_validator(mode="after")
    def _minimums_fit_windows(self):
        if self.min_regression_obs > self.regression_months:
            raise ValueError("min_regression_obs must be <= regression_months")
        if self.min_ranking_obs > self.ranking_months:
            raise ValueError("min_ranking_obs must be <= ranking_months")
        return self


PARAMS_MODELS: dict[str, type[TemplateParams]] = {
    "trend_ensemble": TrendEnsembleParams,
    "sma_timing": SmaTimingParams,
    "momentum_rotation": MomentumRotationParams,
    "multi_factor": MultiFactorParams,
    "conservative_formula": ConservativeFormulaParams,
    "residual_momentum": ResidualMomentumParams,
}
