"""Alpaca Trading API v2 client, on the paper host and nothing else (PR 4 contract Q2).

Rules this module holds, each because breaking it costs money or a key:
- The host is a `BrokerHost` member, and the enum has only the paper host
  (R56). A string is a TypeError, so "api.alpaca.markets" - the live host -
  can never be configured, mistyped or injected through the environment.
- The keys travel only in the `APCA-API-KEY-ID` / `APCA-API-SECRET-KEY`
  headers, never in a URL. `repr` shows the host and nothing else, and every
  error is built from a fixed label, the HTTP status and the vendor's
  `message` with both keys scrubbed out: never a header, never a query string.
- No redirect is followed and nothing is retried. One method call is one
  request (pagination aside); the cycle's circuit breakers (CB5, CB7) decide
  whether and when to try again.
- `submit_order` separates "the order cannot exist" (`BrokerUnavailable`: the
  connection never opened) from "it may exist" (`SubmitOutcomeUnknown`: the
  request may have left, or a 5xx came back from a server that may have
  placed it), because only the second needs the lookup of Q6 and neither may
  be blindly resent (R68). A 403 there that is about buying power or held
  quantity is that one order's rejection, not an auth failure (Q1), so it does
  not halt all trading through CB7.

Amounts and quantities are parsed with `Decimal(str(value))`, timestamps to
aware UTC. A body the client cannot read is `BrokerUnavailable("bad_response")`
- or, after a submit, `SubmitOutcomeUnknown`, since the order may stand.
"""

from __future__ import annotations

import math
import re
import uuid
from collections.abc import Callable, Mapping
from datetime import date, datetime, timezone
from decimal import Decimal, InvalidOperation
from typing import Any, Optional, TypeVar
from urllib.parse import quote

import httpx

from server.quant_worker.broker.base import (
    REASON_MAX,
    TIME_IN_FORCE,
    Account,
    Asset,
    BrokerAuthError,
    BrokerError,
    BrokerHost,
    BrokerOrder,
    BrokerRateLimited,
    BrokerRejected,
    BrokerUnavailable,
    CashActivity,
    FillActivity,
    MarketClock,
    OrderRequest,
    Position,
    SubmitOutcomeUnknown,
)

KEY_ID_HEADER = "APCA-API-KEY-ID"
SECRET_KEY_HEADER = "APCA-API-SECRET-KEY"
DEFAULT_TIMEOUT_SECONDS = 10.0
# `GET /v2/orders` returns at most `limit` orders. A full page may be a truncated
# list, and a missed open order would defeat the same-symbol guard (Q5), so a
# full page is refused rather than trusted.
OPEN_ORDERS_LIMIT = 500
ACTIVITY_PAGE_SIZE = 100
MAX_ACTIVITY_PAGES = 200
# What a US equity symbol looks like, path-safe: anything else cannot be an
# Alpaca asset, so `asset()` answers None without sending it into a URL path.
SYMBOL_PATTERN = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]{0,31}")
REDACTED = "[redacted]"
# A 403 on `POST /v2/orders` whose `message` matches this is the order's own
# rejection (Q1). UNCONFIRMED vendor assumption (to confirm on the paper
# account): Alpaca documents 403 for "buying power or shares is not
# sufficient", but not the exact wording, so the match is case-insensitive
# but limited to the three phrases below: a looser one ("not enough ...")
# could turn a permissions 403 into a per-order rejection and keep trading.
# Any other 401/403 stays a `BrokerAuthError`.
SUBMIT_403_REJECTION = re.compile(r"buying power|insufficient qty|insufficient quantity", re.IGNORECASE)

