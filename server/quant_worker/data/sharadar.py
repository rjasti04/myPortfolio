"""Sharadar (Nasdaq Data Link) schema adapter: every vendor assumption, in one place.

Nothing here has been checked against a live export (intent §20). Each name,
code and unit below is the documented-or-expected Sharadar shape and is marked
"to confirm (§20)"; when the subscription is live, this is the only module that
should need to change. Everything downstream of `normalise()` sees the lake's
own column names, keyed on `permaticker` (R9), and never a vendor name.

The lake's column names (the right-hand side of every map) are this project's
and are stable.
"""

from __future__ import annotations

import datetime as dt
from dataclasses import dataclass

import polars as pl

# --- datatables ---------------------------------------------------------------

# Lake dataset -> Nasdaq Data Link datatable code. To confirm (§20).
DATATABLES = {
    "sep": "SHARADAR/SEP",  # equity prices, delisted included
    "sfp": "SHARADAR/SFP",  # fund (ETF/ETN/CEF) prices
    "sf1": "SHARADAR/SF1",  # fundamentals
    "daily": "SHARADAR/DAILY",  # market cap and ratios
    "tickers": "SHARADAR/TICKERS",
    "actions": "SHARADAR/ACTIONS",
}
VENDOR_DATASETS = tuple(DATATABLES)

# The incremental filter a daily ingest sends: rows touched since the previous
# snapshot's session, so vendor corrections land too. To confirm (§20).
LAST_UPDATED_FILTER = "lastupdated.gte"
# Datasets a daily ingest fetches in full and replaces, never filtered by
# `lastupdated`: TICKERS is the resolver's whole reference, and ACTIONS has no
# `lastupdated` column, so the vendor rejects the filter (HTTP 400/422).
FULL_DAILY_DATASETS = frozenset({"tickers", "actions"})

# --- column maps: lake name -> vendor column. All to confirm (§20). -----------

PRICE_COLUMNS = {
    "ticker": "ticker",
    "date": "date",
    "open": "open",
    "high": "high",
    "low": "low",
    "close": "close",  # split-adjusted, not dividend-adjusted
    "volume": "volume",  # split-adjusted, like `close`
    "close_adj": "closeadj",  # split + dividend adjusted: every return and signal
    "close_unadj": "closeunadj",  # as traded: price filters only
    "last_updated": "lastupdated",
}
DAILY_COLUMNS = {
    "ticker": "ticker",
    "date": "date",
    "marketcap": "marketcap",
    "last_updated": "lastupdated",
}
TICKERS_COLUMNS = {
    "permaticker": "permaticker",
    "ticker": "ticker",
    "table": "table",
    "category": "category",
    "exchange": "exchange",
    "is_delisted": "isdelisted",
    "cusips": "cusips",
    "sector": "sector",
    "industry": "industry",
    "first_price_date": "firstpricedate",
    "last_price_date": "lastpricedate",
    "last_updated": "lastupdated",
}
ACTIONS_COLUMNS = {
    "date": "date",
    "action": "action",
    "ticker": "ticker",
    "value": "value",
    "contraticker": "contraticker",
}
# SF1's identity and date columns; every other SF1 column is a numeric
# fundamental and is carried through under its vendor name, as Float64.
SF1_KEY_COLUMNS = {
    "ticker": "ticker",
    "dimension": "dimension",
    "calendar_date": "calendardate",
    "datekey": "datekey",
    "reportperiod": "reportperiod",
    "last_updated": "lastupdated",
}
# SF1 fields named by the templates (A4-A6). To confirm (§20), including the
# sign convention of `capex` and of the payout fields F2 will read.
BOOK_EQUITY_FIELD = "equity"

# DAILY `marketcap` is published in millions of USD; the lake stores dollars.
# To confirm (§20).
MARKETCAP_UNIT = 1_000_000.0
VENDOR_DATE_FORMAT = "%Y-%m-%d"
TICKERS_DELISTED_TRUE = "Y"  # `isdelisted` is Y/N. To confirm (§20).

