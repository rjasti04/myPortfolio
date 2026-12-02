"""T1 `trend_ensemble`: nine vol-normalised trend rules, vol-targeted per asset-class bucket.

Intent §6 and Appendix A1 (normative; A0 for the shared primitives); spec R17-R21, R25.
Long/flat by default; `short_mode="short"` is backtest-and-paper only.

At SIGNAL(t), for each member with status OK, >= 512 sessions of history and a σ*:

    σd       = σ*[t] / √252
    EWMAC    raw = (EMA_f(P) − EMA_s(P))[t] / (P[t] · σd)            (16,64) (32,128) (64,256)
    BO(N)    z = 0 if hi == lo else (P − (hi+lo)/2) / (hi − lo); raw = EMA_{N/4}(z)[t]   40 80 160
    TS(L)    raw = (ln P[t]/P[t−L] − ln C[t]/C[t−L]) / (σd · √L)       63 126 252
    f_r      = clip(raw · k_r, ±forecast_cap);   F = clip(FDM · Σ f_r / 9, ±forecast_cap)
    base     = (σ_tgt / σ*) · w_bucket · IDM;    x = clip(F/10 · base, ±x_cap)
    gross cap, then the buffer: F == 0 → 0; |x − h| <= band → h; else trade to the band edge.

Choices this module makes where Appendix A is silent (each is a stated assumption):

- **Rule lengths.** Each base length is multiplied by its `*_multiplier` and rounded
  (`round`, half to even), floored at 2; an EWMAC slow span is kept above its fast one.
  BO's smoothing span is `round(N/4)`.
- **Breakout window.** `hi`/`lo` are over the closes in `t−N+1..t` that exist (a STALE
  bar is skipped); z is NaN until the window lies wholly after the symbol's first close.
- **A missing rule.** A rule whose raw is NaN at t (not yet warm: e.g. a scaled EWMAC
  slow span whose EMA needs more than 512 values) contributes a forecast of 0 - the
  nine weights are not renormalised, so a half-warm symbol is under-, never over-sized.
- **Fixed scalars** (`scalar_mode="fixed"`, k = 10 / E|raw|):
  * EWMAC: Carver's 3.75 / 2.65 / 1.87 for 16/64, 32/128, 64/256 (*Systematic Trading*;
    our raw is normalised by price·σd exactly as his is). For a scaled pair the value is
    multiplied by the ratio of the driftless-random-walk scalars of the scaled and base
    pairs: with a = 1 − 2/(f+1), b = 1 − 2/(s+1) and unit daily steps,
    Var(EMA_f − EMA_s) = b²/(1−b²) − 2ab/(1−ab) + a²/(1−a²), E|raw| = √(2/π)·√Var
    (`_rw_ewmac_scalar`; 4.67 / 3.30 / 2.34 for the base pairs, ~0.8× Carver's
    empirical values, so only the ratio is used).
  * BO: 37.0 / 38.3 / 39.2 for N = 40 / 80 / 160 - 10 / E|raw| measured on 200 driftless
    Gaussian random walks of 20,000 steps (numpy `default_rng(20261130)`, `z` and its
    EMA exactly as here). The statistic is scale-free, so the small drift with N is
    discretisation; a scaled N interpolates linearly in log N, clamped at the ends.
  * TS: under a driftless random walk the numerator is N(0, σd²·L), so raw ~ N(0, 1),
    E|raw| = √(2/π) and k = 10/√(2/π) = 12.533 for every L.
- **Estimated scalars** (`"estimated"`, the default): k_r = 10 / mean|raw_r|, pooled over
  the deployment's members, expanding, rows <= t−1; the fixed value until >= 252 pooled
  observations of that rule.
- **FDM** = min(1/√(wᵀρw), fdm_cap) with w = 1/9 and ρ the Pearson correlation of the
  nine raws (correlation is scale-free, so raw stands in for f_r before clipping) over
  rows <= t−1 where all nine are finite, pooled across members; ρ < 0 floored at 0, a
  rule with zero variance correlated 1 with the rest. 1.0 below 252 pooled rows.
- **IDM** = min(1/√(wᵀHw), idm_cap) with w the bucket weights and H the correlation of
  weekly log returns (between `week_end_indices`) over the last `idm_window_weeks`
  weeks ending at or before t−1, pairwise-complete; a pair with fewer than 26 common
  weeks is taken as ρ = 1 (no diversification credit), ρ < 0 floored at 0. 1.0 for a
  single instrument.
- **Buckets.** `w_bucket = 1/(n_buckets · n_in_bucket)` over the members that get a
  position this session - the computed ones plus the frozen ones, so one stale bar
  does not re-weight everyone else. Cash-like members (`asset_class == "cash"`) are
  never in a bucket and always get 0 (R25).
- **Entry.** A computed member that fails `list_eligible` (the ETF inception and
  liquidity rule) may hold or reduce but not open or increase.
- **Gross cap** is over the computed x only; a frozen weight is carried as it is.
- **X1** σ20 / σ63 are the sample standard deviations (ddof 1) of the last 20 / 63
  finite deployment returns, × √252. Braking starts when σ20 > 1.5·σ_tgt and stops when
  σ63 <= σ_tgt (needs 63 returns); while braking the target is x · min(1, σ_tgt/σ20),
  the buffer ignored. State: `{"braking": bool}`.
- **X2** uses the first EWMAC pair and the first breakout, after scaling; a NaN raw is
  not "<= 0".
- **Q1** (and the entry rule above) "no new position or increase": with h the held
  weight, a target on h's side is capped at |h|, anything else becomes 0.
- **signal_days**: every session from the first at which any panel column has 512
  sessions of history.

Reads `ctx.panel` rows 0..t only (R21): the rule raws and σ* are causal arrays,
memoised per panel; pooled statistics are cumulative sums read at row t−1.
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any

import numpy as np
from numpy.lib.stride_tricks import sliding_window_view

from server.quant_worker.catalog import primitives as A0
from server.quant_worker.catalog import registry
from server.quant_worker.catalog.context import DELISTED, HALTED, OK, STALE, Panel, SignalContext, TargetResult
from server.quant_worker.catalog.params import TrendEnsembleParams

KEY = "trend_ensemble"
EWMAC_BASE: tuple[tuple[int, int], ...] = ((16, 64), (32, 128), (64, 256))
BREAKOUT_BASE: tuple[int, ...] = (40, 80, 160)
TSMOM_BASE: tuple[int, ...] = (63, 126, 252)
N_RULES = 9
RULE_WEIGHT = 1.0 / N_RULES

CARVER_EWMAC_SCALARS: dict[tuple[int, int], float] = {(16, 64): 3.75, (32, 128): 2.65, (64, 256): 1.87}
BREAKOUT_RW_SCALARS: tuple[tuple[int, float], ...] = ((40, 37.0), (80, 38.3), (160, 39.2))
TSMOM_SCALAR = 10.0 / math.sqrt(2.0 / math.pi)

MIN_POOLED_OBS = 252
MIN_IDM_COMMON_WEEKS = 26
BRAKE_TRIGGER = 1.5
BRAKE_WINDOW = 20
RESTORE_WINDOW = 63
FAST_VETO_FRACTION = 0.5
CASH_LIKE = registry.CASH_LIKE


# --- shared A0 data guards (also used by sma_timing and momentum_rotation) -----------------------------------


@dataclass
class Guarded:
    """A0's data guards applied to a deployment's members at SIGNAL(t).

    `ok` are the members a template decides on (status OK, not cash-like);
    `weights` starts at 0 everywhere except frozen members, which carry their
    held weight; `frozen` are those members; `zeroed` are members whose target
    is forced to 0 (DELISTED, more than 5 consecutive non-OK sessions, cash-like)."""

    ok: np.ndarray
    weights: np.ndarray
    frozen: tuple[int, ...]
    zeroed: tuple[int, ...]


def apply_data_guards(panel: Panel, t: int, members: np.ndarray, held: np.ndarray) -> Guarded:
    """A0: STALE/HALTED freeze at the held weight (no buys); > 5 consecutive non-OK
    sessions or DELISTED -> 0; cash-like members -> 0 (R25)."""
    members = np.asarray(members, dtype=np.int64)
    st = A0.status(panel, t)
    streak = A0.non_ok_streak(panel, t)
    weights = np.zeros(panel.n_symbols)
    ok, frozen, zeroed = [], [], []
    for col in members.tolist():
        if panel.asset_class[col] == CASH_LIKE or st[col] == DELISTED:
            zeroed.append(col)
        elif st[col] in (STALE, HALTED):
            if streak[col] > A0.MAX_NON_OK_STREAK:
                zeroed.append(col)
            else:
                weights[col] = float(held[col])
                frozen.append(col)
        elif st[col] == OK:
            ok.append(col)
    return Guarded(np.asarray(ok, dtype=np.int64), weights, tuple(frozen), tuple(zeroed))


def no_increase(target: float, held: float) -> float:
    """'No new position or increase': keep a reduction on the held side, else go to 0."""
    if held == 0.0 or target == 0.0 or math.copysign(1.0, target) != math.copysign(1.0, held):
        return 0.0
    return math.copysign(min(abs(target), abs(held)), held)


# --- rule raws (causal, whole-panel) -------------------------------------------------------------------------


def _scaled(n: int, multiplier: float) -> int:
    return max(2, int(round(n * multiplier)))


def _rw_ewmac_scalar(fast: int, slow: int) -> float:
    a, b = 1.0 - 2.0 / (fast + 1.0), 1.0 - 2.0 / (slow + 1.0)
    var = b * b / (1.0 - b * b) - 2.0 * a * b / (1.0 - a * b) + a * a / (1.0 - a * a)
    return 10.0 / (math.sqrt(2.0 / math.pi) * math.sqrt(var))


def _breakout_scalar(n: int) -> float:
    xs = [math.log(k) for k, _ in BREAKOUT_RW_SCALARS]
    ys = [v for _, v in BREAKOUT_RW_SCALARS]
    return float(np.interp(math.log(n), xs, ys))


@dataclass(frozen=True)
class Rule:
    kind: str  # "ewmac", "breakout", "tsmom"
    a: int  # fast span, breakout N or lookback L
    b: int  # slow span (EWMAC only)
    fixed_scalar: float


def rule_set(params: TrendEnsembleParams) -> tuple[Rule, ...]:
    """The nine rules after the `*_multiplier` scaling, in A1's order."""
    rules = []
    for (fast, slow) in EWMAC_BASE:
        f = _scaled(fast, params.ewmac_multiplier)
        s = max(_scaled(slow, params.ewmac_multiplier), f + 1)
        k = CARVER_EWMAC_SCALARS[(fast, slow)] * _rw_ewmac_scalar(f, s) / _rw_ewmac_scalar(fast, slow)
        rules.append(Rule("ewmac", f, s, k))
    for n in BREAKOUT_BASE:
        scaled = _scaled(n, params.breakout_multiplier)
        rules.append(Rule("breakout", scaled, 0, _breakout_scalar(scaled)))
    for lookback in TSMOM_BASE:
        rules.append(Rule("tsmom", _scaled(lookback, params.tsmom_multiplier), 0, TSMOM_SCALAR))
    return tuple(rules)


