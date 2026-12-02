"""Talking to the broker: journal-before-submit, unknown outcomes, the open-order
check, the kill switch's effects and the error breaker (Q5, Q6; CB4, CB5, CB7,
CB11; R66-R68).

- **Journal, then submit** (`journal`, `submit_one`, R67): the `orders` row
  (status `journalled`) and its `order_allocations` are committed in their own
  transaction *before* `submit_order` is called, so a crash between the two
  leaves a row to look up, never an order the journal does not know.
- **Unknown outcome** (`resolve_unknown`, Q6, R68): `SubmitOutcomeUnknown`
  marks the row `submit_unknown`, then `order_by_client_id` is retried after
  `LOOKUP_BACKOFF` seconds (1, 2, 4 … 120), counting `lookup_attempts` and
  stamping `last_checked_at`. Found: the broker's status. Still unknown: the
  symbol is frozen for every deployment and a P1 raised. Never a resubmit.
  A row left `journalled` with no `submitted_at` (a crash after the journal
  commit) is treated the same way - looked up first, never re-sent.
- **Open orders** (`sync_open_orders`, CB4): before any submit the broker's
  open orders are matched to the journal by `client_order_id`; a match updates
  the row, an order the journal does not know fails the reconciliation gate.
- **Kill switch** (`kill_switch_effects`, R66): open buys are cancelled, sells
  and protective exits are kept, nothing is liquidated; one P1 per engagement.
- **Rejects** (`submit_one`, C3): a reused `client_order_id` is logged with a
  P2 and never retried (the symbol is not frozen); a buying-power reject is a
  P2 and the runner re-sizes the batch's remaining buys to the broker's buying
  power; any other reject freezes the symbol (`order_rejected`), P2. Every
  non-duplicate reject counts toward each allocated deployment's
  `state.risk.reject_streak` (reset by an accepted order); at
  `REJECT_STREAK` the deployment is paused (`reject_streak`), P2.
- **Errors** (`record_broker_error`, CB7): every broker error is an `events`
  row `broker_error`; three in ten minutes, or any 429, stop the cycle (after a
  back-off for the 429) with a P2; a 401/403 stops all trading for the cycle
  with a P1 (`BrokerAuthError` is re-raised to the runner).
"""

from __future__ import annotations

import datetime as dt
import uuid
from decimal import Decimal
from typing import Any

from sqlalchemy import func, insert, select, update

from server.models.quant import QuantAlert, QuantEvent, QuantOrder, QuantOrderAllocation
from server.quant_worker.alloc import risk as live_risk
from server.quant_worker.broker.base import (
    BrokerAuthError,
    BrokerError,
    BrokerRateLimited,
    BrokerRejected,
    OrderRequest,
    SubmitOutcomeUnknown,
)
from server.quant_worker.cycle import ledger
from server.quant_worker.cycle import orders as order_math
from server.quant_worker.cycle.events import write_event

LOOKUP_BACKOFF = (1, 2, 4, 8, 16, 32, 64, 120)
ERROR_WINDOW = dt.timedelta(minutes=10)
ERROR_STREAK = 3
READ_RETRIES = (1, 2)
RATE_LIMIT_BACKOFF = 5.0
BUYING_POWER_WORDS = ("buying power", "insufficient")
DUPLICATE_WORDS = ("client_order_id", "duplicate")
REJECT_STREAK = 3


class CycleStop(Exception):
    """Stop the cycle at the current step with a fixed reason."""

    def __init__(self, reason: str):
        self.reason = reason
        super().__init__(reason)


async def record_broker_error(cy, method: str, exc: BrokerError) -> int:
    """Write the `broker_error` row and return the streak (rows in the last ten minutes)."""
    now = cy.now()
    async with cy.factory() as session:
        await write_event(session, kind="broker_error", cycle_id=cy.id, code_version=cy.code_version, now=now,
                          job_id=cy.job_id, payload={"method": method, "code": exc.code, "status": exc.status})
        await session.commit()
        streak = await session.scalar(select(func.count()).select_from(QuantEvent).where(
            QuantEvent.kind == "broker_error", QuantEvent.occurred_at >= now - ERROR_WINDOW))
    return int(streak or 0)


