"""B2 diagnostics and significance statistics (intent §7, Appendix B2; R28, R29).

Every function here is pure: arrays in, numbers out, no I/O and no clock.
`diagnostics()` assembles the whole B2 table from a `SimResult` into the
JSON-able dict stored as `backtest_runs.diagnostics`; `B2_KEYS` lists every
dotted key it always writes (a value is `None` when its input was not supplied
or the sample is too short - never a missing key).

Conventions (stated once, used everywhere):

- **Periods.** Daily statistics annualise with `PERIODS_PER_YEAR = 252`;
  monthly ones with 12. A `SimResult`'s row 0 return is 0 by construction (it
  has no previous close), so the daily statistics drop it.
- **Sharpe** = mean / sample std (ddof = 1) × √periods, on excess returns when
  a cash series is supplied, raw returns otherwise.
- **Drawdowns** are positive magnitudes: `dd_t = 1 - W_t / max_{s≤t} W_s`.
- **Historical VaR / CVaR** at level α, on `n` returns: `k = ⌈n·(1-α)⌉` worst
  returns; VaR = the k-th worst, CVaR = the mean of the k worst; both reported
  as positive losses. An order-statistic rule, so a hand check needs no
  interpolation convention.
- **Percentiles** elsewhere (tail ratio, bootstrap) are NumPy's linear rule
  (Hyndman-Fan type 7), as in `data/factors.py`.
- **Moments.** Skew = m3 / m2^1.5 and kurtosis = m4 / m2² with population
  (1/n) central moments - the convention PSR/DSR are written in; "excess"
  kurtosis subtracts 3.
- **Newey-West** (1987) HAC errors with Bartlett weights; the lag rule is
  Newey & West (1994): `L = ⌊4 · (n / 100)^(2/9)⌋`, no small-sample
  degrees-of-freedom correction.
- **Lo (2002)** autocorrelation adjustment: the q-period Sharpe is
  `η(q) · SR` with `η(q) = q / √(q + 2 Σ_{k=1}^{q-1} (q-k) ρ_k)`; sample
  autocorrelations beyond the Newey-West lag are set to 0 (estimated at long
  lags they are noise). Its standard error is `η(q) · √((1 + SR²/2) / T)`,
  Lo's IID standard error carried through the same time-aggregation factor.
- **Break-even cost multiple** - the cost multiplier at which net Sharpe = 0 -
  is approximated on the same trades: net excess return at multiplier m is
  `gross - m · cost`, and ignoring the (second-order) change in its std, the
  Sharpe crosses 0 at `m* = mean(gross - cash) / mean(cost)`. Capped at
  `BREAK_EVEN_CAP` when a run pays (almost) no costs; 0 when the gross edge
  is not positive.
- **Significance** follows Bailey & López de Prado: PSR (2012), DSR (2014),
  MinTRL (2012), in per-observation (here daily) Sharpe units; Φ and Φ⁻¹ are
  `statistics.NormalDist` (no SciPy).

Inputs `diagnostics()` takes beside the result, each optional:
- `benchmark_returns` (the equity benchmark, SPY), `sixty_forty_returns`,
  `template_benchmark_returns` (IR and tracking error; falls back to
  `benchmark_returns`) and `cash_returns`: daily, aligned row-for-row with
  `result.sessions`;
- `factor_returns`: name -> monthly array aligned with `monthly_returns(
  result.sessions, result.returns)` months (in-house MKT, SMB, HML and
  momentum, R16);
- `prices`: the panel's close matrix (panel session index × column), for the
  signal diagnostics (IC, quintiles) and the long/short and asset-class
  contributions;
- `asset_classes`: one label per panel column (trend "return by asset class").
"""

from __future__ import annotations

import json
import math
from dataclasses import dataclass
from statistics import NormalDist
from typing import Any, Mapping, Optional, Sequence

import numpy as np

from server.quant_worker.engine.result import RoundTrip, SimResult

PERIODS_PER_YEAR = 252
MONTHS_PER_YEAR = 12
SESSIONS_PER_MONTH = 21  # forward-return horizon unit for the IC decay
EULER_GAMMA = 0.5772156649015329
BREAK_EVEN_CAP = 1000.0
IC_HORIZONS = tuple(range(1, 13))
IC_MIN_NAMES = 3
QUINTILE_MIN_NAMES = 5
ROLLING_MONTHS = 36
SPLIT_DATE = np.datetime64("2021-01-01")
CRISIS_YEAR = 2008
DIAGNOSTICS_VERSION = 1

_N = NormalDist()


# --- small helpers ---------------------------------------------------------------------


def _arr(x: Any) -> np.ndarray:
    return np.asarray(x, dtype=float).ravel()


def _num(x: Any) -> Optional[float]:
    """A finite float or None (JSON has no NaN or Infinity)."""
    if x is None:
        return None
    try:
        value = float(x)
    except (TypeError, ValueError):
        return None
    return value if math.isfinite(value) else None


def jsonable(obj: Any) -> Any:
    """Plain JSON types throughout: NumPy scalars unwrapped, non-finite floats to None."""
    if isinstance(obj, Mapping):
        return {str(k): jsonable(v) for k, v in obj.items()}
    if isinstance(obj, (list, tuple)):
        return [jsonable(v) for v in obj]
    if isinstance(obj, np.ndarray):
        return [jsonable(v) for v in obj.tolist()]
    if isinstance(obj, (bool, np.bool_)):
        return bool(obj)
    if isinstance(obj, (int, np.integer)):
        return int(obj)
    if isinstance(obj, (float, np.floating)):
        return _num(obj)
    if isinstance(obj, (np.datetime64,)):
        return str(obj)
    return obj


def mean(x: Any) -> float:
    a = _arr(x)
    return float(a.mean()) if a.size else math.nan


def std(x: Any, ddof: int = 1) -> float:
    a = _arr(x)
    return float(a.std(ddof=ddof)) if a.size > ddof else math.nan


