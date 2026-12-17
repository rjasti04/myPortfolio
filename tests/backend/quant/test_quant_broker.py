"""R56-R57: the broker seam - paper host only, the flag gates the client, dry runs send nothing.

Every Alpaca test runs over `httpx.MockTransport`: no request leaves the
process. The keys are sentinel strings, so any leak into an error, a repr or a
URL is a plain substring match. `FakeBroker` is tested here because phase B's
cycle and fault tests stand on it, and `refresh_alpaca_flags` against its own
in-memory database.
"""

from __future__ import annotations

import asyncio
import datetime as dt
import json
import uuid
from decimal import Decimal
from types import SimpleNamespace

import httpx
import pytest
import pytest_asyncio
from sqlalchemy import event, select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from sqlalchemy.pool import StaticPool

from server.db.quant_worker_grants import INSTRUMENT_UPDATE_COLUMNS
from server.db.schemas import HUNTER_SCHEMA, QUANT_SCHEMA
from server.models import Base
from server.models.quant.research import QuantDataSnapshot, QuantInstrument
from server.quant_worker import config
from server.quant_worker.broker import alpaca, assets
from server.quant_worker.broker.alpaca import CASH_ACTIVITY_KINDS, AlpacaPaperBroker
from server.quant_worker.broker.base import (
    Broker,
    BrokerAuthError,
    BrokerError,
    BrokerHost,
    BrokerRateLimited,
    BrokerRejected,
    BrokerUnavailable,
    OrderRequest,
    SubmitOutcomeUnknown,
)
from server.quant_worker.broker.factory import DryRunBroker, make_broker, needs_broker
from server.quant_worker.broker.fake import FakeBroker

KEY_ID = "PKSENTINELKEYID0000000001"
SECRET = "sentinel-secret-key-must-never-leak-0001"
UTC = dt.timezone.utc
T0 = dt.datetime(2026, 1, 5, 15, 0, tzinfo=UTC)
ORDER_ID = "61e69015-8549-4bfd-b9c3-01e75843f47d"
CID = "q" + "a" * 31
SQLITE = "sqlite+aiosqlite:///:memory:"


# --- helpers ---------------------------------------------------------------------------------------------------


def _order_json(**changes) -> dict:
    order = {
        "id": ORDER_ID, "client_order_id": CID, "symbol": "AAPL", "side": "buy", "qty": "1.5",
        "filled_qty": "0", "filled_avg_price": None, "status": "accepted",
        "submitted_at": "2026-01-05T15:00:01.123456789Z", "type": "limit", "time_in_force": "day",
        "limit_price": "101.25",
    }
    return {**order, **changes}


ROUTES = {
    ("GET", "/v2/clock"): (200, {
        "timestamp": "2026-01-05T10:00:00.123456789-05:00", "is_open": True,
        "next_open": "2026-01-06T09:30:00-05:00", "next_close": "2026-01-05T16:00:00-05:00",
    }),
    ("GET", "/v2/account"): (200, {
        "equity": "100250.75", "cash": "50000.10", "buying_power": "100000.20", "last_equity": "100000",
        "status": "ACTIVE", "trading_blocked": False, "account_blocked": False,
    }),
    ("GET", "/v2/positions"): (200, [{
        "symbol": "AAPL", "qty": "10.5", "side": "long", "market_value": "1575.75", "current_price": "150.07",
        "lastday_price": "149.5", "avg_entry_price": "140.1",
    }]),
    ("GET", "/v2/assets/AAPL"): (200, {"symbol": "AAPL", "tradable": True, "fractionable": True, "status": "active"}),
    ("POST", "/v2/orders"): (200, _order_json()),
    ("GET", "/v2/orders:by_client_order_id"): (200, _order_json(status="filled", filled_qty="1.5",
                                                                filled_avg_price="101.1")),
    ("GET", "/v2/orders"): (200, [_order_json(status="new")]),
    ("DELETE", f"/v2/orders/{ORDER_ID}"): (204, None),
    ("GET", "/v2/account/activities/FILL"): (200, []),
    ("GET", "/v2/account/activities"): (200, []),
}


class Recorder:
    """A MockTransport handler: records every request and answers from a route table.

    A route is `(status, json)` or a callable taking the request. Unknown routes are 404s.
    """

    def __init__(self, routes=None, headers=None):
        self.requests: list[httpx.Request] = []
        self.routes = dict(ROUTES if routes is None else routes)
        self.headers = headers or {}

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        route = self.routes.get((request.method, request.url.path))
        if route is None:
            return httpx.Response(404, json={"code": 40410000, "message": "not found"})
        if callable(route):
            return route(request)
        status, payload = route
        if payload is None:
            return httpx.Response(status, headers=self.headers)
        return httpx.Response(status, json=payload, headers=self.headers)


def _broker(handler) -> AlpacaPaperBroker:
    return AlpacaPaperBroker(KEY_ID, SECRET, transport=httpx.MockTransport(handler))


def _answer(status, payload=None, headers=None):
    def route(request):
        if isinstance(payload, (bytes, str)):
            return httpx.Response(status, content=payload, headers=headers)
        return httpx.Response(status, json=payload, headers=headers)
    return route


def _raise(exc_type):
    def route(request):
        raise exc_type("transport failure", request=request)
    return route


def _req(cid=CID, symbol="AAPL", side="buy", qty="1.5", order_type="limit", limit="101.25") -> OrderRequest:
    return OrderRequest(
        client_order_id=cid, symbol=symbol, side=side, qty=Decimal(qty), order_type=order_type,
        limit_price=None if limit is None else Decimal(limit),
    )


def _cfg(**changes) -> config.WorkerConfig:
    return config.WorkerConfig(database_url=SQLITE, **changes)


def _no_secret(text: str) -> None:
    assert KEY_ID not in text and SECRET not in text, text


# --- R56: the host ---------------------------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_host_enum():
    assert list(BrokerHost) == [BrokerHost.PAPER]
    assert BrokerHost.PAPER.value == "paper-api.alpaca.markets"
    for host in ("paper-api.alpaca.markets", "api.alpaca.markets", "https://api.alpaca.markets", None):
        with pytest.raises(TypeError):
            AlpacaPaperBroker(KEY_ID, SECRET, host=host)
    recorder = Recorder()
    broker = _broker(recorder)
    assert broker.host is BrokerHost.PAPER
    await broker.clock()
    assert recorder.requests[0].url.host == "paper-api.alpaca.markets"
    assert recorder.requests[0].url.scheme == "https"
    await broker.aclose()


