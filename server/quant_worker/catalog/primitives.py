"""Appendix A0's shared primitives, for every template and the engine.

All functions are causal: row t of a result depends on rows <= t of its input.
That is what lets `Panel.memo` compute them once per panel without letting a
strategy see the future (R21).
"""

from __future__ import annotations

import datetime as dt

import numpy as np

from server.quant_worker.catalog.context import DELISTED, HALTED, NEVER, OK, STALE, Panel
from server.quant_worker.data.calendar import is_session_day

ANNUALISATION = 252
# A0: σ* blends the fast EWMA estimate with its own long-run mean over the last
# min(2520, available) sessions, and needs 252 sessions of returns.
VOL_LONG_WINDOW = 2520
VOL_MIN_SESSIONS = 252
ADV_WINDOW = 63
# A0: more than 5 consecutive non-OK sessions -> target 0 when next tradable.
MAX_NON_OK_STREAK = 5
ETF_MIN_SESSIONS = 252
ETF_ADV_MIN = 5e6


def log_returns(prices: np.ndarray) -> np.ndarray:
    """r[t] = ln(P[t] / P[t-1]); NaN for the first row and wherever either price is missing."""
    prices = np.asarray(prices, dtype=np.float64)
    out = np.full(prices.shape, np.nan)
    with np.errstate(divide="ignore", invalid="ignore"):
        out[1:] = np.log(prices[1:] / prices[:-1])
    out[~np.isfinite(out)] = np.nan
    return out


def ema(x: np.ndarray, n: int, *, usable_after: int | None = None) -> np.ndarray:
    """A0 EMA_n along axis 0, per column, skipping NaNs.

    α = 2/(n+1); seeded with the mean of the first n valid values (the seed is
    the EMA's value at the n-th one); a missing value carries the previous EMA
    forward without updating it. NaN until the column has seen `usable_after`
    valid values (default 2n, A0's "usable after 2n values")."""
    x = np.asarray(x, dtype=np.float64)
    squeeze = x.ndim == 1
    if squeeze:
        x = x[:, None]
    n = int(n)
    if n < 1:
        raise ValueError("EMA span must be >= 1")
    usable_after = 2 * n if usable_after is None else int(usable_after)
    alpha = 2.0 / (n + 1.0)
    n_t, n_s = x.shape
    out = np.full((n_t, n_s), np.nan)
    level = np.full(n_s, np.nan)
    seen = np.zeros(n_s, dtype=np.int64)
    seed_sum = np.zeros(n_s)
    for t in range(n_t):
        row = x[t]
        valid = ~np.isnan(row)
        seen = seen + valid
        seeding = valid & (seen <= n)
        seed_sum[seeding] += row[seeding]
        at_seed = valid & (seen == n)
        level[at_seed] = seed_sum[at_seed] / n
        updating = valid & (seen > n)
        level[updating] = level[updating] + alpha * (row[updating] - level[updating])
        ready = seen >= max(usable_after, n)
        out[t, ready] = level[ready]
    return out[:, 0] if squeeze else out


def sigma_fast(prices: np.ndarray, span: int = 35) -> np.ndarray:
    """σf = √252 · √EMA_span(r²), annualised; usable after 2·span returns."""
    r = log_returns(prices)
    return np.sqrt(ANNUALISATION) * np.sqrt(ema(r * r, span))


def _trailing_mean(x: np.ndarray, window: int) -> np.ndarray:
    """Mean of the valid values among the last `window` rows (inclusive), per column."""
    x = np.asarray(x, dtype=np.float64)
    valid = ~np.isnan(x)
    values = np.where(valid, x, 0.0)
    csum = np.cumsum(values, axis=0)
    ccount = np.cumsum(valid, axis=0)
    total = csum.copy()
    count = ccount.astype(np.float64)
    if x.shape[0] > window:
        total[window:] -= csum[:-window]
        count[window:] -= ccount[:-window]
    with np.errstate(invalid="ignore", divide="ignore"):
        out = total / count
    out[count == 0] = np.nan
    return out


