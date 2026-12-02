"""Fill conventions (intent §6 "Signal and execution", A0; R19 DELISTED, R22).

- **Rebalances**: orders formed from SIGNAL(t) fill at the adjusted close of
  session t + lag; lag ∈ {1, 2, 5, 10}, default 1 (the live order goes out 15
  minutes before the close of t+1 and is simulated at that close).
- **Protective exits** (§10 stops): fill at the adjusted open of t+1 with 3×
  the normal half-spread (`costs.PROTECTIVE_SPREAD_MULTIPLE`).
- **No bar, zero volume** (A0 STALE/HALTED on the fill session), or a session
  after the symbol's last bar: the order does not fill. It is dropped - never
  re-sent the same session - and recomputed at the next SIGNAL (A0 "partial or
  unfilled at session end").
- **DELISTED**: a position still held after a delisted symbol's last bar
  (`panel.delist_idx`) is closed on the session after that bar at the last
  adjusted close × (1 + delisting return): −30% performance-related or
  unknown, 0% merger, −50% under the stress flag
  (`data.delisting.delisting_return`). The close-out carries no trading cost.
"""

from __future__ import annotations

import numpy as np

from server.quant_worker.catalog.context import NEVER, Panel
from server.quant_worker.data.delisting import UNKNOWN, delisting_return

LAGS = (1, 2, 5, 10)
DEFAULT_LAG = 1
REBALANCE = "rebalance"
PROTECTIVE = "protective"
KINDS = (PROTECTIVE, REBALANCE)


def validate_lag(lag: int) -> int:
    if lag not in LAGS:
        raise ValueError(f"lag must be one of {LAGS}")
    return int(lag)


def rebalance_fill_idx(t: int, lag: int = DEFAULT_LAG) -> int:
    """The session a rebalance formed at SIGNAL(t) fills at (its close)."""
    return t + validate_lag(lag)


def protective_fill_idx(t: int) -> int:
    """The session a protective exit triggered at the close of t fills at (its open)."""
    return t + 1


def fill_prices(panel: Panel, idx: int, cols: np.ndarray, kind: str) -> np.ndarray:
    """Adjusted close (rebalance) or adjusted open (protective) at session `idx`."""
    cols = np.asarray(cols, dtype=np.int64)
    source = panel.open if kind == PROTECTIVE else panel.close
    return np.asarray(source[idx, cols], dtype=np.float64)


def fillable(panel: Panel, idx: int, cols: np.ndarray, kind: str = REBALANCE) -> np.ndarray:
    """Whether an order in each column can fill at session `idx`: a positive fill price,
    volume > 0, and not after a delisted symbol's last bar."""
    cols = np.asarray(cols, dtype=np.int64)
    price = fill_prices(panel, idx, cols, kind)
    volume = np.nan_to_num(np.asarray(panel.volume[idx, cols], dtype=np.float64), nan=0.0)
    listed = (panel.delist_idx[cols] == NEVER) | (idx <= panel.delist_idx[cols])
    with np.errstate(invalid="ignore"):
        return np.isfinite(price) & (price > 0) & (volume > 0) & listed


def delisted_on(panel: Panel, idx: int) -> np.ndarray:
    """Columns whose close-out session is `idx` (the session after their last bar)."""
    d = panel.delist_idx
    return np.nonzero((d != NEVER) & (d + 1 == idx))[0]


def delisting_exit_price(panel: Panel, col: int, *, stress: bool = False) -> tuple[float, float, str]:
    """(exit price, delisting return, reason) for a delisted column: last close × (1 + return)."""
    last = int(panel.delist_idx[col])
    reason = panel.delisting_reason[col] or UNKNOWN
    ret = delisting_return(reason, stress=stress)
    return float(panel.close[last, col]) * (1.0 + ret), ret, reason