# --- dimensions (R11) ---------------------------------------------------------

# As-reported only. The MR* dimensions carry later restatements: look-ahead.
AS_REPORTED_DIMENSIONS = ("ART", "ARQ")

# --- categories and exchanges -------------------------------------------------

# TICKERS `category` values that are common stock (R12). ADRs, preferreds,
# warrants, REIT units and funds are left out. To confirm (§20).
COMMON_STOCK_CATEGORIES = frozenset({
    "Domestic Common Stock",
    "Domestic Common Stock Primary Class",
    "Domestic Common Stock Secondary Class",
})
# TICKERS `exchange` values that count as NYSE for the Fama-French
# breakpoints (R16). To confirm (§20).
NYSE_EXCHANGES = frozenset({"NYSE"})
# TICKERS `table` values each price dataset's tickers resolve against (R9).
RESOLVE_TABLES = {
    "sep": ("SEP", "SF1"),
    "daily": ("SEP", "SF1"),
    "sf1": ("SF1", "SEP"),
    "sfp": ("SFP",),
    "actions": ("SEP", "SF1", "SFP"),
}
# A filing or a corporate action can fall just outside a security's first/last
# price dates (a 10-K filed after delisting, an IPO prospectus). Prices must
# fall inside the range; these datasets may fall this many days outside it,
# and the nearest range wins. Ours, not the vendor's.
RESOLVE_GRACE_DAYS = {"sep": 0, "sfp": 0, "daily": 0, "sf1": 400, "actions": 45}

# `cusips` may list several space-separated CUSIPs; the first is the primary.
# The company key is the 6-character issuer prefix of that one. To confirm (§20).
CUSIP_SEPARATOR = " "
CUSIP_ISSUER_LENGTH = 6

# The cash ETF (A0: C[t] = BIL adjusted close). Looked up by its current
# ticker in TICKERS, table SFP.
CASH_ETF_TICKER = "BIL"

# --- corporate actions (R10, R15) ---------------------------------------------

# ACTIONS `action` codes. Confirmed against live SHARADAR/ACTIONS export.
MERGER_ACTIONS = frozenset({"acquisitionby", "mergerto", "mergerfrom"})
NO_CONTRA_TICKERS = frozenset({"", "N/A"})
PERFORMANCE_DELIST_ACTIONS = frozenset({"bankruptcyliquidation", "regulatorydelisting"})
# Generic or voluntary delistings carry no reason; they fall to "unknown",
# which takes the performance rate anyway (Shumway 1997).
UNKNOWN_DELIST_ACTIONS = frozenset({"delisted", "voluntarydelisting"})
# A > 50% one-day move on one of these dates is explained, not an outlier.
PRICE_EVENT_ACTIONS = frozenset({"split", "spinoff", "spinoffdividend"})
# Delisting actions are matched to the security's last price date within this
# many calendar days either side. Ours.
DELIST_ACTION_WINDOW_DAYS = 45

# --- lake datasets ------------------------------------------------------------

# How each lake dataset is keyed (unique per version) and partitioned.
# `None` as the partition column means one file for the whole dataset.
@dataclass(frozen=True)
class DatasetSpec:
    key: tuple[str, ...]
    partition_by: str | None


DATASETS = {
    "sep": DatasetSpec(("permaticker", "date"), "date"),
    "sfp": DatasetSpec(("permaticker", "date"), "date"),
    "daily": DatasetSpec(("permaticker", "date"), "date"),
    "sf1": DatasetSpec(("permaticker", "dimension", "datekey", "reportperiod"), "datekey"),
    "actions": DatasetSpec(("permaticker", "date", "action", "contraticker"), "date"),
    "tickers": DatasetSpec(("permaticker", "table"), None),
    "tbill": DatasetSpec(("date",), None),
}
PRICE_DATASETS = ("sep", "sfp")
# Columns a correction diff ignores: a re-stamp alone is not a correction.
DIFF_IGNORED_COLUMNS = frozenset({"last_updated", "ticker"})


