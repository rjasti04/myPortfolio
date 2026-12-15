"""Build a `catalog.context.Panel` from the lake (intent §5, A0, A4, A6; R9-R16 as inputs to R21-R27).

One dense session × symbol panel per backtest job, read once:

- **Sessions**: the lake's calendar (`data.calendar.load_calendar`) within
  [start, end].
- **Columns**, keyed by `permaticker` (R9): the requested tickers in the order
  given (a ticker resolves to its live TICKERS row, else the newest), then -
  for a rule universe - every common stock with a bar in the window, ordered
  by permaticker. A ticker that names several columns (a reused symbol) keeps
  the plain ticker for its live security and becomes `TICKER.<permaticker>`
  for the others, so `Panel.column` stays unambiguous.
- **Prices** from SEP (stocks) or SFP (funds): P = `close_adj`, U =
  `close_unadj`, shares `volume`, and `close_split` = `close` (split- but not
  dividend-adjusted: × volume is the dollars traded, R103); open, high and low
  are put on P's basis by the day's `close_adj / close` factor.
- **Cash** C = `data.cash.cash_index` (T-bill spliced onto BIL), carried
  forward over a missing session and back-filled flat before its first value;
  all ones when the lake has no cash series.
- **Delistings**: `delist_idx` = the column's last bar in the panel when
  TICKERS marks it delisted with a last price date ≤ `end` (−1 if that bar is
  before the panel), reasons from `data.delisting.delistings` (ACTIONS ≤ end).
- **Stocks**: DAILY market cap (dollars); `common_stock` from the TICKERS
  category; `primary_class` = per company (issuer key, `sharadar.issuer_key`)
  the class with the highest 63-session median dollar volume (a missing bar
  counting as 0, ties to the lower permaticker - `data.pit.universe_asof`'s
  rule); a single-class company and every fund are always primary. Windows
  near the panel's start use the panel's sessions only.
- **Fundamentals**: SF1 ART rows → `FundamentalsTable`; `available_idx` is the
  first session on or after `datekey`, counted from the panel's first session
  on the full calendar (negative = available before the panel starts), so
  `available_idx <= t - lag` is exactly `datekey <= session(t - lag)` (R11's
  `fundamentals_asof`).
- **Factors**: `data.factors.ff_factors_monthly` through `end`, at each month
  end that is a panel session (A6).
- `cache["mcap_rank"]`: each stock's market-cap rank among *all* common stocks
  that session (the cost table's tiers, `costs.py`), not only the panel's.

Sector and category are the vendor's current labels (B1 row 8). Polars here,
NumPy out; nothing in the simulator reads the lake.
"""

from __future__ import annotations

import datetime as dt
from collections.abc import Mapping, Sequence
from typing import Optional

import numpy as np
import polars as pl

from server.quant_worker.catalog.context import ASSET_CLASSES, NEVER, SF1_FIELDS, FundamentalsTable, Panel
from server.quant_worker.data.calendar import SessionCalendar, load_calendar
from server.quant_worker.data.cash import cash_index
from server.quant_worker.data.delisting import delistings
from server.quant_worker.data.factors import ff_factors_monthly
from server.quant_worker.data.lake import LakeVersion
from server.quant_worker.data.sharadar import CASH_ETF_TICKER, COMMON_STOCK_CATEGORIES, issuer_key
from server.quant_worker.engine.scratch import Scratch, empty as scratch_empty, full as scratch_full

PRICE_TABLES = ("SEP", "SFP")
SF1_DIMENSION = "ART"
PRIMARY_CLASS_WINDOW = 63


def _days(series: pl.Series) -> np.ndarray:
    return np.asarray(series.to_numpy(), dtype="datetime64[D]")


def _securities(lake: LakeVersion) -> pl.DataFrame:
    """One TICKERS row per permaticker (a price table's row over SF1's), with the company key."""
    if not lake.has("tickers"):
        raise ValueError("the lake has no TICKERS dataset")
    return (
        lake.scan("tickers")
        .with_columns(
            pl.col("table").is_in(list(PRICE_TABLES)).not_().alias("_secondary"),
            issuer_key().alias("company"),
        )
        .sort(["permaticker", "_secondary", "table"])
        .unique("permaticker", keep="first", maintain_order=True)
        .drop("_secondary")
        .collect()
    )


