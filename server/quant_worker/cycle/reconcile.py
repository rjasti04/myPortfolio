"""Reconciliation: corporate actions, then quantity, open orders and cash (Q8; CB6; R69).

Runs in full at `post_close`, and as the gate before every batch (`gate`).

1. **Corporate actions** from the lake's ACTIONS (`ActionsLoader`) dated after
   the last reconciled session, each applied only while the broker shows it
   and the ledger does not - so a second pass is a no-op:
   - split / reverse split: every paper holding's quantity × ratio and average
     cost ÷ ratio, and its `position_risk_state` entry, high-water, stop and
     trailing prices ÷ ratio and `split_factor` × ratio - otherwise a 2:1 split
     fires every 10% stop;
   - spin-off: the child shares the broker holds and the ledger does not go
     pro rata to the parent's holders (at the broker's entry price, no cash),
     and are queued as a risk exit for a holder whose list does not name the
     child (sold at the next batch);
   - cash merger / delisting: the symbol left the broker; each holder sells
     its shares at the credited amount (the broker's cash activity for it,
     else ACTIONS' cash per share).
   Each is an `events` row `corporate_action_applied` and an alert (P3 split,
   P2 otherwise, C3).
2. **Quantity** per symbol, Σ paper sub-ledgers vs the broker, tolerance 1e-6
   shares. A symbol with an open broker order is skipped by the gate (its
   fills are in flight); `post_close` checks every symbol. Unexplained: every
   paper deployment holding it is paused (`reconciliation_mismatch`), the
   symbol frozen, P1. A broker corporate-action activity with no ACTIONS
   record is an unknown corporate action: frozen, P1. A clean symbol frozen
   by an earlier reconciliation is released.
3. **Open orders**: a broker open order the journal does not know fails the
   gate and raises a P1 (CB4).
4. **Cash** (`post_close`): broker cash against Σ paper sub-ledger cash plus
   the expected unallocated cash in `account_nav_daily.detail`, ±$1. Cash
   activities not yet seen are applied first: a dividend on a held symbol to
   its holders pro rata, anything else to the unallocated cash; a funding
   change moves cash between the unallocated pool and a sub-ledger. The first
   reconciliation sets the unallocated baseline. A gap beyond $1 is a P1; one
   beyond 0.5% of equity engages the kill switch.
"""

from __future__ import annotations

import asyncio
import datetime as dt
import uuid
from decimal import Decimal
from typing import Any, Optional

from sqlalchemy import select

from server.models.quant import QuantAccountNavDaily, QuantInstrument
from server.quant_worker.alloc import netting
from server.quant_worker.cycle import ledger
from server.quant_worker.cycle.context import ZERO, dec
from server.quant_worker.cycle.execution import call
from server.quant_worker.cycle.market import CASH_MERGER, DELISTING, SPINOFF, SPLIT, CorporateAction

TOLERANCE = Decimal("1e-6")
CASH_TOLERANCE = Decimal("1")
CASH_KILL_FRACTION = Decimal("0.005")
DEFAULT_LOOKBACK_DAYS = 7
CASH_SEEN_KEEP = 500
# Broker activity kinds that move shares without a trade.
SHARE_ACTIONS = frozenset({"split", "spin_off", "spinoff", "reorg", "merger", "symbol_change"})
DIVIDEND_KINDS = frozenset({"dividend", "div", "divcgl", "divcgs", "divnra", "divroc", "divtxex", "cil"})
FREEZE_REASON = "reconciliation"


async def last_reconciled(cy) -> tuple[Optional[dt.date], dict[str, Any]]:
    """The last `post_close` account row before this session, and its detail."""
    async with cy.factory() as session:
        row = (await session.execute(
            select(QuantAccountNavDaily.session_date, QuantAccountNavDaily.detail)
            .where(QuantAccountNavDaily.session_date < cy.day)
            .order_by(QuantAccountNavDaily.session_date.desc()).limit(1))).first()
    if row is None:
        return None, {}
    return row[0], dict(row[1] or {})


def _symbol_map(cy) -> dict[str, int]:
    out: dict[str, int] = {}
    for (_, perma), pos in cy.ctx.ledger.items():
        out.setdefault(pos.symbol, perma)
    for perma, inst in cy.ctx.instruments.items():
        out.setdefault(inst.ticker, perma)
    return out


async def _perma_for(cy, symbol: str) -> Optional[int]:
    known = _symbol_map(cy).get(symbol)
    if known is not None:
        return known
    async with cy.factory() as session:
        found = await session.scalar(select(QuantInstrument.permaticker).where(QuantInstrument.ticker == symbol)
                                     .order_by(QuantInstrument.is_delisted).limit(1))
    return None if found is None else int(found)