def ewmac_raw(close: np.ndarray, sigma: np.ndarray, fast: int, slow: int) -> np.ndarray:
    """(EMA_fast(P) − EMA_slow(P)) / (P · σ*/√252), per column."""
    close = np.asarray(close, dtype=np.float64)
    sd = np.asarray(sigma, dtype=np.float64) / math.sqrt(A0.ANNUALISATION)
    with np.errstate(divide="ignore", invalid="ignore"):
        return (A0.ema(close, fast) - A0.ema(close, slow)) / (close * sd)


def breakout_raw(close: np.ndarray, n: int) -> np.ndarray:
    """EMA_{round(n/4)} of z = (P − mid) / (hi − lo) over the last n sessions (z = 0 when hi == lo)."""
    close = np.asarray(close, dtype=np.float64)
    squeeze = close.ndim == 1
    if squeeze:
        close = close[:, None]
    n_t, n_s = close.shape
    z = np.full((n_t, n_s), np.nan)
    if n_t >= n:
        missing = np.isnan(close)
        hi = np.full((n_t, n_s), np.nan)
        lo = np.full((n_t, n_s), np.nan)
        hi[n - 1:] = sliding_window_view(np.where(missing, -np.inf, close), n, axis=0).max(axis=-1)
        lo[n - 1:] = sliding_window_view(np.where(missing, np.inf, close), n, axis=0).min(axis=-1)
        has = ~missing.all(axis=0)
        first = np.where(has, (~missing).argmax(axis=0), n_t)
        full = (np.arange(n_t)[:, None] - n + 1) >= first[None, :]
        width = hi - lo
        with np.errstate(divide="ignore", invalid="ignore"):
            z = np.where(width > 0, (close - (hi + lo) / 2.0) / width, 0.0)
        z[~full | missing | ~np.isfinite(width)] = np.nan
    out = A0.ema(z, max(1, int(round(n / 4.0))))
    return out[:, 0] if squeeze else out


