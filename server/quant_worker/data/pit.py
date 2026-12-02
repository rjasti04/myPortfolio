"""Point-in-time helpers (§5, A0, A4). Every one is keyed on `permaticker` (R9)
and reads nothing dated after `t`.

All are synchronous and CPU-bound: async callers run them through
`asyncio.to_thread`. Each takes an optional `calendar` so a caller looping
over many dates builds it once.

Two deliberate simplifications, both conservative:
- a session in a 63-session window on which a security has no bar counts as
  zero dollar volume, so a security needs bars on most of the window before
  its median clears a liquidity floor (a fresh IPO waits about 32 sessions);
- TICKERS' category, exchange and sector are the vendor's current values, not
  point-in-time (B1 row 8). Delisting status is taken point-in-time from the
  last price date: a security is delisted at `t` when the vendor marks it
  delisted and its last price date is on or before `t` (A0 `DELISTED`).
"""

from __future__ import annotations

import datetime as dt
from collections.abc import Iterable, Sequence

import polars as pl

from server.quant_worker.data.calendar import SessionCalendar, load_calendar
from server.quant_worker.data.lake import LakeVersion
from server.quant_worker.data.sharadar import AS_REPORTED_DIMENSIONS, COMMON_STOCK_CATEGORIES, issuer_key

ADV_WINDOW = 63
ETF_MIN_SESSIONS = 252
ETF_ADV_MIN = 5e6


def _calendar(lake: LakeVersion, calendar: SessionCalendar | None) -> SessionCalendar:
    return calendar if calendar is not None else load_calendar(lake)


def _months_before(t: dt.date, months: int) -> dt.date:
    index = t.year * 12 + (t.month - 1) - months
    year, month = divmod(index, 12)
    month += 1
    nxt = dt.date(year + (month == 12), month % 12 + 1, 1)
    return dt.date(year, month, min(t.day, (nxt - dt.timedelta(days=1)).day))


def delisted_at(t: dt.date) -> pl.Expr:
    """TICKERS rows delisted on or before `t` (A0)."""
    return pl.col("is_delisted") & pl.col("last_price_date").is_not_null() & (pl.col("last_price_date") <= t)


def prices_asof(
    lake: LakeVersion,
    t: dt.date,
    *,
    dataset: str = "sep",
    columns: Sequence[str] = ("close_adj", "close_unadj", "close", "volume"),
    sessions: int | None = None,
    permatickers: Iterable[int] | None = None,
    calendar: SessionCalendar | None = None,
) -> pl.DataFrame:
    """Bars dated ≤ t (the last `sessions` sessions if given), long format."""
    frame = lake.scan(dataset).filter(pl.col("date") <= t)
    if sessions is not None:
        window = _calendar(lake, calendar).window(t, sessions)
        if not window:
            return frame.head(0).select("permaticker", "date", *columns).collect()
        frame = frame.filter(pl.col("date") >= window[0])
    if permatickers is not None:
        frame = frame.filter(pl.col("permaticker").is_in(list(permatickers)))
    return frame.select("permaticker", "date", *columns).sort("permaticker", "date").collect()


def total_return_index(
    lake: LakeVersion,
    t: dt.date,
    *,
    dataset: str = "sep",
    start: dt.date | None = None,
    permatickers: Iterable[int] | None = None,
) -> pl.DataFrame:
    """Adjusted-close total-return index per permaticker, 1.0 at each one's
    first bar in [start, t]. `close_adj` already reinvests dividends; the
    delisting return is applied at close-out (`delisting.delistings`)."""
    frame = lake.scan(dataset).filter(pl.col("date") <= t)
    if start is not None:
        frame = frame.filter(pl.col("date") >= start)
    if permatickers is not None:
        frame = frame.filter(pl.col("permaticker").is_in(list(permatickers)))
    return (
        frame.select("permaticker", "date", "close_adj")
        .sort("permaticker", "date")
        .with_columns((pl.col("close_adj") / pl.col("close_adj").first().over("permaticker")).alias("tri"))
        .select("permaticker", "date", "tri")
        .collect()
    )


