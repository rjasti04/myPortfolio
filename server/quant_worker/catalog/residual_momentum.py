"""F3 `residual_momentum` (intent §6, Appendix A6; R17-R20).

At ME(m): regress each stock's monthly excess return on [1, MKT-RF, SMB, HML]
over months m-36..m-1; score = Σ residuals over m-12..m-2 / their std; top-20%
entry / 30% exit hysteresis, equal weight, caps as F1, the rest to the safe
asset. Uv (with the rank buffer), the cross-section steps and the A0 guards
are in `cross_section.py`. This module's choices where A6 is silent:

- **Months.** Month k is the one ending at `panel.month_end_idx[k]`; its
  factors are `panel.factors[k]` and its risk-free return
  `panel.rf_monthly[k]` (without `rf_monthly`, the cash index's return
  between month ends). "m" is the first month whose end is >= t, so at
  t = ME(m) the regression uses months m-regression_months..m-1 - all ended
  strictly before t, as A6 states - and only those rows of the panel.
- **Regression.** A stock's monthly return is its adjusted-close total return
  between month ends; a month is an observation when y and every factor are
  present. `np.linalg.lstsq` gives β; ε = y - Xβ on those months. The ranking
  months m-(ranking_months+1)..m-2 are clipped to the regression window.
  `std(e, ddof=1) == 0` is read as <= 1e-12 (a float residual is never exactly
  0). The scoring set is Uv's names that are OK at t (A0).
- **Selection.** Holdings are the deployment's current long positions
  (`ctx.held > 0`; F3 has no tranches, so no state is needed for them); a
  STALE/HALTED holding stays in hold' (frozen). The per-name cap is
  `max(cap_floor, cap_multiple / n)` and the sector cap A4.1 with
  `sector_slack`, as F1.
- **X1** (momentum vol scaling): exposure = min(1, 0.12/σ_126), σ_126 the
  annualised ddof-1 vol of the last 126 of `ctx.returns`; 1 until there are
  126. Applied to the whole book at each rebalance.
- **X2** (panic brake): the "cap-weighted universe" is every common-stock
  column of the panel weighted by the previous session's market cap
  (memoised; causal). Brake when its compounded return over the last 504
  sessions (24 months) is < 0 and its 21-session annualised vol at t exceeds
  the 90th percentile of that vol over the previous 2520 sessions (10 years,
  t-1 and earlier; >= 252 values needed, else no brake). While on, gross
  long exposure is capped at 50%.
- **Q1** (information continuity): at least ceil(7 · ranking_months / 11) of
  the residual months (7 of 11 at the default) must share the score's sign;
  others are dropped before ranking.
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any

import numpy as np

from server.quant_worker.catalog import cross_section as X
from server.quant_worker.catalog import primitives as A0
from server.quant_worker.catalog.base import TemplateSpec
from server.quant_worker.catalog.context import OK, Panel, SignalContext, TargetResult
from server.quant_worker.catalog.params import ResidualMomentumParams
from server.quant_worker.catalog.registry import TEMPLATES

ZERO_STD = 1e-12
CONTINUITY_NUM, CONTINUITY_DEN = 7, 11
X1_TARGET_VOL, X1_WINDOW = 0.12, 126
PANIC_RETURN_WINDOW = 504  # 24 months of sessions
PANIC_VOL_WINDOW = 21
PANIC_HISTORY = 2520  # 10 years
PANIC_MIN_HISTORY = 252
PANIC_PERCENTILE = 90.0
PANIC_CAP = 0.5


def _month_ends(panel: Panel) -> np.ndarray:
    if panel.month_end_idx is None or panel.factors is None:
        raise ValueError("residual_momentum needs the panel's monthly factors (month_end_idx, factors)")
    return np.asarray(panel.month_end_idx, dtype=np.int64)


def residual_scores(panel: Panel, t: int, params: ResidualMomentumParams,
                    pool: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """A6 for the names in `pool`: (score, number of residual months sharing its sign); NaN/0 if none."""
    n = panel.n_symbols
    score = np.full(n, np.nan)
    agree = np.zeros(n, dtype=np.int64)
    ends = _month_ends(panel)
    m = int(np.searchsorted(ends, t, side="left"))
    lo = max(0, m - params.regression_months)
    if m - lo < 2:
        return score, agree
    stock = X.month_end_returns(panel.close, ends[:m])[lo:m]
    if panel.rf_monthly is not None:
        rf = np.asarray(panel.rf_monthly, dtype=np.float64)[lo:m]
    else:
        rf = X.month_end_returns(panel.cash, ends[:m])[lo:m]
    factors = np.asarray(panel.factors, dtype=np.float64)[lo:m]
    design = np.column_stack([np.ones(m - lo), factors])
    design_ok = np.all(np.isfinite(design), axis=1) & np.isfinite(rf)
    rank_lo = max(lo, m - params.ranking_months - 1) - lo
    rank_hi = m - 1 - lo  # exclusive: months up to m-2
    for c in np.nonzero(np.asarray(pool, dtype=bool))[0]:
        y = stock[:, c] - rf
        obs = design_ok & np.isfinite(y)
        if int(obs.sum()) < params.min_regression_obs:
            continue
        beta = np.linalg.lstsq(design[obs], y[obs], rcond=None)[0]
        resid = np.full(m - lo, np.nan)
        resid[obs] = y[obs] - design[obs] @ beta
        e = resid[rank_lo:rank_hi]
        e = e[np.isfinite(e)]
        if e.size < params.min_ranking_obs:
            continue
        sd = float(e.std(ddof=1)) if e.size > 1 else 0.0
        if sd <= ZERO_STD:
            continue
        score[c] = float(e.sum()) / sd
        agree[c] = int(np.sum(np.sign(e) == np.sign(score[c])))
    return score, agree


def continuity_needed(ranking_months: int) -> int:
    """Q1's threshold: ceil(7 · ranking_months / 11), in integers (7 at 11)."""
    return (CONTINUITY_NUM * ranking_months + CONTINUITY_DEN - 1) // CONTINUITY_DEN


