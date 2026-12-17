"""The data contract between the engine and a strategy (A0; R21).

A `Panel` is dense, session-by-symbol, float64 market data for one run: the
engine builds it from the lake (`engine/panel.py`), tests and placebos build it
from arrays (`panel_from_closes`). A strategy reads it only through a
`SignalContext`, at session index `ctx.t`, and may use rows `0..t` - nothing
later (R21's perturbation test holds every template to that). Derived arrays
that are causal (each row depends only on earlier rows, like A0's EWMA
volatility) may be computed once over the whole panel and memoised in
`Panel.cache`; anything estimated across rows (forecast scalars, FDM, IDM,
winsor bounds) must use data <= t-1 (A1, B1 row 9).

Conventions:
- `close` is P (split- and dividend-adjusted), `close_unadj` is U; NaN = no bar
  that session (A0 STALE). `volume` is split-adjusted shares; 0 = HALTED.
  `close_split` (optional) is the vendor's split-adjusted close, the dollar-volume basis.
- `cash` is C, the cash index (BIL, spliced with the T-bill before 2007).
- Symbols are columns, keyed by `permaticker`; `tickers` are for display and
  the A0 tie-break (ticker ascending) only.
- `delist_idx[s]` is the session index of the last bar of a delisted symbol,
  or `NEVER`; A0 DELISTED holds from that bar on ("≤ t"), and a position still
  held is closed out at the session after it.
"""

from __future__ import annotations

import datetime as dt
from dataclasses import dataclass, field, replace
from typing import Any, Optional

import numpy as np

NEVER = np.iinfo(np.int64).max

# A0 data guards.
OK, STALE, HALTED, DELISTED = 0, 1, 2, 3

# Asset classes for list templates (T1's equal-risk buckets, C2's limits).
# Columns per block when a per-column (T, N) array is memoised (`Panel.memo_columns`): about 16 MB
# of float64 per temporary over eight years of sessions, whatever the panel's width.
MEMO_BLOCK_COLUMNS = 1024
ASSET_CLASSES = ("equity", "bond", "commodity", "real_estate", "currency", "cash", "other")


# Every SF1 field a template reads: `multi_factor.FUNDAMENTAL_FIELDS` and `conservative_formula.FIELDS`,
# each checked against this at import. `engine.panel.build_panel` loads only these (R116), since a
# field left out would read as NaN, not fail.
SF1_FIELDS = ("netinccmn", "equity", "ncfo", "capex", "ebit", "debt", "cashneq", "gp", "assets", "ncfdiv", "ncfcommon")