def rankdata(x: Any) -> np.ndarray:
    """Ranks 1..n, ties sharing their average rank (SciPy's `rankdata(method="average")`)."""
    a = _arr(x)
    n = a.size
    if n == 0:
        return np.empty(0)
    order = np.argsort(a, kind="mergesort")
    sorted_a = a[order]
    boundaries = np.flatnonzero(np.concatenate(([True], sorted_a[1:] != sorted_a[:-1], [True])))
    counts = np.diff(boundaries)
    average = (boundaries[:-1] + boundaries[1:] - 1) / 2.0 + 1.0
    ranks = np.empty(n)
    ranks[order] = np.repeat(average, counts)
    return ranks


def pearson(x: Any, y: Any) -> float:
    a, b = _arr(x), _arr(y)
    if a.size < 2 or a.size != b.size:
        return math.nan
    da, db = a - a.mean(), b - b.mean()
    denom = math.sqrt(float(da @ da) * float(db @ db))
    return float(da @ db) / denom if denom > 0 else math.nan


def spearman(x: Any, y: Any) -> float:
    """Spearman rank correlation: Pearson on average-tie ranks."""
    return pearson(rankdata(x), rankdata(y))


def autocorrelation(x: Any, lag: int) -> float:
    """Sample autocorrelation ρ_k = Σ (x_t - x̄)(x_{t-k} - x̄) / Σ (x_t - x̄)²."""
    a = _arr(x)
    if lag <= 0 or a.size <= lag:
        return math.nan
    d = a - a.mean()
    denom = float(d @ d)
    return float(d[lag:] @ d[:-lag]) / denom if denom > 0 else math.nan


def moments(x: Any) -> tuple[float, float]:
    """(skew, kurtosis) with population central moments; kurtosis is raw (normal = 3)."""
    a = _arr(x)
    if a.size < 2:
        return math.nan, math.nan
    d = a - a.mean()
    m2 = float(np.mean(d**2))
    if m2 <= 0:
        return math.nan, math.nan
    return float(np.mean(d**3)) / m2**1.5, float(np.mean(d**4)) / m2**2


# --- Newey-West ------------------------------------------------------------------------


def newey_west_lags(n: int) -> int:
    """Newey & West (1994) plug-in rule: ⌊4 · (n/100)^(2/9)⌋ (0 for n < 1)."""
    return int(math.floor(4.0 * (n / 100.0) ** (2.0 / 9.0))) if n > 0 else 0


@dataclass(frozen=True)
class Regression:
    """OLS coefficients with Newey-West (Bartlett) standard errors. With `add_constant`,
    index 0 is the intercept."""

    coef: np.ndarray
    se: np.ndarray
    t: np.ndarray
    lags: int
    n: int


def ols_newey_west(y: Any, x: Any = None, *, lags: Optional[int] = None, add_constant: bool = True) -> Regression:
    """`y = X b + e` by `np.linalg.lstsq`; HAC covariance `(X'X)⁻¹ S (X'X)⁻¹` with
    `S = Σ_l w_l (Γ_l + Γ_l')`, `w_l = 1 - l/(L+1)`. Rows with a NaN anywhere drop."""
    yv = _arr(y)
    cols = [] if x is None else [np.asarray(x, dtype=float).reshape(yv.size, -1)]
    if add_constant:
        cols.insert(0, np.ones((yv.size, 1)))
    if not cols:
        raise ValueError("no regressors")
    X = np.hstack(cols)
    keep = np.isfinite(yv) & np.isfinite(X).all(axis=1)
    yv, X = yv[keep], X[keep]
    n, k = X.shape
    if n <= k:
        nan = np.full(k, np.nan)
        return Regression(nan, nan, nan, 0, n)
    coef = np.linalg.lstsq(X, yv, rcond=None)[0]
    resid = yv - X @ coef
    L = newey_west_lags(n) if lags is None else int(lags)
    L = max(0, min(L, n - 1))
    u = X * resid[:, None]
    S = u.T @ u
    for lag in range(1, L + 1):
        gamma = u[lag:].T @ u[:-lag]
        S += (1.0 - lag / (L + 1.0)) * (gamma + gamma.T)
    bread = np.linalg.pinv(X.T @ X)
    cov = bread @ S @ bread
    se = np.sqrt(np.clip(np.diag(cov), 0.0, None))
    with np.errstate(divide="ignore", invalid="ignore"):
        t = np.where(se > 0, coef / se, np.nan)
    return Regression(coef, se, t, L, n)


def newey_west_t(x: Any, *, lags: Optional[int] = None) -> float:
    """Newey-West t-statistic of a series' mean (a regression on a constant)."""
    return float(ols_newey_west(x, None, lags=lags).t[0])


# --- return / risk ---------------------------------------------------------------------


def wealth(returns: Any) -> np.ndarray:
    """Cumulative wealth from 1: (n + 1,) values, W_0 = 1."""
    r = _arr(returns)
    return np.concatenate(([1.0], np.cumprod(1.0 + r)))


def cagr(returns: Any, periods_per_year: int = PERIODS_PER_YEAR) -> float:
    r = _arr(returns)
    if r.size == 0:
        return math.nan
    total = float(np.prod(1.0 + r))
    if total <= 0:
        return -1.0
    return total ** (periods_per_year / r.size) - 1.0


def annual_vol(returns: Any, periods_per_year: int = PERIODS_PER_YEAR) -> float:
    return std(returns) * math.sqrt(periods_per_year)


def sharpe(returns: Any, periods_per_year: int = PERIODS_PER_YEAR) -> float:
    r = _arr(returns)
    s = std(r)
    if not (s > 0):
        return math.nan
    return float(r.mean()) / s * math.sqrt(periods_per_year)


