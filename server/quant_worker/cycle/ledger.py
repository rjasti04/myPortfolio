"""The paper sub-ledgers: fills, their allocation, internal crosses (Q7; R59, R75).

Every change to a deployment's holding goes through `apply_delta`, which keeps
three things in step inside the caller's transaction:

- `virtual_positions`: quantity, average cost (re-averaged on a buy, kept on a
  sell, cleared at flat) and cost basis - UPDATE of the granted columns only;
- `position_risk_state`: a new long sets the entry price, high water and entry
  date; adding re-averages the entry; flat clears the levels and, for a
  protective exit, stamps the stop and its re-entry cool-down (§10);
- the sub-ledger's cash in `deployments.state["paper"]["cash"]` (a Decimal as
  text), debited by buys and credited by sells and cash actions.

`book_broker_fill` books one broker fill: deduplicated on `broker_fill_id`
(the unique index backs that up), split by `netting.allocate_fill` pro rata
to the order's remaining per-deployment shares given what earlier partial
fills already handed out, so Σ allocations == the fill (R59). The fill, its
allocations, the positions, the order's progress and the deployments' state
are one transaction.

`book_cross` books an internal cross - shares matched between opposite
intents and never sent - as one `source = 'internal_cross'` fill at the
session's official close, with signed allocations summing to zero.

Nothing here reads or writes `engine/costs.py`: a paper fill is a ledger
entry, never a cost observation (R75).
"""

from __future__ import annotations

import datetime as dt
import uuid
from decimal import Decimal
from typing import Any, Hashable, Mapping, Optional

from sqlalchemy import insert, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from server.models.quant import (
    QuantFill,
    QuantFillAllocation,
    QuantOrder,
    QuantOrderAllocation,
    QuantPositionRiskState,
    QuantVirtualPosition,
)
from server.quant_worker.alloc import netting
from server.quant_worker.alloc import risk as live_risk
from server.quant_worker.cycle.context import ZERO, Context, Deployment, LedgerPosition, RiskRow, dec, update_state
from server.quant_worker.data.calendar import MARKET_TZ, is_session_day

PRICE_QUANTUM = Decimal("0.000001")
MONEY_QUANTUM = Decimal("0.01")
QTY_TOLERANCE = Decimal("1e-6")


def wstate(dep: Deployment, key: str) -> dict[str, Any]:
    """The worker's state key as a mutable dict held in `dep.state` (written by `flush_state`)."""
    value = dep.state.get(key)
    if not isinstance(value, dict):
        value = {}
        dep.state[key] = value
    return value


def risk_part(dep: Deployment, key: str) -> dict[str, Any]:
    risk = wstate(dep, "risk")
    value = risk.get(key)
    if not isinstance(value, dict):
        value = {}
        risk[key] = value
    return value


async def flush_state(session: AsyncSession, dep: Deployment, *keys: str) -> None:
    await update_state(session, dep, {k: dep.state.get(k, {}) for k in keys})


def paper_cash(dep: Deployment) -> Decimal:
    return dec(wstate(dep, "paper").get("cash", "0"))


def sync_funding(dep: Deployment) -> Decimal:
    """Bring the sub-ledger's cash in line with its funding (Q4): first sight funds it;
    a later change in the funding is a transfer into (or out of) its cash. Returns the transfer."""
    paper = wstate(dep, "paper")
    if "funded" not in paper:
        paper["funded"] = str(dep.funding)
        paper["cash"] = str(dep.funding)
        return dep.funding
    transfer = dep.funding - dec(paper["funded"])
    if transfer:
        paper["cash"] = str(dec(paper.get("cash", "0")) + transfer)
        paper["funded"] = str(dep.funding)
    return transfer


def add_session_days(day: dt.date, n: int) -> dt.date:
    out = day
    for _ in range(max(0, int(n))):
        out += dt.timedelta(days=1)
        while not is_session_day(out):
            out += dt.timedelta(days=1)
    return out


def ny_date(moment: dt.datetime) -> dt.date:
    if moment.tzinfo is None:
        moment = moment.replace(tzinfo=dt.timezone.utc)
    return moment.astimezone(MARKET_TZ).date()


async def write_position(session: AsyncSession, pos: LedgerPosition) -> None:
    values = {"symbol": pos.symbol[:16], "quantity": pos.qty, "avg_cost": pos.avg_cost, "cost_basis": pos.cost_basis}
    if pos.exists:
        await session.execute(
            update(QuantVirtualPosition)
            .where(QuantVirtualPosition.deployment_id == pos.deployment_id,
                   QuantVirtualPosition.permaticker == pos.permaticker)
            .values(**values).execution_options(synchronize_session=False))
    else:
        await session.execute(insert(QuantVirtualPosition).values(
            deployment_id=pos.deployment_id, permaticker=pos.permaticker, **values))
        pos.exists = True


