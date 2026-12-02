"""`quant.instruments`: the listings the API validates tickers against (R46, R80;
PR 3 contract A1).

The API cannot read the Parquet lake (R4), so after each **passed** snapshot
the ingest copies out of the new lake version the facts the §8 ticker rules
need: one row per `permaticker` with a SEP (equity) or SFP (fund) listing -
its symbol, table, category, exchange, sector, industry, delisted flag,
first and last price dates, the number of calendar sessions from its first
bar to its last, and its 63-session median dollar volume to the snapshot's
last session.

- `build_instruments` is pure and synchronous (polars): the caller runs it in
  a thread.
- `refresh_instruments` upserts the rows in batches, in one session and one
  transaction. It never deletes - a listing that left TICKERS stays, as it
  was - and never writes the Alpaca columns, which PR 4's broker client owns:
  they are neither inserted (NULL until checked) nor in the DO UPDATE set.
- `record_refresh_failure` writes the `events` row a failed refresh leaves.
  The ingest calls it; a refresh failure never fails the snapshot.
"""

from __future__ import annotations

import asyncio
import bisect
import datetime as dt
import math
import uuid
from typing import Any

import polars as pl
from sqlalchemy import func

from server.models.quant._base import INSTRUMENT_TABLES
from server.models.quant.research import QuantEvent, QuantInstrument
from server.quant_worker.data import pit
from server.quant_worker.data.calendar import SessionCalendar, load_calendar
from server.quant_worker.data.lake import LakeVersion
from server.quant_worker.db import dialect_insert

# The price dataset each listing table's bars live in.
TABLE_DATASET = {"SEP": "sep", "SFP": "sfp"}
# Rows per INSERT: 13 bound values a row, 13,000 a statement - under the
# 32,767 that asyncpg and SQLite (3.32+) accept.
BATCH_SIZE = 1000
REFRESH_FAILED_KIND = "instruments_refresh_failed"
# The model's column widths. A vendor value past one is cut rather than
# failing the batch; a symbol past the ticker width is skipped (the API's
# search never asks for one that long).
TICKER_MAX = 16
TEXT_LIMITS = {"category": 64, "exchange": 16, "sector": 64, "industry": 128}
# What a refresh writes, insert and update alike. Not the Alpaca columns.
REFRESHED_COLUMNS = (
    "ticker", "table_name", "category", "exchange", "sector", "industry", "is_delisted", "first_price_date",
    "last_price_date", "sessions", "median_dollar_volume", "snapshot_id",
)
_TICKERS_COLUMNS = (
    "permaticker", "ticker", "table", "category", "exchange", "sector", "industry", "is_delisted",
    "first_price_date", "last_price_date", "last_updated",
)
_RANGE_SCHEMA = {"permaticker": pl.Int64, "table": pl.String, "bar_first": pl.Date, "bar_last": pl.Date}
_ADV_SCHEMA = {"permaticker": pl.Int64, "table": pl.String, "median_dollar_volume": pl.Float64}


def count_sessions(sessions: tuple[dt.date, ...], first: dt.date | None, last: dt.date | None) -> int:
    """Calendar sessions in [first, last], both ends included; 0 without a range."""
    if first is None or last is None or last < first:
        return 0
    return max(0, bisect.bisect_right(sessions, last) - bisect.bisect_left(sessions, first))


def _listings(lake: LakeVersion) -> pl.DataFrame:
    """One TICKERS row per permaticker with a SEP or SFP listing: the one with
    the latest last price date (then the latest update, then the symbol)."""
    frame = (
        lake.scan("tickers")
        .filter(
            pl.col("table").is_in(list(INSTRUMENT_TABLES))
            & pl.col("permaticker").is_not_null()
            & pl.col("ticker").is_not_null()
            & (pl.col("ticker").str.len_chars() <= TICKER_MAX)
        )
        .select(_TICKERS_COLUMNS)
        .collect()
    )
    return frame.sort(
        ["permaticker", "last_price_date", "last_updated", "ticker"],
        descending=[False, True, True, False],
        nulls_last=True,
    ).unique(subset="permaticker", keep="first", maintain_order=True)


def _bar_ranges(lake: LakeVersion) -> pl.DataFrame:
    frames = [
        lake.scan(dataset)
        .group_by("permaticker")
        .agg(pl.col("date").min().alias("bar_first"), pl.col("date").max().alias("bar_last"))
        .with_columns(pl.lit(table).alias("table"))
        .select(list(_RANGE_SCHEMA))
        .collect()
        for table, dataset in TABLE_DATASET.items()
        if lake.has(dataset)
    ]
    return pl.concat(frames) if frames else pl.DataFrame(schema=_RANGE_SCHEMA)


