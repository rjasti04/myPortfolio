"""T2 `sma_timing`: on while the month-end total-return price is strictly above its L-month average.

Intent §6 and Appendix A2 (normative; A0 for the shared primitives); spec R17-R21, R25.

At SIGNAL(ME(m)), for each member s:

    on[s] = 0 if months_of_history(s) < L or status(s) != OK
            else P[s, ME(m)] > mean(P[s, ME(m−L+1) .. ME(m)])          # strict: equality is off
    equal : w[s] = on[s] / N
    invvol: w[s] = on[s] · (1/σ*[s]) / Σ_{all N} (1/σ*[j])
    the rest is the safe asset (BIL); the engine executes at the next session.

Choices this module makes where Appendix A is silent (each is a stated assumption):

- **Month-end prices.** P at ME(k) is the latest close at or before that session (a
  STALE month-end bar reads the previous close); `months_of_history` counts the
  month-ends at or after the symbol's first close, up to ME(m).
- **Entry eligibility.** A member not currently held (`ctx.held <= 0`) is on only if
  it also passes `list_eligible` (252 sessions, `spec.warmup_sessions`, and the ETF
  inception and liquidity rule); a held member is judged by the rule alone, so an
  exit is never blocked.
- **N** is the number of members that are not cash-like; a cash-like member is refused
  by `registry.validate_members` and, if one reaches the strategy anyway, gets 0 (R25).
- **invvol with a missing σ*.** A member whose σ* is NaN (fewer than 252 returns) is
  left out of the denominator and gets 0 - it cannot be on in any case.
- **Frozen (A0).** A STALE/HALTED member keeps its held weight and is listed in
  `frozen`; after more than 5 consecutive non-OK sessions it goes to 0; DELISTED -> 0.
- **Between month-ends** (signal days added by X1/X2) the target is the held weight -
  nothing is bought - except the exits those rules make.
- **Q1** "held" means `ctx.held > 0`: a held member is off only if P < sma·(1 − band),
  an unheld one is on only if P > sma·(1 + band).
- **X1** runs at each week-end that is not a month-end, exits only. The average there is
  (the last L−1 completed month-end prices + P[t]) / L - the current week-end standing in
  for the month-end it precedes; Q1's exit band applies to it when Q1 is on.
- **X2** ATR is the simple mean of the true range over the last `atr_window` sessions,
  TR = max(H − L, |H − C₋₁|, |L − C₋₁|) on adjusted high/low/close (simple, not Wilder,
  so a fixture can be checked by hand); no stop without a full window. The peak is the
  highest close since the first session the member is seen held (the entry fill), kept
  in state. A stop fires when P[t] < peak − atr_multiple·ATR, checked every session,
  month-ends included (the stop wins over the rule that day).
- **Exits until the next month-end.** A member taken out by X1 or X2 stays at 0 until
  the next month-end, whatever its price does in between (so a pending fill is not
  undone); the month-end rule then decides afresh - A2's "re-entry only at a month-end
  with on = 1". State: `{"out": [col, ...], "peak": {"col": price}}`.
- **signal** is on (1.0) / off (0.0) for the members decided at a month-end, NaN
  otherwise and between month-ends.

Reads `ctx.panel` rows 0..t only (R21).
"""

from __future__ import annotations

import math
from typing import Any

import numpy as np

from server.quant_worker.catalog import primitives as A0
from server.quant_worker.catalog import registry
from server.quant_worker.catalog.context import Panel, SignalContext, TargetResult
from server.quant_worker.catalog.params import SmaTimingParams
from server.quant_worker.catalog.trend_ensemble import CASH_LIKE, apply_data_guards

KEY = "sma_timing"


def _ffill_close(panel: Panel) -> np.ndarray:
    """The latest close at or before each session (causal), per column."""
    def compute() -> np.ndarray:
        close = panel.close
        idx = np.where(~np.isnan(close), np.arange(close.shape[0])[:, None], 0)
        np.maximum.accumulate(idx, axis=0, out=idx)
        out = close[idx, np.arange(close.shape[1])[None, :]]
        return out
    return panel.memo("t2:ffill_close", compute)


def average_true_range(panel: Panel, t: int, col: int, window: int) -> float:
    """Simple mean of the true range over sessions t−window+1..t (NaN without a full window)."""
    lo = t - window + 1
    if lo < 1:
        return math.nan
    h = panel.high[lo:t + 1, col]
    low = panel.low[lo:t + 1, col]
    prev = panel.close[lo - 1:t, col]
    tr = np.maximum.reduce([h - low, np.abs(h - prev), np.abs(low - prev)])
    if not np.isfinite(tr).all():
        return math.nan
    return float(tr.mean())


