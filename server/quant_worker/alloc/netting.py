"""Netting across deployments and fill allocation (intent §11, A0; PR 4 contract Q3, Q7; R59).

Every deployment sizes its own intent per symbol; the cycle sends **one** order
per permaticker for the net of them:

- buys and sells of the same symbol are first matched against each other - the
  **internal cross**, booked at the session's official close and never sent
  (Q7). The smaller side is crossed in full; the larger side's crossed shares
  are split pro rata to its intents;
- what is left is one external order (`net_qty`) whose per-deployment shares
  (`allocations`) are the larger side's intents less their cross share;
- `allocate_fill` splits each (partial) broker fill pro rata to those remaining
  intents. It never allocates to an opposite-sign intent.

Quantities are signed shares (positive buys) held as `Decimal`. Every split is
exact to `QUANTUM` (1e-8 shares) by the largest-remainder method, so the parts
always sum to the whole: Σ allocations == net_qty, Σ cross_allocations == 0,
Σ allocate_fill(...) == the fill (R59). Ties go to the deployment seen first.
Pure and deterministic: no I/O, no clock, no randomness.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from decimal import ROUND_FLOOR, Decimal, localcontext
from typing import Hashable, Iterable, Mapping, Optional, Union

QUANTUM = Decimal("1e-8")
_ZERO = Decimal(0)

Number = Union[Decimal, int, float, str]


def to_decimal(value: Number) -> Decimal:
    """A quantity as an exact Decimal (a float goes through its shortest repr, not its binary value)."""
    if isinstance(value, Decimal):
        out = value
    elif isinstance(value, float):
        out = Decimal(repr(value))
    else:
        out = Decimal(value)
    if not out.is_finite():
        raise ValueError("quantity must be finite")
    return out


@dataclass(frozen=True)
class Intent:
    """One deployment's wanted change in one symbol, in signed shares (positive buys)."""

    deployment_id: Hashable
    permaticker: int
    qty: Decimal

    def __post_init__(self) -> None:
        object.__setattr__(self, "qty", to_decimal(self.qty))


@dataclass(frozen=True)
class NetOrder:
    """The one order for a permaticker after netting.

    `intents`: each deployment's aggregate signed intent. `internal_cross`:
    shares matched between opposite intents (≥ 0), booked internally;
    `cross_allocations`: each deployment's signed part of that cross (sums to 0).
    `net_qty`: the external order, signed; `allocations`: each same-sign
    deployment's signed share of it (sums to `net_qty`)."""

    permaticker: int
    net_qty: Decimal
    allocations: dict[Hashable, Decimal] = field(default_factory=dict)
    internal_cross: Decimal = _ZERO
    cross_allocations: dict[Hashable, Decimal] = field(default_factory=dict)
    intents: dict[Hashable, Decimal] = field(default_factory=dict)

    @property
    def side(self) -> Optional[str]:
        """"buy", "sell", or None when the intents net to zero (a pure cross)."""
        if self.net_qty > 0:
            return "buy"
        if self.net_qty < 0:
            return "sell"
        return None


def split_pro_rata(total: Decimal, weights: Mapping[Hashable, Decimal]) -> dict[Hashable, Decimal]:
    """Split a non-negative `total` over non-negative `weights`, exact to `QUANTUM`.

    Each share is floored to the quantum, then the units left over go one each
    to the largest fractional remainders (ties: first key). Any part of `total`
    finer than the quantum goes to the top-ranked key, so Σ == total exactly.
    A share is never above its weight when `total` ≤ Σ weights."""
    total = to_decimal(total)
    if total < 0:
        raise ValueError("total must be >= 0")
    keys = list(weights)
    if not keys:
        if total != 0:
            raise ValueError("nothing to split a non-zero total over")
        return {}
    base = {k: to_decimal(weights[k]) for k in keys}
    if any(w < 0 for w in base.values()):
        raise ValueError("weights must be >= 0")
    whole = sum(base.values(), _ZERO)
    if whole == 0:
        if total != 0:
            raise ValueError("cannot split a non-zero total over zero weights")
        return dict.fromkeys(keys, _ZERO)
    if total == whole:
        return dict(base)
    with localcontext() as ctx:
        ctx.prec = 50
        exact = {k: total * base[k] / whole for k in keys}
        floors = {k: exact[k].quantize(QUANTUM, rounding=ROUND_FLOOR) for k in keys}
        remainder = {k: exact[k] - floors[k] for k in keys}
        left = total - sum(floors.values(), _ZERO)
        units = int((left / QUANTUM).to_integral_value(rounding=ROUND_FLOOR))
        ranked = sorted(range(len(keys)), key=lambda i: (-remainder[keys[i]], i))
        out = dict(floors)
        for i in ranked[:units]:
            out[keys[i]] += QUANTUM
        residue = left - QUANTUM * units
        if residue:
            out[keys[ranked[0]]] += residue
    return out