def _liquidity(lake: LakeVersion, calendar: SessionCalendar) -> pl.DataFrame:
    if not calendar:
        return pl.DataFrame(schema=_ADV_SCHEMA)
    last_session = calendar.sessions[-1]
    frames = [
        pit.median_dollar_volume(lake, last_session, dataset=dataset, calendar=calendar)
        .with_columns(pl.lit(table).alias("table"))
        .select(list(_ADV_SCHEMA))
        for table, dataset in TABLE_DATASET.items()
        if lake.has(dataset)
    ]
    return pl.concat(frames) if frames else pl.DataFrame(schema=_ADV_SCHEMA)


def _text(value: Any, limit: int) -> str | None:
    return None if value is None else str(value)[:limit]


def build_instruments(lake: LakeVersion, calendar: SessionCalendar | None = None) -> list[dict[str, Any]]:
    """Every SEP/SFP listing in `lake` as an `instruments` row (sync, CPU-bound),
    without `snapshot_id`. Sorted by permaticker; empty without TICKERS."""
    if not lake.has("tickers"):
        return []
    listings = _listings(lake)
    if listings.height == 0:
        return []
    calendar = calendar if calendar is not None else load_calendar(lake)
    frame = listings.join(_bar_ranges(lake), on=["permaticker", "table"], how="left").join(
        _liquidity(lake, calendar), on=["permaticker", "table"], how="left"
    )
    rows = []
    for row in frame.sort("permaticker").iter_rows(named=True):
        # The lake's own bars first; TICKERS' dates when it holds none.
        if row["bar_first"] is not None:
            first, last = row["bar_first"], row["bar_last"]
        else:
            first, last = row["first_price_date"], row["last_price_date"]
        volume = row["median_dollar_volume"]
        rows.append({
            "permaticker": int(row["permaticker"]),
            "ticker": row["ticker"],
            "table_name": row["table"],
            **{column: _text(row[column], limit) for column, limit in TEXT_LIMITS.items()},
            "is_delisted": bool(row["is_delisted"]),
            "first_price_date": row["first_price_date"] or row["bar_first"],
            "last_price_date": row["last_price_date"] or row["bar_last"],
            "sessions": count_sessions(calendar.sessions, first, last),
            "median_dollar_volume": float(volume) if volume is not None and math.isfinite(volume) else None,
        })
    return rows


async def upsert_instruments(
    session_factory, rows: list[dict[str, Any]], snapshot_id: uuid.UUID, *, batch_size: int = BATCH_SIZE
) -> int:
    """Upsert `rows` on `permaticker`, stamped with `snapshot_id`, in one
    transaction. Never a DELETE; never an Alpaca column."""
    if not rows:
        return 0
    table = QuantInstrument.__table__
    async with session_factory() as session:
        insert = dialect_insert(session)
        for start in range(0, len(rows), batch_size):
            batch = [
                {"permaticker": row["permaticker"], **{c: row.get(c) for c in REFRESHED_COLUMNS}, "snapshot_id": snapshot_id}
                for row in rows[start : start + batch_size]
            ]
            statement = insert(table).values(batch)
            # `onupdate` does not fire for ON CONFLICT DO UPDATE: stamp it here.
            update = {column: statement.excluded[column] for column in REFRESHED_COLUMNS}
            update["updated_at"] = func.now()
            await session.execute(
                statement.on_conflict_do_update(index_elements=[table.c.permaticker], set_=update)
            )
        await session.commit()
    return len(rows)


async def refresh_instruments(session_factory, lake: LakeVersion, snapshot_id: uuid.UUID) -> int:
    """Build from `lake` in a thread, then upsert. Returns the rows written."""
    rows = await asyncio.to_thread(build_instruments, lake)
    return await upsert_instruments(session_factory, rows, snapshot_id)


async def record_refresh_failure(
    session_factory, snapshot_id: uuid.UUID, exc: BaseException, *, code_version: str | None = None
) -> None:
    """The `events` row a failed refresh leaves: the exception's type only,
    never its text (it can carry a path)."""
    async with session_factory() as session:
        session.add(
            QuantEvent(
                kind=REFRESH_FAILED_KIND,
                code_version=code_version[:64] if code_version else None,
                payload={"snapshot_id": str(snapshot_id), "error": type(exc).__name__},
            )
        )
        await session.commit()
