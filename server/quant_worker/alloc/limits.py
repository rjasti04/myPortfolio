"""Dollar limits: three layers, clip-and-carry, the daily cap (intent §9 "Dollar limits"; R27, R60).

Every order passes all three layers:

| Layer | Limits |
| :--- | :--- |
| Per deployment (owner) | allocated capital · max $ per order · max $ traded per day · max $ per position |
| Global (owner) | total capital cap · max $ per order · max $ per day · max active deployments |
| Env ceilings (operator) | `QUANT_MAX_ORDER_NOTIONAL`, `QUANT_MAX_DAILY_NOTIONAL`, `QUANT_MAX_GROSS` |

The tightest value across the layers binds (`DollarLimits`); the UI can only
be tighter than the env. Behaviour, each a pure function over arrays:

- `clip_order`: an order above its cap is clipped and the rest **carries** to
  the next cycle;
- `apply_daily_cap`: orders are taken in priority order (A0: risk exits →
  sells → buys, |delta $| descending within a class, so the largest gaps go
  first); once the day's cap is spent the remaining orders wait - deferred and
  carried, never dropped. Because sells precede buys, a risk-reducing order is
  never queued behind a buy;
- `limit_position` and `refuse_increases`: the part of an order that would
  take a position beyond its max $, or the book's gross beyond the allocated
  capital, the account capital cap or `max_gross` × equity, is **refused** -
  not carried. A reduction is never refused;
- protective exits (§10) bypass the dollar caps entirely: the caller does not
  pass them through these functions, only through `cap_protective_exit`
  (never more than held, R65).

Amounts are signed dollars: positive buys, negative sells. Arrays are in the
caller's priority order wherever order matters.
"""

from __future__ import annotations

import math
from dataclasses import dataclass, field
from typing import Optional

import numpy as np

# A0: an order smaller than this is skipped.
MIN_ORDER_DOLLARS = 25.0


def _positive(name: str, value: Optional[float]) -> None:
    if value is not None and not (value > 0 and math.isfinite(value)):
        raise ValueError(f"{name} must be a positive finite number or None")


@dataclass(frozen=True)
class DollarCaps:
    """One owner layer (per deployment, or global). None = no limit at this layer.

    `capital` is the deployment's allocated capital, or the global total capital
    cap (itself ≤ broker equity, checked by the API)."""

    capital: Optional[float] = None
    max_order: Optional[float] = None
    max_daily: Optional[float] = None
    max_position: Optional[float] = None

    def __post_init__(self) -> None:
        for name in ("capital", "max_order", "max_daily", "max_position"):
            _positive(name, getattr(self, name))


@dataclass(frozen=True)
class EnvCeilings:
    """The operator's hard ceilings, from the worker's environment only (§9)."""

    max_order_notional: Optional[float] = None  # QUANT_MAX_ORDER_NOTIONAL
    max_daily_notional: Optional[float] = None  # QUANT_MAX_DAILY_NOTIONAL
    max_gross: Optional[float] = None  # QUANT_MAX_GROSS, a fraction of equity

    def __post_init__(self) -> None:
        for name in ("max_order_notional", "max_daily_notional", "max_gross"):
            _positive(name, getattr(self, name))


def tightest(*values: Optional[float]) -> float:
    """The smallest of the given limits; +inf when none is set."""
    present = [float(v) for v in values if v is not None]
    return min(present) if present else math.inf


@dataclass(frozen=True)
class DollarLimits:
    """The three layers together; the properties are the binding (tightest) values."""

    deployment: DollarCaps = field(default_factory=DollarCaps)
    account: DollarCaps = field(default_factory=DollarCaps)
    env: EnvCeilings = field(default_factory=EnvCeilings)
    max_active_deployments: Optional[int] = None

    def __post_init__(self) -> None:
        if self.max_active_deployments is not None and self.max_active_deployments < 1:
            raise ValueError("max_active_deployments must be >= 1 or None")

    @property
    def order_cap(self) -> float:
        return tightest(self.deployment.max_order, self.account.max_order, self.env.max_order_notional)

    @property
    def daily_cap(self) -> float:
        return tightest(self.deployment.max_daily, self.account.max_daily, self.env.max_daily_notional)

    @property
    def position_cap(self) -> float:
        return tightest(self.deployment.max_position, self.account.max_position)

    def gross_limit(self, equity: float) -> float:
        """Dollar gross a book may reach: allocated capital, the account cap, and
        `max_gross` × equity (no margin: never above equity when `max_gross` is set)."""
        by_equity = None if self.env.max_gross is None else max(0.0, float(equity)) * min(1.0, self.env.max_gross)
        return tightest(self.deployment.capital, self.account.capital, by_equity)