# --- R57: the flag gates the client ----------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_paper_flag_gates_client(monkeypatch):
    built: list[int] = []
    real = alpaca.AlpacaPaperBroker

    class Spy(real):
        def __init__(self, *args, **kwargs):
            built.append(1)
            super().__init__(*args, **kwargs)

    monkeypatch.setattr(alpaca, "AlpacaPaperBroker", Spy)

    # Off, with both keys: nothing is constructed.
    assert make_broker(_cfg(paper_trading_enabled=False, alpaca_key_id=KEY_ID, alpaca_secret_key=SECRET)) is None
    assert make_broker(
        _cfg(paper_trading_enabled=False, alpaca_key_id=KEY_ID, alpaca_secret_key=SECRET), dry_run=True
    ) is None
    # The flag's default, read from an environment that holds both keys.
    loaded = config.load({
        "QUANT_DATABASE_URL": "postgresql://quant:pw@db/rj", "QUANT_ALPACA_KEY_ID": KEY_ID,
        "QUANT_ALPACA_SECRET_KEY": SECRET,
    })
    assert loaded.paper_trading_enabled is False and make_broker(loaded) is None
    # On, but a key missing.
    assert make_broker(_cfg(paper_trading_enabled=True, alpaca_key_id=KEY_ID)) is None
    assert make_broker(_cfg(paper_trading_enabled=True, alpaca_secret_key=SECRET)) is None
    assert built == []

    # On, with both keys.
    broker = make_broker(_cfg(paper_trading_enabled=True, alpaca_key_id=KEY_ID, alpaca_secret_key=SECRET))
    assert isinstance(broker, real) and broker.host is BrokerHost.PAPER
    assert built == [1]
    await broker.aclose()


# --- R56: dry runs send nothing; shadow needs no broker -------------------------------------------------------


@pytest.mark.asyncio
async def test_dry_run_sends_nothing(monkeypatch):
    recorder = Recorder()
    real = alpaca.AlpacaPaperBroker

    class Wired(real):
        def __init__(self, *args, **kwargs):
            super().__init__(*args, transport=httpx.MockTransport(recorder), **kwargs)

    monkeypatch.setattr(alpaca, "AlpacaPaperBroker", Wired)
    broker = make_broker(_cfg(paper_trading_enabled=True, alpaca_key_id=KEY_ID, alpaca_secret_key=SECRET), dry_run=True)
    assert isinstance(broker, DryRunBroker) and isinstance(broker.inner, real)
    assert broker.host is BrokerHost.PAPER

    order = await broker.submit_order(_req())
    await broker.cancel_order(ORDER_ID)
    assert recorder.requests == []
    assert order.status == "dry_run" and order.broker_order_id is None
    assert order.client_order_id == CID and order.filled_qty == 0
    assert [method for method, _ in broker.suppressed] == ["submit_order", "cancel_order"]
    assert broker.suppressed[0][1] == _req() and broker.suppressed[1][1] == ORDER_ID

    # Reads reach the paper account.
    await broker.clock()
    await broker.account()
    await broker.positions()
    await broker.asset("AAPL")
    await broker.order_by_client_id(CID)
    await broker.open_orders()
    await broker.fills_since(T0)
    await broker.cash_activities_since(T0.date())
    assert {request.method for request in recorder.requests} == {"GET"}
    assert len(recorder.requests) == 8
    await broker.aclose()


def test_shadow_never_calls_alpaca():
    """R56's predicate half: only the paper book needs a broker. Phase B adds the cycle half."""
    shadow = SimpleNamespace(status="shadow", mode="shadow")
    paused_shadow = SimpleNamespace(status="paused", mode="shadow")
    paper = SimpleNamespace(status="paper", mode="paper")
    paused_paper = SimpleNamespace(status="paused", mode="paper")
    idle = [SimpleNamespace(status=s, mode="paper") for s in ("draft", "backtested", "stopped")]

    assert needs_broker([]) is False
    assert needs_broker([shadow]) is False
    assert needs_broker([shadow, paused_shadow]) is False
    assert needs_broker([*idle, shadow]) is False
    assert needs_broker([shadow, paper]) is True
    assert needs_broker([paused_shadow, paused_paper]) is True
    assert needs_broker(iter([{"status": "paper", "mode": "paper"}])) is True
    assert needs_broker([{"status": "shadow", "mode": "shadow"}]) is False


# --- request and response mapping ----------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_clock_maps_to_aware_utc():
    broker = _broker(Recorder())
    clock = await broker.clock()
    assert clock.timestamp == dt.datetime(2026, 1, 5, 15, 0, 0, 123456, tzinfo=UTC)
    assert clock.is_open is True
    assert clock.next_open == dt.datetime(2026, 1, 6, 14, 30, tzinfo=UTC)
    assert clock.next_close == dt.datetime(2026, 1, 5, 21, 0, tzinfo=UTC)
    assert clock.timestamp.tzinfo is UTC
    await broker.aclose()


@pytest.mark.asyncio
async def test_account_and_positions_map():
    recorder = Recorder()
    broker = _broker(recorder)
    account = await broker.account()
    assert account.equity == Decimal("100250.75") and account.cash == Decimal("50000.10")
    assert account.buying_power == Decimal("100000.20") and account.last_equity == Decimal("100000")
    assert account.status == "ACTIVE" and account.trading_blocked is False

    recorder.routes[("GET", "/v2/account")] = (200, {**ROUTES[("GET", "/v2/account")][1], "account_blocked": True})
    assert (await broker.account()).trading_blocked is True

    [position] = await broker.positions()
    assert position.symbol == "AAPL" and position.qty == Decimal("10.5")
    assert position.market_value == Decimal("1575.75") and position.current_price == Decimal("150.07")
    assert position.lastday_price == Decimal("149.5") and position.avg_entry_price == Decimal("140.1")
    assert isinstance(position.qty, Decimal)
    await broker.aclose()


