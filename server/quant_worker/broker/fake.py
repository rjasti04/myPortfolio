"""`FakeBroker`: an in-memory paper account for the cycle and fault tests (PR 4 contract Q2).

It is the double phase B's cycle, reconciliation and fault tests drive, so it
behaves like the Alpaca paper account in the ways those tests depend on and
says so where it simplifies:

- **Account.** `cash`, holdings by symbol (`set_position`), prices
  (`set_price`; a symbol with none is valued at its entry price), and
  `account()` with equity = cash + Σ qty × price and buying power = cash.
- **Assets.** `add_asset(symbol, tradable=, fractionable=)`. An order for a
  known asset that is not tradable, or a fractional order for one that is not
  fractionable, is rejected; an unknown symbol is accepted.
- **Orders**, keyed by `client_order_id`. Reusing one is a `BrokerRejected`
  (422), as Alpaca is assumed to answer. A submit creates a `new` order with a
  deterministic UUID; `fill(order, qty, price, at)` executes part or all of it
  (order status, holding, cash and a `FillActivity` all move together), and
  `auto_fill=True` fills every marketable order in full at submit - at the
  current price, or at the limit when no price is set; a limit that is not
  marketable stays open.
- **Corporate actions**, each recorded as a `CashActivity` the way Alpaca
  reports it: `split`, `spin_off`, `cash_merger` (position removed, cash
  credited), `credit_cash` (dividends, cash in lieu, fees). `drop_position`
  removes a holding with no record at all: the unexplained mismatch.
- **Clock.** `market_clock`, replaced with `set_clock`.
- **Faults.** `fail_next(method, exc)` queues a one-shot exception per method
  (several queue in order). `timeout_on_submit(n, reached)` makes the next `n`
  submits raise `SubmitOutcomeUnknown`; with `reached=True` the order is
  created first, so `order_by_client_id` finds it - the Q6 case.
  `reject_symbol(symbol, reason)` rejects every order for a symbol until
  removed from `rejected_symbols`.
- **Calls.** Every protocol call is appended to `calls` as `(method, args)`
  before any fault fires, so a test can assert what was attempted.
"""

from __future__ import annotations

import uuid
from collections import deque
from dataclasses import dataclass, replace
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal
from typing import Any, Optional, Union

from server.quant_worker.broker.base import (
    Account,
    Asset,
    BrokerHost,
    BrokerOrder,
    BrokerRejected,
    CashActivity,
    FillActivity,
    MarketClock,
    OrderRequest,
    Position,
    SubmitOutcomeUnknown,
)

# The `Broker` protocol's methods: what `fail_next` accepts and `calls` records.
METHODS = (
    "clock", "account", "positions", "asset", "submit_order", "order_by_client_id", "open_orders",
    "cancel_order", "fills_since", "cash_activities_since", "aclose",
)
DEFAULT_CASH = Decimal("100000")
# A Monday at 10:00 in New York (15:00 UTC): mid-session.
DEFAULT_NOW = datetime(2026, 1, 5, 15, 0, tzinfo=timezone.utc)
DUPLICATE_CLIENT_ORDER_ID = "client_order_id must be unique"


def default_clock(now: datetime = DEFAULT_NOW) -> MarketClock:
    """An open market at `now`, closing at 21:00 UTC that day (16:00 New York, winter)."""
    return MarketClock(
        timestamp=now,
        is_open=True,
        next_open=now.replace(hour=14, minute=30, second=0, microsecond=0) + timedelta(days=1),
        next_close=now.replace(hour=21, minute=0, second=0, microsecond=0),
    )


@dataclass
class Holding:
    qty: Decimal
    avg_entry_price: Decimal