async def on_broker_error(cy, method: str, exc: BrokerError) -> None:
    """CB7 after an error: auth -> re-raise (P1 in the runner); 429 -> back off, P2, stop;
    a streak of three -> P2, stop. Otherwise return (the caller decides)."""
    if isinstance(exc, BrokerAuthError):
        raise exc
    streak = await record_broker_error(cy, method, exc)
    if isinstance(exc, BrokerRateLimited):
        await cy.sleep(float(exc.retry_after or RATE_LIMIT_BACKOFF))
        cy.alert("worker:broker_rate_limited", "P2", "broker_rate_limited",
                 "The paper broker rate-limited the worker; the cycle stopped", {"cycle_id": cy.id})
        raise CycleStop("broker_rate_limited")
    if streak >= ERROR_STREAK:
        cy.alert("worker:broker_errors", "P2", "broker_error_streak",
                 "Three or more broker errors in ten minutes; the cycle stopped", {"cycle_id": cy.id, "streak": streak})
        raise CycleStop("broker_error_streak")


async def call(cy, method: str, *args: Any) -> Any:
    """A broker *read*, retried after `READ_RETRIES` seconds within CB7's limits."""
    fn = getattr(cy.broker, method)
    for attempt in range(len(READ_RETRIES) + 1):
        try:
            return await fn(*args)
        except BrokerError as exc:
            await on_broker_error(cy, method, exc)
            if attempt == len(READ_RETRIES):
                raise CycleStop(f"broker_{exc.code}") from None
            await cy.sleep(READ_RETRIES[attempt])
    raise AssertionError("unreachable")


# --- the journal -------------------------------------------------------------------------------------------------


async def orders_today(cy) -> list[QuantOrder]:
    """Every journalled order of this session, any cycle (`<kind>:<date>`)."""
    async with cy.factory() as session:
        rows = (await session.execute(
            select(QuantOrder).where(QuantOrder.cycle_id.like(f"%:{cy.day.isoformat()}"))
            .order_by(QuantOrder.created_at))).scalars().all()
    return list(rows)


async def journal(cy, planned: order_math.PlannedOrder) -> uuid.UUID:
    """Insert the order and its allocations and commit - before any submit (R67)."""
    order_id = uuid.uuid4()
    async with cy.factory() as session:
        await session.execute(insert(QuantOrder).values(
            id=order_id, cycle_id=cy.id, client_order_id=planned.client_order_id, permaticker=planned.permaticker,
            symbol=planned.symbol[:16], side=planned.side, order_type="limit", time_in_force=order_math.TIF,
            intent=planned.intent, quantity=planned.qty, limit_price=planned.limit_price, notional=planned.notional,
            status="journalled", filled_quantity=Decimal(0), lookup_attempts=0))
        for dep_id, qty in planned.allocations.items():
            if qty != 0:
                await session.execute(insert(QuantOrderAllocation).values(
                    order_id=order_id, deployment_id=dep_id, quantity=qty))
        await session.commit()
    return order_id


async def mark(cy, order_id, **values: Any) -> None:
    async with cy.factory() as session:
        await session.execute(update(QuantOrder).where(QuantOrder.id == order_id).values(**values)
                              .execution_options(synchronize_session=False))
        await session.commit()


def broker_values(found) -> dict[str, Any]:
    return {
        "broker_order_id": found.broker_order_id, "status": order_math.order_status(found.status),
        "broker_status_raw": str(found.status)[:32], "submitted_at": found.submitted_at,
        "reject_reason": None if not found.reject_reason else str(found.reject_reason)[:500],
    }