def _holders(cy, perma: int) -> dict[uuid.UUID, Decimal]:
    paper = {d.id for d in cy.ctx.paper_book}
    return {d: pos.qty for (d, p), pos in cy.ctx.ledger.items() if p == perma and d in paper and pos.qty > 0}


def _scale_split(pos, row, ratio: Decimal) -> None:
    pos.qty = pos.qty * ratio
    if pos.avg_cost is not None:
        pos.avg_cost = (pos.avg_cost / ratio).quantize(ledger.PRICE_QUANTUM)
    pos.cost_basis = ZERO if pos.avg_cost is None else (pos.qty * pos.avg_cost).quantize(ledger.MONEY_QUANTUM)
    for name in ("entry_price", "high_water_price", "stop_price", "trailing_stop_price"):
        value = getattr(row, name)
        if value is not None:
            setattr(row, name, (value / ratio).quantize(ledger.PRICE_QUANTUM))
    row.split_factor = row.split_factor * ratio


async def apply_corporate_actions(cy, actions: list[CorporateAction], broker_qty: dict[str, Decimal],
                                  broker_avg: dict[str, Decimal], cash_acts: list) -> tuple[set[str], set[str]]:
    """Apply what the broker shows and the ledger does not. Returns (symbols handled, cash activity ids used)."""
    handled: set[str] = set()
    used: set[str] = set()
    touched: set[uuid.UUID] = set()
    async with cy.factory() as session:
        for action in sorted(actions, key=lambda a: (a.on, a.permaticker)):
            holders = _holders(cy, action.permaticker)
            if not holders:
                continue
            symbol = cy.ctx.ledger[(next(iter(holders)), action.permaticker)].symbol
            held = sum(holders.values(), ZERO)
            at_broker = broker_qty.get(symbol, ZERO)
            detail: dict[str, Any] = {"kind": action.kind, "symbol": symbol, "on": action.on}
            if action.kind == SPLIT and action.ratio:
                ratio = dec(action.ratio)
                if abs(held - at_broker) <= TOLERANCE or abs(held * ratio - at_broker) > TOLERANCE:
                    continue
                for dep_id in holders:
                    pos = cy.ctx.ledger[(dep_id, action.permaticker)]
                    row = ledger.risk_row(cy.ctx, dep_id, action.permaticker)
                    _scale_split(pos, row, ratio)
                    await ledger.write_position(session, pos)
                    await ledger.write_risk_row(session, row)
                detail["ratio"] = ratio
                cy.alert(f"worker:split:{symbol}", "P3", "corporate_action", f"{symbol} split applied to the sub-ledgers",
                         {"cycle_id": cy.id, "ratio": str(ratio)})
            elif action.kind == SPINOFF and action.child_symbol:
                child = action.child_symbol
                child_perma = action.child_permaticker or await _perma_for(cy, child)
                gained = broker_qty.get(child, ZERO) - sum(_holders(cy, child_perma).values(), ZERO) \
                    if child_perma is not None else ZERO
                if child_perma is None or gained <= TOLERANCE:
                    continue
                price = broker_avg.get(child) or ZERO
                parts = netting.split_pro_rata(gained, holders)
                for dep_id, qty in parts.items():
                    if not qty:
                        continue
                    dep = cy.ctx.deployment(dep_id)
                    await ledger.apply_delta(session, cy.ctx, dep, child_perma, child, qty, price, on=cy.day,
                                             cash=ZERO)
                    tickers = set(dep.version.tickers) if dep.version is not None else set()
                    if child not in tickers:
                        ledger.risk_part(dep, "pending_exits")[str(child_perma)] = {
                            "symbol": child, "rule": "spin_off", "on": cy.day.isoformat()}
                    touched.add(dep_id)
                handled.add(child)
                detail.update({"child": child, "shares": gained})
                cy.alert(f"worker:spin_off:{child}", "P2", "corporate_action",
                         f"Spin-off {child} from {symbol} attributed to the sub-ledgers", {"cycle_id": cy.id})
            elif action.kind in (CASH_MERGER, DELISTING):
                if at_broker > TOLERANCE:
                    continue
                credits = [a for a in cash_acts if a.symbol == symbol and dec(a.net_amount) > 0
                           and str(a.kind).lower() not in DIVIDEND_KINDS]
                amount = sum((dec(a.net_amount) for a in credits), ZERO)
                if amount <= 0 and action.cash_per_share:
                    amount = held * dec(action.cash_per_share)
                if amount <= 0:
                    continue  # nothing credited: left to the quantity check (unexplained)
                used.update(a.activity_id for a in credits)
                shares = netting.split_pro_rata(amount, holders)
                price = (amount / held).quantize(ledger.PRICE_QUANTUM)
                for dep_id, qty in holders.items():
                    dep = cy.ctx.deployment(dep_id)
                    await ledger.apply_delta(session, cy.ctx, dep, action.permaticker, symbol, -qty, price, on=cy.day,
                                             cash=shares[dep_id])
                    touched.add(dep_id)
                detail["amount"] = amount
                cy.alert(f"worker:cash_merger:{symbol}", "P2", "corporate_action",
                         f"{symbol} left the account for cash; booked as a sale", {"cycle_id": cy.id})
            else:
                continue
            handled.add(symbol)
            touched.update(holders)
            await cy.event("corporate_action_applied", detail, session=session)
        for dep_id in touched:
            await ledger.flush_state(session, cy.ctx.deployment(dep_id), "paper", "risk")
        await session.commit()
    return handled, used