@pytest.mark.asyncio
async def test_asset_found_missing_and_unsendable():
    recorder = Recorder()
    broker = _broker(recorder)
    asset = await broker.asset("AAPL")
    assert (asset.symbol, asset.tradable, asset.fractionable, asset.status) == ("AAPL", True, True, "active")
    assert await broker.asset("NOPE") is None  # 404
    assert recorder.requests[-1].url.path == "/v2/assets/NOPE"
    sent = len(recorder.requests)
    for symbol in ("", "../v2/orders", "A/B", "..", "a b"):
        assert await broker.asset(symbol) is None
    assert len(recorder.requests) == sent
    await broker.aclose()


@pytest.mark.asyncio
async def test_submit_order_request_and_response():
    recorder = Recorder()
    broker = _broker(recorder)
    order = await broker.submit_order(_req())
    [request] = recorder.requests
    assert request.method == "POST" and request.url.path == "/v2/orders" and not request.url.query
    assert json.loads(request.content) == {
        "symbol": "AAPL", "qty": "1.5", "side": "buy", "type": "limit", "time_in_force": "day",
        "limit_price": "101.25", "client_order_id": CID,
    }
    assert request.headers["APCA-API-KEY-ID"] == KEY_ID
    assert request.headers["APCA-API-SECRET-KEY"] == SECRET
    assert order.broker_order_id == ORDER_ID and order.client_order_id == CID
    assert (order.symbol, order.side, order.qty, order.filled_qty) == ("AAPL", "buy", Decimal("1.5"), Decimal(0))
    assert order.filled_avg_price is None and order.status == "accepted" and order.reject_reason is None
    assert order.submitted_at == dt.datetime(2026, 1, 5, 15, 0, 1, 123456, tzinfo=UTC)

    # A market order sends no price; an exponent-form quantity goes out in plain notation.
    await broker.submit_order(_req(cid="q" + "b" * 31, side="sell", qty="1E+1", order_type="market", limit=None))
    body = json.loads(recorder.requests[-1].content)
    assert body["type"] == "market" and body["side"] == "sell" and body["qty"] == "10"
    assert "limit_price" not in body
    await broker.aclose()


@pytest.mark.asyncio
async def test_order_lookups_and_cancel():
    recorder = Recorder()
    broker = _broker(recorder)
    found = await broker.order_by_client_id(CID)
    assert found.status == "filled" and found.filled_qty == Decimal("1.5")
    assert found.filled_avg_price == Decimal("101.1")
    request = recorder.requests[-1]
    assert request.url.path == "/v2/orders:by_client_order_id"
    assert request.url.params["client_order_id"] == CID

    del recorder.routes[("GET", "/v2/orders:by_client_order_id")]
    assert await broker.order_by_client_id(CID) is None  # 404

    [open_order] = await broker.open_orders()
    assert open_order.status == "new" and open_order.is_open
    params = recorder.requests[-1].url.params
    assert (params["status"], params["limit"]) == ("open", "500")

    recorder.routes[("GET", "/v2/orders")] = (200, [_order_json(id=str(uuid.uuid4())) for _ in range(500)])
    with pytest.raises(BrokerUnavailable) as caught:
        await broker.open_orders()
    assert caught.value.code == "open_orders_truncated"

    assert await broker.cancel_order(ORDER_ID.upper()) is None
    assert recorder.requests[-1].method == "DELETE"
    assert recorder.requests[-1].url.path == f"/v2/orders/{ORDER_ID}"
    sent = len(recorder.requests)
    with pytest.raises(ValueError):
        await broker.cancel_order("../account")
    assert len(recorder.requests) == sent
    await broker.aclose()


@pytest.mark.asyncio
async def test_fills_since_paginates():
    def fill(i):
        return {
            "id": f"20260105150000{i:03d}::{uuid.UUID(int=i)}", "activity_type": "FILL", "order_id": ORDER_ID,
            "symbol": "AAPL", "side": "buy", "qty": "1", "price": "100.5",
            "transaction_time": "2026-01-05T15:00:00.5Z",
        }

    first = [fill(i) for i in range(100)]
    second = [fill(100)]

    def route(request):
        token = request.url.params.get("page_token")
        return httpx.Response(200, json=second if token == first[-1]["id"] else first)

    recorder = Recorder({("GET", "/v2/account/activities/FILL"): route})
    broker = _broker(recorder)
    fills = await broker.fills_since(dt.datetime(2026, 1, 5, 15, 0, 0, 999999, tzinfo=UTC))
    assert len(fills) == 101 and fills[-1].activity_id == second[0]["id"]
    assert fills[0].qty == Decimal("1") and fills[0].price == Decimal("100.5")
    assert fills[0].broker_order_id == ORDER_ID and fills[0].side == "buy"
    assert fills[0].transacted_at == dt.datetime(2026, 1, 5, 15, 0, 0, 500000, tzinfo=UTC)
    one, two = (request.url.params for request in recorder.requests)
    assert one["after"] == "2026-01-05T15:00:00Z"  # truncated: an earlier bound, never a later one
    assert (one["direction"], one["page_size"]) == ("asc", "100") and "page_token" not in one
    assert two["page_token"] == first[-1]["id"]

    # A server that repeats a full page is refused rather than followed for ever.
    recorder.routes[("GET", "/v2/account/activities/FILL")] = (200, first)
    with pytest.raises(BrokerUnavailable) as caught:
        await broker.fills_since(None)
    assert caught.value.code == "bad_response"
    with pytest.raises(ValueError):
        await broker.fills_since(dt.datetime(2026, 1, 5))  # naive
    await broker.aclose()