def lo_sharpe(returns: Any, q: int = PERIODS_PER_YEAR, *, lags: Optional[int] = None) -> dict[str, float]:
    """Lo (2002): the q-period Sharpe `η(q)·SR` and its standard error (module docstring)."""
    r = _arr(returns)
    n = r.size
    s = std(r)
    if n < 3 or not (s > 0):
        return {"sharpe": math.nan, "se": math.nan, "eta": math.nan, "lags": 0}
    sr = float(r.mean()) / s
    L = newey_west_lags(n) if lags is None else int(lags)
    L = max(0, min(L, q - 1, n - 1))
    denom = q + 2.0 * sum((q - k) * autocorrelation(r, k) for k in range(1, L + 1))
    if not (denom > 0):
        return {"sharpe": math.nan, "se": math.nan, "eta": math.nan, "lags": L}
    eta = q / math.sqrt(denom)
    return {"sharpe": eta * sr, "se": eta * math.sqrt((1.0 + 0.5 * sr * sr) / n), "eta": eta, "lags": L}


def sortino(returns: Any, periods_per_year: int = PERIODS_PER_YEAR) -> float:
    """Annualised mean over the annualised downside deviation below 0,
    `DD = √mean(min(r, 0)²)` taken over every period (not only the losing ones)."""
    r = _arr(returns)
    if r.size == 0:
        return math.nan
    downside = math.sqrt(float(np.mean(np.minimum(r, 0.0) ** 2)))
    if not (downside > 0):
        return math.nan
    return float(r.mean()) * periods_per_year / (downside * math.sqrt(periods_per_year))


def calmar(returns: Any, periods_per_year: int = PERIODS_PER_YEAR) -> float:
    """CAGR / |max DD| of the wealth path the returns compound into."""
    d = max_drawdown(wealth(returns))
    return cagr(returns, periods_per_year) / d if d > 0 else math.nan


# --- drawdowns -------------------------------------------------------------------------


def drawdown_series(nav: Any) -> np.ndarray:
    """`1 - nav / running peak` (≥ 0) for a NAV or wealth path."""
    w = _arr(nav)
    if w.size == 0:
        return w
    return 1.0 - w / np.maximum.accumulate(w)


def max_drawdown(nav: Any) -> float:
    dd = drawdown_series(nav)
    return float(dd.max()) if dd.size else math.nan


def drawdown_episodes(nav: Any) -> list[tuple[int, int, float]]:
    """(first row under water, last row under water, trough depth) per episode; an
    episode still open at the end runs to the last row."""
    dd = drawdown_series(nav)
    episodes: list[tuple[int, int, float]] = []
    start = None
    for i, value in enumerate(dd):
        if value > 0 and start is None:
            start = i
        elif value <= 0 and start is not None:
            episodes.append((start, i - 1, float(dd[start:i].max())))
            start = None
    if start is not None:
        episodes.append((start, dd.size - 1, float(dd[start:].max())))
    return episodes


def average_drawdown(nav: Any) -> float:
    """Mean trough depth over every drawdown episode (0 when the path never falls)."""
    episodes = drawdown_episodes(nav)
    return float(np.mean([e[2] for e in episodes])) if episodes else 0.0


def longest_underwater(nav: Any) -> int:
    """Longest run of consecutive rows below the running peak, in rows (sessions)."""
    episodes = drawdown_episodes(nav)
    return max((e[1] - e[0] + 1 for e in episodes), default=0)


def ulcer_index(nav: Any) -> float:
    """√mean(DD²) over the drawdown series (a fraction, not percent)."""
    dd = drawdown_series(nav)
    return math.sqrt(float(np.mean(dd**2))) if dd.size else math.nan


def cdar(nav: Any, level: float = 0.95) -> float:
    """CDaR: mean of the worst ⌈n·(1 - level)⌉ values of the drawdown series."""
    dd = drawdown_series(nav)
    if dd.size == 0:
        return math.nan
    k = max(1, math.ceil(dd.size * (1.0 - level) - 1e-9))
    return float(np.sort(dd)[::-1][:k].mean())


# --- tail ------------------------------------------------------------------------------


def var_cvar(returns: Any, level: float = 0.95) -> tuple[float, float]:
    """Historical (VaR, CVaR) at `level` as positive losses (order-statistic rule)."""
    r = _arr(returns)
    if r.size == 0:
        return math.nan, math.nan
    k = max(1, math.ceil(r.size * (1.0 - level) - 1e-9))
    worst = np.sort(r)[:k]
    return -float(worst[-1]), -float(worst.mean())


def tail_ratio(returns: Any) -> float:
    """p95 / |p5| (linear percentiles)."""
    r = _arr(returns)
    if r.size < 2:
        return math.nan
    p95, p5 = np.percentile(r, [95, 5])
    return float(p95) / abs(float(p5)) if p5 != 0 else math.nan


# --- benchmark-relative ----------------------------------------------------------------


def beta(returns: Any, benchmark: Any) -> float:
    r, b = _arr(returns), _arr(benchmark)
    vb = std(b) ** 2
    if not (vb > 0) or r.size != b.size:
        return math.nan
    return float(np.cov(r, b, ddof=1)[0, 1]) / vb


def capture_ratios(returns: Any, benchmark: Any) -> tuple[float, float]:
    """(up, down) capture: mean strategy return over mean benchmark return, in the
    periods the benchmark rose (> 0) and fell (< 0). Arithmetic means."""
    r, b = _arr(returns), _arr(benchmark)
    up, down = b > 0, b < 0
    up_c = float(r[up].mean() / b[up].mean()) if up.any() else math.nan
    down_c = float(r[down].mean() / b[down].mean()) if down.any() else math.nan
    return up_c, down_c


def tracking(returns: Any, benchmark: Any, periods_per_year: int = PERIODS_PER_YEAR) -> tuple[float, float]:
    """(information ratio, tracking error), both annualised, on active = r - b."""
    active = _arr(returns) - _arr(benchmark)
    te = std(active) * math.sqrt(periods_per_year)
    if not (te > 0):
        return math.nan, te
    return float(active.mean()) * periods_per_year / te, te