def median_dollar_volume(
    lake: LakeVersion,
    t: dt.date,
    *,
    dataset: str = "sep",
    window: int = ADV_WINDOW,
    calendar: SessionCalendar | None = None,
) -> pl.DataFrame:
    """Median of close × volume over the last `window` sessions ≤ t, a missing
    bar counting as 0. `close` and `volume` are both split-adjusted, so their
    product is the dollar amount traded (sharadar.PRICE_COLUMNS)."""
    sessions = _calendar(lake, calendar).window(t, window)
    schema = {"permaticker": pl.Int64, "median_dollar_volume": pl.Float64}
    if not sessions:
        return pl.DataFrame(schema=schema)
    bars = (
        lake.scan(dataset)
        .filter((pl.col("date") >= sessions[0]) & (pl.col("date") <= t))
        .select("permaticker", "date", (pl.col("close") * pl.col("volume")).fill_null(0.0).alias("dv"))
        .collect()
    )
    if bars.height == 0:
        return pl.DataFrame(schema=schema)
    grid = bars.select("permaticker").unique().join(pl.DataFrame({"date": list(sessions)}), how="cross")
    return (
        grid.join(bars, on=["permaticker", "date"], how="left")
        .with_columns(pl.col("dv").fill_null(0.0))
        .group_by("permaticker")
        .agg(pl.col("dv").median().alias("median_dollar_volume"))
        .sort("permaticker")
    )


def fundamentals_asof(
    lake: LakeVersion,
    t: dt.date,
    lag: int = 3,
    max_age_months: int = 15,
    dimension: str = "ART",
    *,
    calendar: SessionCalendar | None = None,
) -> pl.DataFrame:
    """The latest as-reported row per permaticker usable at `t` (R11).

    Usable: `dimension` is ART or ARQ (an MR* row is never returned, even if
    one is stored), `datekey ≤ session(t − lag)` on the session calendar, and
    `reportperiod ≥ t − max_age_months`. Latest = newest datekey, then newest
    report period.
    """
    if dimension not in AS_REPORTED_DIMENSIONS:
        raise ValueError(f"dimension must be one of {AS_REPORTED_DIMENSIONS}; MR* dimensions carry restatements")
    if lag < 0:
        raise ValueError("lag must be ≥ 0 sessions")
    if not lake.has("sf1"):
        return pl.DataFrame()
    cutoff = _calendar(lake, calendar).shift(t, -lag)
    if cutoff is None:
        return lake.scan("sf1").head(0).collect()
    oldest_period = _months_before(t, max_age_months)
    return (
        lake.scan("sf1")
        .filter(
            (pl.col("dimension") == dimension)
            & pl.col("dimension").is_in(AS_REPORTED_DIMENSIONS)
            & (pl.col("datekey") <= cutoff)
            & (pl.col("reportperiod") >= oldest_period)
        )
        .sort("permaticker", "datekey", "reportperiod")
        .group_by("permaticker", maintain_order=True)
        .last()
        .sort("permaticker")
        .collect()
    )


def marketcap_asof(lake: LakeVersion, t: dt.date) -> pl.DataFrame:
    """DAILY market cap (USD) per permaticker from its latest row dated ≤ t."""
    return (
        lake.scan("daily")
        .filter((pl.col("date") <= t) & pl.col("marketcap").is_not_null())
        .sort("permaticker", "date")
        .group_by("permaticker", maintain_order=True)
        .agg(pl.col("date").last().alias("marketcap_date"), pl.col("marketcap").last())
        .collect()
    )


def _last_bars(lake: LakeVersion, dataset: str, t: dt.date, since: dt.date) -> pl.DataFrame:
    return (
        lake.scan(dataset)
        .filter((pl.col("date") <= t) & (pl.col("date") >= since))
        .sort("permaticker", "date")
        .group_by("permaticker", maintain_order=True)
        .agg(pl.col("date").last().alias("last_bar"), pl.col("close_unadj").last())
        .collect()
    )


