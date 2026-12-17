"""In-house monthly Fama-French factors: MKT, SMB, HML (R16, A6).

The standard 2×3 construction, on the lake:

- **Formation** at ME(June y). Universe: common stock (TICKERS category) with a
  DAILY market cap in June y. Size = that June market cap; the breakpoint is
  the median over NYSE stocks (`sharadar.NYSE_EXCHANGES`). Small: size ≤
  breakpoint.
- **Book equity** = `equity` from the latest as-reported (ART/ARQ) SF1 row
  whose report period falls in calendar year y−1 **and whose datekey ≤
  ME(June y)** - lagged and point-in-time; latest = newest report period, then
  newest datekey. B/M = BE / market cap at ME(December y−1). BE ≤ 0 (or
  missing) leaves a stock out of the value sort and so out of all six
  portfolios; the size breakpoint still counts it.
- **Value breakpoints**: NYSE 30th/70th B/M percentiles. Low: B/M ≤ p30,
  Medium: ≤ p70, High: above.
- Percentiles are linear interpolation between order statistics (numpy's
  default, Hyndman-Fan type 7); the median is the same rule at 50%.
- **Holding** July y - June y+1. Each month's portfolio return is
  value-weighted by the previous month-end market cap; a stock with no return
  that month (gone) drops out of the weights.
- **Monthly stock return** = adjusted close at its last bar in month m over its
  last bar in month m−1, minus 1 (both months must have a bar). A stock whose
  delisting falls in month m has the delisting return (R10) compounded into
  that month's return.
- **SMB** = mean(S/L, S/M, S/H) − mean(B/L, B/M, B/H); **HML** = mean(S/H,
  B/H) − mean(S/L, B/L); **MKT** = value-weighted return of every common stock
  with a return and a previous month-end market cap, minus rf (the cash
  index's monthly return). A month with an empty portfolio has null SMB/HML.

TICKERS category and exchange are current, not historical (B1 row 8).
"""

from __future__ import annotations

import datetime as dt

import numpy as np
import polars as pl

from server.quant_worker.data.calendar import SessionCalendar, load_calendar
from server.quant_worker.data.cash import cash_returns_monthly
from server.quant_worker.data.delisting import delistings
from server.quant_worker.data.lake import LakeVersion
from server.quant_worker.data.sharadar import AS_REPORTED_DIMENSIONS, BOOK_EQUITY_FIELD, COMMON_STOCK_CATEGORIES, NYSE_EXCHANGES

SIZE_PERCENTILE = 50.0
VALUE_PERCENTILES = (30.0, 70.0)
PORTFOLIOS = ("S/L", "S/M", "S/H", "B/L", "B/M", "B/H")
FORMATION_MONTH = 6


def _month(column: str) -> pl.Expr:
    return (pl.col(column).dt.year() * 12 + pl.col(column).dt.month() - 1).alias("month")


def _month_of(day: dt.date) -> int:
    return day.year * 12 + day.month - 1


def _month_end_lookup(calendar: SessionCalendar, through: dt.date | None) -> dict[int, dt.date]:
    return {_month_of(me): me for me in calendar.month_ends() if through is None or me <= through}


def _month_end_values(lake: LakeVersion, dataset: str, column: str, alias: str, through: dt.date | None) -> pl.DataFrame:
    """(permaticker, month, `alias`): `column` on each permaticker's last row with a value in
    each month, sorted by (permaticker, month).

    Built a calendar year at a time (R116): a month never spans two years and the dataset holds
    one row per (permaticker, date), so the parts are the whole-table grouping's rows, and the
    final sort puts them in its order. Sorting the whole table at once held every price row of a
    rule universe's history in memory, its largest transient."""
    scan = lake.scan(dataset)
    if through is not None:
        scan = scan.filter(pl.col("date") <= through)
    scan = scan.filter(pl.col(column).is_not_null())

    def month_ends(rows: pl.LazyFrame) -> pl.DataFrame:
        return (
            rows.with_columns(_month("date"))
            .sort("permaticker", "date")
            .group_by("permaticker", "month", maintain_order=True)
            .agg(pl.col(column).last().alias(alias))
            .collect()
        )

    span = scan.select(pl.col("date").min().alias("lo"), pl.col("date").max().alias("hi")).collect()
    first, last = span["lo"][0], span["hi"][0]
    if first is None:
        return month_ends(scan)  # no rows: the same empty frame, with its schema
    parts = [
        month_ends(scan.filter((pl.col("date") >= dt.date(year, 1, 1)) & (pl.col("date") <= dt.date(year, 12, 31))))
        for year in range(first.year, last.year + 1)
    ]
    return pl.concat(parts).sort("permaticker", "month")