def tsmom_raw(close: np.ndarray, cash: np.ndarray, sigma: np.ndarray, lookback: int) -> np.ndarray:
    """(ln P[t]/P[t−L] − ln C[t]/C[t−L]) / (σ*/√252 · √L), per column."""
    close = np.asarray(close, dtype=np.float64)
    squeeze = close.ndim == 1
    if squeeze:
        close = close[:, None]
    sigma = np.asarray(sigma, dtype=np.float64).reshape(close.shape)
    cash = np.asarray(cash, dtype=np.float64)
    out = np.full(close.shape, np.nan)
    L = int(lookback)
    if close.shape[0] > L:
        sd = sigma[L:] / math.sqrt(A0.ANNUALISATION)
        with np.errstate(divide="ignore", invalid="ignore"):
            excess = np.log(close[L:] / close[:-L]) - np.log(cash[L:] / cash[:-L])[:, None]
            out[L:] = excess / (sd * math.sqrt(L))
    out[~np.isfinite(out)] = np.nan
    return out[:, 0] if squeeze else out


def _sigma(panel: Panel, params: TrendEnsembleParams) -> np.ndarray:
    return A0.panel_sigma_star(panel, span=params.vol_span, blend=params.vol_blend, floor=params.vol_floor)


def _vol_key(params: TrendEnsembleParams) -> str:
    return f"{params.vol_span}:{params.vol_blend}:{params.vol_floor}"