@pytest.mark.asyncio
async def test_cash_activities_map_and_skip_unknown():
    rows = [
        {"id": "a1", "activity_type": "DIV", "date": "2026-01-05", "net_amount": "12.34", "symbol": "AAPL"},
        {"id": "a2", "activity_type": "CIL", "date": "2026-01-05", "net_amount": "3.21", "symbol": "XYZ"},
        {"id": "a3", "activity_type": "MA", "date": "2026-01-06", "net_amount": "1500", "symbol": "OLD"},
        {"id": "a4", "activity_type": "SPLIT", "date": "2026-01-06", "symbol": "AAPL", "qty": "10"},
        {"id": "a5", "activity_type": "SOMETHING_NEW", "date": "2026-01-06", "net_amount": "9"},
    ]
    recorder = Recorder({("GET", "/v2/account/activities"): (200, rows)})
    broker = _broker(recorder)
    activities = await broker.cash_activities_since(dt.date(2026, 1, 2))
    assert [(a.activity_id, a.kind, a.symbol, a.net_amount, a.on) for a in activities] == [
        ("a1", "dividend", "AAPL", Decimal("12.34"), dt.date(2026, 1, 5)),
        ("a2", "cash_in_lieu", "XYZ", Decimal("3.21"), dt.date(2026, 1, 5)),
        ("a3", "merger", "OLD", Decimal("1500"), dt.date(2026, 1, 6)),
        ("a4", "split", "AAPL", Decimal(0), dt.date(2026, 1, 6)),
    ]
    params = recorder.requests[0].url.params
    assert params["activity_types"] == ",".join(CASH_ACTIVITY_KINDS)
    assert {"DIV", "CIL", "MA", "SPIN", "SPLIT"} <= set(params["activity_types"].split(","))
    assert (params["after"], params["direction"], params["page_size"]) == ("2026-01-02", "asc", "100")
    # A datetime bound is read as its UTC date.
    await broker.cash_activities_since(dt.datetime(2026, 1, 3, 1, 0, tzinfo=dt.timezone(dt.timedelta(hours=5))))
    assert recorder.requests[-1].url.params["after"] == "2026-01-02"
    await broker.aclose()


# --- error mapping ---------------------------------------------------------------------------------------------


@pytest.mark.parametrize(
    "status, headers, read_error, submit_error, attributes",
    [
        (401, {}, BrokerAuthError, BrokerAuthError, {"status": 401}),
        (403, {}, BrokerAuthError, BrokerAuthError, {"status": 403}),
        (429, {"Retry-After": "7"}, BrokerRateLimited, BrokerRateLimited, {"retry_after": 7.0, "status": 429}),
        (429, {"Retry-After": "Wed, 21 Oct 2026 07:28:00 GMT"}, BrokerRateLimited, BrokerRateLimited,
         {"retry_after": None}),
        (429, {}, BrokerRateLimited, BrokerRateLimited, {"retry_after": None}),
        # A 5xx after a submit may hide a placed order (Q1): unknown, never "unavailable".
        (500, {}, BrokerUnavailable, SubmitOutcomeUnknown, {"status": 500}),
        (502, {}, BrokerUnavailable, SubmitOutcomeUnknown, {"status": 502}),
        (503, {}, BrokerUnavailable, SubmitOutcomeUnknown, {"status": 503}),
        (504, {}, BrokerUnavailable, SubmitOutcomeUnknown, {"status": 504}),
        (422, {}, BrokerRejected, BrokerRejected, {"status": 422, "reason": "qty must be > 0"}),
        (404, {}, BrokerRejected, BrokerRejected, {"status": 404, "reason": "qty must be > 0"}),
        (400, {}, BrokerRejected, BrokerRejected, {"status": 400}),
    ],
)
@pytest.mark.asyncio
async def test_status_error_mapping(status, headers, read_error, submit_error, attributes):
    payload = {"code": 40010001, "message": "qty must be > 0"}
    cases = (
        ("GET", "/v2/account", lambda b: b.account(), read_error),
        ("DELETE", f"/v2/orders/{ORDER_ID}", lambda b: b.cancel_order(ORDER_ID), read_error),
        ("POST", "/v2/orders", lambda b: b.submit_order(_req()), submit_error),
    )
    for method, path, call, error in cases:
        broker = _broker(Recorder({(method, path): _answer(status, payload, headers)}))
        with pytest.raises(error) as caught:
            await call(broker)
        assert type(caught.value) is error
        for name, value in attributes.items():
            assert getattr(caught.value, name) == value
        if error is SubmitOutcomeUnknown:
            assert caught.value.client_order_id == CID and f"HTTP {status}" in str(caught.value)
        await broker.aclose()


@pytest.mark.parametrize(
    "message",
    [
        "insufficient buying power",
        "Insufficient Qty available for order (requested: 10, available: 5)",
        "INSUFFICIENT QUANTITY",
    ],
)
@pytest.mark.asyncio
async def test_submit_403_about_buying_power_is_a_rejection(message):
    """Q1: that one order is refused; it is not an auth failure that halts all trading (CB7)."""
    broker = _broker(Recorder({
        ("POST", "/v2/orders"): _answer(403, {"code": 40310000, "message": message}),
        ("GET", "/v2/account"): _answer(403, {"code": 40310000, "message": message}),
    }))
    with pytest.raises(BrokerRejected) as caught:
        await broker.submit_order(_req())
    assert type(caught.value) is BrokerRejected
    assert caught.value.reason == message and caught.value.status == 403
    # Only on submit: the same 403 on a read is still an auth error.
    with pytest.raises(BrokerAuthError):
        await broker.account()
    await broker.aclose()


@pytest.mark.parametrize(
    "status, payload",
    [
        (403, {"message": "forbidden"}),
        (403, {"message": "request is not authorized"}),
        (403, {}),
        (403, None),
        (403, {"message": "NOT ENOUGH shares to sell"}),  # not one of the three phrases: auth
        (403, {"message": "not enough permissions for this account"}),
        (401, {"message": "insufficient buying power"}),  # a 401 is always auth
    ],
)
@pytest.mark.asyncio
async def test_submit_401_and_other_403_stay_auth_errors(status, payload):
    route = _answer(status, b"" if payload is None else payload)
    broker = _broker(Recorder({("POST", "/v2/orders"): route}))
    with pytest.raises(BrokerAuthError) as caught:
        await broker.submit_order(_req())
    assert caught.value.status == status
    await broker.aclose()


@pytest.mark.asyncio
async def test_rejection_reason_is_truncated():
    broker = _broker(Recorder({("POST", "/v2/orders"): _answer(422, {"message": "x" * 2000})}))
    with pytest.raises(BrokerRejected) as caught:
        await broker.submit_order(_req())
    assert len(caught.value.reason) == 500
    await broker.aclose()


