"""F1 `multi_factor` (intent §6, Appendix A4 and A4.1; R17-R20).

Value (E/P, B/P, FCF/P, EBIT/EV), 12-1 momentum, quality (gross
profitability, asset growth) and low volatility, sector-neutral z-scores,
top-20% entry / 30% exit hysteresis, cap `max(2%, 1.5/n)`, sector <= Uv
cap-weight + 5 pp, four monthly tranches. Uv, the cross-section steps and the
A0 guards are in `cross_section.py`, whose docstring records the choices they
make. This module's own choices where A4 is silent:

- **Metrics.** Fundamentals are the latest ART row with `available_idx <= t -
  fundamentals_lag` and a report period no older than `stale_months`
  (`FundamentalsTable.asof`); `assets_1y_ago` is `prior_year` of that row's
  period. EP = netinccmn/mcap; BP = equity/mcap (equity > 0); FCFP = (ncfo -
  |capex|)/mcap - Sharadar reports capex as a negative cash flow (to confirm,
  §20), so its magnitude is subtracted whatever its sign; EBITEV =
  ebit/(mcap + debt - cashneq), missing for financials (`FINANCIAL_SECTORS`)
  and when EV <= 0 or a term is missing; GPA = gp/assets (non-financial,
  assets > 0); INV = -(assets/assets_1y_ago - 1) (both > 0). mcap is Uv's
  market cap at t.
- **MOM** = P[t-skip]/P[t-lookback] - 1, needing `lookback - 21` valid closes
  among the last `lookback` sessions (231 at the default). **LV** = -std(log
  returns over the last `lowvol_window` sessions, ddof 1), needing
  round(200 · window / 252) of them.
- **Scoring set** = Uv names that are OK at t (A0: a STALE/HALTED name is not
  re-scored) and, with Q1 on, not deal-pinned. Each metric is winsorised and
  z-scored over it (within sector unless `sector_neutral=False`).
- **Styles.** VALUE = mean z of >= 2 present value metrics; QUAL = mean z of
  >= 1; eligible = >= 3 of 4 styles present; then, in A4's order, a missing
  style := 0 and each style is re-z-scored over the eligible names (zeros
  included); composite = re-z of the style-weighted mean (`weight_*`,
  renormalised). `TargetResult.signal` is the composite (NaN if ineligible).
- **Tranches.** Tranche 0 rebalances at ME(m); tranche j of T at the session
  round(j · L / T) sessions before ME(m), L being the month's session count
  in the panel (so 0, 5, 11, 16 sessions before a 21-session month end). Only
  complete months count, as in `primitives.month_end_indices`. Each tranche
  keeps its own book in state; the deployment target is the mean over all T
  books (a tranche not yet formed holds the safe asset), re-set to each
  book's target weights whenever any tranche rebalances. Holdings for the
  rank buffer are the deployment's and every tranche's; a tranche keeps only
  its own holdings through hysteresis. A STALE/HALTED holding of a tranche
  stays in its book (frozen); the deployment carries its held weight.
- **long_short** (backtest-only): the long book as above at 50% gross and a
  mirrored short book - the same hysteresis, caps and sector cap on the
  ranking read from the bottom - at -50%; the remaining NAV is the safe asset.
- **X1** (idiosyncratic crash exit, `cross_section.idio_crash`): checked at
  every session (signal days become daily from the first rebalance) on the
  long holdings. A crashed name is sold from every tranche book, and it is
  not re-entered before a later rebalance of a tranche (the same session's
  rebalance excludes it). On a session with no tranche due the target is the
  held weights with the crashed names at 0.
- **X2** (volatility-managed exposure), applied on rebalance sessions to the
  whole book: exposure = min(1, σ_ref/σ_21) on `ctx.returns`, σ_21 and σ_63
  the annualised ddof-1 vols of the last 21 and 63 returns; σ_ref the median
  of the deployment's rolling 63-session vol over returns up to t-1 (an
  expanding median - the backtest's median, without look-ahead). An increase
  over the previous exposure is allowed only when σ_63 <= σ_ref. Live trading
  freezes σ_ref from the backtest: when `state["x2_sigma_ref_frozen"]` is set
  it is used instead. Needs 64 returns; before that exposure is 1.
- **Q1** (deal-pinned): 21-session vol (ddof 1, >= 15 returns) < 0.3 × the
  252-session vol (>= 200 returns) and |P[t]/P[t-21] - 1| < 2% -> left out of
  the scoring set.
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any

import numpy as np

from server.quant_worker.catalog import cross_section as X
from server.quant_worker.catalog import primitives as A0
from server.quant_worker.catalog.base import TemplateSpec
from server.quant_worker.catalog.context import OK, SF1_FIELDS, Panel, SignalContext, TargetResult
from server.quant_worker.catalog.params import MultiFactorParams
from server.quant_worker.catalog.registry import TEMPLATES

FUNDAMENTAL_FIELDS = ("netinccmn", "equity", "ncfo", "capex", "ebit", "debt", "cashneq", "gp", "assets")
assert set(FUNDAMENTAL_FIELDS) <= set(SF1_FIELDS), "the panel loads SF1_FIELDS only (catalog/context.py)"
VALUE_METRICS = ("ep", "bp", "fcfp", "ebitev")
QUALITY_METRICS = ("gpa", "inv")
STYLES = ("value", "momentum", "quality", "lowvol")
MOM_SHORTFALL = 21  # valid closes allowed missing from the momentum window (231 of 252)
LOWVOL_MIN, LOWVOL_REF = 200, 252
MIN_STYLES = 3
LONG_SHORT_GROSS = 0.5
# Q1 deal-pinned filter.
PIN_WINDOW, PIN_LONG_WINDOW = 21, 252
PIN_MIN_SHORT, PIN_MIN_LONG = 15, 200
PIN_VOL_RATIO, PIN_MAX_MOVE = 0.3, 0.02
# X2 volatility-managed exposure.
X2_SHORT, X2_LONG = 21, 63


def tranche_schedule(panel: Panel, tranches: int) -> dict[int, tuple[int, ...]]:
    """Session index -> the tranches that rebalance at its close (see the module docstring)."""
    def compute() -> dict[int, tuple[int, ...]]:
        months = panel.sessions.astype("datetime64[M]")
        out: dict[int, list[int]] = {}
        for end in A0.month_end_indices(panel):
            end = int(end)
            start = int(np.searchsorted(months, months[end], side="left"))
            length = end - start + 1
            for j in range(tranches):
                day = max(start, end - X.round_half_up(j * length / tranches))
                out.setdefault(day, []).append(j)
        return {day: tuple(js) for day, js in sorted(out.items())}
    return panel.memo(f"multi_factor:tranches:{tranches}", compute)


def raw_metrics(panel: Panel, t: int, params: MultiFactorParams, mask: np.ndarray,
                marketcap: np.ndarray) -> dict[str, np.ndarray]:
    """A4's eight metrics at t for the names in `mask` (NaN elsewhere and where missing)."""
    n = panel.n_symbols
    nan = np.full(n, np.nan)
    out = {name: nan.copy() for name in VALUE_METRICS + ("mom", "lv") + QUALITY_METRICS}
    mask = np.asarray(mask, dtype=bool)
    mcap = np.where(mask, marketcap, np.nan)
    financial = np.array([s in X.FINANCIAL_SECTORS for s in panel.sector], dtype=bool)

    if panel.fundamentals is not None:
        session = panel.sessions[t]
        f = panel.fundamentals.asof(n, t, session, lag=params.fundamentals_lag, stale_months=params.stale_months,
                                    fields=FUNDAMENTAL_FIELDS)
        prior = panel.fundamentals.prior_year(n, t, session, f["report_period"], lag=params.fundamentals_lag,
                                              fields=("assets",))
        with np.errstate(divide="ignore", invalid="ignore"):
            out["ep"] = f["netinccmn"] / mcap
            out["bp"] = np.where(f["equity"] > 0, f["equity"] / mcap, np.nan)
            out["fcfp"] = (f["ncfo"] - np.abs(f["capex"])) / mcap
            ev = mcap + f["debt"] - f["cashneq"]
            out["ebitev"] = np.where((ev > 0) & ~financial, f["ebit"] / ev, np.nan)
            assets = f["assets"]
            out["gpa"] = np.where((assets > 0) & ~financial, f["gp"] / assets, np.nan)
            ago = prior["assets"]
            out["inv"] = np.where((assets > 0) & (ago > 0), -(assets / ago - 1.0), np.nan)

    lookback, skip = params.momentum_lookback, params.momentum_skip
    if t >= lookback:
        window = panel.close[t - lookback + 1:t + 1]
        enough = np.sum(~np.isnan(window), axis=0) >= lookback - MOM_SHORTFALL
        with np.errstate(divide="ignore", invalid="ignore"):
            mom = panel.close[t - skip] / panel.close[t - lookback] - 1.0
        out["mom"] = np.where(enough & mask, mom, np.nan)

    lw = params.lowvol_window
    need = X.round_half_up(LOWVOL_MIN * lw / LOWVOL_REF)
    if t >= 1:
        r = A0.log_returns(panel.close[max(0, t - lw):t + 1])[1:]
        out["lv"] = -X.nanstd_columns(r, need)
    for name in out:
        out[name] = np.where(mask & np.isfinite(out[name]), out[name], np.nan)
    return out


