"""The cash series (R14, §5, B1 row 23): 3-month T-bill spliced onto BIL.

`C[t]` is BIL's adjusted close (A0), but BIL starts in 2007. Before its first
session the index compounds the 3-month T-bill the operator loads once
(`ingest --tbill <csv>`, FRED `DTB3`); from BIL's first session on it
chain-links BIL's adjusted close. The BIL leg is scaled to the T-bill leg's
value on BIL's first session, so the index has no jump at the splice.

Day count: ACT/360 simple accrual per session interval, at the rate observed on
or before the interval's start (`DTB3` is a discount-basis annual rate in
percent; money-market ACT/360 is its native basis). Growth over
[s_{i-1}, s_i] = 1 + rate(s_{i-1}) / 100 × days(s_{i-1}, s_i) / 360.
"""

from __future__ import annotations

import bisect
import datetime as dt
from pathlib import Path

import polars as pl

from server.quant_worker.data.calendar import SessionCalendar, load_calendar
from server.quant_worker.data.lake import LakeVersion
from server.quant_worker.data.sharadar import CASH_ETF_TICKER

DAY_COUNT_BASIS = 360.0
TBILL_DATE_COLUMNS = ("observation_date", "DATE")
TBILL_RATE_COLUMN = "DTB3"
TBILL_MISSING = "."
TBILL_MAX_BYTES = 16 * 1024 * 1024


def parse_tbill_csv(path: Path) -> pl.DataFrame:
    """FRED `DTB3` CSV → (date, rate_pct). `.` rows (holidays) are dropped."""
    path = Path(path)
    if path.stat().st_size > TBILL_MAX_BYTES:
        raise ValueError("T-bill CSV is larger than expected")
    raw = pl.read_csv(path, infer_schema=False)
    date_column = next((c for c in TBILL_DATE_COLUMNS if c in raw.columns), None)
    if date_column is None or TBILL_RATE_COLUMN not in raw.columns:
        raise ValueError(f"T-bill CSV needs a date column ({' or '.join(TBILL_DATE_COLUMNS)}) and {TBILL_RATE_COLUMN}")
    frame = raw.select(
        pl.col(date_column).str.strip_chars().str.to_date("%Y-%m-%d", strict=False).alias("date"),
        pl.col(TBILL_RATE_COLUMN).str.strip_chars().alias("_rate"),
    )
    frame = frame.filter(pl.col("_rate") != TBILL_MISSING).with_columns(
        pl.col("_rate").cast(pl.Float64, strict=False).alias("rate_pct")
    )
    bad = frame.filter(pl.col("date").is_null() | pl.col("rate_pct").is_null()).height
    if bad:
        raise ValueError(f"T-bill CSV has {bad} unreadable rows")
    return frame.select("date", "rate_pct").sort("date")


def cash_permaticker(lake: LakeVersion) -> int | None:
    """BIL's permaticker: the live SFP row with that ticker, else the newest."""
    if not lake.has("tickers"):
        return None
    rows = (
        lake.scan("tickers")
        .filter((pl.col("table") == "SFP") & (pl.col("ticker") == CASH_ETF_TICKER))
        .sort(["is_delisted", "first_price_date"], descending=[False, True], nulls_last=True)
        .collect()
    )
    return None if rows.height == 0 else int(rows["permaticker"][0])


def cash_index(lake: LakeVersion, t: dt.date | None = None, *, calendar: SessionCalendar | None = None) -> pl.DataFrame:
    """(date, index, source) over the session calendar up to `t`; source is
    `tbill` or `bil`. Starts at 1.0 on the first session the T-bill (or, with
    no T-bill, BIL) covers."""
    schema = {"date": pl.Date, "index": pl.Float64, "source": pl.String}
    cal = calendar if calendar is not None else load_calendar(lake)
    sessions = [s for s in cal.sessions if t is None or s <= t]
    rate_dates: list[dt.date] = []
    rates: list[float] = []
    if lake.has("tbill"):
        tbill = lake.read("tbill").sort("date")
        rate_dates, rates = tbill["date"].to_list(), tbill["rate_pct"].to_list()
    bil: dict[dt.date, float] = {}
    permaticker = cash_permaticker(lake)
    if permaticker is not None and lake.has("sfp"):
        bars = lake.scan("sfp").filter(pl.col("permaticker") == permaticker).select("date", "close_adj").collect()
        bil = {d: p for d, p in bars.iter_rows() if p is not None and p > 0 and (t is None or d <= t)}
    bil_start = min(bil) if bil else None

    def rate_on(day: dt.date) -> float | None:
        i = bisect.bisect_right(rate_dates, day) - 1
        return rates[i] if i >= 0 else None

    out_dates: list[dt.date] = []
    out_index: list[float] = []
    out_source: list[str] = []
    level: float | None = None
    previous: dt.date | None = None
    bil_anchor: tuple[float, float] | None = None  # (index level, BIL price) at the splice
    bil_dates = sorted(bil)
    for session in sessions:
        if bil_start is not None and session >= bil_start:
            # As-of: a session without a BIL bar carries the last price.
            last_bil_price = bil[bil_dates[bisect.bisect_right(bil_dates, session) - 1]]
            if bil_anchor is None:
                if level is not None and previous is not None:
                    level = _accrue(level, rate_on(previous), previous, session)
                bil_anchor = (level if level is not None else 1.0, last_bil_price)
            level = bil_anchor[0] * last_bil_price / bil_anchor[1]
            source = "bil"
        else:
            if level is None:
                if rate_on(session) is None:
                    continue
                level = 1.0
            else:
                level = _accrue(level, rate_on(previous), previous, session)
            source = "tbill"
        out_dates.append(session)
        out_index.append(level)
        out_source.append(source)
        previous = session
    return pl.DataFrame({"date": out_dates, "index": out_index, "source": out_source}, schema=schema)


def _accrue(level: float, rate_pct: float | None, start: dt.date, end: dt.date) -> float:
    if rate_pct is None:
        return level
    return level * (1.0 + rate_pct / 100.0 * (end - start).days / DAY_COUNT_BASIS)


def cash_returns_monthly(lake: LakeVersion, t: dt.date | None = None, *, calendar: SessionCalendar | None = None) -> pl.DataFrame:
    """(month_end, rf): the cash index's return from ME(m−1) to ME(m)."""
    index = cash_index(lake, t, calendar=calendar)
    return (
        index.with_columns(pl.col("date").dt.strftime("%Y-%m").alias("_month"))
        .group_by("_month", maintain_order=True)
        .agg(pl.col("date").last().alias("month_end"), pl.col("index").last())
        .with_columns((pl.col("index") / pl.col("index").shift(1) - 1.0).alias("rf"))
        .filter(pl.col("rf").is_not_null())
        .select("month_end", "rf")
    )