# --- order arithmetic -----------------------------------------------------------------


def split_reduction(delta: np.ndarray, held: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Split each order into the part that moves the position toward zero
    (`reduce`, never more than held) and the part that grows |position| (`grow`)."""
    delta = np.asarray(delta, dtype=np.float64)
    held = np.asarray(held, dtype=np.float64)
    opposing = np.sign(delta) * np.sign(held) < 0
    reduce = np.where(opposing, np.sign(delta) * np.minimum(np.abs(delta), np.abs(held)), 0.0)
    return reduce, delta - reduce


def _take_in_order(amounts: np.ndarray, budget: float) -> np.ndarray:
    """Allocate a dollar budget to non-negative `amounts` in array order."""
    amounts = np.asarray(amounts, dtype=np.float64)
    if amounts.size == 0:
        return amounts.copy()
    if not math.isfinite(budget):
        return amounts.copy()
    before = np.cumsum(amounts) - amounts
    return np.clip(max(0.0, budget) - before, 0.0, amounts)


def clip_order(delta: np.ndarray, cap: float) -> tuple[np.ndarray, np.ndarray]:
    """Clip each order to `cap` dollars; return (sent, carried) with sent + carried == delta."""
    delta = np.asarray(delta, dtype=np.float64)
    if not math.isfinite(cap):
        return delta.copy(), np.zeros_like(delta)
    sent = np.sign(delta) * np.minimum(np.abs(delta), max(0.0, cap))
    return sent, delta - sent


def apply_daily_cap(delta: np.ndarray, remaining: float) -> tuple[np.ndarray, np.ndarray]:
    """Spend the day's remaining cap on orders in priority order; return (sent, deferred).

    The order that straddles the cap is cut and its rest deferred with every later one."""
    delta = np.asarray(delta, dtype=np.float64)
    take = _take_in_order(np.abs(delta), remaining)
    sent = np.sign(delta) * take
    return sent, delta - sent


def limit_position(delta: np.ndarray, held: np.ndarray, max_position: float) -> tuple[np.ndarray, np.ndarray]:
    """Refuse the part of each order that would take |position| beyond `max_position`
    dollars; reductions always pass. Returns (allowed, refused)."""
    delta = np.asarray(delta, dtype=np.float64)
    if not math.isfinite(max_position):
        return delta.copy(), np.zeros_like(delta)
    reduce, grow = split_reduction(delta, held)
    base = np.abs(np.asarray(held, dtype=np.float64) + reduce)
    take = np.minimum(np.abs(grow), np.maximum(0.0, max_position - base))
    allowed = reduce + np.sign(grow) * take
    return allowed, delta - allowed


def refuse_increases(delta: np.ndarray, held: np.ndarray, *, gross_held: float, limit: float) -> tuple[np.ndarray, np.ndarray]:
    """Refuse growth beyond a gross dollar `limit` (capital, equity or budget, §9).

    `gross_held` is the book's current Σ|position $| (every symbol, not only the
    ordered ones). Reductions free room first; growth is then granted in array
    (priority) order. Returns (allowed, refused)."""
    delta = np.asarray(delta, dtype=np.float64)
    if not math.isfinite(limit):
        return delta.copy(), np.zeros_like(delta)
    reduce, grow = split_reduction(delta, held)
    headroom = limit - (gross_held - float(np.abs(reduce).sum()))
    take = _take_in_order(np.abs(grow), headroom)
    allowed = reduce + np.sign(grow) * take
    return allowed, delta - allowed


def skip_small(delta: np.ndarray, minimum: float = MIN_ORDER_DOLLARS) -> np.ndarray:
    """A0: orders with |delta $| below `minimum` are not sent. bool mask of orders to keep."""
    return np.abs(np.asarray(delta, dtype=np.float64)) >= minimum


def cap_protective_exit(held_shares: np.ndarray, requested_shares: np.ndarray) -> np.ndarray:
    """A protective exit sells at most what is held (R65) and never adds; dollar caps do not apply (§10)."""
    held_shares = np.asarray(held_shares, dtype=np.float64)
    requested_shares = np.asarray(requested_shares, dtype=np.float64)
    opposing = np.sign(requested_shares) * np.sign(held_shares) < 0
    return np.where(opposing, np.sign(requested_shares) * np.minimum(np.abs(requested_shares), np.abs(held_shares)), 0.0)


def check_active_deployments(count: int, limits: Optional[DollarLimits]) -> None:
    """Raise ValueError when more deployments would be active than the global limit allows."""
    if limits is not None and limits.max_active_deployments is not None and count > limits.max_active_deployments:
        raise ValueError(f"{count} active deployments exceed the limit of {limits.max_active_deployments}")