# Alpaca non-trade activity type -> `CashActivity.kind`, the one place this
# mapping lives. UNCONFIRMED vendor assumption (to confirm against the paper
# account before the first armed cycle, as `data/sharadar.py` does for
# Sharadar): the codes are Alpaca's documented activity types, but that a
# non-trade row is dated by `date`, that SPLIT, SPIN, SC and NC rows carry no
# `net_amount` (booked as zero), and that merger cash arrives as MA rather than
# as a FILL have not been seen on a live paper account. The request asks for
# exactly these keys; any other type that comes back is skipped.
CASH_ACTIVITY_KINDS: dict[str, str] = {
    "DIV": "dividend",
    "DIVCGL": "dividend",
    "DIVCGS": "dividend",
    "DIVROC": "dividend",
    "DIVTXEX": "dividend",
    "DIVNRA": "withholding",
    "DIVFT": "withholding",
    "DIVTW": "withholding",
    "DIVFEE": "fee",
    "CIL": "cash_in_lieu",
    "MA": "merger",
    "SPIN": "spin_off",
    "SPLIT": "split",
    "REORG": "reorg",
    "SC": "symbol_change",
    "NC": "name_change",
    "INT": "interest",
    "FEE": "fee",
    "PTC": "fee",
    "CSD": "deposit",
    "CSW": "withdrawal",
    "JNLC": "journal",
}

# The request never reached the broker: no order can exist.
_NEVER_SENT = (httpx.ConnectError, httpx.ConnectTimeout, httpx.PoolTimeout, httpx.ProxyError, httpx.UnsupportedProtocol)
_PARSE_ERRORS = (KeyError, IndexError, TypeError, ValueError, InvalidOperation, AttributeError)
# Python 3.11 reads at most microseconds; Alpaca's clock sends nanoseconds.
_EXTRA_FRACTION = re.compile(r"(\.\d{6})\d+")

T = TypeVar("T")


# --- parsing -------------------------------------------------------------------------------------------------


def _text(value: Any) -> str:
    if not isinstance(value, str) or not value:
        raise ValueError("expected a non-empty string")
    return value


def _flag(value: Any) -> bool:
    if not isinstance(value, bool):
        raise TypeError("expected a boolean")
    return value


def _number(value: Any) -> Decimal:
    if value is None or isinstance(value, bool):
        raise TypeError("expected a number")
    number = Decimal(str(value))
    if not number.is_finite():
        raise ValueError("expected a finite number")
    return number


def _number_or_none(value: Any) -> Optional[Decimal]:
    return None if value is None or value == "" else _number(value)


def _when(value: Any) -> datetime:
    """An ISO 8601 timestamp as aware UTC; a naive one is read as UTC."""
    parsed = datetime.fromisoformat(_EXTRA_FRACTION.sub(r"\1", _text(value)).replace("Z", "+00:00"))
    if parsed.tzinfo is None:
        return parsed.replace(tzinfo=timezone.utc)
    return parsed.astimezone(timezone.utc)


def _when_or_none(value: Any) -> Optional[datetime]:
    return None if value is None or value == "" else _when(value)


def _day(value: Any) -> date:
    return date.fromisoformat(_text(value)[:10])


def _rows(data: Any) -> list[Any]:
    if data is None:
        return []
    if not isinstance(data, list):
        raise TypeError("expected a list")
    return data


def _wire_number(value: Decimal) -> str:
    """Plain notation: `Decimal('1E+1')` must go out as "10", never as an exponent."""
    return format(value, "f")


def _wire_time(after: datetime) -> str:
    """RFC 3339 UTC, truncated to the second: an earlier bound, never a later one,
    so a fill is repeated rather than skipped (callers dedupe on its id)."""
    if after.tzinfo is None:
        raise ValueError("after must be timezone-aware")
    return after.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _wire_day(after: date) -> str:
    if isinstance(after, datetime):
        if after.tzinfo is None:
            raise ValueError("after must be timezone-aware")
        after = after.astimezone(timezone.utc).date()
    return after.isoformat()


def _retry_after(value: Optional[str]) -> Optional[float]:
    """Retry-After as seconds; an HTTP date, a negative, nan or garbage gives None."""
    if not value:
        return None
    try:
        seconds = float(value)
    except ValueError:
        return None
    return seconds if math.isfinite(seconds) and seconds >= 0 else None


def _clock(data: Any) -> MarketClock:
    return MarketClock(
        timestamp=_when(data["timestamp"]),
        is_open=_flag(data["is_open"]),
        next_open=_when(data["next_open"]),
        next_close=_when(data["next_close"]),
    )


