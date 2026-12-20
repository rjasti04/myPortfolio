"""A synthetic, Sharadar-shaped lake for whole-protocol tests and the memory profile (spec R115, R116).

Deterministic for a seed. It carries what a `us_stocks_rule` backtest reads: SEP common stocks (a
market, sector and stock return model; multi-class companies; late listings; delistings with their
ACTIONS rows; splits; dividend payers; names under $5 and under $5M a day), SFP funds (SPY, IEF,
GLD, DBC, TLT, BIL), DAILY market caps, SF1 ART fundamentals with every field F1 and F2 read, and a
T-bill series. Small widths back `test_quant_memory.py`; production widths back
`scripts/quant_memory_profile.py`.
"""

from __future__ import annotations

import datetime as dt
from pathlib import Path

import numpy as np
import polars as pl

from server.quant_worker.data.lake import LakeWriter

START = dt.date(2016, 1, 4)
SECTORS = ("Technology", "Healthcare", "Financial Services", "Industrials", "Consumer Cyclical",
           "Consumer Defensive", "Energy", "Utilities", "Real Estate", "Basic Materials", "Communication Services")
# ticker, daily drift, daily vol
FUNDS = (("SPY", 0.00045, 0.011), ("IEF", 0.0001, 0.004), ("GLD", 0.0002, 0.009), ("DBC", 0.0, 0.012),
         ("TLT", 0.0001, 0.008), ("BIL", None, None))
FUND_PERMA = 900_000
STOCK_PERMA = 100_000
MULTI_CLASS_EVERY = 40  # stock i with i % 40 == 39 is the second class of stock i - 1
COMMON = "Domestic Common Stock"
PRIMARY, SECONDARY = "Domestic Common Stock Primary Class", "Domestic Common Stock Secondary Class"
DELIST_ACTIONS = ("acquisitionby", "bankruptcyliquidation", "delisted")


def weekday_sessions(n: int, start: dt.date = START) -> list[dt.date]:
    out, day = [], start
    while len(out) < n:
        if day.weekday() < 5:
            out.append(day)
        day += dt.timedelta(days=1)
    return out


