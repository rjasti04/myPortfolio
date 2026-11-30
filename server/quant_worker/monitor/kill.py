"""A7 kill criteria: edge dead vs. normal drawdown (intent A7; R41). Pure statistics.

1. **Bootstrap envelope.** A stationary block bootstrap of the version's
   backtest daily returns (mean block 20 sessions, 10,000 paths;
   `validation/bootstrap.py`) over the elapsed paper horizon gives the
   distributions of max drawdown, longest time under water and cumulative
   return. A statistic is "beyond its 95th percentile" when it is worse than
   95% of paths: max DD or time under water above the 95% quantile, the
   cumulative return below the 5% quantile (99th: 99% / 1%).
2. **CUSUM** (Page 1954), one-sided for a fall in the monthly mean, on
   returns standardised by the backtest's monthly σ:
   `S_t = max(0, S_{t-1} + (μ0 - x_t)/σ - k)`, H0 mean μ0 = 0.5 × backtest
   mean (decay haircut), H1 mean μ1 = 0, reference `k = (μ0 - μ1) / (2σ)`.
   Alarm when `S_t > h`. **Threshold:** h solves Siegmund's (1985)
   approximation `ARL(Δ, h) = (e^{-2Δb} + 2Δb - 1) / (2Δ²)`, `b = h + 1.166`,
   for ARL = 240 months at the in-control drift Δ = -k (normal increments);
   the expected detection delay is the same formula at the H1 drift Δ = +k.
   `simulate_arl` checks it by seeded simulation (`test_cusum_arl`).
3. **Mechanism statistic** (A7's per-template table): the Newey-West t of a
   monthly statistic's mean over the trailing 36 months (F2: the CAPM
   intercept's t against the cap-weighted universe). Until 36 months exist the
   trailing window is what there is, from 12 months; the stop rule needs a
   full 36. "t < 0 for 12 months" = the trailing t negative in each of the
   last 12 months.
4. **Implementation statistics**: paper tracking error against the shadow
   backtest of the same days, and realised cost per unit turnover against the
   cost table. Each is a deviation with an expected band; beyond 2× the band
   is a breach. The tracking-error band is supplied by the caller; the cost
   band defaults to half the table's cost, so a breach is a realised cost
   beyond 2× the table.

`classify` maps the evidence to A7's table using `KILL_TIERS` and
`KILL_ACTIONS`:

| Evidence | Tier | Action |
| :--- | :--- | :--- |
| an implementation statistic beyond 2× its band | implementation | pause |
| envelope beyond its 99th pct on depth or duration | envelope | stop |
| a CUSUM alarm | cusum | stop |
| mechanism t ≤ -1.0 over 36 months | mechanism | stop |
| any envelope statistic beyond its 95th pct | envelope | halve |
| mechanism t < 0 for 12 months | mechanism | halve |
| a construction sanity-check breach | mechanism | review |
| nothing | - | none |

An implementation breach wins outright: A7 says it is "never counted as edge
evidence", so while the plumbing is suspect the edge findings are reported
but not acted on. Otherwise the most severe action wins (stop > halve >
review), its tier the first finding with that action in the order above.
"""

from __future__ import annotations

import math
from dataclasses import dataclass, field
from typing import Any, Optional, Sequence

import numpy as np

from server.models.quant._base import KILL_ACTIONS, KILL_TIERS
from server.quant_worker.engine import metrics
from server.quant_worker.engine.validation import bootstrap

ARL0_MONTHS = 240.0
DECAY_HAIRCUT = 0.5
SIEGMUND_OFFSET = 1.166
MECHANISM_WINDOW = 36
MECHANISM_MIN_MONTHS = 12
MECHANISM_HALVE_MONTHS = 12
MECHANISM_STOP_T = -1.0
BAND_MULTIPLE = 2.0

