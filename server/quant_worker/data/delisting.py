"""Delisting returns (R10, A0 `DELISTED`, B1 row 3).

A delisted security's position closes at its last price × (1 + delisting
return): −30% when the delisting was performance-related or its reason is
unknown (Shumway 1997), 0% for a merger or acquisition. The stress run
replaces the −30% with −50%; mergers stay at 0%.

The reason comes from ACTIONS codes near the last price date
(`sharadar.DELIST_ACTION_WINDOW_DAYS`), classified through the one map in
`sharadar.py`; a merger code wins over a performance code, and no code at all
is "unknown".
"""

from __future__ import annotations

import datetime as dt
from collections.abc import Iterable

import polars as pl

from server.quant_worker.data.lake import LakeVersion
from server.quant_worker.data.sharadar import (
    DELIST_ACTION_WINDOW_DAYS,
    MERGER_ACTIONS,
    PERFORMANCE_DELIST_ACTIONS,
)

MERGER = "merger"
PERFORMANCE = "performance"
UNKNOWN = "unknown"
DELISTING_RETURNS = {PERFORMANCE: -0.30, UNKNOWN: -0.30, MERGER: 0.0}
STRESS_DELISTING_RETURN = -0.50


def classify_delisting(action_codes: Iterable[str]) -> str:
    codes = {str(code).lower() for code in action_codes if code}
    if codes & MERGER_ACTIONS:
        return MERGER
    if codes & PERFORMANCE_DELIST_ACTIONS:
        return PERFORMANCE
    return UNKNOWN


def delisting_return(reason: str, *, stress: bool = False) -> float:
    base = DELISTING_RETURNS.get(reason, DELISTING_RETURNS[UNKNOWN])
    if stress and base < 0:
        return STRESS_DELISTING_RETURN
    return base


def delistings(lake: LakeVersion, t: dt.date, *, dataset: str = "sep", stress: bool = False) -> pl.DataFrame:
    """Every security delisted on or before `t`, point-in-time.

    Columns: permaticker, last_date, last_price (adjusted close of the last
    bar), reason, delisting_return, exit_price = last_price × (1 + return).
    Only data dated ≤ t is read: an ACTIONS row published after `t` cannot
    turn an "unknown" into a "merger" retroactively.
    """
    schema = {
        "permaticker": pl.Int64, "last_date": pl.Date, "last_price": pl.Float64,
        "reason": pl.String, "delisting_return": pl.Float64, "exit_price": pl.Float64,
    }
    if not (lake.has("tickers") and lake.has(dataset)):
        return pl.DataFrame(schema=schema)
    delisted = (
        lake.scan("tickers")
        .filter(pl.col("is_delisted") & pl.col("last_price_date").is_not_null() & (pl.col("last_price_date") <= t))
        .select("permaticker")
        .unique()
        .collect()
    )
    if delisted.height == 0:
        return pl.DataFrame(schema=schema)
    last_bars = (
        lake.scan(dataset)
        .filter((pl.col("date") <= t) & pl.col("permaticker").is_in(delisted["permaticker"].implode()))
        .sort("date")
        .group_by("permaticker")
        .agg(pl.col("date").last().alias("last_date"), pl.col("close_adj").last().alias("last_price"))
        .collect()
    )
    window = dt.timedelta(days=DELIST_ACTION_WINDOW_DAYS)
    codes: dict[int, list[str]] = {}
    if lake.has("actions") and last_bars.height:
        near = (
            lake.scan("actions")
            .filter(pl.col("date") <= t)
            .join(last_bars.lazy().select("permaticker", "last_date"), on="permaticker", how="inner")
            .filter((pl.col("date") >= pl.col("last_date") - window) & (pl.col("date") <= pl.col("last_date") + window))
            .select("permaticker", "action")
            .collect()
        )
        for permaticker, action in near.iter_rows():
            codes.setdefault(permaticker, []).append(action)
    reasons = [classify_delisting(codes.get(p, ())) for p in last_bars["permaticker"].to_list()]
    returns = [delisting_return(r, stress=stress) for r in reasons]
    return (
        last_bars.with_columns(
            pl.Series("reason", reasons, dtype=pl.String),
            pl.Series("delisting_return", returns, dtype=pl.Float64),
        )
        .with_columns((pl.col("last_price") * (1.0 + pl.col("delisting_return"))).alias("exit_price"))
        .select(list(schema))
        .sort("permaticker")
    )