@dataclass
class FundamentalsTable:
    """SF1 rows (ART dimension) as flat arrays, queried point-in-time (A4).

    `sym` is the panel column, `available_idx` the first session index at which
    the row may be used before the lag (its `datekey` mapped onto the session
    calendar), `report_period` the fiscal period end. `fields` maps a vendor
    field name (`netinccmn`, `equity`, `ncfo`, `capex`, `ebit`, `debt`,
    `cashneq`, `gp`, `assets`, `ncfdiv`, `ncfcommon`, `fcf`, ...) to values.
    """

    sym: np.ndarray  # int64 (K,)
    available_idx: np.ndarray  # int64 (K,)
    report_period: np.ndarray  # datetime64[D] (K,)
    fields: dict[str, np.ndarray]  # name -> float64 (K,)

    def __post_init__(self) -> None:
        order = np.lexsort((self.report_period, self.available_idx, self.sym))
        self.sym = np.asarray(self.sym, dtype=np.int64)[order]
        self.available_idx = np.asarray(self.available_idx, dtype=np.int64)[order]
        self.report_period = np.asarray(self.report_period, dtype="datetime64[D]")[order]
        self.fields = {k: np.asarray(v, dtype=np.float64)[order] for k, v in self.fields.items()}

    def _select(self, n_symbols: int, t: int, session: np.datetime64, lag: int, stale_months: int,
                before_period: Optional[np.ndarray] = None) -> np.ndarray:
        """Row index per symbol (-1 = none): the latest usable row as of session t."""
        usable = self.available_idx <= t - lag
        oldest = _months_before(session, stale_months)
        usable &= self.report_period >= oldest
        if before_period is not None:
            limit = before_period[self.sym]
            usable &= ~np.isnat(limit) & (self.report_period <= limit)
        rows = np.full(n_symbols, -1, dtype=np.int64)
        idx = np.nonzero(usable)[0]
        if idx.size == 0:
            return rows
        # Sorted by sym, then available, then period: the last usable row of a symbol
        # is its latest by availability, ties broken by the later report period.
        sym = self.sym[idx]
        last = np.r_[sym[1:] != sym[:-1], True]
        rows[sym[last]] = idx[last]
        return rows

    def asof(self, n_symbols: int, t: int, session: np.datetime64, *, lag: int = 3, stale_months: int = 15,
             fields: tuple[str, ...] = ()) -> dict[str, np.ndarray]:
        """`fields` (all when empty) of each symbol's latest row with
        `available_idx <= t - lag` and `report_period >= session - stale_months`
        (A4 "fundamentals"); NaN where there is none. Also returns
        `report_period` (datetime64, NaT where none)."""
        rows = self._select(n_symbols, t, session, lag, stale_months)
        return self._gather(rows, fields)

    def prior_year(self, n_symbols: int, t: int, session: np.datetime64, current_period: np.ndarray, *,
                   lag: int = 3, months_back: int = 12, tolerance_months: int = 1,
                   fields: tuple[str, ...] = ()) -> dict[str, np.ndarray]:
        """The row about `months_back` before each symbol's `current_period` (A4
        `assets_1y_ago`): the latest usable row whose period is at most
        `months_back - tolerance_months` months before it, and no older than
        `months_back + tolerance_months` months."""
        limit = np.array([_months_before(p, months_back - tolerance_months) if not np.isnat(p) else p
                          for p in current_period], dtype="datetime64[D]")
        rows = self._select(n_symbols, t, session, lag, 10_000, before_period=limit)
        out = self._gather(rows, fields)
        floor = np.array([_months_before(p, months_back + tolerance_months) if not np.isnat(p) else p
                          for p in current_period], dtype="datetime64[D]")
        too_old = ~np.isnat(out["report_period"]) & (out["report_period"] < floor)
        for name, values in out.items():
            if name != "report_period":
                values[too_old] = np.nan
        out["report_period"][too_old] = np.datetime64("NaT", "D")
        return out

    def _gather(self, rows: np.ndarray, fields: tuple[str, ...]) -> dict[str, np.ndarray]:
        names = fields or tuple(self.fields)
        have = rows >= 0
        out: dict[str, np.ndarray] = {}
        for name in names:
            values = np.full(rows.shape, np.nan)
            if name in self.fields:
                values[have] = self.fields[name][rows[have]]
            out[name] = values
        period = np.full(rows.shape, np.datetime64("NaT", "D"), dtype="datetime64[D]")
        period[have] = self.report_period[rows[have]]
        out["report_period"] = period
        return out


def _months_before(day: np.datetime64, months: int) -> np.datetime64:
    """The same day-of-month `months` earlier, clamped to the month's end."""
    d = day.astype("datetime64[D]").astype(dt.date)
    total = d.year * 12 + (d.month - 1) - months
    year, month = divmod(total, 12)
    month += 1
    for candidate in (d.day, 30, 29, 28):
        try:
            return np.datetime64(dt.date(year, month, min(d.day, candidate)), "D")
        except ValueError:
            continue
    raise AssertionError("unreachable")