class FakeBroker:
    """An in-memory `Broker`. See the module docstring for what each helper does."""

    host = BrokerHost.PAPER

    def __init__(
        self,
        *,
        cash: Union[Decimal, int, str] = DEFAULT_CASH,
        clock: Optional[MarketClock] = None,
        auto_fill: bool = False,
    ) -> None:
        self.cash = Decimal(str(cash))
        # None: report the current equity as yesterday's (no day P&L).
        self.last_equity: Optional[Decimal] = None
        self.account_status = "ACTIVE"
        self.trading_blocked = False
        self.market_clock = clock or default_clock()
        self.auto_fill = auto_fill
        self.holdings: dict[str, Holding] = {}
        self.prices: dict[str, Decimal] = {}
        self.lastday_prices: dict[str, Decimal] = {}
        self.assets: dict[str, Asset] = {}
        self.orders: dict[str, BrokerOrder] = {}
        self.requests: dict[str, OrderRequest] = {}
        self.fills: list[FillActivity] = []
        self.cash_activities: list[CashActivity] = []
        self.rejected_symbols: dict[str, str] = {}
        self.calls: list[tuple[str, tuple]] = []
        self.closed = False
        self._failures: dict[str, deque[BaseException]] = {}
        self._submit_timeouts: deque[bool] = deque()
        self._sequence = 0

    def __repr__(self) -> str:
        return f"FakeBroker(host={self.host.value!r}, orders={len(self.orders)})"

    # --- setup -----------------------------------------------------------------------------------------------

    def add_asset(self, symbol: str, *, tradable: bool = True, fractionable: bool = True, status: str = "active") -> Asset:
        asset = Asset(symbol=symbol, tradable=tradable, fractionable=fractionable, status=status)
        self.assets[symbol] = asset
        return asset

    def set_position(
        self, symbol: str, qty: Union[Decimal, int, str], avg_entry_price: Union[Decimal, int, str], *,
        current: Optional[Union[Decimal, int, str]] = None,
    ) -> None:
        self.holdings[symbol] = Holding(qty=Decimal(str(qty)), avg_entry_price=Decimal(str(avg_entry_price)))
        if current is not None:
            self.set_price(symbol, current)

    def set_price(
        self, symbol: str, current: Union[Decimal, int, str], lastday: Optional[Union[Decimal, int, str]] = None
    ) -> None:
        self.prices[symbol] = Decimal(str(current))
        if lastday is not None:
            self.lastday_prices[symbol] = Decimal(str(lastday))

    def set_clock(self, clock: Optional[MarketClock] = None, /, **changes: Any) -> MarketClock:
        """Replace the clock, or change fields of it: `set_clock(timestamp=t, is_open=False)`."""
        self.market_clock = replace(clock or self.market_clock, **changes)
        return self.market_clock

    # --- fault injection -------------------------------------------------------------------------------------

    def fail_next(self, method: str, exc: BaseException) -> None:
        """Raise `exc` from the next call to `method`, once. Several calls queue in order."""
        if method not in METHODS:
            raise ValueError(f"unknown broker method {method!r}")
        if not isinstance(exc, BaseException):
            raise TypeError("exc must be an exception instance")
        self._failures.setdefault(method, deque()).append(exc)

    def timeout_on_submit(self, n: int = 1, reached: bool = True) -> None:
        """The next `n` submits raise `SubmitOutcomeUnknown`. `reached`: the order is created first."""
        self._submit_timeouts.extend([reached] * n)

    def reject_symbol(self, symbol: str, reason: str) -> None:
        self.rejected_symbols[symbol] = reason

    # --- corporate actions and cash --------------------------------------------------------------------------

    def _day(self, on: Optional[date]) -> date:
        return on if on is not None else self.market_clock.timestamp.astimezone(timezone.utc).date()

    def _activity(self, kind: str, symbol: Optional[str], amount: Decimal, on: Optional[date]) -> CashActivity:
        activity = CashActivity(
            activity_id=f"cash-{self._next():08d}", kind=kind, symbol=symbol, net_amount=amount, on=self._day(on)
        )
        self.cash_activities.append(activity)
        return activity

    def split(self, symbol: str, ratio: Union[Decimal, int, str], *, on: Optional[date] = None) -> None:
        """`ratio` new shares per old (2: two-for-one; 0.1: one-for-ten). Prices and entry scale inversely."""
        ratio = Decimal(str(ratio))
        if ratio <= 0:
            raise ValueError("ratio must be positive")
        holding = self.holdings.get(symbol)
        if holding is not None:
            holding.qty *= ratio
            holding.avg_entry_price /= ratio
        if symbol in self.prices:
            self.prices[symbol] /= ratio
        if symbol in self.lastday_prices:
            self.lastday_prices[symbol] /= ratio
        self._activity("split", symbol, Decimal(0), on)

    def spin_off(
        self, parent: str, child: str, ratio: Union[Decimal, int, str], price: Union[Decimal, int, str], *,
        on: Optional[date] = None,
    ) -> Decimal:
        """Credit `ratio` child shares per parent share held, valued at `price`. Returns the child quantity."""
        holding = self.holdings.get(parent)
        if holding is None:
            return Decimal(0)
        qty = holding.qty * Decimal(str(ratio))
        existing = self.holdings.get(child)
        price = Decimal(str(price))
        if existing is None:
            self.holdings[child] = Holding(qty=qty, avg_entry_price=price)
        else:
            existing.qty += qty
        self.set_price(child, price)
        self._activity("spin_off", child, Decimal(0), on)
        return qty

    def cash_merger(self, symbol: str, cash_per_share: Union[Decimal, int, str], *, on: Optional[date] = None) -> Decimal:
        """The position is taken over for cash: removed, `qty × cash_per_share` credited. Returns the amount."""
        holding = self.holdings.pop(symbol, None)
        if holding is None:
            return Decimal(0)
        amount = holding.qty * Decimal(str(cash_per_share))
        self.cash += amount
        self._activity("merger", symbol, amount, on)
        return amount

    def credit_cash(
        self, amount: Union[Decimal, int, str], *, symbol: Optional[str] = None, kind: str = "dividend",
        on: Optional[date] = None,
    ) -> CashActivity:
        """A cash entry (dividend, cash in lieu, a fee as a negative amount)."""
        amount = Decimal(str(amount))
        self.cash += amount
        return self._activity(kind, symbol, amount, on)

    def drop_position(self, symbol: str) -> None:
        """The holding vanishes with no activity: reconciliation's unexplained mismatch."""
        self.holdings.pop(symbol, None)

    # --- fills -----------------------------------------------------------------------------------------------

    def fill(
        self, order: Union[BrokerOrder, str], qty: Union[Decimal, int, str], price: Union[Decimal, int, str],
        at: Optional[datetime] = None, *, activity_id: Optional[str] = None,
    ) -> FillActivity:
        """Execute `qty` of an open order at `price`; order, holding, cash and fills move together."""
        cid = order if isinstance(order, str) else order.client_order_id
        current = self.orders.get(cid)
        if current is None:
            raise ValueError(f"no order {cid!r}")
        if not current.is_open:
            raise ValueError(f"order {cid!r} is {current.status}")
        qty, price = Decimal(str(qty)), Decimal(str(price))
        ordered = current.qty or Decimal(0)
        if qty <= 0 or current.filled_qty + qty > ordered:
            raise ValueError("fill quantity must be positive and within the order")
        filled = current.filled_qty + qty
        previous_value = (current.filled_avg_price or Decimal(0)) * current.filled_qty
        self.orders[cid] = replace(
            current,
            filled_qty=filled,
            filled_avg_price=(previous_value + qty * price) / filled,
            status="filled" if filled == ordered else "partially_filled",
        )
        signed = qty if current.side == "buy" else -qty
        holding = self.holdings.get(current.symbol)
        if holding is None:
            self.holdings[current.symbol] = Holding(qty=signed, avg_entry_price=price)
        else:
            if signed > 0 and holding.qty >= 0:  # adding to a long re-averages; covering a short does not
                total = holding.qty + signed
                holding.avg_entry_price = (holding.qty * holding.avg_entry_price + signed * price) / total
            holding.qty += signed
            if holding.qty == 0:
                del self.holdings[current.symbol]
        self.cash -= signed * price
        activity = FillActivity(
            activity_id=activity_id or f"fill-{self._next():08d}",
            broker_order_id=current.broker_order_id or "",
            symbol=current.symbol,
            side=current.side,
            qty=qty,
            price=price,
            transacted_at=at or self.market_clock.timestamp,
        )
        self.fills.append(activity)
        return activity

    def _auto_fill(self, req: OrderRequest) -> None:
        price = self.prices.get(req.symbol)
        if req.order_type == "limit":
            if price is None:
                price = req.limit_price
            elif (req.side == "buy" and price > req.limit_price) or (req.side == "sell" and price < req.limit_price):
                return
        if price is None:
            return
        self.fill(req.client_order_id, req.qty, price)

    # --- the Broker protocol ---------------------------------------------------------------------------------

    def _next(self) -> int:
        self._sequence += 1
        return self._sequence

    def _enter(self, method: str, *args: Any) -> None:
        self.calls.append((method, args))
        queue = self._failures.get(method)
        if queue:
            raise queue.popleft()

    async def clock(self) -> MarketClock:
        self._enter("clock")
        return self.market_clock

    def _price(self, symbol: str) -> Decimal:
        return self.prices.get(symbol, self.holdings[symbol].avg_entry_price)

    async def account(self) -> Account:
        self._enter("account")
        equity = self.cash + sum((h.qty * self._price(s) for s, h in self.holdings.items()), Decimal(0))
        return Account(
            equity=equity,
            cash=self.cash,
            buying_power=max(self.cash, Decimal(0)),
            last_equity=self.last_equity if self.last_equity is not None else equity,
            status=self.account_status,
            trading_blocked=self.trading_blocked,
        )

    async def positions(self) -> list[Position]:
        self._enter("positions")
        return [
            Position(
                symbol=symbol,
                qty=holding.qty,
                market_value=holding.qty * self._price(symbol),
                current_price=self.prices.get(symbol),
                lastday_price=self.lastday_prices.get(symbol),
                avg_entry_price=holding.avg_entry_price,
            )
            for symbol, holding in sorted(self.holdings.items())
        ]

    async def asset(self, symbol: str) -> Optional[Asset]:
        self._enter("asset", symbol)
        return self.assets.get(symbol)

    def _accept(self, req: OrderRequest) -> BrokerOrder:
        if req.client_order_id in self.orders:
            raise BrokerRejected(DUPLICATE_CLIENT_ORDER_ID, status=422)
        if req.symbol in self.rejected_symbols:
            raise BrokerRejected(self.rejected_symbols[req.symbol], status=422)
        asset = self.assets.get(req.symbol)
        if asset is not None and not asset.tradable:
            raise BrokerRejected(f"asset {req.symbol} is not tradable", status=422)
        if asset is not None and not asset.fractionable and req.qty != req.qty.to_integral_value():
            raise BrokerRejected(f"fractional orders are not supported for {req.symbol}", status=422)
        order = BrokerOrder(
            broker_order_id=str(uuid.UUID(int=self._next())),
            client_order_id=req.client_order_id,
            symbol=req.symbol,
            side=req.side,
            qty=req.qty,
            filled_qty=Decimal(0),
            filled_avg_price=None,
            status="new",
            submitted_at=self.market_clock.timestamp,
            reject_reason=None,
        )
        self.orders[req.client_order_id] = order
        self.requests[req.client_order_id] = req
        if self.auto_fill:
            self._auto_fill(req)
        return self.orders[req.client_order_id]

    async def submit_order(self, req: OrderRequest) -> BrokerOrder:
        self._enter("submit_order", req)
        if self._submit_timeouts:
            if self._submit_timeouts.popleft():
                try:
                    self._accept(req)
                except BrokerRejected:
                    pass  # it reached the broker and was refused; the caller still sees no answer
            raise SubmitOutcomeUnknown("submit_order: ReadTimeout", client_order_id=req.client_order_id)
        return self._accept(req)

    async def order_by_client_id(self, client_order_id: str) -> Optional[BrokerOrder]:
        self._enter("order_by_client_id", client_order_id)
        return self.orders.get(client_order_id)

    async def open_orders(self) -> list[BrokerOrder]:
        self._enter("open_orders")
        return [order for order in self.orders.values() if order.is_open]

    async def cancel_order(self, broker_order_id: str) -> None:
        self._enter("cancel_order", broker_order_id)
        for cid, order in self.orders.items():
            if order.broker_order_id == broker_order_id:
                if not order.is_open:
                    raise BrokerRejected("order is not cancelable", status=422)
                self.orders[cid] = replace(order, status="canceled")
                return
        raise BrokerRejected("order not found", status=404)

    async def fills_since(self, after: Optional[datetime]) -> list[FillActivity]:
        self._enter("fills_since", after)
        return [fill for fill in self.fills if after is None or fill.transacted_at > after]

    async def cash_activities_since(self, after: Optional[date]) -> list[CashActivity]:
        """From `after`'s date onward, inclusive - as Alpaca may repeat that day's rows."""
        self._enter("cash_activities_since", after)
        if isinstance(after, datetime):
            after = after.astimezone(timezone.utc).date()
        return [activity for activity in self.cash_activities if after is None or activity.on >= after]

    async def aclose(self) -> None:
        self._enter("aclose")
        self.closed = True