def _account(data: Any) -> Account:
    # A blocked account cannot trade either, whichever flag Alpaca sets.
    blocked = _flag(data["trading_blocked"]) or bool(data.get("account_blocked", False))
    return Account(
        equity=_number(data["equity"]),
        cash=_number(data["cash"]),
        buying_power=_number(data["buying_power"]),
        last_equity=_number(data["last_equity"]),
        status=_text(data["status"]),
        trading_blocked=blocked,
    )


def _position(data: Any) -> Position:
    qty = _number(data["qty"])
    if data.get("side") == "short" and qty > 0:
        qty = -qty
    return Position(
        symbol=_text(data["symbol"]),
        qty=qty,
        market_value=_number(data["market_value"]),
        current_price=_number_or_none(data.get("current_price")),
        lastday_price=_number_or_none(data.get("lastday_price")),
        avg_entry_price=_number(data["avg_entry_price"]),
    )


def _asset(data: Any) -> Asset:
    return Asset(
        symbol=_text(data["symbol"]),
        tradable=_flag(data["tradable"]),
        fractionable=bool(data.get("fractionable", False)),
        status=data.get("status") if isinstance(data.get("status"), str) else None,
    )


def _order(data: Any) -> BrokerOrder:
    # `reject_reason` is not a documented field of Alpaca's order object; it is
    # read when present and is otherwise None (to confirm on the paper account).
    reason = data.get("reject_reason")
    return BrokerOrder(
        broker_order_id=_text(data["id"]),
        client_order_id=_text(data["client_order_id"]),
        symbol=_text(data["symbol"]),
        side=_text(data["side"]),
        qty=_number_or_none(data.get("qty")),
        filled_qty=_number_or_none(data.get("filled_qty")) or Decimal(0),
        filled_avg_price=_number_or_none(data.get("filled_avg_price")),
        status=_text(data["status"]),
        submitted_at=_when_or_none(data.get("submitted_at")),
        reject_reason=reason[:REASON_MAX] if isinstance(reason, str) and reason else None,
    )


def _fill(data: Any) -> FillActivity:
    return FillActivity(
        activity_id=_text(data["id"]),
        broker_order_id=_text(data["order_id"]),
        symbol=_text(data["symbol"]),
        side=_text(data["side"]),
        qty=_number(data["qty"]),
        price=_number(data["price"]),
        transacted_at=_when(data["transaction_time"]),
    )


def _cash(data: Any, kind: str) -> CashActivity:
    symbol = data.get("symbol")
    return CashActivity(
        activity_id=_text(data["id"]),
        kind=kind,
        symbol=symbol if isinstance(symbol, str) and symbol else None,
        net_amount=_number_or_none(data.get("net_amount")) or Decimal(0),
        on=_day(data.get("date") or data["transaction_time"]),
    )


# --- the client ----------------------------------------------------------------------------------------------