def monthly_stock_returns(lake: LakeVersion, *, through: dt.date | None = None, stress: bool = False) -> pl.DataFrame:
    """(permaticker, month, ret): month is year*12 + month−1."""
    last = (
        _month_end_values(lake, "sep", "close_adj", "price", through)
        .lazy()
        .with_columns(
            pl.col("price").shift(1).over("permaticker").alias("prev_price"),
            pl.col("month").shift(1).over("permaticker").alias("prev_month"),
        )
        .filter(pl.col("prev_month") == pl.col("month") - 1)
        .with_columns((pl.col("price") / pl.col("prev_price") - 1.0).alias("ret"))
        .select("permaticker", "month", "ret")
        .collect()
    )
    gone = delistings(lake, through or dt.date.max, stress=stress)
    if gone.height == 0:
        return last
    gone = gone.select("permaticker", _month("last_date"), "delisting_return")
    return (
        last.join(gone, on=["permaticker", "month"], how="left")
        .with_columns(((1.0 + pl.col("ret")) * (1.0 + pl.col("delisting_return").fill_null(0.0)) - 1.0).alias("ret"))
        .select("permaticker", "month", "ret")
    )


def month_end_marketcaps(lake: LakeVersion, *, through: dt.date | None = None) -> pl.DataFrame:
    """(permaticker, month, marketcap): the last DAILY market cap in each month."""
    return _month_end_values(lake, "daily", "marketcap", "marketcap", through)


def _percentile(values: list[float], q: float) -> float | None:
    return float(np.percentile(np.asarray(values, dtype=np.float64), q)) if values else None


def book_equity(lake: LakeVersion, year: int, formation: dt.date) -> pl.DataFrame:
    """(permaticker, be) for fiscal data in calendar `year`, known by `formation`."""
    if not lake.has("sf1"):
        return pl.DataFrame(schema={"permaticker": pl.Int64, "be": pl.Float64})
    return (
        lake.scan("sf1")
        .filter(
            pl.col("dimension").is_in(AS_REPORTED_DIMENSIONS)
            & (pl.col("reportperiod").dt.year() == year)
            & (pl.col("datekey") <= formation)
        )
        .sort("permaticker", "reportperiod", "datekey", "dimension")
        .group_by("permaticker", maintain_order=True)
        .agg(pl.col(BOOK_EQUITY_FIELD).last().alias("be"))
        .collect()
    )


def _formation(lake: LakeVersion, year: int, month_ends: dict[int, dt.date], caps: pl.DataFrame, stocks: pl.DataFrame):
    """The June-`year` formation frame (size, B/M per stock) and its NYSE
    breakpoints; None when ME(June `year`) is not in the calendar."""
    june, december = year * 12 + FORMATION_MONTH - 1, (year - 1) * 12 + 11
    formation = month_ends.get(june)
    if formation is None:
        return None
    size = caps.filter(pl.col("month") == june).select("permaticker", pl.col("marketcap").alias("size"))
    dec = caps.filter(pl.col("month") == december).select("permaticker", pl.col("marketcap").alias("me_dec"))
    frame = (
        stocks.join(size, on="permaticker", how="inner")
        .join(dec, on="permaticker", how="left")
        .join(book_equity(lake, year - 1, formation), on="permaticker", how="left")
        .with_columns(
            pl.when((pl.col("be") > 0) & (pl.col("me_dec") > 0)).then(pl.col("be") / pl.col("me_dec")).otherwise(None).alias("bm")
        )
    )
    nyse = frame.filter(pl.col("nyse"))
    nyse_bm = nyse["bm"].drop_nulls().to_list()
    points = {
        "size": _percentile(nyse["size"].to_list(), SIZE_PERCENTILE),
        "bm_low": _percentile(nyse_bm, VALUE_PERCENTILES[0]),
        "bm_high": _percentile(nyse_bm, VALUE_PERCENTILES[1]),
    }
    return frame, points


def form_portfolios(lake: LakeVersion, year: int, month_ends: dict[int, dt.date], caps: pl.DataFrame, stocks: pl.DataFrame) -> pl.DataFrame | None:
    """(permaticker, portfolio) formed at ME(June `year`); None if that month is absent."""
    formed = _formation(lake, year, month_ends, caps, stocks)
    if formed is None:
        return None
    frame, points = formed
    if points["size"] is None or points["bm_low"] is None:
        return frame.head(0).select("permaticker", pl.lit("").alias("portfolio"))
    size_bp, low_bp, high_bp = points["size"], points["bm_low"], points["bm_high"]
    return (
        frame.filter(pl.col("bm").is_not_null())
        .with_columns(
            (
                pl.when(pl.col("size") <= size_bp).then(pl.lit("S")).otherwise(pl.lit("B"))
                + pl.lit("/")
                + pl.when(pl.col("bm") <= low_bp).then(pl.lit("L")).when(pl.col("bm") <= high_bp).then(pl.lit("M")).otherwise(pl.lit("H"))
            ).alias("portfolio")
        )
        .select("permaticker", "portfolio")
    )