def _aggregate(intents: Iterable[Intent]) -> dict[int, dict[Hashable, Decimal]]:
    by_symbol: dict[int, dict[Hashable, Decimal]] = {}
    for intent in intents:
        if not isinstance(intent, Intent):
            raise TypeError("net_intents takes Intent objects")
        book = by_symbol.setdefault(int(intent.permaticker), {})
        book[intent.deployment_id] = book.get(intent.deployment_id, _ZERO) + intent.qty
    return by_symbol


def net_intents(intents: Iterable[Intent]) -> list[NetOrder]:
    """One `NetOrder` per permaticker, in first-seen order.

    Several intents of one deployment for one symbol are summed first; a
    deployment whose intents sum to zero takes no part."""
    orders = []
    for permaticker, book in _aggregate(intents).items():
        book = {d: q for d, q in book.items() if q != 0}
        if not book:
            continue
        buys = {d: q for d, q in book.items() if q > 0}
        sells = {d: -q for d, q in book.items() if q < 0}
        bought = sum(buys.values(), _ZERO)
        sold = sum(sells.values(), _ZERO)
        cross = min(bought, sold)
        net = bought - sold
        if net >= 0:
            major, minor, sign = buys, sells, Decimal(1)
        else:
            major, minor, sign = sells, buys, Decimal(-1)
        major_cross = split_pro_rata(cross, major)
        cross_allocations: dict[Hashable, Decimal] = {}
        allocations: dict[Hashable, Decimal] = {}
        for d in book:
            if d in major:
                if major_cross[d]:
                    cross_allocations[d] = sign * major_cross[d]
                rest = major[d] - major_cross[d]
                if rest:
                    allocations[d] = sign * rest
            elif d in minor:
                cross_allocations[d] = -sign * minor[d]
        orders.append(NetOrder(
            permaticker=permaticker, net_qty=net, allocations=allocations, internal_cross=cross,
            cross_allocations=cross_allocations, intents=dict(book),
        ))
    return orders


def allocate_fill(net_order: NetOrder, fill_qty: Number,
                  already: Optional[Mapping[Hashable, Number]] = None) -> dict[Hashable, Decimal]:
    """Split a broker fill of `fill_qty` shares (unsigned, as the broker reports
    it) over the order's same-sign `allocations`, pro rata to what each still
    has to receive, exact to 1e-8 with Σ == the fill.

    `already` holds the signed shares earlier partial fills of this order gave
    each deployment, so a sequence of partial fills never gives a deployment
    more than its intent and the last fill closes each one exactly. An
    overfill, a negative fill, or a fill of an order with no external side is
    a ValueError. Returns signed quantities, one per allocated deployment."""
    fill = to_decimal(fill_qty)
    if fill < 0:
        raise ValueError("fill_qty is the unsigned filled quantity")
    sign = Decimal(1) if net_order.net_qty > 0 else Decimal(-1)
    if net_order.net_qty == 0:
        if fill != 0:
            raise ValueError("a fully crossed order has no external fill")
        return {}
    done = {d: to_decimal(q) for d, q in (already or {}).items()}
    remaining = {}
    for d, q in net_order.allocations.items():
        left = abs(q) - abs(done.get(d, _ZERO))
        if left < 0:
            raise ValueError(f"deployment {d!r} was already allocated more than its intent")
        remaining[d] = left
    if fill > sum(remaining.values(), _ZERO):
        raise ValueError("fill exceeds the order's unfilled quantity")
    return {d: sign * q for d, q in split_pro_rata(fill, remaining).items()}