def sigma_star(prices: np.ndarray, *, span: int = 35, blend: float = 0.7, floor: float = 0.04) -> np.ndarray:
    """A0 σ* = max(blend·σf + (1−blend)·mean(σf over the last min(2520, available) sessions), floor).

    NaN until the symbol has `VOL_MIN_SESSIONS` (252) valid returns and σf is usable."""
    prices = np.asarray(prices, dtype=np.float64)
    squeeze = prices.ndim == 1
    if squeeze:
        prices = prices[:, None]
    fast = sigma_fast(prices, span)
    long_run = _trailing_mean(fast, VOL_LONG_WINDOW)
    blended = np.maximum(blend * fast + (1.0 - blend) * long_run, floor)
    returns_seen = np.cumsum(~np.isnan(log_returns(prices)), axis=0)
    blended[(returns_seen < VOL_MIN_SESSIONS) | np.isnan(fast)] = np.nan
    return blended[:, 0] if squeeze else blended


def panel_sigma_star(panel: Panel, *, span: int = 35, blend: float = 0.7, floor: float = 0.04) -> np.ndarray:
    """σ* over the whole panel's adjusted closes, memoised per (span, blend, floor)."""
    return panel.memo_columns(f"sigma_star:{span}:{blend}:{floor}",
                              lambda cols: sigma_star(panel.close[:, cols], span=span, blend=blend, floor=floor))


def carried_forward(close: np.ndarray) -> np.ndarray:
    """(T, N) closes carried forward over missing bars; NaN before a column's first bar.

    One (T, N) float64 result beside an int32 row index and two boolean masks (R116). The
    cells before a column's first bar - where a running count of its bars is still 0 - are
    exactly those whose carried row is 0 in a column with no bar at row 0."""
    close = np.asarray(close, dtype=np.float64)
    if close.shape[0] == 0:
        return close.copy()
    index = np.int32 if close.shape[0] < 2**31 else np.int64
    valid = ~np.isnan(close)
    rows = np.where(valid, np.arange(close.shape[0], dtype=index)[:, None], index(0))
    np.maximum.accumulate(rows, axis=0, out=rows)
    out = np.take_along_axis(close, rows, axis=0)
    before_first = rows == 0
    del rows
    before_first &= ~valid[0]
    del valid
    out[before_first] = np.nan
    return out


def dollar_volume(panel: Panel) -> np.ndarray:
    """Dollars traded per session (NaN where a bar is missing): the vendor's split-adjusted
    close × its split-adjusted shares (`panel.close_split`), so a later split leaves every
    earlier session unchanged - `data.pit.median_dollar_volume`'s basis (R103). A panel
    without `close_split` (synthetic, placebo) uses its adjusted close."""
    base = panel.close if panel.close_split is None else panel.close_split
    return panel.memo("dollar_volume", lambda: np.multiply(base, panel.volume, out=panel.wide()))


def median_dollar_volume(panel: Panel, t: int, window: int = ADV_WINDOW) -> np.ndarray:
    """Each symbol's median dollar volume over sessions t-window+1..t, a session with no
    bar counting as $0 (`data.pit.median_dollar_volume`'s rule, R106); NaN for a symbol
    with no bar in the window. Near the panel's start the window is the panel's sessions."""
    lo = max(0, t - window + 1)
    block = dollar_volume(panel)[lo:t + 1]
    out = np.full(panel.n_symbols, np.nan)
    have = np.any(~np.isnan(block), axis=0)
    if have.any():
        out[have] = np.median(np.nan_to_num(block[:, have], nan=0.0), axis=0)
    return out


def status(panel: Panel, t: int) -> np.ndarray:
    """A0 data guards at SIGNAL(t): OK, STALE (no bar dated t), HALTED (zero volume),
    DELISTED (a delisted symbol from its last bar on: A0's "≤ t", R109). int8 (N,)."""
    out = np.full(panel.n_symbols, OK, dtype=np.int8)
    out[np.isnan(panel.close[t])] = STALE
    vol = panel.volume[t]
    out[(out == OK) & ~np.isnan(vol) & (vol <= 0)] = HALTED
    out[(panel.delist_idx != NEVER) & (panel.delist_idx <= t)] = DELISTED
    return out


def non_ok_streak(panel: Panel, t: int) -> np.ndarray:
    """Consecutive non-OK sessions ending at t, per symbol (0 if OK at t)."""
    def compute():
        # A missing volume is not a halt: NaN <= 0 is False, as nan_to_num(nan=1.0) made it,
        # without a (T, N) copy of the volume (R116).
        with np.errstate(invalid="ignore"):
            bad = np.isnan(panel.close) | (panel.volume <= 0)
        streak = panel.wide(np.int64)
        run = np.zeros(panel.n_symbols, dtype=np.int64)
        for i in range(bad.shape[0]):
            run = np.where(bad[i], run + 1, 0)
            streak[i] = run
        return streak
    return panel.memo("non_ok_streak", compute)[t]