TIER_IMPLEMENTATION, TIER_MECHANISM, TIER_ENVELOPE, TIER_CUSUM = KILL_TIERS
ACTION_NONE, ACTION_REVIEW, ACTION_PAUSE, ACTION_HALVE, ACTION_STOP = KILL_ACTIONS

# A7's per-template table: (mechanism statistic, construction sanity check). PR 4 computes
# the monthly series; `mechanism()` takes it.
MECHANISM_STATISTICS: dict[str, tuple[str, str]] = {
    "trend_ensemble": ("Pooled monthly Spearman IC: month-end F vs next-month σ-normalised return",
                       "Realised 63-day vol <= 1.5 x σ_tgt"),
    "sma_timing": ("Next-month return when on minus when off, pooled; off/on vol ratio > 1",
                   "Round trips per asset per year <= backtest 95th percentile"),
    "momentum_rotation": ("Top-K minus equal-weight-universe next-month return",
                          "Turnover <= backtest 95th percentile"),
    "multi_factor": ("Monthly Spearman IC of the composite vs next-month return; Q1 - Q5 spread",
                     "Holdings' mean composite z >= 1.0"),
    "conservative_formula": ("CAPM alpha vs the cap-weighted universe", "Portfolio vol / universe vol <= 0.85"),
    "residual_momentum": ("Monthly IC of the residual-momentum score", "abs(beta_SMB), abs(beta_HML) <= 0.3"),
}


# --- 1. envelope -----------------------------------------------------------------------


@dataclass(frozen=True)
class EnvelopeStat:
    name: str
    observed: float
    p95: float  # the 95th-percentile bound on the adverse side
    p99: float
    percentile: float  # share of bootstrap paths less adverse than the observed value
    beyond_95: bool
    beyond_99: bool


@dataclass(frozen=True)
class EnvelopeResult:
    horizon: int
    n_paths: int
    max_dd: EnvelopeStat
    longest_underwater: EnvelopeStat
    cum_return: EnvelopeStat

    @property
    def stats(self) -> tuple[EnvelopeStat, ...]:
        return (self.max_dd, self.longest_underwater, self.cum_return)

    @property
    def beyond_95(self) -> bool:
        return any(s.beyond_95 for s in self.stats)

    @property
    def beyond_99_depth_or_duration(self) -> bool:
        return self.max_dd.beyond_99 or self.longest_underwater.beyond_99


def _upper(name: str, dist: np.ndarray, observed: float) -> EnvelopeStat:
    p95, p99 = (float(v) for v in np.quantile(dist, [0.95, 0.99]))
    return EnvelopeStat(name, observed, p95, p99, float(np.mean(dist < observed)), observed > p95, observed > p99)


def _lower(name: str, dist: np.ndarray, observed: float) -> EnvelopeStat:
    p5, p1 = (float(v) for v in np.quantile(dist, [0.05, 0.01]))
    return EnvelopeStat(name, observed, p5, p1, float(np.mean(dist > observed)), observed < p5, observed < p1)


def envelope_from_distributions(dists: dict[str, np.ndarray], observed_returns: Any) -> EnvelopeResult:
    """Place the observed paper path in precomputed `bootstrap.horizon_distributions`."""
    r = np.asarray(observed_returns, dtype=float).ravel()
    w = metrics.wealth(r)
    return EnvelopeResult(
        horizon=int(r.size),
        n_paths=int(dists["max_dd"].size),
        max_dd=_upper("max_dd", dists["max_dd"], metrics.max_drawdown(w)),
        longest_underwater=_upper("longest_underwater", dists["longest_underwater"],
                                  float(metrics.longest_underwater(w))),
        cum_return=_lower("cum_return", dists["cum_return"], float(w[-1] - 1.0)),
    )