async def mismatches(cy, broker_qty: dict[str, Decimal], skip: set[str]) -> list[dict[str, Any]]:
    by_symbol: dict[str, Decimal] = {}
    perma_of: dict[str, int] = {}
    for perma, qty in cy.ctx.book_qty().items():
        symbol = next(pos.symbol for (d, p), pos in cy.ctx.ledger.items() if p == perma)
        by_symbol[symbol] = by_symbol.get(symbol, ZERO) + qty
        perma_of[symbol] = perma
    out = []
    for symbol in sorted(set(by_symbol) | set(broker_qty)):
        if symbol in skip:
            continue
        held, at_broker = by_symbol.get(symbol, ZERO), broker_qty.get(symbol, ZERO)
        if abs(held - at_broker) > TOLERANCE:
            perma = perma_of.get(symbol)
            if perma is None:
                perma = await _perma_for(cy, symbol)
            out.append({"symbol": symbol, "permaticker": perma, "ledger": held, "broker": at_broker})
    return out


async def handle_mismatches(cy, found: list[dict[str, Any]], unknown_actions: set[str]) -> None:
    for item in found:
        symbol, perma = item["symbol"], item["permaticker"]
        # R99: whoever holds a broken symbol is left out of a post-close's partial update.
        cy.nav_excluded.update(_holders(cy, perma) if perma is not None else {})
        if symbol in unknown_actions:
            cy.alert(f"worker:unknown_corporate_action:{symbol}", "P1", "unknown_corporate_action",
                     f"{symbol} changed at the broker with no ACTIONS record; the symbol is frozen",
                     {"cycle_id": cy.id, **item})
        else:
            for dep_id in _holders(cy, perma) if perma is not None else {}:
                await cy.pause(cy.ctx.deployment(dep_id), "reconciliation_mismatch")
            cy.alert(f"worker:reconciliation:{symbol}", "P1", "reconciliation_mismatch",
                     f"Broker and ledger disagree on {symbol}; its deployments are paused and it is frozen",
                     {"cycle_id": cy.id, **item})
        if perma is not None:
            await cy.freeze(perma, symbol, FREEZE_REASON)
        await cy.event("reconciliation_mismatch", item)


async def _quantities(cy, *, gate: bool, since: dt.date) -> tuple[bool, list[Any], Any]:
    """CAs, then the quantity check. Returns (clean, cash activities, positions)."""
    positions = await call(cy, "positions")
    broker_qty = {p.symbol: dec(p.qty) for p in positions}
    broker_avg = {p.symbol: dec(p.avg_entry_price) for p in positions}
    cash_acts = await call(cy, "cash_activities_since", since)
    actions: list[CorporateAction] = []
    if cy.snapshot_info is not None:
        actions = list(await asyncio.to_thread(cy.actions_loader, cy.snapshot_info, since, cy.day))
    handled, used = await apply_corporate_actions(cy, actions, broker_qty, broker_avg, cash_acts)
    cy.cash_used = used
    acted = {a.symbol for a in actions} | {a.child_symbol for a in actions if a.child_symbol}
    unknown_actions = {str(a.symbol) for a in cash_acts
                       if a.symbol and str(a.kind).lower() in SHARE_ACTIONS and a.symbol not in acted}
    skip = set(cy.open_symbols) if gate else set()
    found = await mismatches(cy, broker_qty, skip)
    await handle_mismatches(cy, found, unknown_actions)
    bad = {item["symbol"] for item in found}
    for perma, info in cy.ctx.frozen().items():
        symbol = info.get("symbol")
        if info.get("reason") == FREEZE_REASON and symbol not in bad and symbol not in skip:
            await cy.unfreeze(perma, FREEZE_REASON)
    if handled:
        cy.reconciled_symbols = handled
    return not found, cash_acts, positions


