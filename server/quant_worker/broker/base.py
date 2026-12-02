"""The broker seam (PR 4 contract Q1): value types, the protocol, the errors and the host.

Standard library only, so the risk and cycle code can type against `Broker`
without importing httpx. Every amount and quantity is a `Decimal` and every
timestamp an aware UTC `datetime`: the clients convert at the edge, so nothing
downstream handles a float price or a naive time.

Paper only, by construction (ADR-035, R56): `BrokerHost` has one member, the
paper host, and `AlpacaPaperBroker` accepts a member and nothing else. There is
no live host to name, and a string - the live host's included - is refused.

Errors carry a short code, the HTTP status when there was one, and a detail
built by the client from a label and the vendor's own message. None of them
ever holds a key, a request header or a URL with a query string.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import date, datetime
from decimal import Decimal, InvalidOperation
from enum import Enum
from typing import Optional, Protocol, runtime_checkable


class BrokerHost(Enum):
    """The only broker host the worker may reach. Adding a member is an ADR-035 change."""

    PAPER = "paper-api.alpaca.markets"


ORDER_SIDES = ("buy", "sell")
ORDER_TYPES = ("market", "limit")
# R67: day orders only. A day order cannot outlive the session that sent it (CB10).
TIME_IN_FORCE = "day"
# Alpaca's documented ceiling on `client_order_id`. Q5's ids are 32 characters.
CLIENT_ORDER_ID_MAX = 128
# Raw Alpaca order statuses after which an order can neither fill nor be cancelled,
# plus `dry_run` (`DryRunBroker`'s synthetic orders). Anything else - an unknown
# status included - counts as open, so the same-symbol guard (Q5) fails closed.
TERMINAL_ORDER_STATUSES = frozenset(
    {"filled", "canceled", "expired", "replaced", "rejected", "done_for_day", "dry_run"}
)
# Vendor text kept in an error, at most.
REASON_MAX = 500


# --- value types ---------------------------------------------------------------------------------------------


@dataclass(frozen=True)
class MarketClock:
    """The broker's clock, which is authoritative over the worker's (R73)."""

    timestamp: datetime
    is_open: bool
    next_open: datetime
    next_close: datetime


@dataclass(frozen=True)
class Account:
    equity: Decimal
    cash: Decimal
    buying_power: Decimal
    last_equity: Decimal
    status: str
    trading_blocked: bool


@dataclass(frozen=True)
class Position:
    """One broker position. `qty` is negative for a short (paper Quant never opens one)."""

    symbol: str
    qty: Decimal
    market_value: Decimal
    current_price: Optional[Decimal]
    lastday_price: Optional[Decimal]
    avg_entry_price: Decimal


@dataclass(frozen=True)
class Asset:
    symbol: str
    tradable: bool
    fractionable: bool
    status: Optional[str]


def _decimal(value: object, name: str) -> Decimal:
    """A finite Decimal from a Decimal, int, str or float (floats via their shortest repr)."""
    if isinstance(value, bool):
        raise TypeError(f"{name} must be a number")
    try:
        number = value if isinstance(value, Decimal) else Decimal(str(value))
    except (InvalidOperation, ValueError) as exc:
        raise ValueError(f"{name} must be a number") from exc
    if not number.is_finite():
        raise ValueError(f"{name} must be finite")
    return number


@dataclass(frozen=True)
class OrderRequest:
    """One order as the cycle journals it (Q5) and the broker receives it.

    Refused at construction, before any journal row or request exists: a time
    in force other than "day" (R67), an unknown side or type, a quantity that
    is not positive, a limit order without a positive price, and a market order
    that carries one (it would be silently ignored).
    """

    client_order_id: str
    symbol: str
    side: str
    qty: Decimal
    order_type: str
    limit_price: Optional[Decimal] = None
    time_in_force: str = TIME_IN_FORCE

    def __post_init__(self) -> None:
        if self.time_in_force != TIME_IN_FORCE:
            raise ValueError("time_in_force must be 'day' (R67)")
        if not self.client_order_id or len(self.client_order_id) > CLIENT_ORDER_ID_MAX:
            raise ValueError(f"client_order_id must be 1-{CLIENT_ORDER_ID_MAX} characters")
        if not self.symbol:
            raise ValueError("symbol is required")
        if self.side not in ORDER_SIDES:
            raise ValueError(f"side must be one of {ORDER_SIDES}")
        if self.order_type not in ORDER_TYPES:
            raise ValueError(f"order_type must be one of {ORDER_TYPES}")
        qty = _decimal(self.qty, "qty")
        if qty <= 0:
            raise ValueError("qty must be positive")
        object.__setattr__(self, "qty", qty)
        if self.order_type == "limit":
            if self.limit_price is None:
                raise ValueError("a limit order needs a limit_price")
            price = _decimal(self.limit_price, "limit_price")
            if price <= 0:
                raise ValueError("limit_price must be positive")
            object.__setattr__(self, "limit_price", price)
        elif self.limit_price is not None:
            raise ValueError("a market order takes no limit_price")


@dataclass(frozen=True)
class BrokerOrder:
    """An order as the broker reports it; `status` is Alpaca's raw status string."""

    broker_order_id: Optional[str]
    client_order_id: str
    symbol: str
    side: str
    qty: Optional[Decimal]
    filled_qty: Decimal
    filled_avg_price: Optional[Decimal]
    status: str
    submitted_at: Optional[datetime]
    reject_reason: Optional[str]

    @property
    def is_open(self) -> bool:
        return self.status not in TERMINAL_ORDER_STATUSES


