"""Benchmarks per intent §7 and B1 row 24 (R39), and the factor-regression inputs.

All series are daily simple returns aligned row for row with a `SimResult`
(row 0 = 0, row r = the return into panel session `start + r`), computed from
the panel alone - nothing is fetched and nothing is invented: a benchmark whose
columns are missing is recorded as unavailable.

**Trend templates** (T1-T3), over the deployment's own tickers:

- *Equal-weight buy-and-hold*: 1/n of the starting NAV per ticker at the
  run's first session, never rebalanced. A ticker with no price yet holds its
  slice in cash (growing with C) and buys at its first close. A ticker that
  stops trading is carried at its last close (the delisting return is the
  simulator's business, not a benchmark's).
- *60/40*: 60% SPY / 40% IEF, rebalanced daily (so the weights are exact),
  from the panel's `SPY` and `IEF` columns; unavailable unless both exist.
- *Average exposure*: the equal-weight basket scaled to the strategy's
  average gross exposure ā, the rest in cash: `ā·r_ew + (1 - ā)·c`. Its
  excess return is ā times the basket's, so its Sharpe equals the basket's;
  the gate (`beats_average_exposure`) is the strategy's net excess Sharpe
  strictly above it, and its CAGR is reported beside.

**Factor templates** (F1-F3), over A4's point-in-time universe Uv
(`cross_section.stock_universe` with the template's universe parameters and
the deployment's list, if any): reconstituted at each month end ME(m) (and
at the run's first session), cap-weighted by Uv's market cap at that session
or equal-weighted, then held buy-and-hold to the next reconstitution.

**Momentum factor (UMD).** PR 1's in-house factors are MKT-RF, SMB and HML
(`panel.factors`); there is no momentum factor, so one is built here, simply:
at each month end ME(m) of the panel (`panel.month_end_idx`, else
`primitives.month_end_indices`), over Uv at that session, 12-1 momentum =
P[ME(m-1)] / P[ME(m-12)] - 1; UMD for month m+1 = the value-weighted
(market cap at ME(m)) return over month m+1 of the top 30% minus that of the
bottom 30% by momentum (at least `UMD_MIN_NAMES` names with a momentum, else
NaN). The four-factor matrix passed to `metrics.diagnostics(factor_returns=...)`
is aligned with `metrics.monthly_returns(result.sessions, ...)`'s months; a
month the run covers only partly (its first, unless it starts on the month's
first panel session, and its last, unless it ends on a month end) is NaN and
drops out of the regression.

The equity benchmark for beta and capture (`benchmark_returns`) is SPY when
the panel has it; the template benchmark (information ratio, tracking error)
is the equal-weight basket for trend templates and the cap-weighted universe
for factor templates.
"""

from __future__ import annotations

import math
from typing import Any, Optional, Sequence

import numpy as np

from server.quant_worker.catalog import cross_section, primitives, registry
from server.quant_worker.catalog.context import Panel
from server.quant_worker.engine import metrics
from server.quant_worker.engine.result import SimResult

SPY, IEF, BIL = "SPY", "IEF", "BIL"
SIXTY_FORTY = ((SPY, 0.6), (IEF, 0.4))
UMD_SHARE = 0.30
UMD_MIN_NAMES = 10
FACTOR_NAMES = ("MKT", "SMB", "HML", "UMD")


# --- helpers ------------------------------------------------------------------------------


def marks(close: np.ndarray) -> np.ndarray:
    """Close carried forward over missing bars; NaN before a column's first bar. 1-D or 2-D."""
    close = np.asarray(close, dtype=float)
    if close.ndim == 1:
        return marks(close[:, None])[:, 0]
    valid = ~np.isnan(close)
    rows = np.where(valid, np.arange(close.shape[0])[:, None], 0)
    np.maximum.accumulate(rows, axis=0, out=rows)
    out = np.take_along_axis(close, rows, axis=0)
    out[np.cumsum(valid, axis=0) == 0] = np.nan
    return out