async def submit_one(cy, planned: order_math.PlannedOrder) -> str:
    """Journal, commit, submit. Returns the order's status afterwards."""
    order_id = await journal(cy, planned)
    cy.counts["orders_journalled"] += 1
    request = OrderRequest(client_order_id=planned.client_order_id, symbol=planned.symbol, side=planned.side,
                           qty=planned.qty, order_type="limit", limit_price=planned.limit_price,
                           time_in_force=order_math.TIF)
    try:
        placed = await cy.broker.submit_order(request)
    except SubmitOutcomeUnknown as exc:
        await mark(cy, order_id, status="submit_unknown", last_checked_at=cy.now())
        await record_broker_error(cy, "submit_order", exc)
        return await resolve_unknown(cy, order_id, planned.client_order_id, planned.permaticker, planned.symbol)
    except BrokerRejected as exc:
        await mark(cy, order_id, status="rejected", reject_reason=(exc.reason or exc.code)[:500],
                   last_checked_at=cy.now())
        await record_broker_error(cy, "submit_order", exc)
        reason = (exc.reason or exc.code or "").lower()
        if any(word in reason for word in DUPLICATE_WORDS):
            cy.last_reject = "duplicate"
            await cy.event("duplicate_order_rejected", {"client_order_id": planned.client_order_id,
                                                        "symbol": planned.symbol})
            cy.alert(f"worker:duplicate:{planned.client_order_id}", "P2", "duplicate_order",
                     f"The broker refused a reused order id for {planned.symbol}; logged, not retried",
                     {"cycle_id": cy.id, "client_order_id": planned.client_order_id})
            return "rejected"
        await cy.event("order_rejected", {"client_order_id": planned.client_order_id, "symbol": planned.symbol,
                                          "reason": (exc.reason or exc.code)[:200]})
        if any(word in reason for word in BUYING_POWER_WORDS):
            cy.last_reject = "buying_power"
            cy.alert(f"worker:reject:{planned.symbol}", "P2", "order_rejected",
                     f"A {planned.side} of {planned.symbol} was rejected for buying power", {"cycle_id": cy.id})
        else:
            cy.last_reject = "other"
            await cy.freeze(planned.permaticker, planned.symbol, "order_rejected")
            cy.alert(f"worker:reject:{planned.symbol}", "P2", "order_rejected",
                     f"An order for {planned.symbol} was rejected; the symbol is frozen", {"cycle_id": cy.id})
        await reject_streak(cy, planned, rejected=True)
        return "rejected"
    except BrokerError as exc:
        # Not sent (5xx before the request left, 429, 401/403): terminal, never re-sent this session.
        await mark(cy, order_id, status="rejected", reject_reason=f"not sent: {exc.code}"[:500],
                   last_checked_at=cy.now())
        await on_broker_error(cy, "submit_order", exc)
        return "rejected"
    await mark(cy, order_id, **broker_values(placed), last_checked_at=cy.now())
    cy.counts["orders_submitted"] += 1
    await reject_streak(cy, planned, rejected=False)
    return order_math.order_status(placed.status)


async def reject_streak(cy, planned: order_math.PlannedOrder, *, rejected: bool) -> None:
    """C3: count consecutive rejects per allocated deployment; pause one at `REJECT_STREAK`."""
    changed, pause = [], []
    for dep_id in planned.allocations:
        try:
            dep = cy.ctx.deployment(dep_id)
        except KeyError:
            continue
        risk_state = ledger.wstate(dep, "risk")
        before = int(risk_state.get("reject_streak") or 0)
        after = before + 1 if rejected else 0
        if after == before:
            continue
        risk_state["reject_streak"] = after
        changed.append(dep)
        if rejected and after >= REJECT_STREAK:
            pause.append(dep)
    if changed:
        async with cy.factory() as session:
            for dep in changed:
                await ledger.flush_state(session, dep, "risk")
            await session.commit()
    for dep in pause:
        await cy.pause(dep, "reject_streak")
        cy.alert(f"worker:reject_streak:{dep.id}", "P2", "reject_streak",
                 f"{dep.name} had {REJECT_STREAK} or more rejected orders in a row; paused",
                 {"cycle_id": cy.id, "deployment": dep.name})


async def resolve_unknown(cy, order_id, client_order_id: str, permaticker: int, symbol: str,
                          backoff=LOOKUP_BACKOFF) -> str:
    """Q6: look the order up with backoff; freeze the symbol and raise a P1 if it never appears."""
    attempts = 0
    async with cy.factory() as session:
        attempts = int(await session.scalar(select(QuantOrder.lookup_attempts).where(QuantOrder.id == order_id)) or 0)
    for delay in backoff:
        await cy.sleep(delay)
        attempts += 1
        try:
            found = await cy.broker.order_by_client_id(client_order_id)
        except BrokerAuthError:
            raise
        except BrokerError as exc:
            await record_broker_error(cy, "order_by_client_id", exc)
            found = None
        if found is not None:
            await mark(cy, order_id, **broker_values(found), lookup_attempts=attempts, last_checked_at=cy.now())
            await cy.unfreeze(permaticker, "submit_unknown")
            if order_math.order_status(found.status) != "rejected":
                cy.counts["orders_submitted"] += 1
            return order_math.order_status(found.status)
        await mark(cy, order_id, lookup_attempts=attempts, last_checked_at=cy.now())
    await cy.freeze(permaticker, symbol, "submit_unknown")
    cy.alert(f"worker:submit_unknown:{client_order_id}", "P1", "submit_unknown",
             f"An order for {symbol} has an unknown outcome; the symbol is frozen",
             {"cycle_id": cy.id, "client_order_id": client_order_id, "symbol": symbol})
    return "submit_unknown"