@dataclass(frozen=True)
class FillActivity:
    """One execution. `activity_id` is the dedupe key (`fills.broker_fill_id`, Q7)."""

    activity_id: str
    broker_order_id: str
    symbol: str
    side: str
    qty: Decimal
    price: Decimal
    transacted_at: datetime


@dataclass(frozen=True)
class CashActivity:
    """A non-trade account entry: dividends, cash in lieu, merger cash, and the
    share-only corporate actions (split, spin-off) with a zero amount."""

    activity_id: str
    kind: str
    symbol: Optional[str]
    net_amount: Decimal
    on: date


# --- errors --------------------------------------------------------------------------------------------------


class BrokerError(Exception):
    """A broker call failed. `code` is stable for callers; the text never holds a key."""

    def __init__(self, code: str, status: Optional[int] = None, detail: str = "") -> None:
        self.code = code
        self.status = status
        self.detail = detail[:REASON_MAX]
        text = code if status is None else f"{code} (HTTP {status})"
        super().__init__(f"{text}: {self.detail}" if self.detail else text)


class BrokerAuthError(BrokerError):
    """401/403: the keys are wrong, revoked or not allowed. CB7 halts all trading on it."""

    def __init__(self, detail: str = "", *, status: Optional[int] = None, code: str = "auth") -> None:
        super().__init__(code, status, detail)


class BrokerRateLimited(BrokerError):
    """429. `retry_after` is the server's Retry-After in seconds, when it sent a number."""

    def __init__(
        self, retry_after: Optional[float] = None, detail: str = "", *, status: Optional[int] = 429,
        code: str = "rate_limited",
    ) -> None:
        self.retry_after = retry_after
        super().__init__(code, status, detail)


class BrokerUnavailable(BrokerError):
    """5xx, a connection that never opened, or a response the client could not read.

    On `submit_order` this is raised only when the request cannot have created
    an order: anything after the request may have left is `SubmitOutcomeUnknown`.
    """

    def __init__(self, detail: str = "", *, status: Optional[int] = None, code: str = "unavailable") -> None:
        super().__init__(code, status, detail)


class BrokerRejected(BrokerError):
    """Any other 4xx: the broker read the request and refused it. `reason` is its message."""

    def __init__(self, reason: str = "", *, status: Optional[int] = None, code: str = "rejected") -> None:
        self.reason = reason[:REASON_MAX]
        super().__init__(code, status, self.reason)


class SubmitOutcomeUnknown(BrokerError):
    """`submit_order` only: the request may have reached the broker and no answer came back.

    Never resubmit on this (R68): look the order up by `client_order_id` (Q6).
    """

    def __init__(self, detail: str = "", *, client_order_id: Optional[str] = None, code: str = "submit_unknown") -> None:
        self.client_order_id = client_order_id
        super().__init__(code, None, detail)


# --- the protocol --------------------------------------------------------------------------------------------


@runtime_checkable
class Broker(Protocol):
    """What the cycle needs from a broker. No call retries internally: the caller's
    circuit breakers (CB5, CB7) own every retry and backoff decision."""

    host: BrokerHost

    async def clock(self) -> MarketClock: ...

    async def account(self) -> Account: ...

    async def positions(self) -> list[Position]: ...

    async def asset(self, symbol: str) -> Optional[Asset]: ...

    async def submit_order(self, req: OrderRequest) -> BrokerOrder: ...

    async def order_by_client_id(self, client_order_id: str) -> Optional[BrokerOrder]: ...

    async def open_orders(self) -> list[BrokerOrder]: ...

    async def cancel_order(self, broker_order_id: str) -> None: ...

    async def fills_since(self, after: Optional[datetime]) -> list[FillActivity]: ...

    async def cash_activities_since(self, after: Optional[date]) -> list[CashActivity]: ...

    async def aclose(self) -> None: ...