def universe_asof(
    lake: LakeVersion,
    t: dt.date,
    *,
    n_top: int = 1000,
    price_min: float = 5.0,
    adv_min: float = 5e6,
    holdings: Iterable[int] = (),
    buffer_rank: int = 1100,
    calendar: SessionCalendar | None = None,
) -> pl.DataFrame:
    """`Uv` at `t` (A4, R12), ranked by market cap.

    Rules, in order: common stock (TICKERS category); not delisted at `t`; a
    bar within the last 63 sessions; unadjusted close (latest ≤ t) ≥
    `price_min`; 63-session median dollar volume ≥ `adv_min`; one share class
    per company (issuer = primary CUSIP's first 6 characters, else the
    permaticker), keeping the most liquid, ties to the lower permaticker; a
    DAILY market cap as of `t`; then rank by market cap (desc, ties to the
    lower permaticker) and keep rank ≤ `n_top`, or ≤ `buffer_rank` for a
    current holding. Ranking follows the filters, so `n_top` names come back
    whenever that many qualify.
    """
    cal = _calendar(lake, calendar)
    window = cal.window(t, ADV_WINDOW)
    columns = {
        "permaticker": pl.Int64, "ticker": pl.String, "company": pl.String, "marketcap": pl.Float64,
        "mcap_rank": pl.UInt32, "median_dollar_volume": pl.Float64, "close_unadj": pl.Float64,
        "sector": pl.String, "industry": pl.String, "held": pl.Boolean,
    }
    if not window or not (lake.has("tickers") and lake.has("sep") and lake.has("daily")):
        return pl.DataFrame(schema=columns)
    securities = (
        lake.scan("tickers")
        .filter(pl.col("table") == "SEP")
        .filter(pl.col("category").is_in(sorted(COMMON_STOCK_CATEGORIES)))
        .filter(~delisted_at(t))
        .with_columns(issuer_key().alias("company"))
        .select("permaticker", "ticker", "company", "sector", "industry")
        .unique("permaticker", keep="first")
        .collect()
    )
    held = sorted({int(h) for h in holdings})
    frame = (
        securities.join(_last_bars(lake, "sep", t, window[0]), on="permaticker", how="inner")
        .join(median_dollar_volume(lake, t, calendar=cal), on="permaticker", how="inner")
        .filter((pl.col("close_unadj") >= price_min) & (pl.col("median_dollar_volume") >= adv_min))
        .sort(["company", "median_dollar_volume", "permaticker"], descending=[False, True, False])
        .unique("company", keep="first", maintain_order=True)
        .join(marketcap_asof(lake, t).select("permaticker", "marketcap"), on="permaticker", how="inner")
        .sort(["marketcap", "permaticker"], descending=[True, False])
        .with_row_index("mcap_rank", offset=1)
        .with_columns(pl.col("permaticker").is_in(held).alias("held"))
    )
    keep = (pl.col("mcap_rank") <= n_top) | (pl.col("held") & (pl.col("mcap_rank") <= buffer_rank))
    return frame.filter(keep).select(list(columns))


def etf_eligible(
    lake: LakeVersion,
    t: dt.date,
    *,
    min_sessions: int = ETF_MIN_SESSIONS,
    adv_min: float = ETF_ADV_MIN,
    calendar: SessionCalendar | None = None,
) -> pl.DataFrame:
    """SFP funds usable at `t` (R13, B1 row 5): at least `min_sessions`
    sessions since inception (its first bar), 63-session median dollar volume
    ≥ `adv_min`, and not delisted at `t`."""
    schema = {"permaticker": pl.Int64, "inception": pl.Date, "sessions_since_inception": pl.Int64, "median_dollar_volume": pl.Float64}
    if not lake.has("sfp"):
        return pl.DataFrame(schema=schema)
    cal = _calendar(lake, calendar)
    inception = (
        lake.scan("sfp").filter(pl.col("date") <= t).group_by("permaticker").agg(pl.col("date").min().alias("inception")).collect()
    )
    if inception.height == 0:
        return pl.DataFrame(schema=schema)
    ages = [cal.sessions_since(d, t) for d in inception["inception"].to_list()]
    frame = inception.with_columns(pl.Series("sessions_since_inception", ages, dtype=pl.Int64))
    if lake.has("tickers"):
        gone = lake.scan("tickers").filter((pl.col("table") == "SFP") & delisted_at(t)).select("permaticker").collect()
        frame = frame.join(gone, on="permaticker", how="anti")
    return (
        frame.join(median_dollar_volume(lake, t, dataset="sfp", calendar=cal), on="permaticker", how="inner")
        .filter((pl.col("sessions_since_inception") >= min_sessions) & (pl.col("median_dollar_volume") >= adv_min))
        .select(list(schema))
        .sort("permaticker")
    )