def _raw(panel: Panel, rule: Rule, params: TrendEnsembleParams) -> np.ndarray:
    if rule.kind == "ewmac":
        return panel.memo(f"t1:ewmac:{rule.a}:{rule.b}:{_vol_key(params)}",
                          lambda: ewmac_raw(panel.close, _sigma(panel, params), rule.a, rule.b))
    if rule.kind == "breakout":
        return panel.memo(f"t1:breakout:{rule.a}", lambda: breakout_raw(panel.close, rule.a))
    return panel.memo(f"t1:tsmom:{rule.a}:{_vol_key(params)}",
                      lambda: tsmom_raw(panel.close, panel.cash, _sigma(panel, params), rule.a))


@dataclass
class _Pooled:
    """Cumulative, member-pooled statistics of the nine raws; row t covers rows 0..t."""

    abs_sum: np.ndarray  # (T, 9)
    abs_n: np.ndarray  # (T, 9)
    x: np.ndarray  # (T, 9) over rows where all nine are finite
    xx: np.ndarray  # (T, 9, 9)
    n: np.ndarray  # (T,)


def _pooled(panel: Panel, rules: tuple[Rule, ...], params: TrendEnsembleParams, members: np.ndarray) -> _Pooled:
    key = f"t1:pooled:{rules}:{_vol_key(params)}:{tuple(members.tolist())}"

    def compute() -> _Pooled:
        n_t = panel.n_sessions
        abs_sum, abs_n = np.zeros((n_t, N_RULES)), np.zeros((n_t, N_RULES))
        x, xx, n = np.zeros((n_t, N_RULES)), np.zeros((n_t, N_RULES, N_RULES)), np.zeros(n_t)
        raws = [_raw(panel, rule, params) for rule in rules]
        for col in members.tolist():
            stack = np.stack([r[:, col] for r in raws], axis=1)  # (T, 9)
            finite = np.isfinite(stack)
            abs_sum += np.where(finite, np.abs(stack), 0.0)
            abs_n += finite
            complete = finite.all(axis=1)
            values = np.where(complete[:, None], stack, 0.0)
            x += values
            xx += values[:, :, None] * values[:, None, :]
            n += complete
        return _Pooled(*(np.cumsum(a, axis=0) for a in (abs_sum, abs_n, x, xx, n)))

    return panel.memo(key, compute)