def momentum_vol_exposure(returns: np.ndarray) -> float:
    """X1: min(1, 0.12 / σ_126) on the deployment's own daily returns."""
    r = X.finite_returns(returns)
    if r.size < X1_WINDOW:
        return 1.0
    sigma = X.annualised_vol(r[-X1_WINDOW:])
    return 1.0 if not sigma > 0 else min(1.0, X1_TARGET_VOL / sigma)


def capweighted_index_returns(panel: Panel) -> np.ndarray:
    """Daily simple returns of the common-stock columns weighted by the previous
    session's market cap (row 0 and sessions with no weight: 0). Causal."""
    def compute() -> np.ndarray:
        out = np.zeros(panel.n_sessions)
        if panel.marketcap is None or panel.n_sessions < 2:
            return out
        stocks = (np.asarray(panel.common_stock, dtype=bool) if panel.common_stock is not None
                  else ~np.asarray(panel.is_etf, dtype=bool))
        with np.errstate(divide="ignore", invalid="ignore"):
            r = panel.close[1:] / panel.close[:-1] - 1.0
        cap = panel.marketcap[:-1]
        ok = np.isfinite(r) & np.isfinite(cap) & (np.nan_to_num(cap) > 0) & stocks[None, :]
        weight = np.where(ok, cap, 0.0)
        total = weight.sum(axis=1)
        num = np.where(ok, r * weight, 0.0).sum(axis=1)
        out[1:] = np.where(total > 0, num / np.where(total > 0, total, 1.0), 0.0)
        return out
    return panel.memo("residual_momentum:cw_index", compute)