@pytest.mark.parametrize(
    "call, failure, error",
    [
        ("get", httpx.ConnectError, BrokerUnavailable),
        ("get", httpx.ConnectTimeout, BrokerUnavailable),
        ("get", httpx.ReadTimeout, BrokerUnavailable),
        ("get", httpx.RemoteProtocolError, BrokerUnavailable),
        ("submit", httpx.ConnectError, BrokerUnavailable),
        ("submit", httpx.ConnectTimeout, BrokerUnavailable),
        ("submit", httpx.PoolTimeout, BrokerUnavailable),
        ("submit", httpx.ReadTimeout, SubmitOutcomeUnknown),
        ("submit", httpx.WriteTimeout, SubmitOutcomeUnknown),
        ("submit", httpx.RemoteProtocolError, SubmitOutcomeUnknown),
        ("submit", httpx.ReadError, SubmitOutcomeUnknown),
    ],
)
@pytest.mark.asyncio
async def test_transport_errors(call, failure, error):
    routes = {("GET", "/v2/clock"): _raise(failure), ("POST", "/v2/orders"): _raise(failure)}
    recorder = Recorder(routes)
    broker = _broker(recorder)
    with pytest.raises(error) as caught:
        await (broker.clock() if call == "get" else broker.submit_order(_req()))
    assert type(caught.value) is error
    if error is SubmitOutcomeUnknown:
        assert caught.value.client_order_id == CID
    assert len(recorder.requests) == 1  # no internal retry
    await broker.aclose()


@pytest.mark.asyncio
async def test_unreadable_responses():
    recorder = Recorder({
        ("GET", "/v2/clock"): _answer(200, b"<html>maintenance</html>"),
        ("GET", "/v2/account"): _answer(200, {"equity": "1"}),
        ("GET", "/v2/positions"): _answer(200, {"not": "a list"}),
        ("POST", "/v2/orders"): _answer(200, b"not json"),
    })
    broker = _broker(recorder)
    for call in (broker.clock, broker.account, broker.positions):
        with pytest.raises(BrokerUnavailable) as caught:
            await call()
        assert caught.value.code == "bad_response"
    # After a submit, an unreadable success may still mean the order stands.
    with pytest.raises(SubmitOutcomeUnknown):
        await broker.submit_order(_req())
    recorder.routes[("POST", "/v2/orders")] = _answer(200, {"id": ORDER_ID})
    with pytest.raises(SubmitOutcomeUnknown):
        await broker.submit_order(_req())
    await broker.aclose()


@pytest.mark.asyncio
async def test_redirect_is_not_followed():
    recorder = Recorder({
        ("GET", "/v2/clock"): _answer(301, {}, {"Location": "https://api.alpaca.markets/v2/clock"}),
    })
    broker = _broker(recorder)
    with pytest.raises(BrokerUnavailable) as caught:
        await broker.clock()
    assert caught.value.code == "unexpected_status" and caught.value.status == 301
    assert [request.url.host for request in recorder.requests] == ["paper-api.alpaca.markets"]
    await broker.aclose()


@pytest.mark.asyncio
async def test_cancellation_is_not_swallowed():
    def route(request):
        raise asyncio.CancelledError()

    broker = _broker(Recorder({("POST", "/v2/orders"): route}))
    with pytest.raises(asyncio.CancelledError):
        await broker.submit_order(_req())
    await broker.aclose()


@pytest.mark.asyncio
async def test_no_key_in_errors_or_repr():
    broker = _broker(Recorder())
    _no_secret(repr(broker))
    _no_secret(str(broker))
    _no_secret(repr(DryRunBroker(broker)))
    await broker.aclose()

    echo = {"message": f"bad key {KEY_ID} / {SECRET}", "key": KEY_ID}
    buying_power_echo = {"message": f"insufficient buying power for {KEY_ID} {SECRET}"}
    leaky = {"X-Echo-Key": KEY_ID, "X-Echo-Secret": SECRET}
    cases = [
        _answer(401, echo, leaky), _answer(403, echo, leaky), _answer(429, echo, {**leaky, "Retry-After": "1"}),
        _answer(500, echo, leaky), _answer(503, echo, leaky), _answer(422, echo, leaky), _answer(404, echo, leaky),
        _answer(403, buying_power_echo, leaky),
        _answer(200, b"garbage", leaky), _raise(httpx.ReadTimeout), _raise(httpx.ConnectError),
    ]
    for route in cases:
        recorder = Recorder({("GET", "/v2/account"): route, ("POST", "/v2/orders"): route})
        broker = _broker(recorder)
        for call in (broker.account(), broker.submit_order(_req())):
            with pytest.raises(BrokerError) as caught:
                await call
            error = caught.value
            _no_secret(str(error))
            _no_secret(repr(error))
            _no_secret(repr(error.args))
            _no_secret(getattr(error, "reason", "") or "")
            assert error.__cause__ is None
        for request in recorder.requests:
            _no_secret(str(request.url))
        await broker.aclose()


# --- OrderRequest ----------------------------------------------------------------------------------------------


@pytest.mark.parametrize(
    "change",
    [
        {"time_in_force": "gtc"},
        {"time_in_force": "ioc"},
        {"limit_price": None},
        {"limit_price": Decimal("0")},
        {"qty": Decimal("0")},
        {"qty": Decimal("-1")},
        {"qty": Decimal("NaN")},
        {"side": "short"},
        {"order_type": "stop"},
        {"order_type": "market", "limit_price": Decimal("1")},
        {"client_order_id": ""},
        {"client_order_id": "q" * 129},
        {"symbol": ""},
    ],
)
def test_order_request_refusals(change):
    fields = {
        "client_order_id": CID, "symbol": "AAPL", "side": "buy", "qty": Decimal("1"), "order_type": "limit",
        "limit_price": Decimal("100"),
    }
    with pytest.raises(ValueError):
        OrderRequest(**{**fields, **change})


def test_order_request_normalises_numbers():
    request = OrderRequest(client_order_id=CID, symbol="AAPL", side="sell", qty=3, order_type="limit", limit_price="9.5")
    assert request.qty == Decimal(3) and isinstance(request.qty, Decimal)
    assert request.limit_price == Decimal("9.5") and request.time_in_force == "day"
    assert OrderRequest(client_order_id=CID, symbol="A", side="buy", qty=0.1, order_type="market").qty == Decimal("0.1")


# --- FakeBroker ------------------------------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_every_broker_satisfies_the_protocol():
    alpaca_broker = _broker(Recorder())
    for broker in (FakeBroker(), DryRunBroker(FakeBroker()), alpaca_broker):
        assert isinstance(broker, Broker)
        assert broker.host is BrokerHost.PAPER
    await alpaca_broker.aclose()