def _stock_tables(rng: np.random.Generator, days: list[dt.date], n_stocks: int):
    n_t = len(days)
    i = np.arange(n_stocks)
    second_class = (i % MULTI_CLASS_EVERY) == MULTI_CLASS_EVERY - 1
    first = np.where(rng.random(n_stocks) < 0.2, rng.integers(1, max(2, n_t // 2), n_stocks), 0)
    first[second_class] = first[np.maximum(i - 1, 0)][second_class]
    delisted = (rng.random(n_stocks) < 0.15) & (first + 300 < n_t - 1)
    last = np.where(delisted, first + 300 + (rng.random(n_stocks) * np.maximum(n_t - 2 - first - 300, 1)).astype(int),
                    n_t - 1)
    last[second_class] = last[np.maximum(i - 1, 0)][second_class]
    delisted[second_class] = delisted[np.maximum(i - 1, 0)][second_class]

    sector_of = i % len(SECTORS)
    market = rng.normal(0.0003, 0.010, n_t)
    sector = rng.normal(0.0, 0.006, (n_t, len(SECTORS)))
    beta = rng.uniform(0.5, 1.5, n_stocks)
    returns = (market[:, None] * beta[None, :] + sector[:, sector_of]
               + rng.normal(rng.normal(0.0002, 0.0004, n_stocks), rng.uniform(0.01, 0.035, n_stocks), (n_t, n_stocks)))
    returns[0] = 0.0
    close = np.exp(rng.normal(np.log(30.0), 1.0, n_stocks))[None, :] * np.exp(np.cumsum(returns, axis=0))
    del returns
    cap0 = np.exp(rng.normal(np.log(2e9), 1.5, n_stocks))
    shares = cap0 / close[0]
    turnover = 0.004 * np.exp(rng.normal(0.0, 0.5, n_stocks))
    turnover[second_class] *= 0.2
    volume = shares[None, :] * turnover[None, :] * np.exp(rng.normal(0.0, 0.3, (n_t, n_stocks)))
    open_ = close * (1.0 + rng.normal(0.0, 0.003, (n_t, n_stocks)))
    high = np.maximum(open_, close) * (1.0 + np.abs(rng.normal(0.0, 0.004, (n_t, n_stocks))))
    low = np.minimum(open_, close) * (1.0 - np.abs(rng.normal(0.0, 0.004, (n_t, n_stocks))))
    payer = rng.random(n_stocks) < 0.4
    left = (n_t - 1 - np.arange(n_t))[:, None] / 252.0
    close_adj = close * np.where(payer[None, :], np.exp(-0.02 * left), 1.0)
    split_at = np.where(rng.random(n_stocks) < 0.03, rng.integers(1, n_t, n_stocks), 0)
    close_unadj = close * np.where(np.arange(n_t)[:, None] < split_at[None, :], 2.0, 1.0)
    marketcap = close * shares[None, :]

    t_idx = np.arange(n_t)[:, None]
    listed = (t_idx >= first[None, :]) & (t_idx <= last[None, :])
    rows, cols = np.nonzero(listed)
    date_arr = np.asarray(days, dtype="datetime64[D]")[rows]
    perma = (STOCK_PERMA + cols).astype(np.int64)
    tickers = np.array([f"S{k:05d}" for k in range(n_stocks)])
    # A reused symbol: the first late listing that starts after a delisting takes its ticker.
    gone = np.nonzero(delisted & ~second_class)[0]
    late = np.nonzero((first > 0) & ~second_class)[0]
    for g in gone:
        after = late[first[late] > last[g]]
        if after.size:
            tickers[after[0]] = tickers[g]
            break
    sep = pl.DataFrame({
        "permaticker": perma, "ticker": tickers[cols], "date": date_arr,
        "open": open_[rows, cols], "high": high[rows, cols], "low": low[rows, cols], "close": close[rows, cols],
        "volume": volume[rows, cols], "close_adj": close_adj[rows, cols], "close_unadj": close_unadj[rows, cols],
        "last_updated": date_arr,
    })
    daily = pl.DataFrame({"permaticker": perma, "ticker": tickers[cols], "date": date_arr,
                          "marketcap": marketcap[rows, cols], "last_updated": date_arr})
    del open_, high, low, volume, close_adj, close_unadj, marketcap, rows, cols, date_arr, perma

    issuer = np.array([f"{k:06d}" for k in range(n_stocks)])
    issuer[second_class] = issuer[i[second_class] - 1]
    has_second = np.zeros(n_stocks, dtype=bool)
    has_second[i[second_class] - 1] = True
    category = np.where(second_class, SECONDARY, np.where(has_second, PRIMARY, COMMON))
    day_arr = np.asarray(days, dtype="datetime64[D]")
    ticker_rows = pl.DataFrame({
        "permaticker": (STOCK_PERMA + i).astype(np.int64), "ticker": tickers, "table": ["SEP"] * n_stocks,
        "category": category, "exchange": np.where(i % 3 == 0, "NYSE", "NASDAQ"), "is_delisted": delisted,
        "cusips": [f"{c}{'BB' if s else 'AA'}0" for c, s in zip(issuer, second_class, strict=True)],
        "sector": np.array(SECTORS)[sector_of], "industry": ["Synthetic"] * n_stocks,
        "first_price_date": day_arr[first], "last_price_date": day_arr[last], "last_updated": day_arr[last],
    })

    gone_rows = np.nonzero(delisted)[0]
    actions = pl.DataFrame({
        "permaticker": (STOCK_PERMA + gone_rows).astype(np.int64), "ticker": tickers[gone_rows],
        "date": day_arr[last[gone_rows]], "action": [DELIST_ACTIONS[k % 3] for k in range(gone_rows.size)],
        "value": [None] * gone_rows.size,
        "contraticker": ["S00000" if k % 3 == 0 else "" for k in range(gone_rows.size)],
    }, schema={"permaticker": pl.Int64, "ticker": pl.String, "date": pl.Date, "action": pl.String,
               "value": pl.Float64, "contraticker": pl.String})

    sf1 = _sf1(rng, days, first, last, tickers, cap0, payer)
    return sep, daily, ticker_rows, actions, sf1


def _sf1(rng, days, first, last, tickers, cap0, payer) -> pl.DataFrame:
    """Quarterly ART rows from a year before each stock's first bar to its last, filed 40-80 days on."""
    quarter_ends = []
    year, month = days[0].year - 1, 3
    while dt.date(year, month, 1) <= days[-1]:
        end_month = dt.date(year + (month == 12), month % 12 + 1, 1) - dt.timedelta(days=1)
        quarter_ends.append(end_month)
        month += 3
        if month > 12:
            year, month = year + 1, 3
    q = np.asarray(quarter_ends, dtype="datetime64[D]")
    day_arr = np.asarray(days, dtype="datetime64[D]")
    lo = day_arr[first] - np.timedelta64(365, "D")
    hi = day_arr[last]
    keep = (q[None, :] >= lo[:, None]) & (q[None, :] <= hi[:, None])
    stock, quarter = np.nonzero(keep)
    k = stock.size
    growth = np.exp(np.cumsum(rng.normal(0.01, 0.05, keep.shape), axis=1))[stock, quarter]
    assets = cap0[stock] * rng.uniform(0.5, 2.0, k) * growth
    equity = assets * rng.uniform(-0.1, 0.6, k)
    netinc = np.abs(equity) * rng.normal(0.08, 0.10, k)
    datekey = q[quarter] + rng.integers(40, 81, k).astype("timedelta64[D]")
    return pl.DataFrame({
        "permaticker": (STOCK_PERMA + stock).astype(np.int64), "ticker": tickers[stock], "dimension": ["ART"] * k,
        "calendar_date": q[quarter], "datekey": datekey, "reportperiod": q[quarter], "last_updated": datekey,
        "netinccmn": netinc, "equity": equity, "ncfo": netinc * rng.uniform(0.8, 1.5, k),
        "capex": -assets * rng.uniform(0.01, 0.06, k), "ebit": netinc * 1.3, "debt": assets * rng.uniform(0.0, 0.5, k),
        "cashneq": assets * rng.uniform(0.02, 0.2, k), "gp": assets * rng.uniform(0.1, 0.5, k),
        "assets": assets, "ncfdiv": np.where(payer[stock], -np.maximum(netinc, 0.0) * rng.uniform(0.0, 0.5, k), 0.0),
        "ncfcommon": -cap0[stock] * rng.uniform(-0.01, 0.03, k),
    })


def _fund_tables(rng: np.random.Generator, days: list[dt.date]):
    n_t = len(days)
    frames, rows = [], []
    for k, (ticker, drift, vol) in enumerate(FUNDS):
        if drift is None:
            close = 90.0 * 1.0001 ** np.arange(n_t)
        else:
            close = 100.0 * np.exp(np.cumsum(np.r_[0.0, rng.normal(drift, vol, n_t - 1)]))
        perma = FUND_PERMA + k
        frames.append(pl.DataFrame({
            "permaticker": [perma] * n_t, "ticker": [ticker] * n_t, "date": days, "open": close * 0.999,
            "high": close * 1.004, "low": close * 0.995, "close": close, "volume": [5e6] * n_t, "close_adj": close,
            "close_unadj": close, "last_updated": days}))
        rows.append({"permaticker": perma, "ticker": ticker, "table": "SFP", "category": "ETF", "exchange": "NYSEARCA",
                     "is_delisted": False, "cusips": f"{perma:06d}AA0", "sector": None, "industry": None,
                     "first_price_date": days[0], "last_price_date": days[-1], "last_updated": days[-1]})
    tickers = pl.DataFrame(rows, schema_overrides={"sector": pl.String, "industry": pl.String})
    return pl.concat(frames), tickers


def write_lake(path: Path, version: str, *, n_stocks: int, n_sessions: int, seed: int = 7) -> list[dt.date]:
    """Write the lake version `version` under `path`; returns its sessions."""
    rng = np.random.default_rng(seed)
    days = weekday_sessions(n_sessions)
    sep, daily, stock_tickers, actions, sf1 = _stock_tables(rng, days, n_stocks)
    sfp, fund_tickers = _fund_tables(rng, days)
    month_starts = [d for k, d in enumerate(days) if k == 0 or d.month != days[k - 1].month]
    rates = np.clip(0.5 + np.cumsum(rng.normal(0.03, 0.15, len(month_starts))), 0.0, 6.0)
    writer = LakeWriter(Path(path), None, version)
    writer.replace("tickers", pl.concat([stock_tickers, fund_tickers], how="vertical_relaxed"))
    writer.replace("sep", sep)
    del sep
    writer.replace("daily", daily)
    del daily
    writer.replace("sfp", sfp)
    writer.replace("sf1", sf1)
    writer.replace("actions", actions)
    writer.replace("tbill", pl.DataFrame({"date": month_starts, "rate_pct": rates}))
    writer.commit()
    return days