@dataclass
class Panel:
    """One run's market data. Arrays are (T,) or (T, N) unless noted; see the module docstring."""

    sessions: np.ndarray  # datetime64[D] (T,), ascending NYSE sessions
    permatickers: np.ndarray  # int64 (N,)
    tickers: tuple[str, ...]  # (N,)
    close: np.ndarray  # P
    close_unadj: np.ndarray  # U
    open: np.ndarray  # adjusted open (protective-exit fills)
    high: np.ndarray  # adjusted (ATR, Corwin-Schultz)
    low: np.ndarray
    volume: np.ndarray  # shares (split-adjusted)
    cash: np.ndarray  # C (T,)
    is_etf: np.ndarray  # bool (N,)
    asset_class: tuple[str, ...]  # (N,), one of ASSET_CLASSES
    sector: tuple[Optional[str], ...]  # (N,), current label (B1 row 8)
    delist_idx: np.ndarray  # int64 (N,), NEVER if not delisted
    delisting_reason: tuple[Optional[str], ...]  # (N,), `data.delisting` reasons
    # Stock-universe inputs; None for a list-only panel.
    marketcap: Optional[np.ndarray] = None  # (T, N), dollars
    common_stock: Optional[np.ndarray] = None  # bool (N,)
    primary_class: Optional[np.ndarray] = None  # bool (T, N): the company's most liquid class
    fundamentals: Optional[FundamentalsTable] = None
    # In-house monthly factors (A6): `month_end_idx` (M,) session index of each
    # month end; `factors` (M, 3) MKT-RF, SMB, HML for the month ending there;
    # `rf_monthly` (M,) the cash index's return over the month. NaN = unknown.
    month_end_idx: Optional[np.ndarray] = None
    factors: Optional[np.ndarray] = None
    rf_monthly: Optional[np.ndarray] = None
    snapshot_id: Optional[str] = None
    # The vendor's split-adjusted (not dividend-adjusted) close: × volume = dollars traded
    # (`primitives.dollar_volume`, R103). None for a synthetic panel.
    close_split: Optional[np.ndarray] = None
    cache: dict[str, Any] = field(default_factory=dict, repr=False, compare=False)
    # `engine.scratch.Scratch` of a job's wide panel: its large memoised arrays, and a
    # placebo's prices, live in files rather than anonymous memory (R116). None in memory.
    scratch: Any = field(default=None, repr=False, compare=False)

    @property
    def n_sessions(self) -> int:
        return int(self.sessions.shape[0])

    @property
    def n_symbols(self) -> int:
        return int(self.permatickers.shape[0])

    def column(self, ticker: str) -> int:
        return self.tickers.index(ticker)

    def session_date(self, t: int) -> dt.date:
        return self.sessions[t].astype("datetime64[D]").astype(dt.date)

    def with_prices(self, close: np.ndarray, **changes: Any) -> "Panel":
        """A copy with new adjusted closes (placebos, perturbation tests). Open,
        high, low and the unadjusted close follow the new close unless given, as
        one read-only view of it rather than four copies (R116); the cache is
        dropped; the scratch, if any, carries over and holds the new close."""
        close = np.asarray(close, dtype=np.float64)
        if self.scratch is not None:
            close = self.scratch.keep(close)
        follows = close.view()
        follows.flags.writeable = False
        for name in ("open", "high", "low", "close_unadj"):
            changes.setdefault(name, follows)
        changes.setdefault("close_split", None)
        return replace(self, close=close, cache={}, **changes)

    def wide(self, dtype: Any = np.float64) -> np.ndarray:
        """An uninitialised (T, N) array for a derived field, in the panel's scratch file when it
        has one (R116)."""
        shape = (self.n_sessions, self.n_symbols)
        return np.empty(shape, dtype) if self.scratch is None else self.scratch.empty(shape, dtype)

    def memo_columns(self, key: str, compute, dtype: Any = np.float64):
        """`memo` for a (T, N) array that is a per-column time series - elementwise operations and
        running sums down each column, nothing across columns: `compute(cols)` returns the
        columns of the slice `cols`, and the blocks are written into one `wide` array. Each
        column gets exactly the operations the whole panel would give it, so the values are the
        same, while the temporaries are a block's (`MEMO_BLOCK_COLUMNS`), not the panel's (R116)."""
        if key not in self.cache:
            out = self.wide(dtype)
            n = self.n_symbols
            for lo in range(0, n, MEMO_BLOCK_COLUMNS):
                cols = slice(lo, min(n, lo + MEMO_BLOCK_COLUMNS))
                out[:, cols] = compute(cols)
            self.cache[key] = out
        return self.cache[key]

    def memo(self, key: str, compute):
        """`compute()` once per panel under `key` (causal derived arrays only); a large
        array goes to the panel's scratch file, the same values (R116)."""
        if key not in self.cache:
            value = compute()
            self.cache[key] = value if self.scratch is None else self.scratch.keep(value)
        return self.cache[key]