async def resolve_pending(cy) -> None:
    """Start-up / pre-batch: every row of this session still `journalled` without a
    `submitted_at`, or `submit_unknown`, is looked up - never re-sent. A row whose
    backoff already ran once gets one more lookup, not a second backoff."""
    for row in await orders_today(cy):
        if row.status == "journalled" and row.submitted_at is None:
            await mark(cy, row.id, status="submit_unknown", last_checked_at=cy.now())
            await resolve_unknown(cy, row.id, row.client_order_id, int(row.permaticker), row.symbol)
        elif row.status == "submit_unknown":
            done = int(row.lookup_attempts or 0) >= len(LOOKUP_BACKOFF)
            await resolve_unknown(cy, row.id, row.client_order_id, int(row.permaticker), row.symbol,
                                  backoff=(0,) if done else LOOKUP_BACKOFF)


async def sync_open_orders(cy) -> None:
    """CB4: match the broker's open orders to the journal by `client_order_id`.
    Sets `cy.open_symbols` (no new order for them) and `cy.unmatched_open`."""
    open_orders = await call(cy, "open_orders")
    cy.broker_open = list(open_orders)
    cy.open_symbols = {o.symbol for o in open_orders}
    ids = [o.client_order_id for o in open_orders]
    known: dict[str, QuantOrder] = {}
    if ids:
        async with cy.factory() as session:
            known = {r.client_order_id: r for r in (await session.execute(
                select(QuantOrder).where(QuantOrder.client_order_id.in_(ids)))).scalars()}
    cy.unmatched_open = [o for o in open_orders if o.client_order_id not in known]
    for o in open_orders:
        row = known.get(o.client_order_id)
        if row is not None and (row.broker_order_id is None or row.status in ("journalled", "submit_unknown")):
            await mark(cy, row.id, **broker_values(o), last_checked_at=cy.now())


async def refresh_journal(cy) -> None:
    """After the close: ask the broker for each of this session's non-terminal orders (day orders end)."""
    for row in await orders_today(cy):
        if row.status not in order_math.OPEN or row.status == "submit_unknown":
            continue
        found = await call(cy, "order_by_client_id", row.client_order_id)
        if found is not None:
            await mark(cy, row.id, **broker_values(found), last_checked_at=cy.now())


# --- the kill switch (R66) ---------------------------------------------------------------------------------------


async def kill_switch_effects(cy) -> list[str]:
    """Cancel every open buy (R66), keep sells; generate nothing. One P1 per engagement."""
    engaged_at = cy.ctx.kill_engaged_at
    key = "worker:kill_switch:" + (engaged_at.strftime("%Y%m%dT%H%M%S") if engaged_at else "engaged")
    async with cy.factory() as session:
        seen = await session.scalar(select(QuantAlert.id).where(QuantAlert.incident_key == key).limit(1))
    if seen is None:
        cy.alert(key, "P1", "kill_switch", "The kill switch is engaged: no new risk, open buys cancelled",
                 {"cycle_id": cy.id})
    open_orders = await call(cy, "open_orders")
    to_cancel, _keep = live_risk.kill_switch_effects(open_orders)
    cancelled = []
    for order in to_cancel:
        if cy.dry_run:
            cancelled.append(order.client_order_id)
            continue
        try:
            await cy.broker.cancel_order(order.broker_order_id)
        except BrokerRejected:
            continue  # already terminal at the broker
        except BrokerError as exc:
            await on_broker_error(cy, "cancel_order", exc)
            continue
        cancelled.append(order.client_order_id)
    if cancelled and not cy.dry_run:
        async with cy.factory() as session:
            await session.execute(update(QuantOrder).where(QuantOrder.client_order_id.in_(cancelled),
                                                           QuantOrder.status.in_(tuple(order_math.OPEN)))
                                  .values(status="cancelled", broker_status_raw="canceled", last_checked_at=cy.now())
                                  .execution_options(synchronize_session=False))
            await session.commit()
    if cancelled:
        await cy.event("kill_switch_cancelled_buys", {"client_order_ids": cancelled, "dry_run": cy.dry_run})
    return cancelled