def panic_state(panel: Panel, t: int) -> bool:
    """X2: the cap-weighted universe is down over 24 months and its 21-day vol is
    above the 90th percentile of the last 10 years (t-1 and earlier)."""
    if t < PANIC_RETURN_WINDOW:
        return False
    r = capweighted_index_returns(panel)

    def vols() -> np.ndarray:
        out = np.full(panel.n_sessions, np.nan)
        if panel.n_sessions >= PANIC_VOL_WINDOW:
            windows = np.lib.stride_tricks.sliding_window_view(r, PANIC_VOL_WINDOW)
            out[PANIC_VOL_WINDOW - 1:] = windows.std(axis=1, ddof=1) * math.sqrt(A0.ANNUALISATION)
        return out

    vol = panel.memo("residual_momentum:cw_vol21", vols)
    down = float(np.prod(1.0 + r[t - PANIC_RETURN_WINDOW + 1:t + 1])) - 1.0 < 0
    history = vol[max(0, t - PANIC_HISTORY):t]
    history = history[np.isfinite(history)]
    if not down or history.size < PANIC_MIN_HISTORY or not np.isfinite(vol[t]):
        return False
    return bool(vol[t] > np.percentile(history, PANIC_PERCENTILE))


@dataclass(frozen=True)
class ResidualMomentum:
    spec: TemplateSpec

    def signal_days(self, panel: Panel, params: ResidualMomentumParams) -> np.ndarray:
        return np.asarray(A0.month_end_indices(panel), dtype=np.int64)

    def targets(self, ctx: SignalContext, params: ResidualMomentumParams) -> TargetResult:
        panel, t, n = ctx.panel, ctx.t, ctx.panel.n_symbols
        held = np.asarray(ctx.held, dtype=np.float64)
        state = dict(ctx.state or {})
        holdings = held > 0
        uni = X.stock_universe(panel, t, params, members=ctx.members, holdings=holdings)
        pool = uni.mask & (A0.status(panel, t) == OK)
        score, agree = residual_scores(panel, t, params, pool)
        notes: dict[str, Any] = {"universe": int(uni.mask.sum())}
        if params.q1_info_continuity:
            weak = np.isfinite(score) & (agree < continuity_needed(params.ranking_months))
            notes["q1_excluded"] = int(weak.sum())
            score[weak] = np.nan
        ranked = np.nonzero(np.isfinite(score))[0]
        notes["scored"] = int(ranked.size)
        sigma = A0.panel_sigma_star(panel, span=params.vol_span, blend=params.vol_blend, floor=params.vol_floor)[t]
        mdv = A0.median_dollar_volume(panel, t)
        order = A0.rank_order(score, ranked, sigma=sigma, mdv=mdv, tickers=panel.tickers)
        selected = X.hysteresis(order, holdings, uni.enterable, enter=params.enter, exit=params.exit)
        frozen_keep = np.nonzero(X.frozen_holdings(panel, t, holdings))[0]
        selected = np.union1d(selected, frozen_keep).astype(np.int64)
        weights = X.equal_weight_book(selected, n, panel.sector, uni.sector_capweights(panel.sector),
                                      slack=params.sector_slack, cap_floor=params.cap_floor,
                                      cap_multiple=params.cap_multiple)
        if params.x1_vol_scaling:
            exposure = momentum_vol_exposure(ctx.returns)
            weights = weights * exposure
            notes["x1_exposure"] = exposure
        if params.x2_panic_brake:
            panic = panic_state(panel, t)
            state["x2_panic"] = panic
            notes["x2_panic"] = panic
            gross = float(weights[weights > 0].sum())
            if panic and gross > PANIC_CAP:
                weights = weights * (PANIC_CAP / gross)
        weights, frozen = X.guard_targets(panel, t, weights, held)
        state["holdings"] = X.encode_weights(panel, weights)
        return TargetResult(weights=weights, state=state, signal=score, frozen=frozen, notes=notes)


STRATEGY = ResidualMomentum(spec=TEMPLATES["residual_momentum"])
