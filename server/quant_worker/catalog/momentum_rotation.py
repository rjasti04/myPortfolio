"""T3 `momentum_rotation`: hold the top K by mean 3/6/12-month return that beat cash.

Intent §6 and Appendix A3 (normative; A0 for the shared primitives); spec R17-R21, R25.

At SIGNAL(d), for the tranche that rebalances at d:

    E      = members with status OK, enough history (list_eligible) and a σ*
    S[s]   = mean_w (P[s,d]/P[s,d−w] − 1);   S_c = mean_w (C[d]/C[d−w] − 1)      w ∈ 63/126/252
    R      = E sorted by S, A0's tie-break (`primitives.rank_order`)
    frozen = tranche holdings whose status is not OK      (keep their slot and weight)
    keep   = other holdings with rank <= K + hold_buffer and S > S_c   (the absolute filter wins)
    fill   = R − keep − frozen with S > S_c, best first, up to K − |keep| − |frozen|
    equal : 1/K each (keep + fill);  invvol: (|keep+fill|/K) · (1/σ*) / Σ_{keep+fill} (1/σ*)
    deployment target = mean over the tranches' latest weights; the rest is BIL.

`K > ⌊N/2⌋` is refused (ValueError). `S == S_c` is ineligible (strict >).

Choices this module makes where Appendix A is silent (each is a stated assumption):

- **Windows** are 63/126/252 × `window_multiplier`, rounded; E needs
  `list_eligible(min_history = max(252, longest window + 1))` and a finite σ*.
- **N** for the `K <= ⌊N/2⌋` check is the number of members that are not cash-like;
  cash-like members are never ranked and always get 0 (R25).
- **Tranche timing.** Tranche 0 rebalances at each month-end ME(m). With 2 tranches,
  tranche 1 rebalances at the month's 2nd week-end (`week_end_indices`) that is not
  ME(m); with 4, tranches 1/2/3 at its 1st/2nd/3rd. Every month has at least three
  such week-ends (four Fridays, one of which may be the month-end); a tranche whose
  week-end is missing (the panel's first, partial month) waits for the next month.
  A tranche that has never rebalanced is all in the safe asset.
- **Tranche bookkeeping.** Each tranche keeps its own weights (fractions of the tranche,
  summing to <= 1) and the session it last rebalanced at, in state:
  `{"tranches": [{"w": {"col": weight}, "last": int | None}, ...]}`.
- **Frozen (A0).** A STALE/HALTED holding keeps its slot and its stored tranche weight
  inside the tranche; at deployment level its target is its held weight (`ctx.held`)
  and it is listed in `frozen`. DELISTED, more than 5 consecutive non-OK sessions, or
  cash-like -> 0, and the slot is freed in every tranche.
- **On a rebalance day** the deployment target is the mean over tranches (A3). **On a
  day only an overlay runs** (X1/X2 signal days) nothing is bought: each member's
  target is its held weight scaled by the share of its tranche weights that survive
  (0 once no tranche holds it), so drift is not traded back daily.
- **X1** "return since the last rebalance" is P[t] / P[tranche's last rebalance session]
  − 1, n = sessions since then; σ* is today's. Checked every session (signal days are
  all sessions when on); not on the day the tranche itself rebalanced.
- **X2** at each week-end: P[t]/P[t−63] − 1 < C[t]/C[t−63] − 1 (strict) -> safe until the
  tranche's next rebalance. 63 sessions, not scaled by `window_multiplier`.
- **Q1** applies to `fill` only (a candidate entering); `keep` is unchanged.
- **signal** is S for the members in E, NaN elsewhere.

Reads `ctx.panel` rows 0..t only (R21).
"""

from __future__ import annotations

import math
from typing import Any

import numpy as np

from server.quant_worker.catalog import primitives as A0
from server.quant_worker.catalog import registry
from server.quant_worker.catalog.context import Panel, SignalContext, TargetResult
from server.quant_worker.catalog.params import MomentumRotationParams
from server.quant_worker.catalog.trend_ensemble import CASH_LIKE, apply_data_guards

