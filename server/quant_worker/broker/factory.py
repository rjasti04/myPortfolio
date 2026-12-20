"""Who gets a broker, and when (PR 4 contract Q2; R56, R57).

- `needs_broker`: only a deployment in the paper book needs one. Shadow
  deployments run against the official close and never call `make_broker`
  (R56), so a shadow-only worker never builds an HTTP client at all.
- `make_broker`: None unless `QUANT_PAPER_TRADING_ENABLED` is on **and** both
  paper keys are set. The Alpaca class is not even constructed otherwise
  (R57), which is what the test spies on. It is looked up through the
  `alpaca` module attribute at call time so that spy can replace it.
- `make_assets_client`: the broker check's read-only client (spec R138, the owner's D8):
  built whenever both paper keys are set, paper trading on or off, and offering `asset`
  alone - no account, position, order or activity call exists on it.
- `DryRunBroker`: the first production cycle runs `--dry-run` (ADR-035).
  Reads go to the real paper account, so the dry run sees true positions and
  prices; `submit_order` and `cancel_order` are recorded and never sent (R56).
"""

from __future__ import annotations

from collections.abc import Iterable, Mapping
from datetime import date, datetime
from decimal import Decimal
from typing import Any, Optional

from server.quant_worker.broker import alpaca
from server.quant_worker.broker.base import (
    Account,
    Asset,
    Broker,
    BrokerHost,
    BrokerOrder,
    CashActivity,
    FillActivity,
    MarketClock,
    OrderRequest,
    Position,
)
from server.quant_worker.config import WorkerConfig

DRY_RUN_STATUS = "dry_run"


def _field(deployment: Any, name: str) -> Any:
    if isinstance(deployment, Mapping):
        return deployment.get(name)
    return getattr(deployment, name, None)


def in_paper_book(deployment: Any) -> bool:
    """Q4's paper book: `status = "paper"`, or `"paused"` with `mode = "paper"`."""
    status = _field(deployment, "status")
    return status == "paper" or (status == "paused" and _field(deployment, "mode") == "paper")


def needs_broker(deployments: Iterable[Any]) -> bool:
    """True only when some deployment is in the paper book. Shadow-only → False (R56).

    Accepts ORM rows or mappings with `status` and `mode`.
    """
    return any(in_paper_book(deployment) for deployment in deployments)


def make_broker(cfg: WorkerConfig, *, dry_run: bool = False) -> Optional[Broker]:
    """The paper broker, or None when paper trading is not armed in this worker's
    environment (R57). Never constructs the client in the None case."""
    if not cfg.paper_trading_enabled or not cfg.alpaca_key_id or not cfg.alpaca_secret_key:
        return None
    broker = alpaca.AlpacaPaperBroker(cfg.alpaca_key_id, cfg.alpaca_secret_key)
    return DryRunBroker(broker) if dry_run else broker


class AssetsOnly:
    """The paper broker with one method: `asset` (R138). Nothing else can be called through it, so
    a lookup of whether a fund is tradable can never read the account or place an order."""

    def __init__(self, inner: Broker) -> None:
        self._inner = inner

    @property
    def host(self) -> BrokerHost:
        return self._inner.host

    def __repr__(self) -> str:
        return f"AssetsOnly({self._inner!r})"

    async def __aenter__(self) -> "AssetsOnly":
        return self

    async def __aexit__(self, *exc: object) -> None:
        await self.aclose()

    async def asset(self, symbol: str) -> Optional[Asset]:
        return await self._inner.asset(symbol)

    async def aclose(self) -> None:
        await self._inner.aclose()


def make_assets_client(cfg: WorkerConfig) -> Optional[AssetsOnly]:
    """The broker check's client, or None when a paper key is missing. Unlike `make_broker` it
    does not need `QUANT_PAPER_TRADING_ENABLED`: it reads what Alpaca says about a symbol and
    can do nothing else (R138, D8)."""
    if not cfg.alpaca_key_id or not cfg.alpaca_secret_key:
        return None
    return AssetsOnly(alpaca.AlpacaPaperBroker(cfg.alpaca_key_id, cfg.alpaca_secret_key))


class DryRunBroker:
    """Wraps a broker so that nothing that changes the account is ever sent.

    Every read passes through to `inner`. `submit_order` and `cancel_order`
    append `(method, argument)` to `suppressed` and return without a request:
    a submit answers a synthetic `BrokerOrder` with status "dry_run", no broker
    id and nothing filled, so the cycle can journal what it *would* have sent.
    """

    def __init__(self, inner: Broker) -> None:
        self.inner = inner
        self.suppressed: list[tuple[str, Any]] = []

    @property
    def host(self) -> BrokerHost:
        return self.inner.host

    def __repr__(self) -> str:
        return f"DryRunBroker({self.inner!r})"

    async def __aenter__(self) -> "DryRunBroker":
        return self

    async def __aexit__(self, *exc: object) -> None:
        await self.aclose()

    # --- reads: pass through ---------------------------------------------------------------------------------

    async def clock(self) -> MarketClock:
        return await self.inner.clock()

    async def account(self) -> Account:
        return await self.inner.account()

    async def positions(self) -> list[Position]:
        return await self.inner.positions()

    async def asset(self, symbol: str) -> Optional[Asset]:
        return await self.inner.asset(symbol)

    async def order_by_client_id(self, client_order_id: str) -> Optional[BrokerOrder]:
        return await self.inner.order_by_client_id(client_order_id)

    async def open_orders(self) -> list[BrokerOrder]:
        return await self.inner.open_orders()

    async def fills_since(self, after: Optional[datetime]) -> list[FillActivity]:
        return await self.inner.fills_since(after)

    async def cash_activities_since(self, after: Optional[date]) -> list[CashActivity]:
        return await self.inner.cash_activities_since(after)

    async def aclose(self) -> None:
        await self.inner.aclose()

    # --- writes: recorded, never sent ------------------------------------------------------------------------

    async def submit_order(self, req: OrderRequest) -> BrokerOrder:
        self.suppressed.append(("submit_order", req))
        return BrokerOrder(
            broker_order_id=None,
            client_order_id=req.client_order_id,
            symbol=req.symbol,
            side=req.side,
            qty=req.qty,
            filled_qty=Decimal(0),
            filled_avg_price=None,
            status=DRY_RUN_STATUS,
            submitted_at=None,
            reject_reason=None,
        )

    async def cancel_order(self, broker_order_id: str) -> None:
        self.suppressed.append(("cancel_order", broker_order_id))