# --- normalisation ------------------------------------------------------------

def _date(column: str) -> pl.Expr:
    return pl.col(column).str.strip_chars().str.to_date(VENDOR_DATE_FORMAT, strict=False)


def _float(column: str) -> pl.Expr:
    return pl.col(column).str.strip_chars().cast(pl.Float64, strict=False)


def _text(column: str) -> pl.Expr:
    return pl.col(column).str.strip_chars()


def _select(frame: pl.DataFrame, columns: dict[str, str]) -> pl.DataFrame:
    """Rename vendor columns to lake names; a column the export lacks is null."""
    exprs = []
    for lake_name, vendor_name in columns.items():
        if vendor_name in frame.columns:
            exprs.append(pl.col(vendor_name).alias(lake_name))
        else:
            exprs.append(pl.lit(None, dtype=pl.String).alias(lake_name))
    return frame.select(exprs)


def normalise_prices(raw: pl.DataFrame) -> pl.DataFrame:
    frame = _select(raw, PRICE_COLUMNS)
    numeric = [c for c in PRICE_COLUMNS if c not in ("ticker", "date", "last_updated")]
    return frame.with_columns(
        _text("ticker"),
        _date("date"),
        _date("last_updated"),
        *[_float(c) for c in numeric],
    )


def normalise_daily(raw: pl.DataFrame) -> pl.DataFrame:
    frame = _select(raw, DAILY_COLUMNS)
    return frame.with_columns(
        _text("ticker"),
        _date("date"),
        _date("last_updated"),
        (_float("marketcap") * MARKETCAP_UNIT).alias("marketcap"),
    )


def normalise_tickers(raw: pl.DataFrame) -> pl.DataFrame:
    frame = _select(raw, TICKERS_COLUMNS)
    text = ("ticker", "table", "category", "exchange", "cusips", "sector", "industry")
    return frame.with_columns(
        pl.col("permaticker").str.strip_chars().cast(pl.Int64, strict=False),
        *[_text(c) for c in text],
        (_text("is_delisted").str.to_uppercase() == TICKERS_DELISTED_TRUE).fill_null(False).alias("is_delisted"),
        _date("first_price_date"),
        _date("last_price_date"),
        _date("last_updated"),
    )


def normalise_actions(raw: pl.DataFrame) -> pl.DataFrame:
    frame = _select(raw, ACTIONS_COLUMNS).with_columns(
        _date("date"),
        _text("action").str.to_lowercase(),
        _text("ticker"),
        _float("value"),
        # A null key never joins; the lake stores "no contra" as "".
        _text("contraticker").fill_null(""),
    )
    # Sharadar ACTIONS emits one row per private-entity acquirer (`contraname`)
    # in consortium buyouts, all with `contraticker = "N/A"`. Dropping `contraname`
    # collapses those into identical rows: deduplicate exact rows across all
    # actions, and collapse consortium `acquisitionby` rows with no public
    # contra-ticker to one deterministic row (preferring non-null / largest value)
    # so `duplicate_keys` still catches genuine conflicts on splits/dividends.
    frame = frame.unique(maintain_order=True)
    consortium = (pl.col("action") == "acquisitionby") & pl.col("contraticker").str.to_uppercase().is_in(NO_CONTRA_TICKERS)
    if frame.filter(consortium).height:
        acquisitions = (
            frame.filter(consortium)
            .sort("value", descending=True, nulls_last=True, maintain_order=True)
            .unique(subset=("date", "action", "ticker", "contraticker"), keep="first", maintain_order=True)
        )
        frame = pl.concat([frame.filter(~consortium), acquisitions], how="vertical")
    return frame