def factor_alpha(returns: Any, factors: Mapping[str, Any], *, lags: Optional[int] = None) -> dict[str, Any]:
    """Time-series regression of (excess) returns on factor returns with Newey-West
    errors: alpha per period, its t, and each beta with its t."""
    names = list(factors)
    X = np.column_stack([_arr(factors[k]) for k in names]) if names else None
    reg = ols_newey_west(returns, X, lags=lags)
    return {
        "alpha": _num(reg.coef[0]),
        "alpha_t": _num(reg.t[0]),
        "betas": {k: _num(reg.coef[i + 1]) for i, k in enumerate(names)},
        "beta_t": {k: _num(reg.t[i + 1]) for i, k in enumerate(names)},
        "nw_lags": reg.lags,
        "n": reg.n,
    }


# --- implementation --------------------------------------------------------------------


def annual_turnover_one_way(turnover: Any, periods_per_year: int = PERIODS_PER_YEAR) -> float:
    """`turnover` is two-way (Σ|fills| / NAV); one-way annual = Σ / 2 / years."""
    t = _arr(turnover)
    return float(t.sum()) / 2.0 / (t.size / periods_per_year) if t.size else math.nan


def cost_drag_bp(cost_returns: Any, periods_per_year: int = PERIODS_PER_YEAR) -> float:
    """Mean cost return × periods per year, in basis points."""
    c = _arr(cost_returns)
    return float(c.mean()) * periods_per_year * 1e4 if c.size else math.nan


def break_even_cost_multiple(gross_returns: Any, cost_returns: Any, cash_returns: Any = None) -> float:
    """`m* = mean(gross - cash) / mean(cost)` (module docstring: an approximation that
    ignores the change of the return std with m). Capped at `BREAK_EVEN_CAP`."""
    g, c = _arr(gross_returns), _arr(cost_returns)
    if cash_returns is not None:
        g = g - _arr(cash_returns)
    edge, cost = float(g.mean()), float(c.mean())
    if not (edge > 0):
        return 0.0
    if cost <= edge / BREAK_EVEN_CAP:
        return BREAK_EVEN_CAP
    return edge / cost


def holding_periods(round_trips: Sequence[RoundTrip]) -> dict[str, Any]:
    """Distribution of closed trips' lengths (exit_idx - entry_idx, sessions)."""
    closed = np.array([t.exit_idx - t.entry_idx for t in round_trips if not t.open], dtype=float)
    out: dict[str, Any] = {"n_closed": int(closed.size), "n_open": sum(1 for t in round_trips if t.open)}
    if closed.size:
        q = np.percentile(closed, [10, 25, 50, 75, 90])
        out.update(mean=float(closed.mean()), p10=q[0], p25=q[1], median=q[2], p75=q[3], p90=q[4], max=float(closed.max()))
    else:
        out.update(mean=None, p10=None, p25=None, median=None, p75=None, p90=None, max=None)
    return out


def effective_n(weights: Any) -> np.ndarray:
    """Per row: 1 / Σ v², v = w / Σ|w| (the invested book normalised, so one holding is 1
    whatever its size); NaN where nothing is held."""
    w = np.asarray(weights, dtype=float)
    w = np.nan_to_num(w.reshape(w.shape[0], -1))
    magnitude = np.abs(w)
    gross = magnitude.sum(axis=1)
    del magnitude
    out = np.full(w.shape[0], np.nan)
    held = gross > 0
    # In place, the same divisions and squares (R116): one (T, N) temporary beside `w`, not three.
    v = w[held]
    del w
    v /= gross[held, None]
    np.square(v, out=v)
    out[held] = 1.0 / v.sum(axis=1)
    return out


# --- monthly aggregation ---------------------------------------------------------------


def monthly_returns(sessions: Any, returns: Any) -> tuple[np.ndarray, np.ndarray]:
    """Calendar months (datetime64[M]) and their compounded returns."""
    s = np.asarray(sessions).astype("datetime64[D]")
    r = _arr(returns)
    months = s.astype("datetime64[M]")
    if r.size == 0:
        return months[:0], r
    unique, inverse = np.unique(months, return_inverse=True)
    log_growth = np.zeros(unique.size)
    np.add.at(log_growth, inverse, np.log1p(r))
    return unique, np.expm1(log_growth)


# --- signal ----------------------------------------------------------------------------


def forward_returns(prices: Any, idx: int, horizon_sessions: int) -> Optional[np.ndarray]:
    p = np.asarray(prices, dtype=float)
    if idx < 0 or idx + horizon_sessions >= p.shape[0]:
        return None
    with np.errstate(divide="ignore", invalid="ignore"):
        return p[idx + horizon_sessions] / p[idx] - 1.0


def rank_ic(signal: Any, forward: Any, min_names: int = IC_MIN_NAMES) -> float:
    """Spearman IC across the columns where both are finite."""
    s, f = _arr(signal), _arr(forward)
    ok = np.isfinite(s) & np.isfinite(f)
    return spearman(s[ok], f[ok]) if ok.sum() >= min_names else math.nan


def ic_statistics(
    signals: Mapping[int, Any], prices: Any, horizons: Sequence[int] = IC_HORIZONS, *, lags: Optional[int] = None
) -> dict[str, Any]:
    """Rank IC of each signal day's signal against the h-month forward return
    (h × `SESSIONS_PER_MONTH` sessions): mean, std, IR (mean / std, per observation),
    Newey-West t at h = 1, and the mean IC per horizon (decay)."""
    days = sorted(signals)
    decay: dict[str, Any] = {}
    series_1: list[float] = []
    for h in horizons:
        values = []
        for d in days:
            fwd = forward_returns(prices, d, h * SESSIONS_PER_MONTH)
            if fwd is None:
                continue
            ic = rank_ic(signals[d], fwd)
            if math.isfinite(ic):
                values.append(ic)
        decay[str(h)] = _num(np.mean(values)) if values else None
        if h == horizons[0]:
            series_1 = values
    ic = np.array(series_1)
    out = {"ic_mean": None, "ic_std": None, "ic_ir": None, "ic_t_nw": None, "ic_n": int(ic.size), "ic_decay": decay}
    if ic.size >= 2:
        s = std(ic)
        out.update(
            ic_mean=_num(ic.mean()), ic_std=_num(s), ic_ir=_num(ic.mean() / s) if s > 0 else None,
            ic_t_nw=_num(newey_west_t(ic, lags=lags)),
        )
    return out