@pytest.mark.asyncio
async def test_fake_submit_fill_and_account():
    fake = FakeBroker(cash="10000")
    fake.set_price("AAA", "50", lastday="49")
    order = await fake.submit_order(_req(cid="c1", symbol="AAA", qty="10", limit="51"))
    assert order.status == "new" and order.broker_order_id == str(uuid.UUID(int=1))
    t1, t2 = T0 + dt.timedelta(minutes=1), T0 + dt.timedelta(minutes=2)
    fake.fill(order, "4", "50", at=t1)
    assert (await fake.order_by_client_id("c1")).status == "partially_filled"
    fake.fill("c1", "6", "51", at=t2)
    done = await fake.order_by_client_id("c1")
    assert done.status == "filled" and done.filled_qty == 10 and done.filled_avg_price == Decimal("50.6")
    assert not done.is_open

    [position] = await fake.positions()
    assert (position.symbol, position.qty, position.avg_entry_price) == ("AAA", 10, Decimal("50.6"))
    assert (position.current_price, position.lastday_price, position.market_value) == (50, 49, 500)
    account = await fake.account()
    assert account.cash == Decimal("9494") and account.equity == Decimal("9994")
    assert account.last_equity == account.equity and account.trading_blocked is False
    assert [f.qty for f in await fake.fills_since(None)] == [4, 6]
    assert [f.qty for f in await fake.fills_since(t1)] == [6]

    with pytest.raises(ValueError):
        fake.fill("c1", "1", "50")  # already filled
    sell = await fake.submit_order(_req(cid="c2", symbol="AAA", side="sell", qty="10", limit="45"))
    with pytest.raises(ValueError):
        fake.fill(sell, "11", "50")  # more than ordered
    fake.fill(sell, "10", "50")
    assert await fake.positions() == []
    assert (await fake.account()).cash == Decimal("9994")


@pytest.mark.asyncio
async def test_fake_rejects_reused_client_order_id():
    fake = FakeBroker()
    await fake.submit_order(_req(cid="dup"))
    with pytest.raises(BrokerRejected) as caught:
        await fake.submit_order(_req(cid="dup", qty="2"))
    assert caught.value.status == 422 and "unique" in caught.value.reason
    assert len(fake.orders) == 1


@pytest.mark.asyncio
async def test_fake_fail_next_is_one_shot_and_queued():
    fake = FakeBroker()
    fake.fail_next("clock", BrokerUnavailable("down"))
    fake.fail_next("clock", BrokerRateLimited(3.0))
    with pytest.raises(BrokerUnavailable):
        await fake.clock()
    with pytest.raises(BrokerRateLimited) as caught:
        await fake.clock()
    assert caught.value.retry_after == 3.0
    assert await fake.clock() == fake.market_clock
    assert [name for name, _ in fake.calls] == ["clock", "clock", "clock"]
    with pytest.raises(ValueError):
        fake.fail_next("liquidate", BrokerUnavailable())
    with pytest.raises(TypeError):
        fake.fail_next("clock", BrokerUnavailable)


@pytest.mark.parametrize("reached", [True, False])
@pytest.mark.asyncio
async def test_fake_timeout_on_submit(reached):
    fake = FakeBroker()
    fake.timeout_on_submit(1, reached=reached)
    with pytest.raises(SubmitOutcomeUnknown) as caught:
        await fake.submit_order(_req(cid="t1"))
    assert caught.value.client_order_id == "t1"
    found = await fake.order_by_client_id("t1")
    assert (found is not None) is reached
    if reached:
        # A blind resend of the same id is refused, as the real broker is assumed to.
        with pytest.raises(BrokerRejected):
            await fake.submit_order(_req(cid="t1"))
    assert (await fake.submit_order(_req(cid="t2"))).status == "new"


@pytest.mark.asyncio
async def test_fake_reject_symbol_and_asset_rules():
    fake = FakeBroker()
    fake.reject_symbol("BAD", "symbol is halted")
    with pytest.raises(BrokerRejected) as caught:
        await fake.submit_order(_req(cid="r1", symbol="BAD"))
    assert caught.value.reason == "symbol is halted"
    fake.add_asset("NT", tradable=False)
    with pytest.raises(BrokerRejected):
        await fake.submit_order(_req(cid="r2", symbol="NT"))
    fake.add_asset("WH", fractionable=False)
    with pytest.raises(BrokerRejected):
        await fake.submit_order(_req(cid="r3", symbol="WH", qty="1.5"))
    assert (await fake.submit_order(_req(cid="r4", symbol="WH", qty="2"))).status == "new"
    assert list(fake.orders) == ["r4"]
    assert await fake.asset("WH") == fake.assets["WH"] and await fake.asset("UNKNOWN") is None
    del fake.rejected_symbols["BAD"]
    assert (await fake.submit_order(_req(cid="r5", symbol="BAD"))).status == "new"


@pytest.mark.asyncio
async def test_fake_auto_fill():
    fake = FakeBroker(auto_fill=True)
    fake.set_price("AAA", "50")
    assert (await fake.submit_order(_req(cid="a1", symbol="AAA", qty="2", limit="51"))).status == "filled"
    assert fake.orders["a1"].filled_avg_price == 50  # at the price, inside the limit
    assert (await fake.submit_order(_req(cid="a2", symbol="AAA", qty="2", limit="49"))).status == "new"
    assert (await fake.submit_order(
        _req(cid="a3", symbol="AAA", side="sell", qty="1", limit="45"))).status == "filled"
    assert (await fake.submit_order(_req(cid="a4", symbol="NOP", qty="1", limit="7"))).filled_avg_price == 7
    assert (await fake.submit_order(
        _req(cid="a5", symbol="ZZZ", qty="1", order_type="market", limit=None))).status == "new"
    assert [o.client_order_id for o in await fake.open_orders()] == ["a2", "a5"]