def envelope(
    backtest_returns: Any, observed_returns: Any, *, n_paths: int = bootstrap.DEFAULT_PATHS,
    mean_block: float = bootstrap.DEFAULT_MEAN_BLOCK, seed: int = 0,
) -> EnvelopeResult:
    """The envelope over the observed horizon (`len(observed_returns)` sessions)."""
    horizon = int(np.asarray(observed_returns).size)
    dists = bootstrap.horizon_distributions(backtest_returns, horizon, n_paths=n_paths, mean_block=mean_block, seed=seed)
    return envelope_from_distributions(dists, observed_returns)


# --- 2. CUSUM --------------------------------------------------------------------------


def siegmund_arl(drift: float, h: float) -> float:
    """Siegmund's approximation to the ARL of `S_t = max(0, S_{t-1} + z_t - k)`,
    z ~ N(μ, 1), drift Δ = μ - k, threshold h."""
    b = h + SIEGMUND_OFFSET
    if abs(drift) < 1e-12:
        return b * b
    x = 2.0 * drift * b
    return (math.exp(-x) + x - 1.0) / (2.0 * drift * drift)


def calibrate_threshold(k: float, arl0: float = ARL0_MONTHS) -> float:
    """h with `siegmund_arl(-k, h) = arl0` (bisection; ARL rises with h)."""
    if k <= 0 or arl0 <= 1:
        raise ValueError("need k > 0 and arl0 > 1")
    lo, hi = 0.0, 1.0
    while siegmund_arl(-k, hi) < arl0:
        hi *= 2.0
    for _ in range(200):
        mid = (lo + hi) / 2.0
        if siegmund_arl(-k, mid) < arl0:
            lo = mid
        else:
            hi = mid
    return (lo + hi) / 2.0


def simulate_arl(k: float, h: float, *, shift: float = 0.0, n_paths: int = 2_000, max_steps: Optional[int] = None,
                 seed: int = 0) -> float:
    """Mean run length of the standardised CUSUM by seeded simulation (z ~ N(shift, 1));
    paths that never alarm count `max_steps` (default 20 × the Siegmund ARL)."""
    rng = np.random.default_rng(seed)
    steps = max_steps or int(20 * siegmund_arl(shift - k, h)) + 1
    s = np.zeros(n_paths)
    run = np.full(n_paths, float(steps))
    alive = np.ones(n_paths, dtype=bool)
    for t in range(1, steps + 1):
        s = np.maximum(0.0, s + rng.standard_normal(n_paths) + shift - k)
        hit = alive & (s > h)
        run[hit] = t
        alive &= ~hit
        if not alive.any():
            break
    return float(run.mean())


@dataclass(frozen=True)
class CusumResult:
    applicable: bool
    alarm: bool
    alarm_month: Optional[int]  # index of the first month with S_t > h
    statistic: tuple[float, ...]  # S_t per month
    threshold: Optional[float]  # h
    reference: Optional[float]  # k
    arl0: float
    expected_delay: Optional[float]  # months, under H1 (Siegmund)
    h0_mean: Optional[float]
    h1_mean: float = 0.0
    sigma: Optional[float] = None
    note: Optional[str] = None


def cusum(
    monthly_returns: Any, *, backtest_mean: float, backtest_std: float, arl0: float = ARL0_MONTHS,
    haircut: float = DECAY_HAIRCUT,
) -> CusumResult:
    """Page's CUSUM for the paper months against the haircut backtest monthly mean."""
    x = np.asarray(monthly_returns, dtype=float).ravel()
    mu0 = haircut * backtest_mean
    if not (backtest_std > 0) or not (mu0 > 0):
        return CusumResult(False, False, None, (), None, None, arl0, None, mu0, sigma=backtest_std,
                           note="backtest mean not positive: no fall to detect")
    k = mu0 / (2.0 * backtest_std)
    h = calibrate_threshold(k, arl0)
    s, path, first = 0.0, [], None
    for i, value in enumerate(x):
        s = max(0.0, s + (mu0 - value) / backtest_std - k)
        path.append(s)
        if first is None and s > h:
            first = i
    return CusumResult(True, first is not None, first, tuple(path), h, k, arl0, siegmund_arl(k, h), mu0,
                       sigma=backtest_std)