def _scalars(rules: tuple[Rule, ...], pooled: _Pooled | None, t: int) -> np.ndarray:
    fixed = np.array([r.fixed_scalar for r in rules])
    if pooled is None or t < 1:
        return fixed
    n = pooled.abs_n[t - 1]
    mean_abs = np.divide(pooled.abs_sum[t - 1], n, out=np.zeros(N_RULES), where=n > 0)
    usable = (n >= MIN_POOLED_OBS) & (mean_abs > 0)
    return np.where(usable, 10.0 / np.where(usable, mean_abs, 1.0), fixed)


def _floored_correlation(cov: np.ndarray, var_i: np.ndarray, var_j: np.ndarray) -> np.ndarray:
    with np.errstate(divide="ignore", invalid="ignore"):
        rho = cov / np.sqrt(var_i * var_j)
    rho = np.where((var_i > 0) & (var_j > 0) & np.isfinite(rho), rho, 1.0)
    rho = np.clip(rho, 0.0, 1.0)
    np.fill_diagonal(rho, 1.0)
    return rho


def _diversification(weights: np.ndarray, rho: np.ndarray, cap: float) -> float:
    q = float(weights @ rho @ weights)
    return 1.0 if q <= 0 else float(min(1.0 / math.sqrt(q), cap))


def _fdm(pooled: _Pooled, t: int, cap: float) -> float:
    if t < 1 or pooled.n[t - 1] < MIN_POOLED_OBS:
        return 1.0
    n = pooled.n[t - 1]
    mean = pooled.x[t - 1] / n
    cov = pooled.xx[t - 1] / n - np.outer(mean, mean)
    var = np.diag(cov).copy()
    rho = _floored_correlation(cov, var[:, None], var[None, :])
    return _diversification(np.full(N_RULES, RULE_WEIGHT), rho, cap)


def _idm(panel: Panel, t: int, cols: np.ndarray, weights: np.ndarray, params: TrendEnsembleParams) -> float:
    if cols.size < 2:
        return 1.0
    ends = A0.week_end_indices(panel)
    ends = ends[ends <= t - 1][-(params.idm_window_weeks + 1):]
    if ends.size < MIN_IDM_COMMON_WEEKS + 1:
        return 1.0
    prices = panel.close[np.ix_(ends, cols)]
    with np.errstate(divide="ignore", invalid="ignore"):
        r = np.log(prices[1:] / prices[:-1])
    valid = np.isfinite(r)
    v = valid.astype(np.float64)
    r0 = np.where(valid, r, 0.0)
    n = v.T @ v  # common weeks per pair
    with np.errstate(divide="ignore", invalid="ignore"):
        s_i = (r0.T @ v) / n  # mean of i over weeks where j is also valid
        ss_i = ((r0 * r0).T @ v) / n
        cov = (r0.T @ r0) / n - s_i * s_i.T
        var_i = ss_i - s_i * s_i
    rho = _floored_correlation(cov, var_i, var_i.T)
    rho[n < MIN_IDM_COMMON_WEEKS] = 1.0
    return _diversification(weights, rho, params.idm_cap)


def _realised_vol(returns: np.ndarray, window: int) -> float:
    r = np.asarray(returns, dtype=np.float64)
    r = r[np.isfinite(r)]
    if r.size < window:
        return math.nan
    return float(np.std(r[-window:], ddof=1) * math.sqrt(A0.ANNUALISATION))


def _bucket_weights(panel: Panel, cols: list[int]) -> dict[int, float]:
    buckets: dict[str, list[int]] = {}
    for col in cols:
        buckets.setdefault(panel.asset_class[col], []).append(col)
    return {col: 1.0 / (len(buckets) * len(group)) for group in buckets.values() for col in group}


def _coerce(params: Any) -> TrendEnsembleParams:
    return params if isinstance(params, TrendEnsembleParams) else TrendEnsembleParams.model_validate(params or {})