def cash_returns(panel: Panel, start: int, end: int) -> np.ndarray:
    """The cash index's daily returns over panel rows [start, end], row 0 = 0."""
    c = np.asarray(panel.cash, dtype=float)[start:end + 1]
    out = np.zeros(c.size)
    with np.errstate(invalid="ignore", divide="ignore"):
        ratio = c[1:] / c[:-1] - 1.0
    out[1:] = np.where(np.isfinite(ratio), ratio, 0.0)
    return out


def _returns_from_values(values: np.ndarray) -> np.ndarray:
    out = np.zeros(values.size)
    with np.errstate(invalid="ignore", divide="ignore"):
        ratio = values[1:] / values[:-1] - 1.0
    out[1:] = np.where(np.isfinite(ratio), ratio, 0.0)
    return out


def summary(returns: Optional[np.ndarray], cash: Optional[np.ndarray]) -> dict[str, Any]:
    """CAGR, vol, excess Sharpe and max DD of a row-aligned daily series (row 0 dropped)."""
    if returns is None:
        return {"available": False, "cagr": None, "vol": None, "sharpe": None, "max_dd": None}
    r = np.asarray(returns, dtype=float)[1:]
    x = r - np.asarray(cash, dtype=float)[1:] if cash is not None else r
    return metrics.jsonable({
        "available": True, "cagr": metrics.cagr(r), "vol": metrics.annual_vol(r), "sharpe": metrics.sharpe(x),
        "max_dd": metrics.max_drawdown(metrics.wealth(r)),
    })


def columns_of(panel: Panel, tickers: Optional[Sequence[str]]) -> np.ndarray:
    if tickers is None:
        return np.arange(panel.n_symbols, dtype=np.int64)
    return np.array([panel.column(t) for t in tickers], dtype=np.int64)


# --- trend benchmarks ---------------------------------------------------------------------


def equal_weight_buy_and_hold(panel: Panel, cols: np.ndarray, start: int, end: int) -> Optional[np.ndarray]:
    """1/n per column at `start`, never rebalanced (module docstring); None without columns."""
    cols = np.asarray(cols, dtype=np.int64)
    if cols.size == 0:
        return None
    m = marks(panel.close[:end + 1, cols])[start:]
    c = np.asarray(panel.cash, dtype=float)[start:end + 1]
    growth = c / c[0] if c[0] > 0 else np.ones(c.size)
    have = np.isfinite(m)
    if not have.any():
        return None
    first = np.where(have.any(axis=0), np.argmax(have, axis=0), m.shape[0])
    values = np.zeros(m.shape)
    rows = np.arange(m.shape[0])[:, None]
    for j in range(cols.size):
        f = first[j]
        if f >= m.shape[0]:
            values[:, j] = growth  # never priced in the window: cash throughout
            continue
        values[:, j] = np.where(rows[:, 0] < f, growth, growth[f] * m[:, j] / m[f, j])
    return _returns_from_values(values.sum(axis=1) / cols.size)


def sixty_forty(panel: Panel, start: int, end: int) -> Optional[np.ndarray]:
    """60% SPY / 40% IEF rebalanced daily; None unless both columns exist with prices."""
    if not all(t in panel.tickers for t, _ in SIXTY_FORTY):
        return None
    out = np.zeros(end - start + 1)
    for ticker, weight in SIXTY_FORTY:
        m = marks(panel.close[:end + 1, panel.column(ticker)])[start:]
        if not np.isfinite(m).any():
            return None
        out += weight * _returns_from_values(m)
    return out


def single(panel: Panel, ticker: str, start: int, end: int) -> Optional[np.ndarray]:
    if ticker not in panel.tickers:
        return None
    m = marks(panel.close[:end + 1, panel.column(ticker)])[start:]
    return _returns_from_values(m) if np.isfinite(m).any() else None


def average_exposure(ew_returns: Optional[np.ndarray], avg_gross: float, cash: np.ndarray) -> Optional[np.ndarray]:
    if ew_returns is None or not math.isfinite(avg_gross):
        return None
    out = avg_gross * ew_returns + (1.0 - avg_gross) * cash
    out[0] = 0.0
    return out


# --- factor benchmarks --------------------------------------------------------------------