async def gate(cy) -> Optional[str]:
    """CB6, before a batch: None when clean, else the reason the batch stops."""
    since, _ = await last_reconciled(cy)
    clean, _, _ = await _quantities(cy, gate=True, since=since or cy.day - dt.timedelta(days=DEFAULT_LOOKBACK_DAYS))
    if cy.unmatched_open:
        ids = sorted(o.client_order_id for o in cy.unmatched_open)
        cy.alert("worker:unknown_open_order", "P1", "unknown_open_order",
                 "The broker holds an open order the journal does not know", {"cycle_id": cy.id, "orders": ids[:20]})
        await cy.event("unknown_open_order", {"client_order_ids": ids})
        return "unknown_open_order"
    return None if clean else "reconciliation_mismatch"


async def full(cy) -> Optional[str]:
    """`post_close`: CAs, quantity, open orders, cash. None when clean, else a reason (the
    responses - pause, freeze, kill switch, alerts - have already been applied)."""
    since, detail = await last_reconciled(cy)
    clean, cash_acts, _ = await _quantities(cy, gate=False,
                                             since=since or cy.day - dt.timedelta(days=DEFAULT_LOOKBACK_DAYS))
    reason = None if clean else "reconciliation_mismatch"
    if cy.unmatched_open:
        cy.alert("worker:unknown_open_order", "P1", "unknown_open_order",
                 "The broker holds an open order the journal does not know",
                 {"cycle_id": cy.id, "orders": sorted(o.client_order_id for o in cy.unmatched_open)[:20]})
        reason = reason or "unknown_open_order"
    account = await call(cy, "account")
    cy.account = account
    cash_reason = await reconcile_cash(cy, account, cash_acts, detail)
    cy.reconcile_cash_reason = cash_reason
    return reason or cash_reason


async def reconcile_cash(cy, account, cash_acts: list, previous: dict[str, Any]) -> Optional[str]:
    seen = set(previous.get("cash_seen") or [])
    fresh = [a for a in cash_acts if a.activity_id not in seen and a.activity_id not in cy.cash_used]
    paper = cy.ctx.paper_book
    touched: set[uuid.UUID] = set()
    unattributed = ZERO
    symbols = _symbol_map(cy)
    for activity in fresh:
        amount = dec(activity.net_amount)
        kind = str(activity.kind).lower()
        perma = symbols.get(activity.symbol) if activity.symbol else None
        holders = _holders(cy, perma) if perma is not None and kind in DIVIDEND_KINDS else {}
        if holders and amount != 0:
            parts = netting.split_pro_rata(abs(amount), holders)
            for dep_id, part in parts.items():
                dep = cy.ctx.deployment(dep_id)
                state = ledger.wstate(dep, "paper")
                state["cash"] = str(dec(state.get("cash", "0")) + (part if amount > 0 else -part))
                touched.add(dep_id)
        elif kind not in SHARE_ACTIONS:
            unattributed += amount
    if touched:
        async with cy.factory() as session:
            for dep_id in touched:
                await ledger.flush_state(session, cy.ctx.deployment(dep_id), "paper")
            await session.commit()
    ledger_cash = sum((ledger.paper_cash(d) for d in paper), ZERO)
    funded_total = sum((d.funding for d in paper), ZERO)
    broker_cash = dec(account.cash)
    if "unallocated_cash" in previous:
        unallocated = dec(previous["unallocated_cash"]) + unattributed
        unallocated -= funded_total - dec(previous.get("funded_total", funded_total))
        baseline = False
    else:
        unallocated = broker_cash - ledger_cash
        baseline = True
    gap = broker_cash - (ledger_cash + unallocated)
    cy.account_detail.update({
        "unallocated_cash": str(unallocated), "funded_total": str(funded_total), "cash_gap": str(gap),
        "cash_baseline": baseline,
        "cash_seen": sorted(seen | {a.activity_id for a in cash_acts})[-CASH_SEEN_KEEP:],
    })
    if abs(gap) <= CASH_TOLERANCE:
        return None
    detail = {"cycle_id": cy.id, "broker_cash": str(broker_cash), "expected": str(ledger_cash + unallocated),
              "gap": str(gap)}
    await cy.event("reconciliation_cash_gap", detail)
    equity = dec(account.equity)
    if equity > 0 and abs(gap) > CASH_KILL_FRACTION * equity:
        await cy.engage_kill("cash_gap")
        cy.alert("worker:cash_gap", "P1", "cash_gap",
                 "Broker cash differs from the ledger by more than 0.5% of equity; kill switch engaged", detail)
        return "cash_gap"
    cy.alert("worker:reconciliation:cash", "P1", "reconciliation_mismatch",
             "Broker cash differs from the ledger", detail)
    return "cash_mismatch"