def cusum_from_backtest(monthly_returns: Any, backtest_monthly: Any, **kwargs: Any) -> CusumResult:
    b = np.asarray(backtest_monthly, dtype=float).ravel()
    return cusum(monthly_returns, backtest_mean=float(b.mean()), backtest_std=metrics.std(b), **kwargs)


# --- 3. mechanism ----------------------------------------------------------------------


def pooled_ic(signal: Any, next_returns: Any) -> float:
    """T1, F1, F3: Spearman IC of one month's signal vs the next month's returns."""
    return metrics.rank_ic(signal, next_returns)


def on_minus_off(on: Any, next_returns: Any) -> float:
    """T2: mean next-month return of assets on minus assets off (NaN if a side is empty)."""
    mask, r = np.asarray(on, dtype=bool), np.asarray(next_returns, dtype=float)
    ok = np.isfinite(r)
    a, b = r[mask & ok], r[~mask & ok]
    return float(a.mean() - b.mean()) if a.size and b.size else math.nan


def top_k_minus_universe(held: Any, next_returns: Any) -> float:
    """T3: mean next-month return of the held top-K minus the equal-weight universe."""
    mask, r = np.asarray(held, dtype=bool), np.asarray(next_returns, dtype=float)
    ok = np.isfinite(r)
    return float(r[mask & ok].mean() - r[ok].mean()) if (mask & ok).any() else math.nan


@dataclass(frozen=True)
class MechanismResult:
    t_36: Optional[float]  # the t over a full trailing 36 months (None before 36 months)
    rolling_t: tuple[Optional[float], ...]  # per month: trailing t (None before `min_months`)
    negative_months: int  # consecutive most recent months with trailing t < 0
    n_months: int


def _window_t(x: np.ndarray, market: Optional[np.ndarray], lags: Optional[int]) -> float:
    if market is None:
        return metrics.newey_west_t(x, lags=lags)
    return float(metrics.ols_newey_west(x, market, lags=lags).t[0])


def mechanism(
    monthly_stat: Any, *, market: Any = None, window: int = MECHANISM_WINDOW, min_months: int = MECHANISM_MIN_MONTHS,
    lags: Optional[int] = None,
) -> MechanismResult:
    """Newey-West t of the monthly mechanism statistic over the trailing `window` months.
    With `market` (F2), the t is the CAPM intercept's: `stat = α + β·market + ε`."""
    x = np.asarray(monthly_stat, dtype=float).ravel()
    m = None if market is None else np.asarray(market, dtype=float).ravel()
    rolling: list[Optional[float]] = []
    for i in range(x.size):
        lo = max(0, i + 1 - window)
        if i + 1 - lo < min_months:
            rolling.append(None)
            continue
        t = _window_t(x[lo : i + 1], None if m is None else m[lo : i + 1], lags)
        rolling.append(t if math.isfinite(t) else None)
    negative = 0
    for t in reversed(rolling):
        if t is None or t >= 0:
            break
        negative += 1
    t_36 = rolling[-1] if x.size >= window and rolling else None
    return MechanismResult(t_36, tuple(rolling), negative, int(x.size))


# --- 4. implementation -----------------------------------------------------------------


@dataclass(frozen=True)
class ImplementationStat:
    name: str
    value: Optional[float]
    expected: float
    band: float
    deviation: Optional[float]
    breach: bool


def tracking_error_stat(paper_returns: Any, shadow_returns: Any, *, expected_band: float,
                        periods_per_year: int = metrics.PERIODS_PER_YEAR) -> ImplementationStat:
    """Annualised std of paper - shadow on the same days; expected 0, band supplied."""
    diff = np.asarray(paper_returns, dtype=float) - np.asarray(shadow_returns, dtype=float)
    te = metrics.std(diff) * math.sqrt(periods_per_year) if diff.size > 1 else math.nan
    value = te if math.isfinite(te) else None
    breach = value is not None and value > BAND_MULTIPLE * expected_band
    return ImplementationStat("tracking_error", value, 0.0, expected_band, value, breach)


