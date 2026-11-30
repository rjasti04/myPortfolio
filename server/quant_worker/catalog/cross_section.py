"""Cross-section helpers shared by the factor templates F1-F3 (intent §6, A0, A4, A4.1, A5, A6; R18-R20).

Everything here reads a `Panel` at one session `t` and rows `<= t` only (R21).
The choices Appendix A leaves open, made once here so the three templates agree:

- **Uv** (`stock_universe`) follows PR 1's `data.pit.universe_asof`: common
  stock (`panel.common_stock`; without it, every non-ETF column), not DELISTED,
  a bar within the last 63 sessions, the latest unadjusted close U in that
  window >= `price_min`, 63-session median dollar volume >= `adv_min`, one
  class per company (`panel.primary_class[t]`; None = every column is its
  company's primary class), a market cap (the latest in the window), then rank
  by market cap (desc, ties to the lower permaticker) and keep rank <=
  `universe_top_n`, or <= round(`universe_top_n` * `rank_buffer_ratio`) for a
  current holding. A ticker list (F1/F3, >= 50 names) restricts the candidates
  to `ctx.members` *before* ranking - the same Uv a panel built from the list
  alone would give. `Universe.enterable` is rank <= `universe_top_n`: a
  holding kept by the buffer can be scored and kept, but a name that is not
  held and sits at rank N+1..buffer is never entered (A4 flags).
- **Winsorising** clips at the 1st and 99th percentiles (NumPy's linear
  interpolation) of the values present in the set.
- **z-scores** use the population standard deviation (ddof = 0); a set whose
  values are all equal scores 0. "Sector n < 10" counts the names in that
  sector *with the metric present*; such a sector, and any name without a
  sector label, is z-scored over the whole set.
- **Per-name cap** `max(cap_floor, cap_multiple / n_hold)`. Under equal
  weights it can only bind when A4.1 spreads a sector's excess onto names.
- **A4.1 sector cap**: limit_k = Uv cap-weight of sector k + slack (a sector
  absent from Uv has cap-weight 0; a name without a sector label is its own
  "unlabelled" sector). At most 10 rounds: every sector over its limit is
  scaled to the limit, and the excess is spread pro rata to current weight
  over the held names of sectors that were under their limit, water-filled up
  to the per-name cap. Whatever cannot be placed is left to the safe asset;
  if a sector is still over after 10 rounds it is scaled down one last time
  without spreading, so the limit always holds.
- **A0 guards** (`guard_targets`): DELISTED -> 0; a STALE/HALTED holding keeps
  its held weight and is reported frozen, unless it has been non-OK for more
  than 5 sessions (-> 0); a STALE/HALTED name that is not held gets no buy.
  If the frozen weights would push the long book over 1, the other longs are
  scaled down to fit.
- **Monthly returns** are adjusted-close (total) returns between consecutive
  month ends; a missing close at either end makes that month's return NaN.
- **X1 idiosyncratic crash** (F1, F2): the 21-session simple return minus the
  equal-weight mean 21-session return of the name's sector peers in Uv (the
  name included; no sector label -> all of Uv); σ_idio is the annualised
  ddof-1 std of daily sector-relative simple returns over the last 252
  sessions, needing >= 200 of them. Exit when the relative return is below
  `-3 · σ_idio · √(21/252)`.

`FINANCIAL_SECTORS` is Sharadar's label for financials ("Financial Services")
- to confirm against a live export (§20), like every vendor name.
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any, Mapping, Optional

import numpy as np

from server.quant_worker.catalog import primitives as A0
from server.quant_worker.catalog.context import DELISTED, HALTED, STALE, Panel

# Sharadar's sector label for banks, insurers and brokers. To confirm (§20).
FINANCIAL_SECTORS = frozenset({"Financial Services"})
WINSOR_LOWER, WINSOR_UPPER = 1.0, 99.0
MIN_SECTOR_SIZE = 10
SECTOR_CAP_ITERATIONS = 10
EPS = 1e-12
# A0's look-back for "a bar within the window", shared with the median dollar volume.
BAR_WINDOW = A0.ADV_WINDOW
# X1 idiosyncratic crash exit (A4).
CRASH_WINDOW = 21
CRASH_SIGMA_WINDOW = 252
CRASH_MIN_OBS = 200
CRASH_MULTIPLE = 3.0


def round_half_up(x: float) -> int:
    """Round to the nearest integer, halves up (Python's `round` is banker's)."""
    return int(math.floor(x + 0.5))


# --- the stock universe (A4 Uv) ---------------------------------------------------------


@dataclass
class Universe:
    """Uv at one session: membership, the market cap used to rank it, and the rank."""

    mask: np.ndarray  # bool (N,)
    marketcap: np.ndarray  # float64 (N,), NaN outside the ranked candidates
    rank: np.ndarray  # int64 (N,), 1 = largest; 0 = not ranked
    n_top: int

    @property
    def columns(self) -> np.ndarray:
        return np.nonzero(self.mask)[0]

    @property
    def enterable(self) -> np.ndarray:
        """Members a new position may be opened in: rank <= N (not the holdings' buffer)."""
        return self.mask & (self.rank >= 1) & (self.rank <= self.n_top)

    def sector_capweights(self, sectors: tuple[Optional[str], ...]) -> dict[Optional[str], float]:
        """Each sector's share of Uv's total market cap."""
        cols = self.columns
        total = float(np.nansum(self.marketcap[cols])) if cols.size else 0.0
        out: dict[Optional[str], float] = {}
        if total <= 0:
            return out
        for c in cols:
            out[sectors[c]] = out.get(sectors[c], 0.0) + float(self.marketcap[c]) / total
        return out


def last_valid(values: np.ndarray, t: int, window: int) -> np.ndarray:
    """Each column's latest non-NaN value in rows t-window+1..t (NaN if none)."""
    lo = max(0, t - window + 1)
    block = np.asarray(values[lo:t + 1], dtype=np.float64)
    valid = ~np.isnan(block)
    out = np.full(block.shape[1], np.nan)
    has = valid.any(axis=0)
    if has.any():
        last = block.shape[0] - 1 - np.argmax(valid[::-1], axis=0)
        cols = np.nonzero(has)[0]
        out[cols] = block[last[cols], cols]
    return out


def stock_universe(panel: Panel, t: int, params: Any, *, members: Optional[np.ndarray] = None,
                   holdings: Optional[np.ndarray] = None, use_buffer: bool = True) -> Universe:
    """A4's Uv at session t (see the module docstring for the rule, in order).

    `params` supplies `universe_top_n`, `price_min`, `adv_min` and, for the
    buffer, `rank_buffer_ratio`; `holdings` is a bool (N,) mask of current
    holdings, which keep their place down to the buffered rank."""
    if panel.marketcap is None:
        raise ValueError("the stock universe needs market caps (a stock panel)")
    n = panel.n_symbols
    if panel.common_stock is not None:
        cand = np.asarray(panel.common_stock, dtype=bool).copy()
    else:
        cand = ~np.asarray(panel.is_etf, dtype=bool)
    if members is not None:
        allowed = np.zeros(n, dtype=bool)
        allowed[np.asarray(members, dtype=np.int64)] = True
        cand &= allowed
    cand &= A0.status(panel, t) != DELISTED
    price = last_valid(panel.close_unadj, t, BAR_WINDOW)
    cand &= np.nan_to_num(price, nan=-np.inf) >= params.price_min
    mdv = A0.median_dollar_volume(panel, t)
    cand &= ~np.isnan(mdv) & (np.nan_to_num(mdv, nan=-np.inf) >= params.adv_min)
    if panel.primary_class is not None:
        cand &= np.asarray(panel.primary_class[t], dtype=bool)
    mcap = last_valid(panel.marketcap, t, BAR_WINDOW)
    cand &= np.isfinite(mcap) & (np.nan_to_num(mcap, nan=0.0) > 0)

    cols = np.nonzero(cand)[0]
    order = cols[np.lexsort((panel.permatickers[cols], -mcap[cols]))]
    rank = np.zeros(n, dtype=np.int64)
    rank[order] = np.arange(1, order.size + 1)
    n_top = int(params.universe_top_n)
    mask = (rank >= 1) & (rank <= n_top)
    if use_buffer and holdings is not None:
        buffer_rank = round_half_up(n_top * float(getattr(params, "rank_buffer_ratio", 1.0)))
        mask |= np.asarray(holdings, dtype=bool) & (rank >= 1) & (rank <= buffer_rank)
    ranked_mcap = np.where(rank >= 1, mcap, np.nan)
    return Universe(mask=mask, marketcap=ranked_mcap, rank=rank, n_top=n_top)


# --- winsorising and z-scores -----------------------------------------------------------


def winsorise(x: np.ndarray, mask: np.ndarray, *, lower: float = WINSOR_LOWER,
              upper: float = WINSOR_UPPER) -> np.ndarray:
    """`x` clipped at its p1/p99 over the present values in `mask`; NaN outside."""
    x = np.asarray(x, dtype=np.float64)
    out = np.full(x.shape, np.nan)
    sel = np.asarray(mask, dtype=bool) & np.isfinite(x)
    if sel.any():
        lo, hi = np.percentile(x[sel], [lower, upper])
        out[sel] = np.clip(x[sel], lo, hi)
    return out


def zscore(x: np.ndarray, mask: np.ndarray) -> np.ndarray:
    """(x - mean) / std (ddof 0) over the present values in `mask`; 0 if they are all equal."""
    x = np.asarray(x, dtype=np.float64)
    out = np.full(x.shape, np.nan)
    sel = np.asarray(mask, dtype=bool) & np.isfinite(x)
    if not sel.any():
        return out
    values = x[sel]
    sd = float(values.std())
    out[sel] = (values - values.mean()) / sd if sd > EPS else 0.0
    return out


def sector_zscore(x: np.ndarray, mask: np.ndarray, sectors: tuple[Optional[str], ...], *,
                  neutral: bool = True, min_size: int = MIN_SECTOR_SIZE) -> np.ndarray:
    """z within sector; a sector with fewer than `min_size` present values, and
    unlabelled names, are z-scored over the whole set (A4). `neutral=False`
    z-scores everything over the set (B1 row 8)."""
    x = np.asarray(x, dtype=np.float64)
    sel = np.asarray(mask, dtype=bool) & np.isfinite(x)
    out = zscore(x, sel)
    if not neutral:
        return out
    labels = np.array(sectors, dtype=object)
    for label in {sectors[c] for c in np.nonzero(sel)[0]}:
        if label is None:
            continue
        group = sel & (labels == label)
        if int(group.sum()) >= min_size:
            out[group] = zscore(x, group)[group]
    return out


def standardise(x: np.ndarray, mask: np.ndarray, sectors: tuple[Optional[str], ...], *,
                neutral: bool = True) -> np.ndarray:
    """A4's per-metric step: winsorise p1/p99 over the set, then z within sector."""
    return sector_zscore(winsorise(x, mask), mask, sectors, neutral=neutral)


def mean_present(columns: list[np.ndarray], min_count: int) -> np.ndarray:
    """Element-wise mean of the present values, NaN where fewer than `min_count` are present."""
    stack = np.vstack([np.asarray(c, dtype=np.float64) for c in columns])
    present = np.isfinite(stack)
    count = present.sum(axis=0)
    total = np.where(present, stack, 0.0).sum(axis=0)
    out = np.full(stack.shape[1], np.nan)
    ok = count >= min_count
    out[ok] = total[ok] / count[ok]
    return out


def average_rank(values: np.ndarray, *, descending: bool = True) -> np.ndarray:
    """1 = best (the highest value when `descending`); exact ties share the average rank (A5)."""
    v = np.asarray(values, dtype=np.float64)
    key = -v if descending else v
    order = np.argsort(key, kind="stable")
    ranks = np.empty(v.shape[0])
    i = 0
    while i < order.size:
        j = i
        while j + 1 < order.size and key[order[j + 1]] == key[order[i]]:
            j += 1
        ranks[order[i:j + 1]] = (i + j) / 2.0 + 1.0
        i = j + 1
    return ranks


# --- selection, weights and caps ---------------------------------------------------------


def hysteresis(order: np.ndarray, held: np.ndarray, enterable: np.ndarray, *, enter: float,
               exit: float) -> np.ndarray:
    """A4's hold' from a best-first ranking: holdings with pct <= `exit` plus names
    not held with pct <= `enter` that may be entered; pct = rank / n_ranked."""
    order = np.asarray(order, dtype=np.int64)
    n = order.size
    out = []
    for pos, c in enumerate(order):
        pct = (pos + 1) / n
        if held[c]:
            if pct <= exit + EPS:
                out.append(c)
        elif enterable[c] and pct <= enter + EPS:
            out.append(c)
    return np.asarray(out, dtype=np.int64)


def name_cap(n_hold: int, cap_floor: float = 0.02, cap_multiple: float = 1.5) -> float:
    """A4's per-name cap `max(cap_floor, cap_multiple / n_hold)`."""
    return max(cap_floor, cap_multiple / n_hold) if n_hold > 0 else 0.0


def _spread(w: np.ndarray, receivers: np.ndarray, amount: float, cap: float) -> float:
    """Add `amount` to `w[receivers]` pro rata to their weights, none above `cap`; return what is left."""
    active = receivers[w[receivers] < cap - EPS]
    remaining = amount
    while remaining > EPS and active.size:
        base = float(w[active].sum())
        if base <= 0:
            break
        add = np.minimum(remaining * w[active] / base, cap - w[active])
        w[active] += add
        remaining -= float(add.sum())
        active = active[w[active] < cap - EPS]
    return max(remaining, 0.0)


def apply_sector_cap(weights: np.ndarray, sectors: tuple[Optional[str], ...],
                     capweights: Mapping[Optional[str], float], slack: float, cap: float, *,
                     iterations: int = SECTOR_CAP_ITERATIONS) -> np.ndarray:
    """A4.1 on a long book (see the module docstring); the unplaced remainder is the safe asset's."""
    w = np.asarray(weights, dtype=np.float64).copy()
    long_cols = np.nonzero(w > 0)[0]
    if long_cols.size == 0:
        return w
    labels = np.array(sectors, dtype=object)
    keys = list(dict.fromkeys(sectors[c] for c in long_cols))
    groups = {k: long_cols[labels[long_cols] == k] if k is not None
              else long_cols[np.array([labels[c] is None for c in long_cols])] for k in keys}
    limits = {k: float(capweights.get(k, 0.0)) + slack for k in keys}
    for _ in range(iterations):
        totals = {k: float(w[g].sum()) for k, g in groups.items()}
        over = [k for k in keys if totals[k] > limits[k] + EPS]
        if not over:
            break
        under = [k for k in keys if totals[k] < limits[k] - EPS]
        excess = 0.0
        for k in over:
            g = groups[k]
            excess += totals[k] - limits[k]
            w[g] *= limits[k] / totals[k]
        if under:
            receivers = np.concatenate([groups[k] for k in under])
            _spread(w, receivers, excess, cap)
    for k, g in groups.items():
        total = float(w[g].sum())
        if total > limits[k] + EPS:
            w[g] *= limits[k] / total
    return w


def equal_weight_book(selected: np.ndarray, n_symbols: int, sectors: tuple[Optional[str], ...],
                      capweights: Optional[Mapping[Optional[str], float]], *, slack: float,
                      cap_floor: float, cap_multiple: float, n_slots: Optional[int] = None) -> np.ndarray:
    """Equal weight 1/n_slots (default: 1/|selected|) → per-name cap → A4.1 sector cap
    (skipped when `capweights` is None) → the rest to the safe asset."""
    w = np.zeros(n_symbols)
    selected = np.asarray(selected, dtype=np.int64)
    if selected.size == 0:
        return w
    slots = int(n_slots or selected.size)
    cap = name_cap(slots, cap_floor, cap_multiple)
    w[selected] = min(1.0 / slots, cap)
    if capweights is not None:
        w = apply_sector_cap(w, sectors, capweights, slack, cap)
    return w


# --- A0 guards --------------------------------------------------------------------------


def frozen_holdings(panel: Panel, t: int, held: np.ndarray) -> np.ndarray:
    """Holdings that are STALE or HALTED at t for at most 5 sessions: their signal is frozen (A0)."""
    st = A0.status(panel, t)
    stuck = (st == STALE) | (st == HALTED)
    return np.asarray(held, dtype=bool) & stuck & (A0.non_ok_streak(panel, t) <= A0.MAX_NON_OK_STREAK)


def guard_targets(panel: Panel, t: int, weights: np.ndarray, held: np.ndarray) -> tuple[np.ndarray, tuple[int, ...]]:
    """A0 data guards on a deployment's targets: (weights, frozen columns)."""
    w = np.asarray(weights, dtype=np.float64).copy()
    held = np.asarray(held, dtype=np.float64)
    st = A0.status(panel, t)
    stuck = (st == STALE) | (st == HALTED)
    frozen = frozen_holdings(panel, t, held != 0)
    w[st == DELISTED] = 0.0
    w[stuck & ~frozen] = 0.0
    w[frozen] = held[frozen]
    long_total = float(w[w > 0].sum())
    if long_total > 1.0 + EPS:
        free = (w > 0) & ~frozen
        room = 1.0 - float(w[frozen & (w > 0)].sum())
        free_total = float(w[free].sum())
        if free_total > 0:
            w[free] *= max(room, 0.0) / free_total
    return w, tuple(int(c) for c in np.nonzero(frozen)[0])


# --- returns ----------------------------------------------------------------------------


def month_end_returns(prices: np.ndarray, month_ends: np.ndarray) -> np.ndarray:
    """Total returns between consecutive month ends: row k = P[me[k]] / P[me[k-1]] - 1
    (row 0 NaN). Reads only the rows named in `month_ends`."""
    month_ends = np.asarray(month_ends, dtype=np.int64)
    levels = np.asarray(prices, dtype=np.float64)[month_ends]
    out = np.full(levels.shape, np.nan)
    if month_ends.size > 1:
        with np.errstate(divide="ignore", invalid="ignore"):
            out[1:] = levels[1:] / levels[:-1] - 1.0
    out[~np.isfinite(out)] = np.nan
    return out


def nanmean_rows(block: np.ndarray) -> np.ndarray:
    """Row-wise mean of the present values (NaN where none), without NumPy's empty-slice warning."""
    valid = np.isfinite(block)
    count = valid.sum(axis=1)
    total = np.where(valid, block, 0.0).sum(axis=1)
    out = np.full(block.shape[0], np.nan)
    out[count > 0] = total[count > 0] / count[count > 0]
    return out


def idio_crash(panel: Panel, t: int, candidates: np.ndarray, universe_mask: np.ndarray) -> np.ndarray:
    """X1 (A4, A5): bool (N,), the candidates whose 21-session sector-relative return
    is below -3·σ_idio·√(21/252)."""
    out = np.zeros(panel.n_symbols, dtype=bool)
    cols = np.nonzero(np.asarray(candidates, dtype=bool))[0]
    if cols.size == 0 or t < CRASH_WINDOW:
        return out
    lo = max(1, t - CRASH_SIGMA_WINDOW + 1)
    prices = panel.close[lo - 1:t + 1]
    with np.errstate(divide="ignore", invalid="ignore"):
        daily = prices[1:] / prices[:-1] - 1.0
        r21 = panel.close[t] / panel.close[t - CRASH_WINDOW] - 1.0
    labels = np.array(panel.sector, dtype=object)
    for c in cols:
        if not np.isfinite(r21[c]):
            continue
        peers = np.asarray(universe_mask, dtype=bool).copy()
        if panel.sector[c] is not None:
            peers &= labels == panel.sector[c]
        peers[c] = True
        peer_cols = np.nonzero(peers)[0]
        rel = daily[:, c] - nanmean_rows(daily[:, peer_cols])
        rel = rel[np.isfinite(rel)]
        if rel.size < CRASH_MIN_OBS:
            continue
        sigma = float(rel.std(ddof=1)) * math.sqrt(A0.ANNUALISATION)
        peer_r21 = r21[peer_cols]
        sector_r21 = float(peer_r21[np.isfinite(peer_r21)].mean())
        if r21[c] - sector_r21 < -CRASH_MULTIPLE * sigma * math.sqrt(CRASH_WINDOW / A0.ANNUALISATION):
            out[c] = True
    return out


def nanstd_columns(block: np.ndarray, min_count: int) -> np.ndarray:
    """Per-column std (ddof 1) of the present values; NaN where fewer than max(min_count, 2)."""
    block = np.asarray(block, dtype=np.float64)
    valid = np.isfinite(block)
    count = valid.sum(axis=0)
    out = np.full(block.shape[1], np.nan)
    ok = count >= max(min_count, 2)
    if ok.any():
        values = np.where(valid, block, 0.0)[:, ok]
        n = count[ok]
        mean = values.sum(axis=0) / n
        dev = np.where(valid[:, ok], values - mean, 0.0)
        out[ok] = np.sqrt((dev * dev).sum(axis=0) / (n - 1))
    return out


def annualised_vol(returns: np.ndarray) -> float:
    """√252 · std(ddof=1) of the given daily returns (NaN if fewer than 2)."""
    r = np.asarray(returns, dtype=np.float64)
    if r.size < 2:
        return float("nan")
    return float(r.std(ddof=1)) * math.sqrt(A0.ANNUALISATION)


def finite_returns(returns: np.ndarray) -> np.ndarray:
    """A deployment's daily returns with the missing ones dropped."""
    r = np.asarray(returns, dtype=np.float64)
    return r[np.isfinite(r)]


# --- state (JSON, keyed by permaticker so it survives a rebuilt panel) -------------------


def _column_of(panel: Panel) -> dict[int, int]:
    return panel.memo("cross_section:column_of", lambda: {int(p): i for i, p in enumerate(panel.permatickers)})


def encode_weights(panel: Panel, weights: np.ndarray) -> dict[str, float]:
    """Non-zero weights as {permaticker: weight}, plain Python types."""
    w = np.asarray(weights, dtype=np.float64)
    return {str(int(panel.permatickers[c])): float(w[c]) for c in np.nonzero(w)[0]}


def decode_weights(panel: Panel, encoded: Optional[Mapping[str, float]]) -> np.ndarray:
    """The inverse of `encode_weights`; permatickers no longer in the panel are dropped."""
    w = np.zeros(panel.n_symbols)
    column_of = _column_of(panel)
    for key, value in (encoded or {}).items():
        c = column_of.get(int(key))
        if c is not None:
            w[c] = float(value)
    return w
