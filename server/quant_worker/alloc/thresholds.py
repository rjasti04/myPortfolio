"""Per-deployment risk thresholds (intent §10, C2 "Deployment drawdown" rows; R27, R64).

| Level | Threshold | Default | Action |
| :--- | :--- | :--- | :--- |
| Position | `stop_loss_pct` below the average entry price | off (10% when on) | sell the position |
| | `trailing_stop` below the highest close since entry, % or k × ATR(20) | off (3 × ATR when on) | same |
| | re-entry after a stop: the signal must reset **and** a cool-down pass | 5 sessions; 31 after a losing stop in a taxable account | blocks the buy-back |
| Deployment | drawdown ladder: exposure 100% to a −10% drawdown, linear to 25% at −25%, floor 25%, restored the same way | on | de-/re-risking |
| | `daily_loss_pct` | 5% | pause |
| | realised 20-day vol > 1.5 × budget | on | scale to budget; restore when the 63-day vol ≤ budget |
| | `breakdown_multiple`, `active_breakdown` | 1.25 × the backtest's worst | pause |

Pure functions over arrays. The simulator applies every row except the two
breakdown rules: they compare against *the backtest's own* worst drawdown, so a
backtest cannot apply them to itself without look-ahead - they take that worst
drawdown as an argument and are for the live cycle (PR 4) and the monitor.

Conventions: drawdowns and returns are signed fractions (−0.12 = 12% down);
`stop_loss_pct`, `trailing_stop_pct` and `daily_loss_pct` are positive
magnitudes (0.10 = 10%). A threshold hit at exact equality fires. Stops apply
to long positions; a short (backtest-only, A1 `short_mode`) carries none.
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Optional

import numpy as np

ANNUALISATION = 252
ATR_WINDOW = 20
TAXABLE = "taxable"


@dataclass(frozen=True)
class Thresholds:
    """A deployment's §10 thresholds. Defaults are §10's: stops off, the rest on.

    `pause_sessions` is the simulator's model of the owner resuming a paused
    deployment (live, a pause holds until the owner acts; a backtest has no
    owner): new buys stay blocked for that many sessions after the trigger."""

    stop_loss_pct: Optional[float] = None  # 0.10 when on
    trailing_stop_pct: Optional[float] = None
    trailing_stop_atr: Optional[float] = None  # k; 3.0 when on
    atr_window: int = ATR_WINDOW
    reentry_cooldown: int = 5
    reentry_cooldown_taxable_loss: int = 31
    drawdown_ladder: bool = True
    ladder_start: float = -0.10
    ladder_end: float = -0.25
    ladder_floor: float = 0.25
    daily_loss_pct: Optional[float] = 0.05
    vol_scaling: bool = True
    vol_trigger_multiple: float = 1.5
    vol_fast_window: int = 20
    vol_slow_window: int = 63
    breakdown_multiple: float = 1.25
    active_breakdown_multiple: float = 1.25
    pause_sessions: int = 5

    def __post_init__(self) -> None:
        for name in ("stop_loss_pct", "trailing_stop_pct", "daily_loss_pct"):
            value = getattr(self, name)
            if value is not None and not 0 < value < 1:
                raise ValueError(f"{name} must be in (0, 1) or None")
        if self.trailing_stop_atr is not None and not self.trailing_stop_atr > 0:
            raise ValueError("trailing_stop_atr must be > 0 or None")
        if not self.ladder_end < self.ladder_start <= 0:
            raise ValueError("ladder_end < ladder_start <= 0 required")
        if not 0 < self.ladder_floor <= 1:
            raise ValueError("ladder_floor must be in (0, 1]")
        for name in ("atr_window", "vol_fast_window", "vol_slow_window"):
            if getattr(self, name) < 2:
                raise ValueError(f"{name} must be >= 2")
        for name in ("reentry_cooldown", "reentry_cooldown_taxable_loss", "pause_sessions"):
            if getattr(self, name) < 0:
                raise ValueError(f"{name} must be >= 0")

    @property
    def any_position_stop(self) -> bool:
        return self.stop_loss_pct is not None or self.trailing_stop_pct is not None or self.trailing_stop_atr is not None


# --- position level -------------------------------------------------------------------


def stop_loss_hit(close: np.ndarray, avg_entry: np.ndarray, pct: Optional[float]) -> np.ndarray:
    """close ≤ average entry × (1 − pct). False where either price is missing or `pct` is None."""
    close = np.asarray(close, dtype=np.float64)
    if pct is None:
        return np.zeros(close.shape, dtype=bool)
    with np.errstate(invalid="ignore"):
        return np.nan_to_num(close, nan=np.inf) <= np.asarray(avg_entry, dtype=np.float64) * (1.0 - pct)


def trailing_stop_hit(close: np.ndarray, peak: np.ndarray, *, pct: Optional[float] = None,
                      atr: Optional[np.ndarray] = None, k: Optional[float] = None) -> np.ndarray:
    """close ≤ highest close since entry × (1 − pct), or ≤ that peak − k × ATR. Either form may be on."""
    close = np.nan_to_num(np.asarray(close, dtype=np.float64), nan=np.inf)
    peak = np.asarray(peak, dtype=np.float64)
    hit = np.zeros(close.shape, dtype=bool)
    with np.errstate(invalid="ignore"):
        if pct is not None:
            hit |= close <= peak * (1.0 - pct)
        if k is not None and atr is not None:
            atr = np.asarray(atr, dtype=np.float64)
            hit |= (atr > 0) & (close <= peak - k * atr)  # a zero range (no high/low data) never fires
    return hit


def average_true_range(high: np.ndarray, low: np.ndarray, close: np.ndarray, window: int = ATR_WINDOW) -> np.ndarray:
    """ATR(window): the simple mean of the true range over the last `window` sessions
    (inclusive) with a valid range; causal, (T, N). TR = max(H − L, |H − C₋₁|, |L − C₋₁|);
    the first row (no previous close) uses H − L. NaN until `window` ranges exist."""
    high = np.asarray(high, dtype=np.float64)
    low = np.asarray(low, dtype=np.float64)
    close = np.asarray(close, dtype=np.float64)
    prev = np.full(close.shape, np.nan)
    prev[1:] = close[:-1]
    with np.errstate(invalid="ignore"):
        tr = np.fmax(np.fmax(high - low, np.abs(high - prev)), np.abs(low - prev))
    valid = ~np.isnan(tr)
    csum = np.cumsum(np.where(valid, tr, 0.0), axis=0)
    ccount = np.cumsum(valid, axis=0).astype(np.float64)
    total, count = csum.copy(), ccount.copy()
    if tr.shape[0] > window:
        total[window:] -= csum[:-window]
        count[window:] -= ccount[:-window]
    with np.errstate(invalid="ignore", divide="ignore"):
        out = total / count
    out[count < window] = np.nan
    return out


def cooldown_sessions(losing: np.ndarray, account_type: str, thresholds: Thresholds) -> np.ndarray:
    """5 sessions; 31 after a losing stop in a taxable account (wash sales)."""
    losing = np.asarray(losing, dtype=bool)
    long_wait = thresholds.reentry_cooldown_taxable_loss if account_type == TAXABLE else thresholds.reentry_cooldown
    return np.where(losing, max(long_wait, thresholds.reentry_cooldown), thresholds.reentry_cooldown).astype(np.int64)


def reentry_allowed(signal_reset: np.ndarray, sessions_since_stop: np.ndarray, losing: np.ndarray,
                    account_type: str, thresholds: Thresholds) -> np.ndarray:
    """After a stop, a buy-back needs both: the template's target went to ≤ 0 at a
    signal day after the stop (`signal_reset`) and the cool-down has passed."""
    waited = np.asarray(sessions_since_stop, dtype=np.int64) >= cooldown_sessions(losing, account_type, thresholds)
    return np.asarray(signal_reset, dtype=bool) & waited


# --- deployment level -----------------------------------------------------------------


def drawdown(nav: float, peak: float) -> float:
    """Signed drawdown from the running peak (0 at a new high)."""
    if not (peak > 0 and math.isfinite(nav)):
        return 0.0
    return min(0.0, nav / peak - 1.0)


def ladder_exposure(dd: float, thresholds: Thresholds) -> float:
    """The drawdown ladder: 1.0 down to `ladder_start` (−10%), linear to `ladder_floor`
    (25%) at `ladder_end` (−25%), the floor beyond. A function of the current
    drawdown only, so exposure is restored the same way it was cut."""
    if not thresholds.drawdown_ladder or dd >= thresholds.ladder_start:
        return 1.0
    if dd <= thresholds.ladder_end:
        return thresholds.ladder_floor
    share = (thresholds.ladder_start - dd) / (thresholds.ladder_start - thresholds.ladder_end)
    return 1.0 - share * (1.0 - thresholds.ladder_floor)


def daily_loss_breached(day_return: float, thresholds: Thresholds) -> bool:
    """A one-day loss of `daily_loss_pct` or more (−5% by default) → pause."""
    return thresholds.daily_loss_pct is not None and math.isfinite(day_return) and day_return <= -thresholds.daily_loss_pct


def realised_vol(returns: np.ndarray, window: int) -> float:
    """Annualised sample standard deviation of the last `window` daily returns; NaN if fewer."""
    tail = np.asarray(returns, dtype=np.float64)[-window:]
    tail = tail[np.isfinite(tail)]
    if tail.size < window:
        return math.nan
    return float(np.std(tail, ddof=1) * math.sqrt(ANNUALISATION))


def vol_scale(vol_fast: float, vol_slow: float, budget_vol: Optional[float], scaled: bool,
              thresholds: Thresholds) -> tuple[float, bool]:
    """Realised-vol scaling (§10, C2): when the 20-day vol exceeds 1.5 × budget, scale
    exposure to `budget / vol20`; keep scaling (never above 1) until the 63-day vol is
    back within budget, then restore. Returns (scale, scaled)."""
    if not thresholds.vol_scaling or budget_vol is None or not budget_vol > 0:
        return 1.0, False
    fast_ok = math.isfinite(vol_fast) and vol_fast > 0
    if not scaled and fast_ok and vol_fast > thresholds.vol_trigger_multiple * budget_vol:
        scaled = True
    elif scaled and math.isfinite(vol_slow) and vol_slow <= budget_vol:
        scaled = False
    if not scaled:
        return 1.0, False
    return (min(1.0, budget_vol / vol_fast) if fast_ok else 1.0), True


def breakdown_breached(dd: float, worst_backtest_dd: float, thresholds: Thresholds) -> bool:
    """`breakdown_multiple`: total drawdown beyond 1.25 × the backtest's worst (both ≤ 0)."""
    return worst_backtest_dd < 0 and dd < thresholds.breakdown_multiple * worst_backtest_dd


def active_breakdown_breached(active_dd: float, worst_active_dd: float, thresholds: Thresholds) -> bool:
    """`active_breakdown` (long-only factor): drawdown of the return relative to the
    benchmark beyond 1.25 × the backtest's worst relative drawdown."""
    return worst_active_dd < 0 and active_dd < thresholds.active_breakdown_multiple * worst_active_dd