def first_valid_index(panel: Panel) -> np.ndarray:
    """Session index of each symbol's first adjusted close (NEVER if none)."""
    def compute():
        valid = ~np.isnan(panel.close)
        has = valid.any(axis=0)
        return np.where(has, valid.argmax(axis=0), NEVER).astype(np.int64)
    return panel.memo("first_valid_index", compute)


def history_length(panel: Panel, t: int) -> np.ndarray:
    """Sessions since each symbol's first close, inclusive of t (0 before it)."""
    first = first_valid_index(panel)
    return np.where(first <= t, t - first + 1, 0).astype(np.int64)


def list_eligible(panel: Panel, t: int, *, min_history: int) -> np.ndarray:
    """Columns a list template may enter at t: OK, at least `min_history` sessions of
    history, and for an ETF the inception rule (252 sessions and a 63-day median
    dollar volume >= $5M; R13, B1 row 5). bool (N,)."""
    hist = history_length(panel, t)
    ok = status(panel, t) == OK
    ok &= hist >= min_history
    etf = panel.is_etf
    if etf.any():
        mdv = median_dollar_volume(panel, t)
        etf_ok = (hist >= ETF_MIN_SESSIONS) & (np.nan_to_num(mdv, nan=0.0) >= ETF_ADV_MIN)
        ok &= ~etf | etf_ok
    return ok


def rank_order(scores: np.ndarray, candidates: np.ndarray, *, sigma: np.ndarray, mdv: np.ndarray,
               tickers: tuple[str, ...]) -> np.ndarray:
    """A0's one deterministic ranking: score desc → lower σ* → higher 63-day median
    dollar volume → ticker asc. Returns the candidate columns, best first.

    `candidates` are column indices; a NaN score is never ranked (drop it first).
    A missing σ* sorts as the highest, a missing dollar volume as the lowest."""
    candidates = np.asarray(candidates, dtype=np.int64)
    if candidates.size == 0:
        return candidates
    s = np.asarray(scores, dtype=np.float64)[candidates]
    if np.isnan(s).any():
        raise ValueError("rank_order: a candidate has a NaN score")
    sig = np.nan_to_num(np.asarray(sigma, dtype=np.float64)[candidates], nan=np.inf)
    vol = np.nan_to_num(np.asarray(mdv, dtype=np.float64)[candidates], nan=-np.inf)
    ticker_rank = np.argsort(np.argsort(np.array([tickers[i] for i in candidates], dtype=object)))
    # np.lexsort sorts by the last key first.
    order = np.lexsort((ticker_rank, -vol, sig, -s))
    return candidates[order]


def _next_session_day(day: dt.date) -> dt.date:
    """The next NYSE session after `day` by the weekday-and-holiday rule (`data.calendar`)."""
    day += dt.timedelta(days=1)
    while not is_session_day(day):
        day += dt.timedelta(days=1)
    return day


def month_end_indices(panel: Panel) -> np.ndarray:
    """ME(m): the last session of each calendar month in the panel.

    Inside the panel that is where the month changes. The panel's final session
    counts when the next NYSE session falls in another month - so a live panel
    ending on Friday 30 March 2001 (the 31st a Saturday) has its month end, and
    one ending mid-month does not."""
    def compute():
        months = panel.sessions.astype("datetime64[M]")
        out = list(np.nonzero(months[1:] != months[:-1])[0])
        final = panel.session_date(panel.n_sessions - 1)
        following = _next_session_day(final)
        if (following.year, following.month) != (final.year, final.month):
            out.append(len(months) - 1)
        return np.asarray(out, dtype=np.int64)
    return panel.memo("month_ends", compute)


def week_end_indices(panel: Panel) -> np.ndarray:
    """The last session of each ISO week; the panel's final session counts when the
    next NYSE session is in another week (a Friday, or a Thursday before Good Friday)."""
    def compute():
        days = panel.sessions.astype("datetime64[D]")
        # Monday-based week number: days since 1970-01-05 (a Monday) // 7.
        weeks = (days - np.datetime64("1970-01-05")).astype(np.int64) // 7
        last = list(np.nonzero(weeks[1:] != weeks[:-1])[0])
        final = panel.session_date(panel.n_sessions - 1)
        if _next_session_day(final).isocalendar()[:2] != final.isocalendar()[:2]:
            last.append(len(days) - 1)
        return np.asarray(last, dtype=np.int64)
    return panel.memo("week_ends", compute)