@pytest.mark.asyncio
async def test_fake_corporate_actions():
    fake = FakeBroker(cash="1000")
    fake.set_position("AAA", 10, 100, current=100)
    fake.split("AAA", 2)
    [position] = await fake.positions()
    assert (position.qty, position.avg_entry_price, position.current_price) == (20, 50, 50)

    assert fake.spin_off("AAA", "CCC", "0.5", "10") == 10
    assert fake.spin_off("NOT_HELD", "DDD", "1", "1") == 0
    assert {p.symbol: p.qty for p in await fake.positions()} == {"AAA": 20, "CCC": 10}

    assert fake.cash_merger("CCC", "12") == 120
    assert "CCC" not in fake.holdings and fake.cash == 1120
    fake.credit_cash("5.5", symbol="AAA")
    fake.credit_cash("-1", kind="fee", on=dt.date(2026, 1, 6))
    fake.drop_position("AAA")
    assert await fake.positions() == []

    activities = await fake.cash_activities_since(None)
    assert [(a.kind, a.symbol, a.net_amount) for a in activities] == [
        ("split", "AAA", 0), ("spin_off", "CCC", 0), ("merger", "CCC", 120), ("dividend", "AAA", Decimal("5.5")),
        ("fee", None, -1),
    ]
    assert len({a.activity_id for a in activities}) == 5
    assert fake.cash == Decimal("1124.5")
    assert [a.kind for a in await fake.cash_activities_since(dt.date(2026, 1, 6))] == ["fee"]
    assert len(await fake.cash_activities_since(T0)) == 5  # inclusive of the bound's date


@pytest.mark.asyncio
async def test_fake_cancel_and_open_orders():
    fake = FakeBroker()
    one = await fake.submit_order(_req(cid="o1"))
    two = await fake.submit_order(_req(cid="o2"))
    await fake.cancel_order(one.broker_order_id)
    assert fake.orders["o1"].status == "canceled"
    assert [o.client_order_id for o in await fake.open_orders()] == ["o2"]
    with pytest.raises(BrokerRejected) as caught:
        await fake.cancel_order(one.broker_order_id)
    assert caught.value.status == 422
    with pytest.raises(BrokerRejected) as caught:
        await fake.cancel_order(str(uuid.uuid4()))
    assert caught.value.status == 404
    assert two.is_open


@pytest.mark.asyncio
async def test_fake_records_calls_and_clock():
    fake = FakeBroker()
    later = fake.set_clock(timestamp=T0 + dt.timedelta(hours=6), is_open=False)
    assert await fake.clock() == later and later.is_open is False
    await fake.asset("AAA")
    await fake.fills_since(T0)
    await fake.aclose()
    assert fake.calls == [("clock", ()), ("asset", ("AAA",)), ("fills_since", (T0,)), ("aclose", ())]
    assert fake.closed

    dry = DryRunBroker(FakeBroker())
    await dry.submit_order(_req())
    await dry.cancel_order(ORDER_ID)
    await dry.positions()
    assert [name for name, _ in dry.inner.calls] == ["positions"]


# --- refresh_alpaca_flags --------------------------------------------------------------------------------------


@pytest_asyncio.fixture
async def instruments_db():
    """Its own in-memory database, as in test_quant_instruments."""
    engine = create_async_engine(
        "sqlite+aiosqlite://", poolclass=StaticPool, connect_args={"check_same_thread": False}
    ).execution_options(schema_translate_map={HUNTER_SCHEMA: None, QUANT_SCHEMA: None})
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    factory_ = async_sessionmaker(engine, expire_on_commit=False)
    snapshot_id = uuid.uuid4()
    async with factory_() as session:
        session.add(QuantDataSnapshot(
            id=snapshot_id, kind="daily", session_date=dt.date(2026, 1, 5), status="passed", checksum="0" * 64,
            created_at=T0,
        ))
        for permaticker, ticker in ((1, "AAA"), (2, "BBB"), (3, "ZZZ"), (4, "AAA"), (5, "UNTOUCHED")):
            session.add(QuantInstrument(
                permaticker=permaticker, ticker=ticker, table_name="SEP", snapshot_id=snapshot_id,
                is_delisted=permaticker == 4,
            ))
        await session.commit()
    yield engine, factory_
    await engine.dispose()


async def _instrument_rows(factory_) -> dict[int, QuantInstrument]:
    async with factory_() as session:
        return {row.permaticker: row for row in (await session.execute(select(QuantInstrument))).scalars()}


def _naive(value):
    return None if value is None else value.replace(tzinfo=None)


@pytest.mark.asyncio
async def test_refresh_alpaca_flags(instruments_db):
    engine, factory_ = instruments_db
    fake = FakeBroker()
    fake.add_asset("AAA", tradable=True, fractionable=True)
    fake.add_asset("BBB", tradable=True, fractionable=False)
    now = dt.datetime(2026, 1, 5, 22, 0, tzinfo=UTC)

    statements: list[str] = []

    def capture(conn, cursor, statement, parameters, context, executemany):
        statements.append(statement)

    event.listen(engine.sync_engine, "before_cursor_execute", capture)
    async with factory_() as session:
        commits: list[int] = []
        real_commit = session.commit

        async def counting_commit():
            commits.append(1)
            await real_commit()

        session.commit = counting_commit
        counts = await assets.refresh_alpaca_flags(session, fake, ["BBB", "AAA", "ZZZ", "AAA", ""], now=now)
    event.remove(engine.sync_engine, "before_cursor_execute", capture)

    assert counts == {"checked": 3, "tradable": 2, "fractionable": 1, "unknown": 1, "rows": 4}
    assert commits == [1]
    assert fake.calls == [("asset", ("AAA",)), ("asset", ("BBB",)), ("asset", ("ZZZ",))]

    rows = await _instrument_rows(factory_)
    flags = {p: (r.alpaca_tradable, r.alpaca_fractionable) for p, r in rows.items()}
    assert flags == {1: (True, True), 2: (True, False), 3: (False, False), 4: (True, True), 5: (None, None)}
    for permaticker in (1, 2, 3, 4):
        assert _naive(rows[permaticker].alpaca_checked_at) == _naive(now)
        assert _naive(rows[permaticker].updated_at) == _naive(now)
    assert rows[5].alpaca_checked_at is None

    # Only the worker's granted columns, and only the four the refresh owns.
    updates = [s for s in statements if s.lstrip().upper().startswith("UPDATE")]
    assert len(updates) == 3
    for statement in updates:
        assignments = statement.split(" SET ", 1)[1].split(" WHERE ", 1)[0]
        columns = {part.split("=", 1)[0].strip() for part in assignments.split(",")}
        assert columns == {"alpaca_tradable", "alpaca_fractionable", "alpaca_checked_at", "updated_at"}
        assert columns <= set(INSTRUMENT_UPDATE_COLUMNS)

    with pytest.raises(ValueError):
        async with factory_() as session:
            await assets.refresh_alpaca_flags(session, fake, ["AAA"], now=dt.datetime(2026, 1, 5))


