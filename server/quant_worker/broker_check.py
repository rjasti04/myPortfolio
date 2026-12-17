"""The `broker_check` job: what Alpaca says about funds before they are traded (spec R138, D8).

The API validates tickers against `quant.instruments` and cannot ask the broker itself (R4), so
until the trading cycle checked a symbol it warns "not yet checked against the broker". The
Universe step queues this job (`POST /quant/tickers/broker-check`) for the symbols it warns about,
and the worker records Alpaca's tradable and fractionable flags with the same
`broker.assets.refresh_alpaca_flags` the cycle uses, so the API's next check reads them.

- The client is `broker.factory.make_assets_client`: `asset` and nothing else, built whenever both
  paper keys are set (the owner's D8: a read-only lookup does not need paper trading armed).
  Without the keys the job is refused with a fixed sentence.
- At most `MAX_SYMBOLS` symbols, each a US-equity symbol the client could send. One request at a
  time, at least `REQUEST_INTERVAL` seconds apart (60 a minute against Alpaca's 200), so a check of
  100 funds leaves most of the account's rate budget to the trading cycle, which shares the keys.
  The worker never starts a check while a cycle runs (`__main__.free_kinds`), and the API queues
  at most `common.BROKER_CHECK_PER_HOUR` an hour.
- The flags commit once, after the last symbol: a broker error part-way records nothing, and the
  job fails with a fixed sentence naming the error's code.
"""

from __future__ import annotations

import asyncio
import re
import time
from datetime import datetime, timezone
from typing import Any, Awaitable, Callable, Mapping, Optional

from server.quant_worker import jobs

KIND = "broker_check"
MAX_SYMBOLS = 100
REQUEST_INTERVAL = 1.0
SYMBOL = re.compile(r"[A-Z0-9][A-Z0-9.\-]{0,15}")
R_PAYLOAD = "broker_check: the payload must be {\"symbols\": [1 to 100 ticker symbols]}"
R_NO_KEYS = "broker_check: the worker has no Alpaca paper keys (QUANT_ALPACA_KEY_ID, QUANT_ALPACA_SECRET_KEY)"


def parse(payload: Any) -> list[str]:
    symbols = payload.get("symbols") if isinstance(payload, Mapping) and set(payload) == {"symbols"} else None
    if not isinstance(symbols, list) or not 1 <= len(symbols) <= MAX_SYMBOLS:
        raise jobs.JobRejected(R_PAYLOAD)
    if not all(isinstance(s, str) and SYMBOL.fullmatch(s) for s in symbols):
        raise jobs.JobRejected(R_PAYLOAD)
    return sorted(set(symbols))


class Paced:
    """`asset` calls at least `interval` seconds apart (the first at once)."""

    def __init__(self, inner, interval: float = REQUEST_INTERVAL, *,
                 sleep: Callable[[float], Awaitable[None]] = asyncio.sleep,
                 clock: Callable[[], float] = time.monotonic) -> None:
        self._inner, self._interval, self._sleep, self._clock = inner, interval, sleep, clock
        self._last: Optional[float] = None

    async def asset(self, symbol: str):
        if self._last is not None:
            wait = self._interval - (self._clock() - self._last)
            if wait > 0:
                await self._sleep(wait)
        self._last = self._clock()
        return await self._inner.asset(symbol)


async def run_broker_check_job(payload: Any, *, cfg, session_factory, make_client=None,
                               sleep: Callable[[float], Awaitable[None]] = asyncio.sleep,
                               now: Optional[datetime] = None) -> dict:
    from server.quant_worker.broker import assets
    from server.quant_worker.broker.base import BrokerError

    symbols = parse(payload)
    if make_client is None:
        from server.quant_worker.broker import factory

        make_client = factory.make_assets_client
    client = make_client(cfg)
    if client is None:
        raise jobs.JobRejected(R_NO_KEYS)
    try:
        async with session_factory() as session:
            counts = await assets.refresh_alpaca_flags(session, Paced(client, sleep=sleep), symbols,
                                                       now=now or datetime.now(timezone.utc))
    except BrokerError as exc:
        raise jobs.JobFailed(f"BrokerCheckFailed: the broker did not answer ({exc.code}); nothing was recorded") from None
    finally:
        await client.aclose()
    return {"symbols": symbols, **counts}