def panel_from_closes(
    close: np.ndarray,
    *,
    start: dt.date = dt.date(2000, 1, 3),
    tickers: Optional[tuple[str, ...]] = None,
    cash: Optional[np.ndarray] = None,
    volume: Optional[np.ndarray] = None,
    is_etf: Optional[np.ndarray] = None,
    asset_class: Optional[tuple[str, ...]] = None,
    sector: Optional[tuple[Optional[str], ...]] = None,
    sessions: Optional[np.ndarray] = None,
    **extra: Any,
) -> Panel:
    """A panel from adjusted closes alone: weekday sessions from `start`, open =
    high = low = unadjusted = close, 1M shares a day, a flat cash index, every
    symbol an equity ETF. For tests, placebos (B2 (a)) and fixtures."""
    close = np.asarray(close, dtype=np.float64)
    if close.ndim == 1:
        close = close[:, None]
    n_t, n_s = close.shape
    volume = np.full((n_t, n_s), 1e6) if volume is None else np.asarray(volume, dtype=np.float64)
    if volume.ndim == 1:
        volume = volume[:, None]
    if sessions is None:
        days, day = [], start
        while len(days) < n_t:
            if day.weekday() < 5:
                days.append(day)
            day += dt.timedelta(days=1)
        sessions = np.array(days, dtype="datetime64[D]")
    return Panel(
        sessions=np.asarray(sessions, dtype="datetime64[D]"),
        permatickers=np.arange(1, n_s + 1, dtype=np.int64),
        tickers=tickers or tuple(f"S{i:03d}" for i in range(n_s)),
        close=close,
        close_unadj=close.copy(),
        open=close.copy(),
        high=close.copy(),
        low=close.copy(),
        volume=volume,
        cash=np.ones(n_t) if cash is None else np.asarray(cash, dtype=np.float64),
        is_etf=np.ones(n_s, dtype=bool) if is_etf is None else np.asarray(is_etf, dtype=bool),
        asset_class=asset_class or ("equity",) * n_s,
        sector=sector or (None,) * n_s,
        delist_idx=np.full(n_s, NEVER, dtype=np.int64),
        delisting_reason=(None,) * n_s,
        **extra,
    )


@dataclass
class SignalContext:
    """What a strategy sees at the close of session `t` (A0 SIGNAL(t)).

    `members` are the columns the deployment may hold (its ticker list, or the
    whole panel for a rule universe - the template applies the rule itself).
    `held` is the deployment's current weight per column (drifted to the close
    of t; fractions of its NAV; negative = short), `cash_weight` the rest.
    `returns` are the deployment's own daily returns up to t (X1/X2 overlays
    that scale on realised vol), `state` what the template returned last time
    (empty on the first call).
    """

    panel: Panel
    t: int
    members: np.ndarray  # int64 column indices
    held: np.ndarray  # float64 (N,)
    returns: np.ndarray  # float64 (<= t+1,)
    state: dict[str, Any]

    @property
    def cash_weight(self) -> float:
        return float(1.0 - np.sum(self.held))


@dataclass
class TargetResult:
    """A strategy's answer at SIGNAL(t).

    `weights` (N,) are target fractions of the deployment's NAV; the remainder
    `1 - sum(weights)` goes to the safe asset (BIL, earning C). `state` replaces
    `ctx.state`. `signal` (N,) is the template's score for monitoring (A7's
    mechanism statistic and B2's IC): T1 the combined forecast F, T2 on/off,
    T3 the momentum score, F1 the composite z, F2 the formula score (lower is
    better, negated so higher is better), F3 the residual-momentum score; NaN
    where none. `frozen` lists columns whose weight was carried, not re-decided
    (A0 STALE/HALTED, A3's frozen slot); `notes` is free-form (warnings, counts).
    """

    weights: np.ndarray
    state: dict[str, Any]
    signal: Optional[np.ndarray] = None
    frozen: tuple[int, ...] = ()
    notes: dict[str, Any] = field(default_factory=dict)

    @property
    def cash_weight(self) -> float:
        return float(1.0 - np.sum(self.weights))