@pytest.mark.asyncio
async def test_refresh_alpaca_flags_commits_nothing_on_a_broker_error(instruments_db):
    _, factory_ = instruments_db

    class FailsOnBBB(FakeBroker):
        async def asset(self, symbol):
            if symbol == "BBB":
                raise BrokerUnavailable("asset", status=503)
            return await super().asset(symbol)

    fake = FailsOnBBB()
    fake.add_asset("AAA")
    with pytest.raises(BrokerUnavailable):
        async with factory_() as session:
            await assets.refresh_alpaca_flags(session, fake, ["AAA", "BBB"], now=T0)
    rows = await _instrument_rows(factory_)
    assert all(row.alpaca_checked_at is None and row.alpaca_tradable is None for row in rows.values())


@pytest.mark.asyncio
async def test_client_ignores_proxy_environment(monkeypatch):
    """R100: a proxy or CA bundle in the worker's environment never sees the paper keys."""
    monkeypatch.setenv("HTTPS_PROXY", "http://proxy.invalid:3128")
    monkeypatch.setenv("ALL_PROXY", "http://proxy.invalid:3128")
    monkeypatch.setenv("SSL_CERT_FILE", "/nonexistent/ca.pem")
    broker = AlpacaPaperBroker(KEY_ID, SECRET)
    try:
        assert broker._client.trust_env is False
        assert not broker._client._mounts  # no proxy transport was mounted from the environment
    finally:
        await broker.aclose()


# --- R138: the broker check (the owner's D8) -------------------------------------------------------------------


@pytest.mark.asyncio
async def test_assets_client_reads_only(monkeypatch):
    """D8: the broker check's client is built whenever both paper keys are set - paper trading on
    or off - and offers `asset` alone; the trading broker still needs the flag (R57)."""
    from server.quant_worker.broker.factory import AssetsOnly, make_assets_client

    built: list[int] = []
    real = alpaca.AlpacaPaperBroker

    class Spy(real):
        def __init__(self, *args, **kwargs):
            built.append(1)
            super().__init__(*args, **kwargs)

    monkeypatch.setattr(alpaca, "AlpacaPaperBroker", Spy)
    assert make_assets_client(_cfg(alpaca_key_id=KEY_ID)) is None
    assert make_assets_client(_cfg(alpaca_secret_key=SECRET)) is None
    assert built == []
    off = _cfg(paper_trading_enabled=False, alpaca_key_id=KEY_ID, alpaca_secret_key=SECRET)
    client = make_assets_client(off)
    assert isinstance(client, AssetsOnly) and client.host is BrokerHost.PAPER and built == [1]
    assert make_broker(off) is None and built == [1]  # the trading broker is still gated (R57)
    for method in ("clock", "account", "positions", "submit_order", "cancel_order", "open_orders",
                   "order_by_client_id", "fills_since", "cash_activities_since"):
        assert not hasattr(client, method), method
    _no_secret(repr(client))
    await client.aclose()


@pytest.mark.asyncio
async def test_broker_check_job(instruments_db):
    """R138: the job records the flags for its symbols in one commit, one request at a time at
    least `REQUEST_INTERVAL` apart, and refuses a payload it cannot trust; a broker error records
    nothing and fails the job with a fixed sentence."""
    from server.quant_worker import broker_check, jobs
    from server.quant_worker.broker.factory import AssetsOnly

    _, factory_ = instruments_db
    fake = FakeBroker()
    fake.add_asset("AAA", tradable=True, fractionable=True)
    fake.add_asset("BBB", tradable=True, fractionable=False)
    waits: list[float] = []

    async def sleep(seconds):
        waits.append(seconds)

    out = await broker_check.run_broker_check_job(
        {"symbols": ["BBB", "AAA", "ZZZ"]}, cfg=_cfg(), session_factory=factory_,
        make_client=lambda cfg: AssetsOnly(fake), sleep=sleep, now=T0)
    assert out == {"symbols": ["AAA", "BBB", "ZZZ"], "checked": 3, "tradable": 2, "fractionable": 1, "unknown": 1,
                   "rows": 4}
    assert fake.calls == [("asset", ("AAA",)), ("asset", ("BBB",)), ("asset", ("ZZZ",)), ("aclose", ())]
    assert len(waits) == 2 and all(0 < w <= broker_check.REQUEST_INTERVAL for w in waits)
    rows = await _instrument_rows(factory_)
    assert (rows[1].alpaca_tradable, rows[2].alpaca_fractionable, rows[3].alpaca_tradable) == (True, False, False)

    for payload in ({}, {"symbols": []}, {"symbols": ["A"] * 101}, {"symbols": ["a b"]}, {"symbols": "AAA"},
                    {"symbols": ["AAA"], "extra": 1}, {"symbols": [1]}):
        with pytest.raises(jobs.JobRejected) as refused:
            await broker_check.run_broker_check_job(payload, cfg=_cfg(), session_factory=factory_,
                                                    make_client=lambda cfg: AssetsOnly(fake), sleep=sleep)
        assert str(refused.value) == broker_check.R_PAYLOAD

    class Down(FakeBroker):
        async def asset(self, symbol):
            raise BrokerUnavailable("asset", status=503)

    closed: list[int] = []

    class Closing(AssetsOnly):
        async def aclose(self):
            closed.append(1)

    with pytest.raises(jobs.JobFailed) as failed:
        await broker_check.run_broker_check_job({"symbols": ["UNTOUCHED"]}, cfg=_cfg(), session_factory=factory_,
                                                make_client=lambda cfg: Closing(Down()), sleep=sleep)
    assert str(failed.value) == "BrokerCheckFailed: the broker did not answer (unavailable); nothing was recorded"
    assert closed == [1] and (await _instrument_rows(factory_))[5].alpaca_checked_at is None


@pytest.mark.asyncio
async def test_broker_check_without_keys_is_refused(instruments_db):
    """D8: no paper keys in the worker's environment - the job is refused with a fixed sentence,
    and no client is built."""
    from server.quant_worker import broker_check, jobs

    _, factory_ = instruments_db
    with pytest.raises(jobs.JobRejected) as refused:
        await broker_check.run_broker_check_job({"symbols": ["AAA"]}, cfg=_cfg(), session_factory=factory_)
    assert str(refused.value) == broker_check.R_NO_KEYS
    assert broker_check.KIND in __import__("server.models.quant._base", fromlist=["JOB_KINDS"]).JOB_KINDS