RISK_COLUMNS = ("entry_price", "high_water_price", "stop_price", "trailing_stop_price", "entered_on", "last_stop_on",
                "cooldown_until", "split_factor")


async def write_risk_row(session: AsyncSession, row: RiskRow) -> None:
    values = {c: getattr(row, c) for c in RISK_COLUMNS}
    if row.exists:
        await session.execute(
            update(QuantPositionRiskState)
            .where(QuantPositionRiskState.deployment_id == row.deployment_id,
                   QuantPositionRiskState.permaticker == row.permaticker)
            .values(**values).execution_options(synchronize_session=False))
    else:
        await session.execute(insert(QuantPositionRiskState).values(
            deployment_id=row.deployment_id, permaticker=row.permaticker, **values))
        row.exists = True


def position(ctx: Context, dep_id, permaticker: int, symbol: str) -> LedgerPosition:
    key = (dep_id, int(permaticker))
    pos = ctx.ledger.get(key)
    if pos is None:
        pos = LedgerPosition(dep_id, int(permaticker), symbol, ZERO, None, ZERO, exists=False)
        ctx.ledger[key] = pos
    return pos


def risk_row(ctx: Context, dep_id, permaticker: int) -> RiskRow:
    key = (dep_id, int(permaticker))
    row = ctx.risk_rows.get(key)
    if row is None:
        row = RiskRow(dep_id, int(permaticker), exists=False)
        ctx.risk_rows[key] = row
    return row


async def apply_delta(
    session: AsyncSession, ctx: Context, dep: Deployment, permaticker: int, symbol: str, dqty: Decimal,
    price: Decimal, *, on: dt.date, protective: bool = False, cash: Optional[Decimal] = None,
) -> None:
    """Change one holding by `dqty` shares at `price`; the sub-ledger's cash moves by
    `-dqty × price` (or by `cash` when given: a cash merger's credited amount)."""
    pos = position(ctx, dep.id, permaticker, symbol)
    old = pos.qty
    new = old + dqty
    if abs(new) <= QTY_TOLERANCE / 100:
        new = ZERO
    if dqty > 0 and old >= 0 and new > 0:
        avg = ((old * (pos.avg_cost or ZERO)) + dqty * price) / new
        pos.avg_cost = avg.quantize(PRICE_QUANTUM)
    if new == 0:
        pos.avg_cost = None
    pos.qty = new
    pos.symbol = symbol or pos.symbol
    pos.cost_basis = ZERO if pos.avg_cost is None else (new * pos.avg_cost).quantize(MONEY_QUANTUM)
    await write_position(session, pos)

    row = risk_row(ctx, dep.id, permaticker)
    if old <= 0 < new:
        row.entry_price, row.high_water_price = pos.avg_cost, price
        row.stop_price = row.trailing_stop_price = None
        row.entered_on, row.split_factor = on, Decimal(1)
    elif new > old > 0:
        row.entry_price = pos.avg_cost
    elif new == 0 and old != 0:
        losing = row.entry_price is not None and price < row.entry_price
        row.entry_price = row.high_water_price = row.stop_price = row.trailing_stop_price = None
        if protective:
            thr = live_risk.thresholds_from_settings(dep.risk_settings)
            row.last_stop_on = on
            row.cooldown_until = add_session_days(on, live_risk.cooldown_after_stop(losing, thr))
            risk_part(dep, "reentry")[str(int(permaticker))] = {"reset": False, "losing": bool(losing)}
        risk_part(dep, "pending_exits").pop(str(int(permaticker)), None)
    await write_risk_row(session, row)

    paper = wstate(dep, "paper")
    delta_cash = -(dqty * price) if cash is None else cash
    paper["cash"] = str(dec(paper.get("cash", "0")) + delta_cash)


# --- broker fills ------------------------------------------------------------------------------------------------


async def order_allocations(session: AsyncSession, order_id) -> dict[Hashable, Decimal]:
    rows = (await session.execute(
        select(QuantOrderAllocation.deployment_id, QuantOrderAllocation.quantity)
        .where(QuantOrderAllocation.order_id == order_id))).all()
    return {r[0]: dec(r[1]) for r in rows}


