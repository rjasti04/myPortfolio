"""F2 `conservative_formula` (intent §6, Appendix A5; R17-R20).

The lowest-volatility half of Uv, ranked on the average of its 12-1 momentum
and net payout yield ranks; the best 100 equal-weighted, quarterly, with an
optional A4.1 sector cap (+10 pp). Uv (here without the rank buffer), the
cross-section steps and the A0 guards are in `cross_section.py`. This
module's choices where A5 is silent:

- **Schedule.** `tranches=1`: ME of March, June, September and December.
  `tranches=3`: every month end, tranche 0 on the quarter-end months, tranche
  1 on January/April/July/October, tranche 2 on February/May/August/November;
  each tranche holds its book for a quarter and the deployment target is the
  mean over the three books (one not yet formed holds the safe asset).
- **vol36** = std (ddof 1) of the last `vol_months` month-end total returns,
  needing round(30 · vol_months / 36) of them; otherwise the name is dropped.
  The scoring set is Uv's names that are OK at t (A0).
- **L** = the first ⌊keep_lowvol · |V|⌋ names of V (Uv with a vol36) ordered
  by vol36 ascending, ties by A0 (lower σ*, higher dollar volume, ticker).
- **MOM** = P[ME(m-1)]/P[ME(m-momentum_months)] - 1 with ME(m) the latest
  month end <= t. **NPY** = -(ncfdiv + ncfcommon)/mcap from the ART (TTM)
  row - payouts are negative cash flows in SF1 (to confirm, §20); a missing
  term makes NPY missing. A name of L without MOM or NPY - or excluded by
  Q1 - is dropped *after* the low-vol cut (L is not refilled).
- **Score** = (rank_MOM + rank_NPY)/2 within what is left of L (1 = best,
  exact ties share the average rank), ascending; ties -> lower vol36, then A0.
  `TargetResult.signal` is the score negated (higher = better).
- **Size.** With |V| >= `universe_top_n`, hold `n_hold`; with fewer (early
  history) the cut is proportional: round(n_hold · |V| / universe_top_n),
  at least 1 (10% of |V| at the defaults) - the 50% low-vol cut is already a
  fraction. Each name gets 1/n (1% at 100); names that are not there leave
  their slot to the safe asset.
- **Sector cap** (`sector_cap="capweight_plus"`): A4.1 with `sector_slack`
  and A4's per-name cap rule at its defaults, max(2%, 1.5/n), since A5 names
  no cap of its own.
- **X1** is F1's idiosyncratic crash exit (`cross_section.idio_crash`):
  checked at every session (signal days become daily from the first
  rebalance), crashed names sold from every tranche book until a later
  rebalance.
- **X2** (sector relative drawdown), checked on sessions without a rebalance
  (it lasts "until the next rebalance", which restores the books): for each
  sector the deployment holds, the equal-weight 63-session return of its
  holdings minus the cap-weighted 63-session return of Uv (weights = market
  caps 63 sessions ago) < -15% -> that sector is scaled down to its Uv
  cap-weight, the rest to the safe asset. The cut sectors are listed in state.
- **Q1** (payout coverage): with FCF = ncfo - |capex| and payouts =
  -(ncfdiv + ncfcommon) (both TTM), excluded when FCF > 0 and payouts >
  1.5·FCF, or when FCF <= 0 and NPY > 0. When FCF or payouts are missing the
  filter cannot fire. A name that pays nothing out with negative FCF is not
  "funding payouts" and is kept.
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
from server.quant_worker.catalog.params import ConservativeFormulaParams
from server.quant_worker.catalog.registry import TEMPLATES

QUARTER_MONTHS = (3, 6, 9, 12)
VOL_MIN, VOL_REF = 30, 36
# A5 names no per-name cap; A4's defaults apply when the sector cap spreads weight.
CAP_FLOOR, CAP_MULTIPLE = 0.02, 1.5
PAYOUT_COVERAGE = 1.5
DRAWDOWN_WINDOW, DRAWDOWN_GAP = 63, 0.15
FIELDS = ("ncfdiv", "ncfcommon", "ncfo", "capex")
assert set(FIELDS) <= set(SF1_FIELDS), "the panel loads SF1_FIELDS only (catalog/context.py)"


def quarter_schedule(panel: Panel, tranches: int) -> dict[int, int]:
    """Session index -> the tranche that rebalances at its close."""
    def compute() -> dict[int, int]:
        out: dict[int, int] = {}
        for end in A0.month_end_indices(panel):
            month = int(panel.sessions[end].astype("datetime64[M]").astype(np.int64) % 12) + 1
            if tranches == 1:
                if month in QUARTER_MONTHS:
                    out[int(end)] = 0
            else:
                out[int(end)] = month % 3
        return out
    return panel.memo(f"conservative_formula:schedule:{tranches}", compute)


def payout_uncovered(fundamentals: dict[str, np.ndarray]) -> np.ndarray:
    """Q1: bool (N,), payouts not covered by free cash flow (see the module docstring)."""
    payout = -(fundamentals["ncfdiv"] + fundamentals["ncfcommon"])
    fcf = fundamentals["ncfo"] - np.abs(fundamentals["capex"])
    known = np.isfinite(payout) & np.isfinite(fcf)
    with np.errstate(invalid="ignore"):
        uncovered = ((fcf > 0) & (payout > PAYOUT_COVERAGE * fcf)) | ((fcf <= 0) & (payout > 0))
    return known & uncovered


def sector_drawdown_cut(panel: Panel, t: int, weights: np.ndarray,
                        uni: X.Universe) -> tuple[np.ndarray, list[str]]:
    """X2: (weights, cut sectors). See the module docstring."""
    w = np.asarray(weights, dtype=np.float64).copy()
    if t < DRAWDOWN_WINDOW or panel.marketcap is None:
        return w, []
    with np.errstate(divide="ignore", invalid="ignore"):
        growth = panel.close[t] / panel.close[t - DRAWDOWN_WINDOW]
    then_cap = panel.marketcap[t - DRAWDOWN_WINDOW]
    in_index = uni.mask & np.isfinite(growth) & np.isfinite(then_cap) & (np.nan_to_num(then_cap) > 0)
    if not in_index.any():
        return w, []
    universe_return = float(np.sum(then_cap[in_index] * growth[in_index]) / np.sum(then_cap[in_index])) - 1.0
    capweights = uni.sector_capweights(panel.sector)
    labels = np.array(panel.sector, dtype=object)
    cut: list[str] = []
    for label in dict.fromkeys(panel.sector[c] for c in np.nonzero(w > 0)[0]):
        names = (w > 0) & np.array([s == label for s in labels], dtype=bool)
        known = names & np.isfinite(growth)
        if not known.any():
            continue
        sector_return = float(growth[known].mean()) - 1.0
        limit = capweights.get(label, 0.0)
        total = float(w[names].sum())
        if sector_return - universe_return < -DRAWDOWN_GAP and total > limit:
            w[names] *= limit / total
            cut.append(str(label))
    return w, cut


@dataclass(frozen=True)
class ConservativeFormula:
    spec: TemplateSpec

    def signal_days(self, panel: Panel, params: ConservativeFormulaParams) -> np.ndarray:
        days = sorted(quarter_schedule(panel, params.tranches))
        if (params.x1_idio_crash or params.x2_sector_drawdown) and days:
            return np.arange(days[0], panel.n_sessions, dtype=np.int64)
        return np.asarray(days, dtype=np.int64)

    def _book(self, panel: Panel, t: int, params: ConservativeFormulaParams, uni: X.Universe,
              crashed: np.ndarray, notes: dict[str, Any]) -> tuple[np.ndarray, np.ndarray]:
        n = panel.n_symbols
        signal = np.full(n, np.nan)
        pool = uni.mask & (A0.status(panel, t) == OK) & ~crashed
        ends = A0.month_end_indices(panel)
        ends = ends[ends <= t]
        k = ends.size
        monthly = X.month_end_returns(panel.close, ends)
        window = monthly[max(1, k - params.vol_months):k]
        vol = X.nanstd_columns(window, X.round_half_up(VOL_MIN * params.vol_months / VOL_REF))
        valid = pool & np.isfinite(vol)
        n_valid = int(valid.sum())
        notes["valid"] = n_valid
        if n_valid == 0 or k <= params.momentum_months:
            return np.zeros(n), signal
        sigma = A0.panel_sigma_star(panel, span=params.vol_span, blend=params.vol_blend, floor=params.vol_floor)[t]
        mdv = A0.median_dollar_volume(panel, t)
        by_vol = A0.rank_order(-np.nan_to_num(vol, nan=0.0), np.nonzero(valid)[0], sigma=sigma, mdv=mdv,
                               tickers=panel.tickers)
        low_vol = by_vol[:int(math.floor(params.keep_lowvol * n_valid))]

        with np.errstate(divide="ignore", invalid="ignore"):
            mom = panel.close[ends[k - 2]] / panel.close[ends[k - 1 - params.momentum_months]] - 1.0
        f = (panel.fundamentals.asof(n, t, panel.sessions[t], lag=params.fundamentals_lag,
                                     stale_months=params.stale_months, fields=FIELDS)
             if panel.fundamentals is not None else {name: np.full(n, np.nan) for name in FIELDS})
        with np.errstate(divide="ignore", invalid="ignore"):
            npy = -(f["ncfdiv"] + f["ncfcommon"]) / uni.marketcap
        keep = np.isfinite(mom[low_vol]) & np.isfinite(npy[low_vol])
        if params.q1_payout_coverage:
            excluded = payout_uncovered(f)[low_vol]
            notes["q1_excluded"] = int((keep & excluded).sum())
            keep &= ~excluded
        position = np.arange(low_vol.size)[keep]  # vol36 then A0 order
        names = low_vol[keep]
        if names.size == 0:
            return np.zeros(n), signal
        score = (X.average_rank(mom[names]) + X.average_rank(npy[names])) / 2.0
        ordered = names[np.lexsort((position, score))]
        signal[names] = -score

        if n_valid >= params.universe_top_n:
            slots = params.n_hold
        else:
            slots = max(1, X.round_half_up(params.n_hold * n_valid / params.universe_top_n))
        capweights = uni.sector_capweights(panel.sector) if params.sector_cap == "capweight_plus" else None
        notes["slots"] = slots
        book = X.equal_weight_book(ordered[:slots], n, panel.sector, capweights, slack=params.sector_slack,
                                   cap_floor=CAP_FLOOR, cap_multiple=CAP_MULTIPLE, n_slots=slots)
        return book, signal

    def targets(self, ctx: SignalContext, params: ConservativeFormulaParams) -> TargetResult:
        panel, t, n = ctx.panel, ctx.t, ctx.panel.n_symbols
        held = np.asarray(ctx.held, dtype=np.float64)
        state = dict(ctx.state or {})
        saved = state.get("tranches", {})
        books = {j: X.decode_weights(panel, saved.get(str(j))) for j in range(params.tranches)}
        uni = X.stock_universe(panel, t, params, members=ctx.members, use_buffer=False)
        due = quarter_schedule(panel, params.tranches).get(t)
        notes: dict[str, Any] = {"universe": int(uni.mask.sum()), "tranche_due": due}

        crashed = np.zeros(n, dtype=bool)
        if params.x1_idio_crash:
            crashed = X.idio_crash(panel, t, held > 0, uni.mask)
            for j in books:
                books[j][crashed] = 0.0
            notes["x1_exits"] = [panel.tickers[c] for c in np.nonzero(crashed)[0]]

        signal = np.full(n, np.nan)
        if due is not None:
            books[due], signal = self._book(panel, t, params, uni, crashed, notes)
            weights = sum(books.values()) / params.tranches
            state["x2_cut"] = []
        else:
            weights = held.copy()
            weights[crashed] = 0.0
            if params.x2_sector_drawdown:
                weights, cut = sector_drawdown_cut(panel, t, weights, uni)
                state["x2_cut"] = sorted(set(state.get("x2_cut", [])) | set(cut))
                notes["x2_cut"] = cut

        weights, frozen = X.guard_targets(panel, t, weights, held)
        state["tranches"] = {str(j): X.encode_weights(panel, books[j]) for j in range(params.tranches)}
        return TargetResult(weights=weights, state=state, signal=signal, frozen=frozen, notes=notes)


STRATEGY = ConservativeFormula(spec=TEMPLATES["conservative_formula"])
