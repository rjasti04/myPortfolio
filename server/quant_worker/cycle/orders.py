"""Order arithmetic (PR 4 contract Q5; A0; CB2, CB3; R67).

- `cycle_id(kind, day)` and `client_order_id(cycle_id, permaticker, side)`:
  `"q" + sha256("<cycle_id>|<permaticker>|<side>")[:31]` - 32 characters, the
  same for the same cycle, symbol and side, so a resumed cycle can never mint a
  second id for an order it already journalled (CB4).
- `collar_limit(close, side)`: a rebalance is a limit order at the official
  close × 1.05 (buy) or × 0.95 (sell) - CB2's ±5% collar - rounded to Alpaca's
  tick ($0.01 at $1 and above, $0.0001 below) *toward the close*, a buy down
  and a sell up, so it stays inside the collar.
- `round_qty(qty, fractionable)`: 8 dp toward zero when the asset is
  fractionable at Alpaca, else whole shares toward zero; zero is skipped.
- `priority_key`: A0 - risk exits, then sells, then buys; |delta $| descending;
  permaticker ascending on ties (deterministic, R26).
- `order_status(raw)`: Alpaca's raw status mapped onto `orders.status`; an
  unknown status is `submitted` (open), so the same-symbol guard fails closed.

CB3 limits (constants chosen here; the env ceilings and the owner's caps are
applied before them and are usually tighter): at most `MAX_ORDERS_PER_CYCLE`
orders in one cycle and `MAX_ORDERS_PER_DAY` across a session's cycles, and a
cycle's notional at most `MAX_CYCLE_NOTIONAL_FRACTION` of account equity. A
batch over any of them is stopped whole, never trimmed: that many orders means
something upstream is wrong.
"""

from __future__ import annotations

import datetime as dt
import hashlib
from dataclasses import dataclass, field
from decimal import ROUND_CEILING, ROUND_DOWN, ROUND_FLOOR, Decimal
from typing import Hashable, Optional

COLLAR = Decimal("0.05")
CENT = Decimal("0.01")
SUB_PENNY = Decimal("0.0001")
QTY_QUANTUM = Decimal("1e-8")
TIF = "day"

MAX_ORDERS_PER_CYCLE = 50
MAX_ORDERS_PER_DAY = 200
MAX_CYCLE_NOTIONAL_FRACTION = Decimal("1.0")

REBALANCE = "rebalance"
PROTECTIVE_EXIT = "protective_exit"
INTENT_RANK = {PROTECTIVE_EXIT: 0, "liquidation": 0, REBALANCE: 1}

# Alpaca raw status -> `orders.status`.
_STATUS = {
    "new": "submitted", "accepted": "submitted", "pending_new": "submitted", "accepted_for_bidding": "submitted",
    "held": "submitted", "calculated": "submitted", "pending_cancel": "submitted", "pending_replace": "submitted",
    "partially_filled": "partially_filled", "filled": "filled", "canceled": "cancelled", "replaced": "cancelled",
    "expired": "expired", "done_for_day": "expired", "rejected": "rejected", "stopped": "submitted",
    "suspended": "submitted",
}
TERMINAL = frozenset({"filled", "cancelled", "rejected", "expired"})
OPEN = frozenset({"journalled", "submitted", "submit_unknown", "partially_filled"})


def cycle_id(kind: str, day: dt.date) -> str:
    return f"{kind}:{day.isoformat()}"


def client_order_id(cycle: str, permaticker: int, side: str) -> str:
    digest = hashlib.sha256(f"{cycle}|{int(permaticker)}|{side}".encode("utf-8")).hexdigest()
    return "q" + digest[:31]


def tick(price: Decimal) -> Decimal:
    return CENT if price >= 1 else SUB_PENNY


def collar_limit(close: Decimal, side: str) -> Decimal:
    """The collar price, rounded to the tick toward the close (inside the ±5% band)."""
    if side == "buy":
        raw = close * (1 + COLLAR)
        return raw.quantize(tick(raw), rounding=ROUND_FLOOR)
    raw = close * (1 - COLLAR)
    return raw.quantize(tick(raw), rounding=ROUND_CEILING)


def within_collar(limit: Decimal, close: Decimal, side: str) -> bool:
    if side == "buy":
        return close < limit <= close * (1 + COLLAR)
    return close * (1 - COLLAR) <= limit < close


def round_qty(qty: Decimal, fractionable: bool) -> Decimal:
    """Toward zero: 8 dp when fractionable, else whole shares."""
    quantum = QTY_QUANTUM if fractionable else Decimal(1)
    return qty.quantize(quantum, rounding=ROUND_DOWN)


def order_status(raw: Optional[str]) -> str:
    return _STATUS.get(str(raw or "").lower(), "submitted")


@dataclass
class PlannedOrder:
    """One netted order, ready to journal: `allocations` are the signed per-deployment
    shares of the external quantity (Σ = ±qty)."""

    permaticker: int
    symbol: str
    side: str
    qty: Decimal
    intent: str
    limit_price: Decimal
    reference_price: Decimal  # the close (rebalance) or the confirmed price (exit)
    allocations: dict[Hashable, Decimal] = field(default_factory=dict)
    client_order_id: str = ""

    @property
    def notional(self) -> Decimal:
        return (self.qty * self.limit_price).quantize(CENT)


def priority_key(intent: str, delta_dollars: float, permaticker: int) -> tuple:
    """A0: risk exits → sells → buys; |delta $| descending; permaticker ascending."""
    sell = delta_dollars < 0
    return (INTENT_RANK.get(intent, 1), 0 if sell else 1, -abs(delta_dollars), int(permaticker))