class TrendEnsemble:
    spec = registry.TEMPLATES[KEY]

    def signal_days(self, panel: Panel, params: Any) -> np.ndarray:
        first = A0.first_valid_index(panel)
        if first.size == 0 or (first == A0.NEVER).all():
            return np.zeros(0, dtype=np.int64)
        start = int(first.min()) + self.spec.warmup_sessions - 1
        return np.arange(start, panel.n_sessions, dtype=np.int64)

    def targets(self, ctx: SignalContext, params: Any) -> TargetResult:
        p = _coerce(params)
        panel, t = ctx.panel, int(ctx.t)
        members = np.asarray(ctx.members, dtype=np.int64)
        held = np.asarray(ctx.held, dtype=np.float64)
        guard = apply_data_guards(panel, t, members, held)
        weights = guard.weights
        signal = np.full(panel.n_symbols, np.nan)

        sigma = _sigma(panel, p)[t]
        history = A0.history_length(panel, t)
        computed = [c for c in guard.ok.tolist()
                    if history[c] >= self.spec.warmup_sessions and np.isfinite(sigma[c]) and sigma[c] > 0]
        entry_ok = A0.list_eligible(panel, t, min_history=self.spec.warmup_sessions)

        state: dict[str, Any] = {}
        braking, scale = False, 1.0
        if p.x1_vol_brake:
            braking = bool(ctx.state.get("braking", False))
            s20 = _realised_vol(ctx.returns, BRAKE_WINDOW)
            if not braking and np.isfinite(s20) and s20 > BRAKE_TRIGGER * p.vol_target:
                braking = True
            elif braking:
                s63 = _realised_vol(ctx.returns, RESTORE_WINDOW)
                if np.isfinite(s63) and s63 <= p.vol_target:
                    braking = False
            if braking and np.isfinite(s20) and s20 > 0:
                scale = min(1.0, p.vol_target / s20)
            state["braking"] = braking

        rules = rule_set(p)
        pool_cols = np.array(sorted(c for c in members.tolist() if panel.asset_class[c] != CASH_LIKE), dtype=np.int64)
        pooled = _pooled(panel, rules, p, pool_cols) if pool_cols.size else None
        k = _scalars(rules, pooled if p.scalar_mode == "estimated" else None, t)
        fdm = _fdm(pooled, t, p.fdm_cap) if pooled is not None else 1.0

        sized = sorted(set(computed) | set(guard.frozen))
        w_bucket = _bucket_weights(panel, sized)
        idm = _idm(panel, t, np.asarray(sized, dtype=np.int64),
                   np.array([w_bucket[c] for c in sized]), p) if sized else 1.0

        raws = np.array([[_raw(panel, rule, p)[t, c] for rule in rules] for c in computed]).reshape(-1, N_RULES)
        forecasts = np.clip(np.nan_to_num(raws * k, nan=0.0), -p.forecast_cap, p.forecast_cap)
        F = np.clip(fdm * forecasts.sum(axis=1) * RULE_WEIGHT, -p.forecast_cap, p.forecast_cap)
        if p.short_mode == "flat":
            F = np.maximum(F, 0.0)
        cols = np.asarray(computed, dtype=np.int64)
        base = p.vol_target / sigma[cols] * np.array([w_bucket[c] for c in computed]) * idm
        x = np.clip(F / 10.0 * base, -p.position_cap, p.position_cap)
        if p.x2_fast_veto and cols.size:
            veto = (raws[:, 0] <= 0) & (raws[:, 3] <= 0) & (x > 0)  # EWMAC(16,64) and BO(40), NaN never vetoes
            x = np.where(veto, np.minimum(x, FAST_VETO_FRACTION * base), x)
        gross = float(np.abs(x).sum())
        if gross > p.gross_cap:
            x = x * (p.gross_cap / gross)
            base = base * (p.gross_cap / gross)

        for i, col in enumerate(computed):
            h = float(held[col])
            if F[i] == 0.0:
                target = 0.0
            elif braking:
                target = float(x[i]) * scale
            else:
                band = p.buffer * abs(float(base[i]))
                diff = float(x[i]) - h
                target = h if abs(diff) <= band else float(x[i]) - band * math.copysign(1.0, diff)
            if not entry_ok[col]:
                target = no_increase(target, h)
            if p.q1_dead_zone and abs(F[i]) < p.dead_zone:
                target = no_increase(target, h)
            weights[col] = target
            signal[col] = float(F[i])

        return TargetResult(
            weights=weights, state=state, signal=signal, frozen=guard.frozen,
            notes={"fdm": fdm, "idm": idm, "scalars": [float(v) for v in k], "braking": braking},
        )


STRATEGY = TrendEnsemble()