def quintile_statistics(signals: Mapping[int, Any], prices: Any, horizon_sessions: int = SESSIONS_PER_MONTH) -> dict[str, Any]:
    """Mean forward return per signal quintile (1 = lowest signal), averaged over signal
    days with ≥ 5 names; monotonicity = Spearman(quintile, mean return); spread = Q5 - Q1."""
    sums, count = np.zeros(5), 0
    for d in sorted(signals):
        fwd = forward_returns(prices, d, horizon_sessions)
        if fwd is None:
            continue
        s, f = _arr(signals[d]), _arr(fwd)
        ok = np.isfinite(s) & np.isfinite(f)
        n = int(ok.sum())
        if n < QUINTILE_MIN_NAMES:
            continue
        order = np.argsort(s[ok], kind="mergesort")
        bucket = np.empty(n, dtype=int)
        bucket[order] = (np.arange(n) * 5) // n
        means = np.array([f[ok][bucket == q].mean() for q in range(5)])
        sums += means
        count += 1
    if not count:
        return {"quintile_returns": None, "quintile_monotonicity": None, "quintile_spread": None, "quintile_n": 0}
    q = sums / count
    return {
        "quintile_returns": [float(v) for v in q],
        "quintile_monotonicity": _num(spearman(np.arange(1, 6), q)),
        "quintile_spread": float(q[4] - q[0]),
        "quintile_n": count,
    }


def thin_to_month_end(signals: Mapping[int, Any], start: int, sessions: Any) -> dict[int, Any]:
    """Keep the last signal day of each calendar month inside the simulated window, so
    a daily signal (T1) and a monthly one are sampled alike and h = 1 ICs do not overlap."""
    s = np.asarray(sessions).astype("datetime64[M]")
    last: dict[Any, int] = {}
    for d in sorted(signals):
        row = d - start
        if 0 <= row < s.size:
            last[s[row]] = d
    return {d: signals[d] for d in last.values()}


def contributions(result: SimResult, prices: Any, asset_classes: Optional[Sequence[str]] = None) -> dict[str, Any]:
    """Σ_t w_{t-1} · asset return_t split into long and short sides, and by asset class."""
    p = np.asarray(prices, dtype=float)
    start, end = result.start, result.end
    if end >= p.shape[0] or end - start + 1 < 2:
        return {"long": None, "short": None, "by_asset_class": None}
    # Sessions start..end as slices, and every product formed in one reused buffer (R116): the
    # same elementwise operations and sums as before over three (T, N) arrays, not seven.
    with np.errstate(divide="ignore", invalid="ignore"):
        asset = np.divide(p[start + 1:end + 1], p[start:end])
    np.subtract(asset, 1.0, out=asset)
    np.nan_to_num(asset, copy=False, nan=0.0, posinf=0.0, neginf=0.0)
    w_prev = np.nan_to_num(np.asarray(result.weights, dtype=float)[:-1])
    product = np.maximum(w_prev, 0.0)
    product *= asset
    long_side = float(product.sum())
    np.minimum(w_prev, 0.0, out=product)
    product *= asset
    short_side = float(product.sum())
    by_class = None
    if asset_classes is not None:
        labels = list(asset_classes)
        by_class = {}
        np.multiply(w_prev, asset, out=product)
        per_column = product.sum(axis=0)
        for j, label in enumerate(labels[: per_column.size]):
            by_class[label] = by_class.get(label, 0.0) + float(per_column[j])
    return {"long": long_side, "short": short_side, "by_asset_class": by_class}


# --- concentration and stability ------------------------------------------------------


def top_months_share(monthly: Any, share: float = 0.05) -> float:
    """Σ of the best ⌈M·share⌉ monthly returns over Σ of all monthly returns (arithmetic
    P&L in NAV fractions); NaN when total P&L is not positive."""
    m = _arr(monthly)
    total = float(m.sum())
    if m.size == 0 or not (total > 0):
        return math.nan
    k = max(1, math.ceil(m.size * share - 1e-9))
    return float(np.sort(m)[::-1][:k].sum()) / total


def ex_top_months_sharpe(monthly: Any, k: int = 10) -> float:
    m = _arr(monthly)
    if m.size <= k + 1:
        return math.nan
    return sharpe(np.sort(m)[: m.size - k], MONTHS_PER_YEAR)


def rolling_sharpe(monthly: Any, window: int = ROLLING_MONTHS) -> np.ndarray:
    """Annualised Sharpe over each trailing `window` months (len M - window + 1)."""
    m = _arr(monthly)
    if m.size < window:
        return np.empty(0)
    return np.array([sharpe(m[i - window + 1 : i + 1], MONTHS_PER_YEAR) for i in range(window - 1, m.size)])


def _period_summary(returns: np.ndarray, excess: np.ndarray) -> dict[str, Any]:
    if returns.size < 2:
        return {"n": int(returns.size), "cagr": None, "vol": None, "sharpe": None, "max_dd": None}
    return {
        "n": int(returns.size),
        "cagr": _num(cagr(returns)),
        "vol": _num(annual_vol(returns)),
        "sharpe": _num(sharpe(excess)),
        "max_dd": _num(max_drawdown(wealth(returns))),
    }


# --- significance (Bailey & López de Prado) -------------------------------------------


def _sr_denominator(sr: float, skew: float, kurtosis: float) -> float:
    return 1.0 - skew * sr + (kurtosis - 1.0) / 4.0 * sr * sr


