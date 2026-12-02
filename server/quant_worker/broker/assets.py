"""Copy Alpaca's tradable and fractionable flags onto `quant.instruments` (PR 3 A1, PR 4 Q2).

The API validates a deployment's tickers against `instruments` and cannot ask
the broker itself (R4), so the worker records what Alpaca says about each
symbol. Q5 sizes an order fractionally only when `alpaca_fractionable`, and
floors it to whole shares otherwise.

The UPDATE names only `alpaca_tradable`, `alpaca_fractionable`,
`alpaca_checked_at` and `updated_at` - inside the `quant_worker` role's column
grant on `instruments` (`INSTRUMENT_UPDATE_COLUMNS`), and never a column the
snapshot refresh owns. A symbol Alpaca does not know is recorded as neither
tradable nor fractionable, so it cannot be ordered until a later check says so.
Every row carrying the ticker is updated (a reused ticker's delisted listing
included), and the whole refresh commits once: a broker error part-way leaves
the table as it was.
"""

from __future__ import annotations

from collections.abc import Iterable
from datetime import datetime
from typing import Any

from sqlalchemy import update

from server.models.quant.research import QuantInstrument
from server.quant_worker.broker.base import Broker


async def refresh_alpaca_flags(session: Any, broker: Broker, symbols: Iterable[str], *, now: datetime) -> dict[str, int]:
    """Check each distinct symbol with `broker.asset` and record the flags.

    Returns `{"checked", "tradable", "fractionable", "unknown", "rows"}`: symbols
    asked about, how many are tradable / fractionable, how many Alpaca does not
    know, and the instrument rows updated. Errors from the broker propagate,
    uncommitted.
    """
    if now.tzinfo is None:
        raise ValueError("now must be timezone-aware")
    counts = {"checked": 0, "tradable": 0, "fractionable": 0, "unknown": 0, "rows": 0}
    for symbol in sorted({s for s in symbols if s}):
        asset = await broker.asset(symbol)
        tradable = bool(asset is not None and asset.tradable)
        fractionable = bool(asset is not None and asset.fractionable)
        result = await session.execute(
            update(QuantInstrument)
            .where(QuantInstrument.ticker == symbol)
            .values(alpaca_tradable=tradable, alpaca_fractionable=fractionable, alpaca_checked_at=now, updated_at=now)
            .execution_options(synchronize_session=False)
        )
        counts["checked"] += 1
        counts["tradable"] += tradable
        counts["fractionable"] += fractionable
        counts["unknown"] += asset is None
        counts["rows"] += max(result.rowcount or 0, 0)
    await session.commit()
    return counts