KEY = "momentum_rotation"
WINDOWS_BASE: tuple[int, ...] = (63, 126, 252)
FAST_FILTER_WINDOW = 63
CRASH_SIGMAS = 2.0
# Which week-end of the month (1-based, month-end excluded) each tranche j >= 1 rebalances at.
TRANCHE_WEEK: dict[int, tuple[int, ...]] = {1: (), 2: (2,), 4: (1, 2, 3)}


def windows(params: MomentumRotationParams) -> tuple[int, ...]:
    return tuple(max(2, int(round(w * params.window_multiplier))) for w in WINDOWS_BASE)


def tranche_schedule(panel: Panel, tranches: int) -> dict[int, int]:
    """Session index -> the tranche that rebalances there."""
    def compute() -> dict[int, int]:
        month_ends = A0.month_end_indices(panel)
        schedule = {int(i): 0 for i in month_ends.tolist()}
        if tranches > 1:
            months = panel.sessions.astype("datetime64[M]")
            me_set = set(schedule)
            by_month: dict[Any, list[int]] = {}
            for i in A0.week_end_indices(panel).tolist():
                if i not in me_set:
                    by_month.setdefault(months[i], []).append(int(i))
            for week_ends in by_month.values():
                for j, nth in enumerate(TRANCHE_WEEK[tranches], start=1):
                    if len(week_ends) >= nth:
                        schedule[week_ends[nth - 1]] = j
        return schedule
    return panel.memo(f"t3:schedule:{tranches}", compute)


def _ratio(series: np.ndarray, t: int, w: int) -> float:
    if t - w < 0:
        return math.nan
    with np.errstate(divide="ignore", invalid="ignore"):
        return float(series[t] / series[t - w] - 1.0)


def _coerce(params: Any) -> MomentumRotationParams:
    return params if isinstance(params, MomentumRotationParams) else MomentumRotationParams.model_validate(params or {})