class AlpacaPaperBroker:
    """Use as `async with AlpacaPaperBroker(key_id, secret) as broker: ...`, or `aclose()` it."""

    def __init__(
        self,
        key_id: str,
        secret_key: str,
        *,
        host: BrokerHost = BrokerHost.PAPER,
        transport: Optional[httpx.AsyncBaseTransport] = None,
        timeout: float = DEFAULT_TIMEOUT_SECONDS,
    ) -> None:
        if not isinstance(host, BrokerHost):
            raise TypeError("host must be a BrokerHost member (the paper host is the only one)")
        if not key_id or not secret_key:
            raise ValueError("both Alpaca paper keys are required")
        self.host = host
        self._secrets = (key_id, secret_key)
        self._client = httpx.AsyncClient(
            base_url=f"https://{host.value}",
            headers={KEY_ID_HEADER: key_id, SECRET_KEY_HEADER: secret_key, "User-Agent": "quant-worker"},
            transport=transport,
            timeout=httpx.Timeout(timeout),
            follow_redirects=False,
            trust_env=False,  # no proxy or CA bundle from the environment sees the keys (R100)
        )

    def __repr__(self) -> str:
        return f"AlpacaPaperBroker(host={self.host.value!r})"

    async def __aenter__(self) -> "AlpacaPaperBroker":
        return self

    async def __aexit__(self, *exc: object) -> None:
        await self.aclose()

    async def aclose(self) -> None:
        await self._client.aclose()

    # --- plumbing --------------------------------------------------------------------------------------------

    def _scrub(self, text: str) -> str:
        for secret in self._secrets:
            text = text.replace(secret, REDACTED)
        return text

    def _vendor_message(self, response: httpx.Response) -> str:
        """The JSON `message`, scrubbed and truncated; never the raw body or a header."""
        try:
            message = response.json().get("message")
        except (ValueError, AttributeError):
            return ""
        return self._scrub(message)[:REASON_MAX] if isinstance(message, str) else ""

    def _status_error(self, label: str, response: httpx.Response, submit_id: Optional[str]) -> BrokerError:
        status = response.status_code
        if status in (401, 403):
            if status == 403 and submit_id is not None:
                message = self._vendor_message(response)
                if SUBMIT_403_REJECTION.search(message):
                    return BrokerRejected(message, status=status)
            return BrokerAuthError(label, status=status)
        if status == 429:
            return BrokerRateLimited(_retry_after(response.headers.get("retry-after")), label)
        if status >= 500:
            if submit_id is not None:
                # The request reached a server; a gateway's 502/504 can hide a placed order.
                unknown = SubmitOutcomeUnknown(f"{label}: HTTP {status}", client_order_id=submit_id)
                unknown.status = status
                return unknown
            return BrokerUnavailable(label, status=status)
        if 400 <= status < 500:
            return BrokerRejected(self._vendor_message(response) or f"{label} refused", status=status)
        # A 1xx/3xx: with redirects off, a redirect lands here and is not followed.
        return BrokerUnavailable(f"{label}: unexpected response", status=status, code="unexpected_status")

    @staticmethod
    def _unreadable(label: str, submit_id: Optional[str]) -> BrokerError:
        if submit_id is not None:
            return SubmitOutcomeUnknown(f"{label}: unreadable response", client_order_id=submit_id)
        return BrokerUnavailable(f"{label}: unreadable response", code="bad_response")

    async def _call(
        self,
        label: str,
        method: str,
        path: str,
        *,
        params: Optional[Mapping[str, str]] = None,
        body: Optional[Mapping[str, str]] = None,
        submit_id: Optional[str] = None,
        missing_ok: bool = False,
    ) -> Any:
        """One request. Returns the decoded body, or None for an empty body or a
        404 when `missing_ok`. `submit_id` marks the one call that can create an order."""
        try:
            response = await self._client.request(method, path, params=params, json=body)
        except _NEVER_SENT as exc:
            raise BrokerUnavailable(f"{label}: {type(exc).__name__}") from None
        except httpx.TransportError as exc:
            if submit_id is not None:
                raise SubmitOutcomeUnknown(f"{label}: {type(exc).__name__}", client_order_id=submit_id) from None
            raise BrokerUnavailable(f"{label}: {type(exc).__name__}") from None
        if missing_ok and response.status_code == 404:
            return None
        if not response.is_success:
            raise self._status_error(label, response, submit_id)
        if not response.content:
            return None
        try:
            return response.json()
        except ValueError:
            raise self._unreadable(label, submit_id) from None

    def _read(self, label: str, parse: Callable[[Any], T], data: Any, submit_id: Optional[str] = None) -> T:
        try:
            return parse(data)
        except _PARSE_ERRORS:
            raise self._unreadable(label, submit_id) from None

    async def _pages(self, label: str, path: str, params: Mapping[str, str]) -> list[Any]:
        """Every page of an activities listing, following `page_token` = the last id."""
        rows: list[Any] = []
        token: Optional[str] = None
        for _ in range(MAX_ACTIVITY_PAGES):
            query = {**params, **({"page_token": token} if token else {})}
            page = self._read(label, _rows, await self._call(label, "GET", path, params=query))
            rows.extend(page)
            if len(page) < ACTIVITY_PAGE_SIZE:
                return rows
            last = page[-1].get("id") if isinstance(page[-1], dict) else None
            if not isinstance(last, str) or not last or last == token:
                raise self._unreadable(label, None)
            token = last
        raise BrokerUnavailable(f"{label}: more than {MAX_ACTIVITY_PAGES} pages", code="pagination_overflow")

    # --- the Broker protocol ---------------------------------------------------------------------------------

    async def clock(self) -> MarketClock:
        return self._read("clock", _clock, await self._call("clock", "GET", "/v2/clock"))

    async def account(self) -> Account:
        return self._read("account", _account, await self._call("account", "GET", "/v2/account"))

    async def positions(self) -> list[Position]:
        rows = self._read("positions", _rows, await self._call("positions", "GET", "/v2/positions"))
        return [self._read("positions", _position, row) for row in rows]

    async def asset(self, symbol: str) -> Optional[Asset]:
        """The asset, or None when Alpaca has no such symbol (404) or it cannot be one."""
        if not isinstance(symbol, str) or not SYMBOL_PATTERN.fullmatch(symbol):
            return None
        data = await self._call("asset", "GET", f"/v2/assets/{quote(symbol, safe='')}", missing_ok=True)
        return None if data is None else self._read("asset", _asset, data)

    async def submit_order(self, req: OrderRequest) -> BrokerOrder:
        if req.time_in_force != TIME_IN_FORCE:  # OrderRequest already refuses it; R67 is checked twice
            raise ValueError("time_in_force must be 'day' (R67)")
        body = {
            "symbol": req.symbol,
            "qty": _wire_number(req.qty),
            "side": req.side,
            "type": req.order_type,
            "time_in_force": req.time_in_force,
            "client_order_id": req.client_order_id,
        }
        if req.order_type == "limit" and req.limit_price is not None:
            body["limit_price"] = _wire_number(req.limit_price)
        cid = req.client_order_id
        data = await self._call("submit_order", "POST", "/v2/orders", body=body, submit_id=cid)
        return self._read("submit_order", _order, data, submit_id=cid)

    async def order_by_client_id(self, client_order_id: str) -> Optional[BrokerOrder]:
        data = await self._call(
            "order_by_client_id", "GET", "/v2/orders:by_client_order_id",
            params={"client_order_id": client_order_id}, missing_ok=True,
        )
        return None if data is None else self._read("order_by_client_id", _order, data)

    async def open_orders(self) -> list[BrokerOrder]:
        data = await self._call(
            "open_orders", "GET", "/v2/orders", params={"status": "open", "limit": str(OPEN_ORDERS_LIMIT)}
        )
        rows = self._read("open_orders", _rows, data)
        if len(rows) >= OPEN_ORDERS_LIMIT:
            raise BrokerUnavailable("open_orders: a full page may be truncated", code="open_orders_truncated")
        return [self._read("open_orders", _order, row) for row in rows]

    async def cancel_order(self, broker_order_id: str) -> None:
        try:
            order_id = str(uuid.UUID(broker_order_id))
        except (ValueError, TypeError, AttributeError):
            raise ValueError("broker_order_id must be an Alpaca order id (a UUID)") from None
        await self._call("cancel_order", "DELETE", f"/v2/orders/{order_id}")

    async def fills_since(self, after: Optional[datetime]) -> list[FillActivity]:
        """Fills after `after` (None: all), oldest first. May repeat a fill at the bound."""
        params = {"direction": "asc", "page_size": str(ACTIVITY_PAGE_SIZE)}
        if after is not None:
            params["after"] = _wire_time(after)
        rows = await self._pages("fills", "/v2/account/activities/FILL", params)
        return [self._read("fills", _fill, row) for row in rows]

    async def cash_activities_since(self, after: Optional[date]) -> list[CashActivity]:
        """Non-trade activities from `after` (a date; a datetime is read as its UTC
        date) onward, oldest first. May repeat rows on that date: dedupe on the id."""
        params = {
            "activity_types": ",".join(CASH_ACTIVITY_KINDS),
            "direction": "asc",
            "page_size": str(ACTIVITY_PAGE_SIZE),
        }
        if after is not None:
            params["after"] = _wire_day(after)
        activities = []
        for row in await self._pages("cash_activities", "/v2/account/activities", params):
            kind = CASH_ACTIVITY_KINDS.get(row.get("activity_type")) if isinstance(row, dict) else None
            if kind is not None:
                activities.append(self._read("cash_activities", lambda item, k=kind: _cash(item, k), row))
        return activities