def cost_stat(costs: Any, traded_notional: Any, *, table_cost_per_turnover: float,
              band: Optional[float] = None) -> ImplementationStat:
    """Realised Σ cost / Σ traded notional against the cost table's figure; band defaults to
    half the table figure."""
    traded = float(np.sum(traded_notional))
    value = float(np.sum(costs)) / traded if traded > 0 else None
    band = 0.5 * table_cost_per_turnover if band is None else band
    deviation = None if value is None else value - table_cost_per_turnover
    breach = deviation is not None and abs(deviation) > BAND_MULTIPLE * band
    return ImplementationStat("cost_per_turnover", value, table_cost_per_turnover, band, deviation, breach)


# --- classification --------------------------------------------------------------------


@dataclass(frozen=True)
class KillEvidence:
    implementation: Sequence[ImplementationStat] = ()
    envelope: Optional[EnvelopeResult] = None
    cusum: Optional[CusumResult] = None
    mechanism: Optional[MechanismResult] = None
    construction_breach: bool = False


@dataclass(frozen=True)
class KillDecision:
    action: str  # KILL_ACTIONS
    tier: Optional[str]  # KILL_TIERS, None when action is "none"
    findings: tuple[tuple[str, str, str], ...] = field(default_factory=tuple)  # (tier, action, reason)
    edge_evidence_counted: bool = True  # False while an implementation breach makes paper returns suspect


def classify(evidence: KillEvidence, *, halve_months: int = MECHANISM_HALVE_MONTHS,
             stop_t: float = MECHANISM_STOP_T) -> KillDecision:
    """A7's table (module docstring)."""
    found: list[tuple[str, str, str]] = []
    for stat in evidence.implementation:
        if stat.breach:
            found.append((TIER_IMPLEMENTATION, ACTION_PAUSE, f"{stat.name} beyond {BAND_MULTIPLE:g}x its band"))
    env = evidence.envelope
    if env is not None:
        if env.beyond_99_depth_or_duration:
            found.append((TIER_ENVELOPE, ACTION_STOP, "envelope beyond its 99th percentile on depth or duration"))
        elif env.beyond_95:
            names = ", ".join(s.name for s in env.stats if s.beyond_95)
            found.append((TIER_ENVELOPE, ACTION_HALVE, f"envelope beyond its 95th percentile: {names}"))
    if evidence.cusum is not None and evidence.cusum.alarm:
        found.append((TIER_CUSUM, ACTION_STOP, f"CUSUM alarm at month {evidence.cusum.alarm_month}"))
    mech = evidence.mechanism
    if mech is not None:
        if mech.t_36 is not None and mech.t_36 <= stop_t:
            found.append((TIER_MECHANISM, ACTION_STOP, f"mechanism t {mech.t_36:.2f} <= {stop_t:g} over 36 months"))
        elif mech.negative_months >= halve_months:
            found.append((TIER_MECHANISM, ACTION_HALVE, f"mechanism t < 0 for {mech.negative_months} months"))
    if evidence.construction_breach:
        found.append((TIER_MECHANISM, ACTION_REVIEW, "construction sanity check breached"))

    implementation = [f for f in found if f[0] == TIER_IMPLEMENTATION]
    if implementation:
        return KillDecision(ACTION_PAUSE, TIER_IMPLEMENTATION, tuple(found), edge_evidence_counted=False)
    if not found:
        return KillDecision(ACTION_NONE, None, ())
    severity = {a: i for i, a in enumerate(KILL_ACTIONS)}
    worst = max(found, key=lambda f: severity[f[1]])[1]
    tier = next(f[0] for f in found if f[1] == worst)
    return KillDecision(worst, tier, tuple(found))