def breakpoints(lake: LakeVersion, year: int, *, calendar: SessionCalendar | None = None) -> dict[str, float | None]:
    """The June-`year` NYSE breakpoints (size median, B/M p30 and p70)."""
    cal = calendar if calendar is not None else load_calendar(lake)
    month_ends = _month_end_lookup(cal, None)
    formation = month_ends.get(year * 12 + FORMATION_MONTH - 1)
    formed = _formation(lake, year, month_ends, month_end_marketcaps(lake, through=formation), _common_stocks(lake))
    return {"size": None, "bm_low": None, "bm_high": None} if formed is None else formed[1]


def _common_stocks(lake: LakeVersion) -> pl.DataFrame:
    return (
        lake.scan("tickers")
        .filter((pl.col("table") == "SEP") & pl.col("category").is_in(sorted(COMMON_STOCK_CATEGORIES)))
        .select("permaticker", pl.col("exchange").is_in(sorted(NYSE_EXCHANGES)).fill_null(False).alias("nyse"))
        .unique("permaticker", keep="first")
        .collect()
    )


def _vw(frame: pl.DataFrame) -> float | None:
    if frame.height == 0:
        return None
    weights = frame["weight"].to_numpy()
    total = weights.sum()
    return None if total <= 0 else float((weights * frame["ret"].to_numpy()).sum() / total)


def ff_factors_monthly(
    lake: LakeVersion,
    *,
    through: dt.date | None = None,
    stress: bool = False,
    calendar: SessionCalendar | None = None,
) -> pl.DataFrame:
    """(month_end, mkt, smb, hml, rf) for every month with a return, ≤ `through`.

    Reads nothing dated after `through`. `stress` uses the −50% delisting
    return (R10).
    """
    schema = {"month_end": pl.Date, "mkt": pl.Float64, "smb": pl.Float64, "hml": pl.Float64, "rf": pl.Float64}
    if not (lake.has("sep") and lake.has("daily") and lake.has("tickers")):
        return pl.DataFrame(schema=schema)
    cal = calendar if calendar is not None else load_calendar(lake)
    month_ends = _month_end_lookup(cal, through)
    stocks = _common_stocks(lake)
    caps = month_end_marketcaps(lake, through=through)
    returns = monthly_stock_returns(lake, through=through, stress=stress).join(stocks.select("permaticker"), on="permaticker", how="inner")
    prev_caps = caps.select("permaticker", (pl.col("month") + 1).alias("month"), pl.col("marketcap").alias("weight"))
    weighted = returns.join(prev_caps, on=["permaticker", "month"], how="inner").filter(pl.col("weight") > 0)
    rf = {_month_of(row[0]): row[1] for row in cash_returns_monthly(lake, through, calendar=cal).iter_rows()}

    formed: dict[int, pl.DataFrame | None] = {}
    rows = []
    for month in sorted(set(weighted["month"].to_list())):
        if month not in month_ends:
            continue
        month_rows = weighted.filter(pl.col("month") == month)
        market = _vw(month_rows)
        year = month // 12 if month % 12 + 1 > FORMATION_MONTH else month // 12 - 1
        if year not in formed:
            formed[year] = form_portfolios(lake, year, month_ends, caps, stocks)
        smb = hml = None
        members = formed[year]
        if members is not None and members.height:
            legs = month_rows.join(members, on="permaticker", how="inner")
            vw = {p: _vw(legs.filter(pl.col("portfolio") == p)) for p in PORTFOLIOS}
            if all(v is not None for v in vw.values()):
                smb = (vw["S/L"] + vw["S/M"] + vw["S/H"]) / 3.0 - (vw["B/L"] + vw["B/M"] + vw["B/H"]) / 3.0
                hml = (vw["S/H"] + vw["B/H"]) / 2.0 - (vw["S/L"] + vw["B/L"]) / 2.0
        month_rf = rf.get(month)
        mkt = None if market is None or month_rf is None else market - month_rf
        rows.append((month_ends[month], mkt, smb, hml, month_rf))
    return pl.DataFrame(rows, schema=schema, orient="row")