def psr(sr: float, sr_star: float, n_obs: int, skew: float, kurtosis: float) -> float:
    """Probabilistic Sharpe ratio (2012): Φ((SR - SR*)·√(T-1) / √(1 - γ3·SR + (γ4-1)/4·SR²)).
    Per-observation Sharpe ratios; `kurtosis` is raw (normal = 3)."""
    denom = _sr_denominator(sr, skew, kurtosis)
    if n_obs < 2 or not (denom > 0):
        return math.nan
    return _N.cdf((sr - sr_star) * math.sqrt(n_obs - 1) / math.sqrt(denom))


def expected_max_sharpe(n_trials: int, trial_sharpe_variance: float) -> float:
    """E[max SR] over N trials (2014, Euler-Mascheroni approximation):
    √V · ((1-γ)·Φ⁻¹(1 - 1/N) + γ·Φ⁻¹(1 - 1/(N·e))); 0 for a single trial."""
    if n_trials <= 1 or not (trial_sharpe_variance > 0):
        return 0.0
    return math.sqrt(trial_sharpe_variance) * (
        (1.0 - EULER_GAMMA) * _N.inv_cdf(1.0 - 1.0 / n_trials)
        + EULER_GAMMA * _N.inv_cdf(1.0 - 1.0 / (n_trials * math.e))
    )


def dsr(sr: float, n_obs: int, skew: float, kurtosis: float, n_trials: int, trial_sharpe_variance: float) -> float:
    """Deflated Sharpe ratio (2014): PSR at SR* = E[max SR] of N trials. All Sharpe
    inputs (and the trial variance) per observation."""
    return psr(sr, expected_max_sharpe(n_trials, trial_sharpe_variance), n_obs, skew, kurtosis)


def min_trl(sr: float, sr_star: float, skew: float, kurtosis: float, confidence: float = 0.95) -> float:
    """Minimum track record length (2012), in observations:
    1 + (1 - γ3·SR + (γ4-1)/4·SR²) · (Φ⁻¹(confidence) / (SR - SR*))². Infinite when SR ≤ SR*."""
    if not (sr > sr_star):
        return math.inf
    return 1.0 + _sr_denominator(sr, skew, kurtosis) * (_N.inv_cdf(confidence) / (sr - sr_star)) ** 2


def significance(
    excess_returns: Any,
    *,
    periods_per_year: int = PERIODS_PER_YEAR,
    published_sharpe: Optional[float] = None,
    haircut: float = 0.5,
    n_trials: int = 1,
    trial_sharpe_variance: Optional[float] = None,
) -> dict[str, Any]:
    """PSR vs 0 and vs the haircut published Sharpe, DSR and MinTRL for a return series.
    `published_sharpe` and `trial_sharpe_variance` are annualised (variance of annual
    Sharpe ratios); they are converted to per-observation units here. With more than one
    trial and no variance the DSR is unknown (None, which fails its gate; R102): a variance
    of 0 would deflate nothing, whatever N is."""
    r = _arr(excess_returns)
    n = r.size
    s = std(r)
    skew, kurt = moments(r)
    sr = float(r.mean()) / s if s > 0 else math.nan
    out = _significance_core(sr, n, skew, kurt, n_trials, trial_sharpe_variance, periods_per_year)
    haircut_sr = None if published_sharpe is None else haircut * published_sharpe
    haircut_period = None if haircut_sr is None else haircut_sr / math.sqrt(periods_per_year)
    trl = min_trl(sr, 0.0, skew, kurt) if math.isfinite(sr) else math.nan
    return {
        "sharpe_period": _num(sr),
        "skew": _num(skew),
        "kurtosis": _num(kurt),
        "n_obs": int(n),
        "psr_zero": _num(psr(sr, 0.0, n, skew, kurt)),
        "haircut_sharpe": _num(haircut_sr),
        "psr_haircut": None if haircut_period is None else _num(psr(sr, haircut_period, n, skew, kurt)),
        **out,
        "min_trl_obs": _num(trl),
        "min_trl_years": _num(trl / periods_per_year),
    }


def _significance_core(sr: float, n_obs: int, skew: float, kurtosis: float, n_trials: int,
                       trial_sharpe_variance: Optional[float], periods_per_year: int) -> dict[str, Any]:
    if int(n_trials) > 1 and trial_sharpe_variance is None:
        sr0 = None
    else:
        var_period = 0.0 if trial_sharpe_variance is None else trial_sharpe_variance / periods_per_year
        sr0 = expected_max_sharpe(int(n_trials), var_period)
    return {
        "n_trials": int(n_trials),
        "trial_sharpe_variance": _num(trial_sharpe_variance),
        "expected_max_sharpe": None if sr0 is None else _num(sr0 * math.sqrt(periods_per_year)),
        "dsr": None if sr0 is None else _num(psr(sr, sr0, n_obs, skew, kurtosis)),
    }


def deflate(sig: Mapping[str, Any], trial_sharpe_variance: float,
            periods_per_year: int = PERIODS_PER_YEAR) -> dict[str, Any]:
    """`significance()`'s output with the DSR recomputed at a trial-Sharpe variance found
    later (the sensitivity grid's, R102). Unchanged when a stored input is missing."""
    keys = ("sharpe_period", "n_obs", "skew", "kurtosis", "n_trials")
    if any(sig.get(k) is None for k in keys):
        return dict(sig)
    core = _significance_core(float(sig["sharpe_period"]), int(sig["n_obs"]), float(sig["skew"]),
                              float(sig["kurtosis"]), int(sig["n_trials"]), float(trial_sharpe_variance),
                              periods_per_year)
    return {**sig, **core}


# --- the stored table ------------------------------------------------------------------