def _reconstitution_days(panel: Panel, start: int, end: int) -> list[int]:
    me = primitives.month_end_indices(panel)
    days = [int(d) for d in me if start <= d < end]
    if not days or days[0] != start:
        days.insert(0, start)
    return days


def universe_benchmarks(panel: Panel, params: Any, members: Optional[np.ndarray], start: int,
                        end: int) -> tuple[Optional[np.ndarray], Optional[np.ndarray], dict[str, Any]]:
    """(cap-weighted, equal-weighted) daily returns of Uv reconstituted monthly, and detail."""
    if panel.marketcap is None:
        return None, None, {"available": False, "reason": "the panel has no market caps"}
    m = marks(panel.close[:end + 1])
    days = _reconstitution_days(panel, start, end)
    cap_values = np.ones(end - start + 1)
    eq_values = np.ones(end - start + 1)
    sizes = []
    level_cap = level_eq = 1.0
    for k, d in enumerate(days):
        stop = days[k + 1] if k + 1 < len(days) else end
        uni = cross_section.stock_universe(panel, d, params, members=members, use_buffer=False)
        cols = uni.columns
        cols = cols[np.isfinite(m[d, cols]) & (m[d, cols] > 0)]
        sizes.append(int(cols.size))
        seg = slice(d - start, stop - start + 1)
        if cols.size == 0:
            cap_values[seg] = level_cap
            eq_values[seg] = level_eq
            continue
        rel = m[d:stop + 1, cols] / m[d, cols]
        rel = np.where(np.isfinite(rel), rel, 1.0)
        cap = np.nan_to_num(uni.marketcap[cols], nan=0.0)
        w_cap = cap / cap.sum() if cap.sum() > 0 else np.full(cols.size, 1.0 / cols.size)
        w_eq = np.full(cols.size, 1.0 / cols.size)
        cap_values[seg] = level_cap * (rel @ w_cap)
        eq_values[seg] = level_eq * (rel @ w_eq)
        level_cap, level_eq = float(cap_values[stop - start]), float(eq_values[stop - start])
    detail = {"available": True, "reconstitutions": len(days), "mean_names": float(np.mean(sizes)) if sizes else 0.0}
    return _returns_from_values(cap_values), _returns_from_values(eq_values), detail


def factor_month_ends(panel: Panel) -> np.ndarray:
    if panel.month_end_idx is not None:
        return np.asarray(panel.month_end_idx, dtype=np.int64)
    return primitives.month_end_indices(panel)


def momentum_factor(panel: Panel, params: Any, members: Optional[np.ndarray] = None) -> np.ndarray:
    """UMD per month end of `factor_month_ends(panel)` (module docstring); NaN where unknown."""
    me = factor_month_ends(panel)
    out = np.full(me.size, np.nan)
    if panel.marketcap is None:
        return out
    m = marks(panel.close)
    for k in range(12, me.size - 1):
        t = int(me[k])
        uni = cross_section.stock_universe(panel, t, params, members=members, use_buffer=False)
        cols = uni.columns
        with np.errstate(invalid="ignore", divide="ignore"):
            mom = m[int(me[k - 1]), cols] / m[int(me[k - 12]), cols] - 1.0
            nxt = m[int(me[k + 1]), cols] / m[t, cols] - 1.0
        cap = uni.marketcap[cols]
        ok = np.isfinite(mom) & np.isfinite(nxt) & np.isfinite(cap) & (cap > 0)
        if ok.sum() < UMD_MIN_NAMES:
            continue
        mom, nxt, cap = mom[ok], nxt[ok], cap[ok]
        n_side = max(1, int(math.floor(UMD_SHARE * mom.size)))
        order = np.argsort(-mom, kind="mergesort")
        top, bottom = order[:n_side], order[-n_side:]
        out[k + 1] = float(np.average(nxt[top], weights=cap[top]) - np.average(nxt[bottom], weights=cap[bottom]))
    return out