def _coerce(params: Any) -> SmaTimingParams:
    return params if isinstance(params, SmaTimingParams) else SmaTimingParams.model_validate(params or {})


class SmaTiming:
    spec = registry.TEMPLATES[KEY]

    def signal_days(self, panel: Panel, params: Any) -> np.ndarray:
        p = _coerce(params)
        if p.x2_atr_stop:
            return np.arange(panel.n_sessions, dtype=np.int64)
        days = set(A0.month_end_indices(panel).tolist())
        if p.x1_weekly_exit:
            days |= set(A0.week_end_indices(panel).tolist())
        return np.array(sorted(days), dtype=np.int64)

    def targets(self, ctx: SignalContext, params: Any) -> TargetResult:
        p = _coerce(params)
        panel, t = ctx.panel, int(ctx.t)
        members = np.asarray(ctx.members, dtype=np.int64)
        held = np.asarray(ctx.held, dtype=np.float64)
        guard = apply_data_guards(panel, t, members, held)
        weights = guard.weights
        signal = np.full(panel.n_symbols, np.nan)
        close = panel.close
        me = A0.month_end_indices(panel)
        me = me[me <= t]
        is_month_end = bool(me.size and me[-1] == t)
        out = {int(c) for c in ctx.state.get("out", [])}
        peaks = {int(c): float(v) for c, v in ctx.state.get("peak", {}).items()}
        L = p.sma_months

        if is_month_end:
            out = set()
            active = [c for c in members.tolist() if panel.asset_class[c] != CASH_LIKE]
            n = len(active)
            first = A0.first_valid_index(panel)
            prices = _ffill_close(panel)
            entry_ok = A0.list_eligible(panel, t, min_history=self.spec.warmup_sessions)
            on: dict[int, bool] = {}
            for col in guard.ok.tolist():
                months = me[me >= first[col]]
                if months.size < L:
                    on[col] = False
                    continue
                sma = float(prices[months[-L:], col].mean())
                price = float(close[t, col])
                is_held = held[col] > 0
                if p.q1_band:
                    on[col] = not (price < sma * (1 - p.band)) if is_held else price > sma * (1 + p.band)
                else:
                    on[col] = price > sma
                if not is_held and not entry_ok[col]:
                    on[col] = False
            if p.weighting == "equal":
                for col, value in on.items():
                    weights[col] = (1.0 / n) if value else 0.0
            else:
                sigma = A0.panel_sigma_star(panel, span=p.vol_span, blend=p.vol_blend, floor=p.vol_floor)[t]
                inv = {c: 1.0 / sigma[c] for c in active if np.isfinite(sigma[c]) and sigma[c] > 0}
                total = sum(inv.values())
                for col, value in on.items():
                    weights[col] = inv[col] / total if value and col in inv else 0.0
            for col, value in on.items():
                signal[col] = 1.0 if value else 0.0
        else:
            for col in guard.ok.tolist():
                weights[col] = 0.0 if col in out else float(held[col])
            week_ends = A0.week_end_indices(panel)
            if p.x1_weekly_exit and week_ends.size and t in set(week_ends.tolist()):
                prices = _ffill_close(panel)
                completed = me[me < t][-(L - 1):] if L > 1 else me[:0]
                for col in guard.ok.tolist():
                    if held[col] <= 0 or col in out or completed.size < L - 1:
                        continue
                    first = A0.first_valid_index(panel)[col]
                    if completed.size and completed[0] < first:
                        continue
                    price = float(close[t, col])
                    sma = (float(prices[completed, col].sum()) + price) / L
                    off = price < sma * (1 - p.band) if p.q1_band else not (price > sma)
                    if off:
                        weights[col] = 0.0
                        out.add(col)

        if p.x2_atr_stop:
            new_peaks: dict[int, float] = {}
            for col in guard.ok.tolist():
                if held[col] <= 0:
                    continue
                price = float(close[t, col])
                peak = max(peaks.get(col, price), price)
                atr = average_true_range(panel, t, col, p.atr_window)
                if np.isfinite(atr) and price < peak - p.atr_multiple * atr:
                    weights[col] = 0.0
                    out.add(col)
                    continue
                new_peaks[col] = peak
            for col in guard.frozen:  # a frozen holding keeps its peak
                if col in peaks:
                    new_peaks[col] = peaks[col]
            peaks = new_peaks

        for col in guard.zeroed:
            weights[col] = 0.0
        state: dict[str, Any] = {"out": sorted(out)}
        if p.x2_atr_stop:
            state["peak"] = {str(c): v for c, v in sorted(peaks.items())}
        return TargetResult(weights=weights, state=state, signal=signal, frozen=guard.frozen)


STRATEGY = SmaTiming()