# Every dotted key `diagnostics()` writes (R28's `test_every_b2_diagnostic_is_stored`).
B2_KEYS: tuple[str, ...] = (
    "return_risk.cagr", "return_risk.vol", "return_risk.sharpe", "return_risk.sharpe_lo", "return_risk.sharpe_se_lo",
    "return_risk.sortino", "return_risk.calmar",
    "drawdown.max_dd", "drawdown.avg_dd", "drawdown.longest_underwater_sessions", "drawdown.ulcer", "drawdown.cdar95",
    "tail.var95_daily", "tail.cvar95_daily", "tail.var99_daily", "tail.cvar99_daily",
    "tail.var95_monthly", "tail.cvar95_monthly", "tail.var99_monthly", "tail.cvar99_monthly",
    "tail.skew", "tail.excess_kurtosis", "tail.worst_day", "tail.worst_month", "tail.tail_ratio",
    "tail.monthly_vol", "tail.es99_monthly_over_sigma",
    "benchmark.equity.beta", "benchmark.equity.correlation", "benchmark.equity.up_capture",
    "benchmark.equity.down_capture",
    "benchmark.sixty_forty.beta", "benchmark.sixty_forty.correlation", "benchmark.sixty_forty.up_capture",
    "benchmark.sixty_forty.down_capture",
    "benchmark.template.information_ratio", "benchmark.template.tracking_error",
    "benchmark.factor.alpha", "benchmark.factor.alpha_t", "benchmark.factor.betas",
    "implementation.turnover_annual_one_way", "implementation.cost_drag_bp",
    "implementation.break_even_cost_multiple", "implementation.holding_period", "implementation.effective_n_mean",
    "signal.ic_mean", "signal.ic_ir", "signal.ic_t_nw", "signal.ic_decay", "signal.quintile_monotonicity",
    "signal.quintile_spread", "signal.long_contribution", "signal.short_contribution", "signal.by_asset_class",
    "signal.worst_equity_months_return",
    "concentration.top5pct_months_pnl_share", "concentration.ex_top10_months_sharpe",
    "stability.rolling36_sharpe", "stability.rolling36_positive_share", "stability.subperiods",
    "significance.psr_zero", "significance.psr_haircut", "significance.dsr", "significance.n_trials",
    "significance.trial_sharpe_variance", "significance.skew", "significance.kurtosis", "significance.n_obs",
    "significance.expected_max_sharpe", "significance.min_trl_obs", "significance.min_trl_years",
    "bootstrap.sharpe_p5", "bootstrap.sharpe_p50", "bootstrap.sharpe_p95", "bootstrap.max_dd_p5",
    "bootstrap.max_dd_p50", "bootstrap.max_dd_p95", "bootstrap.p_loss",
)


def get_path(diag: Mapping[str, Any], dotted: str, default: Any = None) -> Any:
    node: Any = diag
    for part in dotted.split("."):
        if not isinstance(node, Mapping) or part not in node:
            return default
        node = node[part]
    return node


def has_path(diag: Mapping[str, Any], dotted: str) -> bool:
    sentinel = object()
    return get_path(diag, dotted, sentinel) is not sentinel


def _relative(r: np.ndarray, b: Optional[np.ndarray], sessions: np.ndarray) -> dict[str, Any]:
    if b is None:
        return {"beta": None, "correlation": None, "up_capture": None, "down_capture": None}
    _, rm = monthly_returns(sessions, r)
    _, bm = monthly_returns(sessions, b)
    up, down = capture_ratios(rm, bm)
    return {"beta": _num(beta(r, b)), "correlation": _num(pearson(r, b)), "up_capture": _num(up), "down_capture": _num(down)}