class MomentumRotation:
    spec = registry.TEMPLATES[KEY]

    def signal_days(self, panel: Panel, params: Any) -> np.ndarray:
        p = _coerce(params)
        if p.x1_slot_crash:
            return np.arange(panel.n_sessions, dtype=np.int64)
        days = set(tranche_schedule(panel, p.tranches))
        if p.x2_weekly_filter:
            days |= set(A0.week_end_indices(panel).tolist())
        return np.array(sorted(days), dtype=np.int64)

    def targets(self, ctx: SignalContext, params: Any) -> TargetResult:
        p = _coerce(params)
        panel, t = ctx.panel, int(ctx.t)
        members = np.asarray(ctx.members, dtype=np.int64)
        held = np.asarray(ctx.held, dtype=np.float64)
        active = [c for c in members.tolist() if panel.asset_class[c] != CASH_LIKE]
        K = p.top_k
        if K > len(active) // 2:
            raise ValueError(f"momentum_rotation refuses top_k={K} for {len(active)} tickers: K must be <= floor(N/2)")

        guard = apply_data_guards(panel, t, members, held)
        ok = set(guard.ok.tolist())
        zeroed = set(guard.zeroed)
        stored = ctx.state.get("tranches") or []
        tranches: list[dict[str, Any]] = []
        for j in range(p.tranches):
            entry = stored[j] if j < len(stored) else {}
            w = {int(c): float(v) for c, v in entry.get("w", {}).items() if int(c) not in zeroed}
            tranches.append({"w": w, "last": entry.get("last")})
        before = [dict(tr["w"]) for tr in tranches]

        # Scores at t.
        close, cash = panel.close, panel.cash
        wins = windows(p)
        sigma = A0.panel_sigma_star(panel, span=p.vol_span, blend=p.vol_blend, floor=p.vol_floor)[t]
        eligible = A0.list_eligible(panel, t, min_history=max(A0.VOL_MIN_SESSIONS, max(wins) + 1))
        S = np.full(panel.n_symbols, np.nan)
        excess = {}
        cash_r = [_ratio(cash, t, w) for w in wins]
        S_c = float(np.mean(cash_r))
        for col in sorted(ok):
            if not eligible[col] or not np.isfinite(sigma[col]):
                continue
            r = [_ratio(close[:, col], t, w) for w in wins]
            if all(np.isfinite(r)):
                S[col] = float(np.mean(r))
                excess[col] = all(a > b for a, b in zip(r, cash_r, strict=True))
        E = np.array(sorted(excess), dtype=np.int64)

        rebalancing = tranche_schedule(panel, p.tranches).get(t)
        if rebalancing is not None:
            tr = tranches[rebalancing]
            mdv = A0.median_dollar_volume(panel, t)
            order = A0.rank_order(S, E, sigma=sigma, mdv=mdv, tickers=panel.tickers).tolist()
            rank = {c: i + 1 for i, c in enumerate(order)}
            holdings = list(tr["w"])
            frozen = [h for h in holdings if h not in ok]
            keep = [h for h in holdings if h in ok and rank.get(h, math.inf) <= K + p.hold_buffer and S[h] > S_c]
            slots = K - len(keep) - len(frozen)
            fill = [s for s in order if s not in keep and s not in frozen and S[s] > S_c
                    and (not p.q1_consistency or excess[s])][:max(slots, 0)]
            chosen = keep + fill
            new = {h: tr["w"][h] for h in frozen}
            if p.weighting == "equal":
                new.update(dict.fromkeys(chosen, 1.0 / K))
            elif chosen:
                inv = {c: 1.0 / sigma[c] for c in chosen}
                total = sum(inv.values())
                new.update({c: (len(chosen) / K) * inv[c] / total for c in chosen})
            tr["w"] = new
            tr["last"] = t

        week_end = p.x2_weekly_filter and t in set(A0.week_end_indices(panel).tolist())
        for j, tr in enumerate(tranches):
            if j == rebalancing or tr["last"] is None:
                continue
            last = int(tr["last"])
            for col in list(tr["w"]):
                if col not in ok:
                    continue
                if p.x1_slot_crash and t > last:
                    n = t - last
                    ret = _ratio(close[:, col], t, n)
                    if np.isfinite(ret) and np.isfinite(sigma[col]) and \
                            ret < -CRASH_SIGMAS * sigma[col] * math.sqrt(n / A0.ANNUALISATION):
                        del tr["w"][col]
                        continue
                if week_end:
                    r63 = _ratio(close[:, col], t, FAST_FILTER_WINDOW)
                    c63 = _ratio(cash, t, FAST_FILTER_WINDOW)
                    if np.isfinite(r63) and np.isfinite(c63) and r63 < c63:
                        del tr["w"][col]

        weights = np.zeros(panel.n_symbols)
        n_tr = float(p.tranches)
        if rebalancing is not None:
            for tr in tranches:
                for col, w in tr["w"].items():
                    weights[col] += w / n_tr
        else:
            for col in active:
                was = sum(b.get(col, 0.0) for b in before)
                now = sum(tr["w"].get(col, 0.0) for tr in tranches)
                weights[col] = float(held[col]) * (now / was) if was > 0 and now > 0 else 0.0
        frozen_cols = tuple(c for c in guard.frozen)
        for col in frozen_cols:
            weights[col] = float(held[col])
        for col in zeroed:
            weights[col] = 0.0
        in_tranche = {c for tr in tranches for c in tr["w"]}
        for col in members.tolist():  # never anything outside the tranches, frozen excepted
            if col not in in_tranche and col not in guard.frozen:
                weights[col] = 0.0

        signal = np.full(panel.n_symbols, np.nan)
        signal[E] = S[E]
        state = {"tranches": [{"w": {str(c): float(v) for c, v in sorted(tr["w"].items())},
                               "last": None if tr["last"] is None else int(tr["last"])} for tr in tranches]}
        return TargetResult(weights=weights, state=state, signal=signal, frozen=frozen_cols,
                            notes={"S_c": S_c, "rebalanced_tranche": rebalancing})


STRATEGY = MomentumRotation()