async def already_allocated(session: AsyncSession, order_id) -> dict[Hashable, Decimal]:
    rows = (await session.execute(
        select(QuantFillAllocation.deployment_id, QuantFillAllocation.quantity)
        .join(QuantFill, QuantFill.id == QuantFillAllocation.fill_id)
        .where(QuantFill.order_id == order_id))).all()
    out: dict[Hashable, Decimal] = {}
    for dep_id, qty in rows:
        out[dep_id] = out.get(dep_id, ZERO) + dec(qty)
    return out


async def book_broker_fill(
    session: AsyncSession, ctx: Context, order: QuantOrder, fill, *, now: dt.datetime,
) -> Optional[dict[Hashable, Decimal]]:
    """Book one broker `FillActivity` against its journalled order. None when it was
    already booked. Raises ValueError when it cannot be allocated (an overfill)."""
    seen = await session.scalar(select(QuantFill.id).where(QuantFill.broker_fill_id == fill.activity_id))
    if seen is not None:
        return None
    allocations = await order_allocations(session, order.id)
    signed = dec(order.quantity) * (1 if order.side == "buy" else -1)
    net_order = netting.NetOrder(permaticker=int(order.permaticker), net_qty=signed, allocations=allocations)
    already = await already_allocated(session, order.id)
    shares = netting.allocate_fill(net_order, fill.qty, already=already)
    on = ny_date(fill.transacted_at)
    fill_id = uuid.uuid4()
    await session.execute(insert(QuantFill).values(
        id=fill_id, order_id=order.id, broker_fill_id=fill.activity_id, source="broker",
        permaticker=int(order.permaticker), symbol=order.symbol, side=order.side, quantity=fill.qty,
        price=fill.price, filled_at=fill.transacted_at, session_date=on))
    for dep_id, qty in shares.items():
        if qty == 0:
            continue
        await session.execute(insert(QuantFillAllocation).values(
            fill_id=fill_id, deployment_id=dep_id, quantity=qty, price=fill.price))
        dep = ctx.deployment(dep_id)
        await apply_delta(session, ctx, dep, int(order.permaticker), order.symbol, qty, fill.price, on=on,
                          protective=order.intent == "protective_exit")
    filled = dec(order.filled_quantity) + fill.qty
    previous = dec(order.avg_fill_price) * dec(order.filled_quantity)
    avg = ((previous + fill.qty * fill.price) / filled).quantize(PRICE_QUANTUM)
    status = "filled" if filled >= dec(order.quantity) else "partially_filled"
    await session.execute(
        update(QuantOrder).where(QuantOrder.id == order.id)
        .values(filled_quantity=filled, avg_fill_price=avg, status=status, last_checked_at=now)
        .execution_options(synchronize_session=False))
    order.filled_quantity, order.avg_fill_price, order.status = filled, avg, status
    for dep_id in shares:
        await flush_state(session, ctx.deployment(dep_id), "paper", "risk")
    return shares


# --- internal crosses --------------------------------------------------------------------------------------------


async def cross_booked(session: AsyncSession, permaticker: int, day: dt.date) -> bool:
    found = await session.scalar(select(QuantFill.id).where(
        QuantFill.source == "internal_cross", QuantFill.permaticker == int(permaticker),
        QuantFill.session_date == day).limit(1))
    return found is not None


async def book_cross(
    session: AsyncSession, ctx: Context, permaticker: int, symbol: str, allocations: Mapping[Any, Decimal],
    price: Decimal, *, day: dt.date, filled_at: dt.datetime,
) -> bool:
    """Book a planned cross at the official close of `day`. False if already booked or empty."""
    shares = {uuid.UUID(str(k)): dec(v) for k, v in allocations.items() if dec(v) != 0}
    crossed = sum((q for q in shares.values() if q > 0), ZERO)
    if crossed <= 0 or await cross_booked(session, permaticker, day):
        return False
    if sum(shares.values(), ZERO) != 0:
        raise ValueError("an internal cross must net to zero")
    fill_id = uuid.uuid4()
    await session.execute(insert(QuantFill).values(
        id=fill_id, order_id=None, broker_fill_id=None, source="internal_cross", permaticker=int(permaticker),
        symbol=symbol, side="buy", quantity=crossed, price=price, filled_at=filled_at, session_date=day))
    for dep_id, qty in shares.items():
        await session.execute(insert(QuantFillAllocation).values(
            fill_id=fill_id, deployment_id=dep_id, quantity=qty, price=price))
        await apply_delta(session, ctx, ctx.deployment(dep_id), int(permaticker), symbol, qty, price, on=day)
    for dep_id in shares:
        await flush_state(session, ctx.deployment(dep_id), "paper", "risk")
    return True