def diagnostics(
    result: SimResult,
    *,
    benchmark_returns: Any = None,
    sixty_forty_returns: Any = None,
    template_benchmark_returns: Any = None,
    factor_returns: Optional[Mapping[str, Any]] = None,
    cash_returns: Any = None,
    prices: Any = None,
    asset_classes: Optional[Sequence[str]] = None,
    template: Optional[str] = None,
    template_family: str = "trend",
    published_sharpe: Optional[float] = None,
    n_trials: int = 1,
    trial_sharpe_variance: Optional[float] = None,
    bootstrap_paths: int = 10_000,
    bootstrap_seed: int = 0,
    mean_block: int = 20,
) -> dict[str, Any]:
    """The B2 table for one run, as plain JSON (see the module docstring for the inputs).

    `bootstrap_paths=0` skips the resampling section (its keys stay, as None)."""
    from server.quant_worker.engine.validation import bootstrap as bs  # validation imports metrics

    sessions = np.asarray(result.sessions).astype("datetime64[D]")
    r_all = _arr(result.returns)
    r = r_all[1:]
    s = sessions[1:]
    cash = None if cash_returns is None else _arr(cash_returns)[1:]
    excess = r - cash if cash is not None else r
    nav = _arr(result.nav)
    months, rm = monthly_returns(sessions, r_all)
    monthly_excess = rm
    if cash is not None:
        _, cm = monthly_returns(sessions, _arr(cash_returns))
        monthly_excess = rm - cm

    # return / risk
    lo = lo_sharpe(excess)
    growth = cagr(r)
    mdd = max_drawdown(nav)
    return_risk = {
        "cagr": _num(growth), "vol": _num(annual_vol(r)), "sharpe": _num(sharpe(excess)),
        "sharpe_lo": _num(lo["sharpe"]), "sharpe_se_lo": _num(lo["se"]), "sharpe_lo_lags": lo["lags"],
        "sortino": _num(sortino(r)), "calmar": _num(growth / mdd) if mdd and mdd > 0 else None,
    }
    drawdown = {
        "max_dd": _num(mdd), "avg_dd": _num(average_drawdown(nav)),
        "longest_underwater_sessions": longest_underwater(nav), "ulcer": _num(ulcer_index(nav)),
        "cdar95": _num(cdar(nav, 0.95)),
    }

    # tail
    skew, kurt = moments(r)
    v95, c95 = var_cvar(r, 0.95)
    v99, c99 = var_cvar(r, 0.99)
    mv95, mc95 = var_cvar(rm, 0.95)
    mv99, mc99 = var_cvar(rm, 0.99)
    msig = std(rm)
    tail = {
        "var95_daily": _num(v95), "cvar95_daily": _num(c95), "var99_daily": _num(v99), "cvar99_daily": _num(c99),
        "var95_monthly": _num(mv95), "cvar95_monthly": _num(mc95), "var99_monthly": _num(mv99),
        "cvar99_monthly": _num(mc99), "skew": _num(skew), "excess_kurtosis": _num(kurt - 3.0),
        "worst_day": _num(r.min()) if r.size else None, "worst_month": _num(rm.min()) if rm.size else None,
        "tail_ratio": _num(tail_ratio(r)), "monthly_vol": _num(msig),
        "es99_monthly_over_sigma": _num(mc99 / msig) if msig and msig > 0 else None,
    }

    # benchmark-relative
    bench = None if benchmark_returns is None else _arr(benchmark_returns)[1:]
    sixty = None if sixty_forty_returns is None else _arr(sixty_forty_returns)[1:]
    tmpl = _arr(template_benchmark_returns)[1:] if template_benchmark_returns is not None else bench
    ir, te = tracking(r, tmpl) if tmpl is not None else (math.nan, math.nan)
    factor: dict[str, Any] = {"alpha": None, "alpha_t": None, "betas": None, "beta_t": None, "nw_lags": None, "n": 0}
    if factor_returns:
        factor = factor_alpha(monthly_excess, factor_returns)
    benchmark = {
        "equity": _relative(r, bench, s),
        "sixty_forty": _relative(r, sixty, s),
        "template": {"information_ratio": _num(ir), "tracking_error": _num(te)},
        "factor": factor,
    }

    # implementation
    eff = effective_n(result.weights)
    implementation = {
        "turnover_annual_one_way": _num(annual_turnover_one_way(_arr(result.turnover)[1:])),
        "cost_drag_bp": _num(cost_drag_bp(_arr(result.cost_returns)[1:])),
        "break_even_cost_multiple": _num(
            break_even_cost_multiple(_arr(result.gross_returns)[1:], _arr(result.cost_returns)[1:], cash)
        ),
        "holding_period": holding_periods(result.round_trips),
        "effective_n_mean": _num(np.nanmean(eff)) if np.isfinite(eff).any() else None,
        "effective_n_last": _num(eff[-1]) if eff.size else None,
    }

    # signal
    signal: dict[str, Any] = {
        "ic_mean": None, "ic_std": None, "ic_ir": None, "ic_t_nw": None, "ic_n": 0, "ic_decay": None,
        "quintile_returns": None, "quintile_monotonicity": None, "quintile_spread": None, "quintile_n": 0,
        "long_contribution": None, "short_contribution": None, "by_asset_class": None,
        "worst_equity_months_return": None,
    }
    if prices is not None:
        if result.signals:
            sampled = thin_to_month_end(result.signals, result.start, sessions)
            signal.update(ic_statistics(sampled, prices))
            signal.update(quintile_statistics(sampled, prices))
        parts = contributions(result, prices, asset_classes)
        signal.update(long_contribution=parts["long"], short_contribution=parts["short"],
                      by_asset_class=parts["by_asset_class"])
    if bench is not None and rm.size:
        _, bm = monthly_returns(sessions, _arr(benchmark_returns))
        k = max(1, math.ceil(bm.size * 0.10 - 1e-9))
        worst = np.argsort(bm, kind="mergesort")[:k]
        signal["worst_equity_months_return"] = _num(rm[worst].mean())

    # concentration and stability
    roll = rolling_sharpe(monthly_excess)
    concentration = {
        "top5pct_months_pnl_share": _num(top_months_share(rm)),
        "ex_top10_months_sharpe": _num(ex_top_months_sharpe(monthly_excess)),
    }
    years = s.astype("datetime64[Y]").astype(int) + 1970
    subperiods = {
        "full": _period_summary(r, excess),
        "ex_2008": _period_summary(r[years != CRISIS_YEAR], excess[years != CRISIS_YEAR]),
        "pre_2021": _period_summary(r[s < SPLIT_DATE], excess[s < SPLIT_DATE]),
        "post_2021": _period_summary(r[s >= SPLIT_DATE], excess[s >= SPLIT_DATE]),
    }
    roll_months = months[ROLLING_MONTHS - 1 :] if roll.size else months[:0]
    stability = {
        "rolling36_sharpe": [{"month": str(m), "sharpe": _num(v)} for m, v in zip(roll_months, roll, strict=True)],
        "rolling36_positive_share": _num(np.mean(roll > 0)) if roll.size else None,
        "subperiods": subperiods,
    }

    sig = significance(
        excess, published_sharpe=published_sharpe, n_trials=n_trials, trial_sharpe_variance=trial_sharpe_variance
    )

    boot: dict[str, Any] = {k.split(".", 1)[1]: None for k in B2_KEYS if k.startswith("bootstrap.")}
    if bootstrap_paths and r.size >= 2:
        boot.update(bs.bootstrap_statistics(r, excess=excess, n_paths=bootstrap_paths, mean_block=mean_block,
                                            seed=bootstrap_seed))
        if template in bs.TRADE_RESAMPLING_TEMPLATES and result.round_trips:
            boot["trades"] = bs.trade_bootstrap(result.round_trips, template, n_paths=bootstrap_paths,
                                                seed=bootstrap_seed)

    out = {
        "version": DIAGNOSTICS_VERSION,
        "periods_per_year": PERIODS_PER_YEAR,
        "template": template,
        "template_family": template_family,
        "start": str(sessions[0]) if sessions.size else None,
        "end": str(sessions[-1]) if sessions.size else None,
        "n_sessions": int(r.size),
        "n_months": int(rm.size),
        "excess_of_cash": cash is not None,
        "return_risk": return_risk,
        "drawdown": drawdown,
        "tail": tail,
        "benchmark": benchmark,
        "implementation": implementation,
        "signal": signal,
        "concentration": concentration,
        "stability": stability,
        "significance": sig,
        "bootstrap": boot,
    }
    return jsonable(out)


def to_json(diag: Mapping[str, Any]) -> str:
    """Strict JSON (no NaN/Infinity), as PostgreSQL's JSONB accepts it."""
    return json.dumps(jsonable(diag), allow_nan=False, sort_keys=True)