def normalise_sf1(raw: pl.DataFrame) -> pl.DataFrame:
    """SF1, as-reported dimensions only (R11): MR* rows never enter the lake."""
    keys = _select(raw, SF1_KEY_COLUMNS).with_columns(
        _text("ticker"),
        _text("dimension").str.to_uppercase(),
        _date("calendar_date"),
        _date("datekey"),
        _date("reportperiod"),
        _date("last_updated"),
    )
    vendor_keys = set(SF1_KEY_COLUMNS.values())
    fields = sorted(c for c in raw.columns if c not in vendor_keys)
    values = raw.select([_float(c).alias(c) for c in fields]) if fields else None
    frame = keys if values is None else pl.concat([keys, values], how="horizontal")
    return frame.filter(pl.col("dimension").is_in(AS_REPORTED_DIMENSIONS))


NORMALISERS = {
    "sep": normalise_prices,
    "sfp": normalise_prices,
    "daily": normalise_daily,
    "sf1": normalise_sf1,
    "tickers": normalise_tickers,
    "actions": normalise_actions,
}


def resolve_permaticker(frame: pl.DataFrame, tickers: pl.DataFrame, dataset: str, date_column: str) -> tuple[pl.DataFrame, int]:
    """Map vendor (ticker, date) rows to `permaticker` through TICKERS' date ranges.

    A reused symbol has one TICKERS range per security, so the date picks the
    security and two securities never share a history (R9). A row inside a
    range resolves to it; a row outside every range resolves to the nearest one
    within `RESOLVE_GRACE_DAYS`; anything else, or an exact tie, is dropped and
    counted. Returns (resolved frame, dropped row count).
    """
    tables = RESOLVE_TABLES[dataset]
    grace = RESOLVE_GRACE_DAYS[dataset]
    ranges = (
        tickers.filter(pl.col("table").is_in(tables) & pl.col("permaticker").is_not_null())
        .group_by("permaticker", "ticker")
        .agg(
            pl.col("first_price_date").min().alias("_first"),
            pl.col("last_price_date").max().alias("_last"),
        )
    )
    rows = frame.with_row_index("_rid")
    far = dt.date(9999, 12, 31)
    candidates = rows.select("_rid", "ticker", date_column).join(ranges, on="ticker", how="inner").with_columns(
        pl.col("_first").fill_null(dt.date(1, 1, 1)),
        pl.col("_last").fill_null(far),
    )
    candidates = candidates.with_columns(
        pl.when(pl.col(date_column) < pl.col("_first"))
        .then((pl.col("_first") - pl.col(date_column)).dt.total_days())
        .when(pl.col(date_column) > pl.col("_last"))
        .then((pl.col(date_column) - pl.col("_last")).dt.total_days())
        .otherwise(0)
        .alias("_distance")
    ).filter(pl.col("_distance") <= grace)
    best = (
        candidates.with_columns(pl.col("_distance").min().over("_rid").alias("_best"))
        .filter(pl.col("_distance") == pl.col("_best"))
        .with_columns(pl.len().over("_rid").alias("_ties"))
        .filter(pl.col("_ties") == 1)
        .select("_rid", "permaticker")
    )
    resolved = rows.join(best, on="_rid", how="inner").sort("_rid").drop("_rid")
    ordered = ["permaticker"] + [c for c in resolved.columns if c != "permaticker"]
    return resolved.select(ordered), frame.height - resolved.height


def issuer_key() -> pl.Expr:
    """The company key (R12): the primary CUSIP's issuer prefix, else the permaticker."""
    issuer = (
        pl.col("cusips")
        .str.strip_chars()
        .str.split(CUSIP_SEPARATOR)
        .list.first()
        .str.slice(0, CUSIP_ISSUER_LENGTH)
    )
    return (
        pl.when(issuer.str.len_chars() == CUSIP_ISSUER_LENGTH)
        .then(pl.lit("cusip:") + issuer)
        .otherwise(pl.lit("perma:") + pl.col("permaticker").cast(pl.String))
    )