def factor_matrix(panel: Panel, result: SimResult, umd: Optional[np.ndarray]) -> Optional[dict[str, np.ndarray]]:
    """MKT, SMB, HML (and UMD) aligned with the run's calendar months; None without factors."""
    if panel.factors is None or panel.month_end_idx is None:
        return None
    months, _ = metrics.monthly_returns(result.sessions, result.returns)
    me = np.asarray(panel.month_end_idx, dtype=np.int64)
    sessions = np.asarray(panel.sessions).astype("datetime64[D]")
    by_month = {sessions[t].astype("datetime64[M]"): k for k, t in enumerate(me)}
    first_complete = result.start == 0 or (
        sessions[result.start - 1].astype("datetime64[M]") != sessions[result.start].astype("datetime64[M]"))
    last_complete = result.end in set(me.tolist())
    columns = {name: np.full(months.size, np.nan) for name in FACTOR_NAMES}
    factors = np.asarray(panel.factors, dtype=float)
    umd_me = factor_month_ends(panel)
    umd_by_month = {} if umd is None else {
        sessions[t].astype("datetime64[M]"): float(umd[k]) for k, t in enumerate(umd_me)}
    for i, month in enumerate(months):
        if (i == 0 and not first_complete) or (i == months.size - 1 and not last_complete):
            continue
        k = by_month.get(month)
        if k is not None:
            columns["MKT"][i], columns["SMB"][i], columns["HML"][i] = factors[k, 0], factors[k, 1], factors[k, 2]
        if month in umd_by_month:
            columns["UMD"][i] = umd_by_month[month]
    if umd is None:
        del columns["UMD"]
    return columns


# --- the section --------------------------------------------------------------------------


def benchmarks(panel: Panel, result: SimResult, *, template: str, params: Any, members: Optional[Sequence[str]],
               cash: np.ndarray) -> tuple[dict[str, Any], dict[str, Any]]:
    """(`diagnostics["benchmarks"]`, the keyword inputs for `metrics.diagnostics`)."""
    family = registry.spec(template).family
    start, end = result.start, result.end
    cols = columns_of(panel, members)
    net = np.asarray(result.returns, dtype=float)
    strategy_sharpe = metrics.sharpe(net[1:] - cash[1:])
    equity = single(panel, SPY, start, end)
    inputs: dict[str, Any] = {"benchmark_returns": equity, "sixty_forty_returns": sixty_forty(panel, start, end),
                              "template_benchmark_returns": None, "factor_returns": None}
    section: dict[str, Any] = {"family": family, "strategy_sharpe": strategy_sharpe,
                               "equity": summary(equity, cash), "sixty_forty": summary(inputs["sixty_forty_returns"], cash)}
    if family == "trend":
        ew = equal_weight_buy_and_hold(panel, cols, start, end)
        avg_gross = float(np.mean(result.gross_exposure)) if result.gross_exposure.size else math.nan
        avg = average_exposure(ew, avg_gross, cash)
        avg_summary = summary(avg, cash)
        bench_sharpe = avg_summary["sharpe"]
        section.update(
            equal_weight=summary(ew, cash),
            average_exposure={**avg_summary, "average_gross_exposure": avg_gross},
            beats_average_exposure=(None if bench_sharpe is None or not math.isfinite(strategy_sharpe)
                                    else bool(strategy_sharpe > bench_sharpe)),
        )
        inputs["template_benchmark_returns"] = ew
    else:
        member_cols = None if members is None else cols
        cap, eq, detail = universe_benchmarks(panel, params, member_cols, start, end)
        umd = momentum_factor(panel, params, member_cols) if panel.marketcap is not None else None
        factor_returns = factor_matrix(panel, result, umd)
        section.update(
            cap_weighted=summary(cap, cash), equal_weighted=summary(eq, cash), universe=detail,
            factor_regression={
                "factors": list(factor_returns) if factor_returns else [],
                "momentum_factor": "in-house UMD: value-weighted top 30% minus bottom 30% of 12-1 momentum in Uv",
                "months_with_all_factors": int(np.isfinite(np.column_stack(list(factor_returns.values()))).all(axis=1).sum())
                if factor_returns else 0,
            },
            beats_average_exposure=None,
        )
        inputs["template_benchmark_returns"] = cap
        inputs["factor_returns"] = factor_returns
        if inputs["benchmark_returns"] is None:
            inputs["benchmark_returns"] = cap
    return metrics.jsonable(section), inputs