def deal_pinned(panel: Panel, t: int, mask: np.ndarray) -> np.ndarray:
    """Q1: bool (N,), names in `mask` with the footprint of a pending cash acquisition."""
    out = np.zeros(panel.n_symbols, dtype=bool)
    if t < PIN_WINDOW:
        return out
    r = A0.log_returns(panel.close[max(0, t - PIN_LONG_WINDOW):t + 1])[1:]
    with np.errstate(divide="ignore", invalid="ignore"):
        move = panel.close[t] / panel.close[t - PIN_WINDOW] - 1.0
    long_vol = X.nanstd_columns(r, PIN_MIN_LONG)
    short_vol = X.nanstd_columns(r[-PIN_WINDOW:], PIN_MIN_SHORT)
    known = np.isfinite(long_vol) & np.isfinite(short_vol) & np.isfinite(move)
    with np.errstate(invalid="ignore"):
        pinned = (short_vol < PIN_VOL_RATIO * long_vol) & (np.abs(move) < PIN_MAX_MOVE)
    out[:] = np.asarray(mask, dtype=bool) & known & pinned
    return out


def combine_styles(styles: dict[str, np.ndarray], weights: dict[str, float],
                   mask: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """A4: (composite z, eligible). Eligible = >= 3 styles present; a missing style := 0;
    each style re-z over the eligible names; composite = re-z of the weighted mean."""
    stack = np.vstack([np.asarray(styles[s], dtype=np.float64) for s in STYLES])
    present = np.isfinite(stack)
    eligible = np.asarray(mask, dtype=bool) & (present.sum(axis=0) >= MIN_STYLES)
    filled = np.where(present, stack, 0.0)
    total_weight = sum(weights[s] for s in STYLES)
    mean = np.zeros(stack.shape[1])
    for i, s in enumerate(STYLES):
        rez = X.zscore(filled[i], eligible)
        mean += weights[s] / total_weight * np.nan_to_num(rez, nan=0.0)
    composite = X.zscore(np.where(eligible, mean, np.nan), eligible)
    return composite, eligible


def vol_managed_exposure(returns: np.ndarray, previous: float,
                         sigma_ref_frozen: float | None = None) -> tuple[float, float]:
    """X2: (exposure, σ_ref). See the module docstring."""
    r = X.finite_returns(returns)
    if r.size < X2_LONG + 1:
        return 1.0, float("nan")
    if sigma_ref_frozen is not None:
        sigma_ref = float(sigma_ref_frozen)
    else:
        past = r[:-1]
        windows = np.lib.stride_tricks.sliding_window_view(past, X2_LONG)
        sigma_ref = float(np.median(windows.std(axis=1, ddof=1))) * math.sqrt(A0.ANNUALISATION)
    sigma_21 = X.annualised_vol(r[-X2_SHORT:])
    sigma_63 = X.annualised_vol(r[-X2_LONG:])
    exposure = 1.0 if not sigma_21 > 0 else min(1.0, sigma_ref / sigma_21)
    if exposure > previous and sigma_63 > sigma_ref:
        exposure = previous
    return float(exposure), sigma_ref


@dataclass(frozen=True)
class MultiFactor:
    spec: TemplateSpec

    def signal_days(self, panel: Panel, params: MultiFactorParams) -> np.ndarray:
        days = sorted(tranche_schedule(panel, params.tranches))
        if params.x1_idio_crash and days:
            return np.arange(days[0], panel.n_sessions, dtype=np.int64)
        return np.asarray(days, dtype=np.int64)

    def _scores(self, panel: Panel, t: int, params: MultiFactorParams,
                uni: X.Universe) -> tuple[np.ndarray, np.ndarray, int]:
        pool = uni.mask & (A0.status(panel, t) == OK)
        pinned = 0
        if params.q1_deal_pinned:
            pin = deal_pinned(panel, t, pool)
            pinned = int(pin.sum())
            pool &= ~pin
        metrics = raw_metrics(panel, t, params, pool, uni.marketcap)
        z = {k: X.standardise(v, pool, panel.sector, neutral=params.sector_neutral) for k, v in metrics.items()}
        styles = {
            "value": X.mean_present([z[k] for k in VALUE_METRICS], 2),
            "momentum": z["mom"],
            "quality": X.mean_present([z[k] for k in QUALITY_METRICS], 1),
            "lowvol": z["lv"],
        }
        weights = {"value": params.weight_value, "momentum": params.weight_momentum,
                   "quality": params.weight_quality, "lowvol": params.weight_lowvol}
        composite, eligible = combine_styles(styles, weights, pool)
        return composite, eligible, pinned

    def _book(self, panel: Panel, t: int, params: MultiFactorParams, uni: X.Universe, order: np.ndarray,
              held_book: np.ndarray, capweights: dict) -> np.ndarray:
        held = held_book > 0
        selected = X.hysteresis(order, held, uni.enterable, enter=params.enter, exit=params.exit)
        frozen = np.nonzero(X.frozen_holdings(panel, t, held))[0]
        selected = np.union1d(selected, frozen).astype(np.int64)
        return X.equal_weight_book(selected, panel.n_symbols, panel.sector, capweights, slack=params.sector_slack,
                                   cap_floor=params.cap_floor, cap_multiple=params.cap_multiple)

    def targets(self, ctx: SignalContext, params: MultiFactorParams) -> TargetResult:
        panel, t, n = ctx.panel, ctx.t, ctx.panel.n_symbols
        held = np.asarray(ctx.held, dtype=np.float64)
        state = dict(ctx.state or {})
        saved = state.get("tranches", {})
        longs = {j: X.decode_weights(panel, saved.get(str(j), {}).get("long")) for j in range(params.tranches)}
        shorts = {j: X.decode_weights(panel, saved.get(str(j), {}).get("short")) for j in range(params.tranches)}
        holdings = held != 0
        for j in range(params.tranches):
            holdings |= (longs[j] != 0) | (shorts[j] != 0)
        uni = X.stock_universe(panel, t, params, members=ctx.members, holdings=holdings)
        due = tranche_schedule(panel, params.tranches).get(t, ())
        notes: dict[str, Any] = {"universe": int(uni.mask.sum()), "tranches_due": list(due)}

        crashed = np.zeros(n, dtype=bool)
        if params.x1_idio_crash:
            crashed = X.idio_crash(panel, t, held > 0, uni.mask)
            for j in longs:
                longs[j][crashed] = 0.0
            notes["x1_exits"] = [panel.tickers[c] for c in np.nonzero(crashed)[0]]

        signal = np.full(n, np.nan)
        if due:
            composite, eligible, pinned = self._scores(panel, t, params, uni)
            signal = np.where(eligible, composite, np.nan)
            notes["eligible"] = int(eligible.sum())
            if params.q1_deal_pinned:
                notes["q1_excluded"] = pinned
            ranked = np.nonzero(eligible & ~crashed)[0]
            sigma = A0.panel_sigma_star(panel, span=params.vol_span, blend=params.vol_blend,
                                        floor=params.vol_floor)[t]
            mdv = A0.median_dollar_volume(panel, t)
            capweights = uni.sector_capweights(panel.sector)
            best_first = A0.rank_order(composite, ranked, sigma=sigma, mdv=mdv, tickers=panel.tickers)
            gross = LONG_SHORT_GROSS if params.long_short else 1.0
            for j in due:
                longs[j] = gross * self._book(panel, t, params, uni, best_first, longs[j], capweights)
                if params.long_short:
                    worst_first = A0.rank_order(-composite, ranked, sigma=sigma, mdv=mdv, tickers=panel.tickers)
                    short = self._book(panel, t, params, uni, worst_first, -shorts[j], capweights)
                    short[longs[j] > 0] = 0.0
                    shorts[j] = -gross * short
            weights = sum(longs[j] + shorts[j] for j in range(params.tranches)) / params.tranches
            if params.x2_vol_managed:
                exposure, sigma_ref = vol_managed_exposure(ctx.returns, float(state.get("x2_exposure", 1.0)),
                                                           state.get("x2_sigma_ref_frozen"))
                weights = weights * exposure
                state["x2_exposure"] = exposure
                state["x2_sigma_ref"] = None if math.isnan(sigma_ref) else sigma_ref
                notes["x2_exposure"] = exposure
        else:
            weights = held.copy()
            weights[crashed] = 0.0

        weights, frozen = X.guard_targets(panel, t, weights, held)
        state["tranches"] = {
            str(j): {"long": X.encode_weights(panel, longs[j]), "short": X.encode_weights(panel, shorts[j])}
            for j in range(params.tranches)
        }
        return TargetResult(weights=weights, state=state, signal=signal, frozen=frozen, notes=notes)


STRATEGY = MultiFactor(spec=TEMPLATES["multi_factor"])