def _resolve(securities: pl.DataFrame, ticker: str) -> int:
    rows = (
        securities.filter((pl.col("ticker") == ticker) & pl.col("table").is_in(list(PRICE_TABLES)))
        .sort(["is_delisted", "first_price_date"], descending=[False, True], nulls_last=True)
    )
    if rows.height == 0:
        raise ValueError(f"unknown ticker {ticker!r}")
    return int(rows["permaticker"][0])


def _columns_of(perms: Sequence[int], values: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """For each permaticker in `values`: whether it is a panel column, and which (vectorised)."""
    perm_arr = np.asarray(perms, dtype=np.int64)
    order = np.argsort(perm_arr)
    ordered = perm_arr[order]
    values = np.asarray(values, dtype=np.int64)
    pos = np.searchsorted(ordered, values)
    found = (pos < ordered.size) & (ordered[np.minimum(pos, ordered.size - 1)] == values)
    return found, order[pos[found]]


def _session_rows(dates: np.ndarray, sessions: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Row index of each date and whether it is a panel session."""
    rows = np.searchsorted(sessions, dates)
    inside = (rows < sessions.size) & (sessions[np.minimum(rows, sessions.size - 1)] == dates)
    return rows, inside


def _years(first: dt.date, last: dt.date):
    """[first, last] cut at calendar years: the lake's partitions, and a bounded slice of rows."""
    for year in range(first.year, last.year + 1):
        yield max(first, dt.date(year, 1, 1)), min(last, dt.date(year, 12, 31))


def _scatter_bars(lake: LakeVersion, dataset: str, wanted: list[int], perms: Sequence[int], sessions: np.ndarray,
                  first: dt.date, last: dt.date, arrays: dict[str, np.ndarray]) -> None:
    """Write `dataset`'s bars for `wanted` straight into the preallocated `arrays`, a year at a
    time (R116): no whole-window bar frame and no second (T, N) copy per column. The lake holds one
    row per (permaticker, date), so the order of the writes cannot change a value."""
    for lo, hi in _years(first, last):
        bars = (
            lake.scan(dataset)
            .filter((pl.col("date") >= lo) & (pl.col("date") <= hi) & pl.col("permaticker").is_in(wanted))
            .select("permaticker", "date", *arrays)
            .collect()
        )
        if bars.height == 0:
            continue
        rows, inside = _session_rows(_days(bars["date"]), sessions)
        found, cols = _columns_of(perms, bars["permaticker"].to_numpy()[inside])
        rows = rows[inside][found]
        for name, out in arrays.items():
            out[rows, cols] = bars[name].cast(pl.Float64).to_numpy().astype(np.float64)[inside][found]
        del bars


def _trailing_median_zero(dv: np.ndarray, window: int) -> np.ndarray:
    """Median over the last `window` rows (inclusive), a missing value counting as 0."""
    x = np.nan_to_num(dv, nan=0.0)
    padded = np.vstack([np.zeros((window - 1, x.shape[1])), x])
    view = np.lib.stride_tricks.sliding_window_view(padded, window, axis=0)  # (T, k, window)
    rows = np.minimum(np.arange(1, x.shape[0] + 1), window)
    out = np.empty(x.shape)
    for t in range(x.shape[0]):  # only multi-class companies come here: a few columns
        out[t] = np.median(view[t, :, window - rows[t]:], axis=-1)
    return out


def build_panel(
    lake: LakeVersion,
    *,
    start: dt.date,
    end: dt.date,
    tickers: Optional[Sequence[str]] = None,
    rule_universe: bool = False,
    asset_classes: Optional[Mapping[str, str]] = None,
    with_factors: Optional[bool] = None,
    delisting_stress: bool = False,
    snapshot_id: Optional[str] = None,
    calendar: Optional[SessionCalendar] = None,
    scratch: Optional[Scratch] = None,
) -> Panel:
    """The panel for sessions in [start, end]: `tickers` (a list deployment), every common
    stock (`rule_universe`), or both. `asset_classes` maps a ticker to one of
    `ASSET_CLASSES` (default "equity"; BIL "cash"). `with_factors` (default: whenever
    the panel has a stock) computes the monthly factors; `delisting_stress` passes
    the −50% delisting return to them. With a `scratch` (a job's, `engine.scratch`) the
    wide arrays are file-backed, the same values (R116); the panel keeps it for its memos."""
    cal = calendar if calendar is not None else load_calendar(lake)
    full = np.array(cal.sessions, dtype="datetime64[D]")
    lo, hi = np.searchsorted(full, np.datetime64(start, "D")), np.searchsorted(full, np.datetime64(end, "D"), side="right")
    sessions = full[lo:hi]
    if sessions.size == 0:
        raise ValueError(f"no sessions between {start} and {end}")
    n_t = int(sessions.size)
    first, last = sessions[0].astype(dt.date), sessions[-1].astype(dt.date)

    securities = _securities(lake)
    perms: list[int] = []
    for ticker in tickers or ():
        perm = _resolve(securities, ticker)
        if perm not in perms:
            perms.append(perm)
    if rule_universe and lake.has("sep"):
        common = securities.filter((pl.col("table") == "SEP") & pl.col("category").is_in(sorted(COMMON_STOCK_CATEGORIES)))
        traded = (
            lake.scan("sep").filter((pl.col("date") >= first) & (pl.col("date") <= last))
            .select("permaticker").unique().collect()
        )
        extra = sorted(set(common["permaticker"].to_list()) & set(traded["permaticker"].to_list()) - set(perms))
        perms.extend(int(p) for p in extra)
    if not perms:
        raise ValueError("the panel has no columns: give tickers or a rule universe")
    n_s = len(perms)
    col_index = {p: k for k, p in enumerate(perms)}
    info = securities.filter(pl.col("permaticker").is_in(perms))
    by_perm = {row["permaticker"]: row for row in info.iter_rows(named=True)}
    is_etf = np.array([by_perm[p]["table"] == "SFP" for p in perms], dtype=bool)

    # --- prices ---
    shape = (n_t, n_s)
    arrays = {name: scratch_full(scratch, shape, np.nan)
              for name in ("open", "high", "low", "close", "volume", "close_adj", "close_unadj")}
    for dataset, mask in (("sep", ~is_etf), ("sfp", is_etf)):
        wanted = [p for p, m in zip(perms, mask, strict=True) if m]
        if wanted and lake.has(dataset):
            _scatter_bars(lake, dataset, wanted, perms, sessions, first, last, arrays)
    # Open, high and low onto P's basis in place (R116): the same products, no new arrays.
    factor = scratch_empty(scratch, shape)
    with np.errstate(invalid="ignore", divide="ignore"):
        np.divide(arrays["close_adj"], arrays["close"], out=factor)
    factor[~(np.isfinite(factor) & (factor > 0))] = np.nan
    for name in ("open", "high", "low"):
        np.multiply(arrays[name], factor, out=arrays[name])
    del factor
    close = arrays["close_adj"]

    # --- cash ---
    cash = np.full(n_t, np.nan)
    index = cash_index(lake, last, calendar=cal)
    if index.height:
        rows, inside = _session_rows(_days(index["date"]), sessions)
        cash[rows[inside]] = index["index"].to_numpy()[inside]
    valid = np.isfinite(cash)
    if valid.any():
        carried = np.maximum.accumulate(np.where(valid, np.arange(n_t), -1))
        cash = np.where(carried >= 0, cash[np.maximum(carried, 0)], cash[np.argmax(valid)])
    else:
        cash = np.ones(n_t)

    # --- delistings ---
    delist_idx = np.full(n_s, NEVER, dtype=np.int64)
    reasons: list[Optional[str]] = [None] * n_s
    gone = {}
    for dataset in ("sep", "sfp"):
        if lake.has(dataset):
            for row in delistings(lake, last, dataset=dataset).iter_rows(named=True):
                gone[row["permaticker"]] = row["reason"]
    have_bar = ~np.isnan(close)
    for k, perm in enumerate(perms):
        row = by_perm[perm]
        last_date = row.get("last_price_date")
        if row.get("is_delisted") and last_date is not None and last_date <= last:
            bars_k = np.nonzero(have_bar[:, k])[0]
            delist_idx[k] = int(bars_k[-1]) if bars_k.size else -1
            reasons[k] = gone.get(perm, "unknown")

    # --- labels ---
    tickers_out = [str(by_perm[p]["ticker"]) for p in perms]
    counts: dict[str, int] = {}
    for t in tickers_out:
        counts[t] = counts.get(t, 0) + 1
    for t, count in counts.items():
        if count > 1:
            same = [k for k, x in enumerate(tickers_out) if x == t]
            keep = min(same, key=lambda k: (bool(by_perm[perms[k]]["is_delisted"]), -(perms[k])))
            for k in same:
                if k != keep:
                    tickers_out[k] = f"{t}.{perms[k]}"
    classes = []
    for k, perm in enumerate(perms):
        ticker = str(by_perm[perm]["ticker"])
        kind = (asset_classes or {}).get(tickers_out[k]) or (asset_classes or {}).get(ticker)
        if kind is None:
            kind = "cash" if is_etf[k] and ticker == CASH_ETF_TICKER else "equity"
        if kind not in ASSET_CLASSES:
            raise ValueError(f"{ticker}: unknown asset class {kind!r}")
        classes.append(kind)
    common_stock = np.array([(not is_etf[k]) and by_perm[p]["category"] in COMMON_STOCK_CATEGORIES
                             for k, p in enumerate(perms)], dtype=bool)
    sector = tuple(by_perm[p]["sector"] for p in perms)

    stock_cols = np.nonzero(~is_etf)[0]
    marketcap = primary = fundamentals = None
    cache: dict[str, np.ndarray] = {}
    if stock_cols.size:
        marketcap, cache["mcap_rank"] = _marketcaps(lake, securities, perms, sessions, first, last, scratch)
        primary = _primary_class(perms, by_perm, is_etf, arrays["close"], arrays["volume"])
        fundamentals = _fundamentals(lake, [perms[k] for k in stock_cols], col_index, full, lo, last)

    month_end_idx = factors = rf_monthly = None
    if with_factors is None:
        with_factors = bool(stock_cols.size)
    if with_factors:
        month_end_idx, factors, rf_monthly = _factors(lake, cal, sessions, last, delisting_stress)

    panel = Panel(
        sessions=sessions,
        permatickers=np.array(perms, dtype=np.int64),
        tickers=tuple(tickers_out),
        close=close,
        close_unadj=arrays["close_unadj"],
        close_split=arrays["close"],
        open=arrays["open"],
        high=arrays["high"],
        low=arrays["low"],
        volume=arrays["volume"],
        cash=cash,
        is_etf=is_etf,
        asset_class=tuple(classes),
        sector=sector,
        delist_idx=delist_idx,
        delisting_reason=tuple(reasons),
        marketcap=marketcap,
        common_stock=common_stock,
        primary_class=primary,
        fundamentals=fundamentals,
        month_end_idx=month_end_idx,
        factors=factors,
        rf_monthly=rf_monthly,
        snapshot_id=snapshot_id,
        scratch=scratch,
    )
    panel.cache.update(cache)
    return panel


def _marketcaps(lake: LakeVersion, securities: pl.DataFrame, perms: list[int],
                sessions: np.ndarray, first: dt.date, last: dt.date,
                scratch: Optional[Scratch] = None) -> tuple[np.ndarray, np.ndarray]:
    """DAILY market cap (T, N) and each column's rank among all common stocks that session."""
    shape = (sessions.size, len(perms))
    caps = scratch_full(scratch, shape, np.nan)
    ranks = scratch_full(scratch, shape, np.nan)
    if not lake.has("daily"):
        return caps, ranks
    common = securities.filter((pl.col("table") == "SEP") & pl.col("category").is_in(sorted(COMMON_STOCK_CATEGORIES)))
    universe = sorted(set(common["permaticker"].to_list()) | set(perms))
    common_perms = common["permaticker"].to_numpy()
    for lo, hi in _years(first, last):  # a session's ranks read that session's rows only (R116)
        daily = (
            lake.scan("daily")
            .filter((pl.col("date") >= lo) & (pl.col("date") <= hi) & pl.col("marketcap").is_not_null()
                    & pl.col("permaticker").is_in(universe))
            .select("permaticker", "date", "marketcap")
            .collect()
        )
        if daily.height == 0:
            continue
        rows, inside = _session_rows(_days(daily["date"]), sessions)
        perm = daily["permaticker"].to_numpy()[inside]
        cap = daily["marketcap"].to_numpy().astype(np.float64)[inside]
        del daily
        rows = rows[inside]
        ranked = np.isin(perm, common_perms) & (cap > 0)
        order = np.lexsort((perm[ranked], -cap[ranked], rows[ranked]))
        r_rows = rows[ranked][order]
        starts = np.r_[0, np.nonzero(r_rows[1:] != r_rows[:-1])[0] + 1]
        group_start = np.repeat(starts, np.diff(np.r_[starts, r_rows.size]))
        rank_values = np.arange(r_rows.size) - group_start + 1
        found, cols = _columns_of(perms, perm)
        caps[rows[found], cols] = cap[found]
        found, cols = _columns_of(perms, perm[ranked][order])
        ranks[r_rows[found], cols] = rank_values[found]
    return caps, ranks


def _primary_class(perms: list[int], by_perm: dict, is_etf: np.ndarray, close_split: np.ndarray,
                   volume: np.ndarray) -> np.ndarray:
    """Dollar volume (split-adjusted close × shares) only for the columns of multi-class companies."""
    primary = np.ones(close_split.shape, dtype=bool)
    companies: dict[str, list[int]] = {}
    for k, perm in enumerate(perms):
        if not is_etf[k]:
            companies.setdefault(str(by_perm[perm]["company"]), []).append(k)
    for cols in companies.values():
        if len(cols) < 2:
            continue
        cols = sorted(cols, key=lambda k: perms[k])  # argmax keeps the first: ties to the lower permaticker
        median = _trailing_median_zero(close_split[:, cols] * volume[:, cols], PRIMARY_CLASS_WINDOW)
        best = np.argmax(median, axis=1)
        for j, k in enumerate(cols):
            primary[:, k] = best == j
    return primary


def _fundamentals(lake: LakeVersion, stock_perms: list[int], col_index: dict[int, int], full: np.ndarray, offset: int,
                  last: dt.date) -> Optional[FundamentalsTable]:
    if not lake.has("sf1") or not stock_perms:
        return None
    scan = lake.scan("sf1")
    loaded = [name for name in SF1_FIELDS if name in scan.collect_schema().names()]
    rows = (
        scan.filter((pl.col("dimension") == SF1_DIMENSION) & pl.col("permaticker").is_in(stock_perms) & (pl.col("datekey") <= last))
        .select("permaticker", "datekey", "reportperiod", *loaded)
        .collect()
    )
    if rows.height == 0:
        return None
    available = np.searchsorted(full, _days(rows["datekey"]), side="left").astype(np.int64) - offset
    fields = {name: rows[name].cast(pl.Float64, strict=False).to_numpy().astype(np.float64) for name in loaded}
    return FundamentalsTable(
        sym=np.array([col_index[p] for p in rows["permaticker"].to_list()], dtype=np.int64),
        available_idx=available,
        report_period=_days(rows["reportperiod"]),
        fields=fields,
    )


def _factors(lake: LakeVersion, cal: SessionCalendar, sessions: np.ndarray, last: dt.date,
             stress: bool) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    ff = ff_factors_monthly(lake, through=last, stress=stress, calendar=cal)
    if ff.height == 0:
        return np.zeros(0, dtype=np.int64), np.zeros((0, 3)), np.zeros(0)
    rows, inside = _session_rows(_days(ff["month_end"]), sessions)
    values = ff.select(
        *[pl.col(c).cast(pl.Float64).fill_null(float("nan")) for c in ("mkt", "smb", "hml", "rf")]
    ).to_numpy().astype(np.float64)[inside]
    return rows[inside].astype(np.int64), values[:, :3].copy(), values[:, 3].copy()
