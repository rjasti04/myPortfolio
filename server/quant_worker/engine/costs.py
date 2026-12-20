"""The fixed, pre-declared cost table (intent §6 "Cost table", B1 row 22; R23, R75).

Per trade of |q| dollars in a symbol:

| Component | Rule |
| :--- | :--- |
| Commission | 0 |
| Fees | 0.3 bp of notional, sells only |
| Half-spread | ETF with 63-day median $ volume > $500M: 1 bp; other ETFs: 5 bp; stocks ranked 1-200 / 201-500 / 501-1,000 by market cap: 3 / 6 / 12 bp - and 12 bp beyond 1,000 or with no rank; the safe asset (BIL, or any `cash` asset class): 1 bp |
| Spread floor | stocks only: half the Corwin-Schultz (2012) high-low spread estimate, averaged over the last 21 sessions |
| Impact | `1.0 · σ_d · √(q / ADV)` of notional; σ_d = σ*/√252 (A0's σ*, `primitives.panel_sigma_star`), ADV = 20-session mean dollar volume (C2's liquidity row), a missing bar counting as 0 |
| Era | spread and impact ×3 before 2001-04-01, ×2 from 2008-09-01 to 2009-06-30 and from 2020-03-01 to 2020-04-30 (inclusive) |
| Borrow | a short pays `SHORT_BORROW_BP_YEAR` (100 bp) a year on its absolute value, accrued at each close (÷ 252; R108) |
| Stress | `cost_multiplier` (1, 2, 3) scales every component |
| Protective exit | 3× the normal half-spread (R22, `fills.py`) |

Inputs are read at the session before the fill - what is known when the order
goes out - except the era, which is the fill session's date. Where σ* is not
yet defined (fewer than 252 returns) impact uses `FALLBACK_SIGMA` (30%, a
single stock's typical vol: conservative for ETFs); where ADV is 0 it uses the
fill session's own dollar volume. The stock rank is the market-wide rank by
DAILY market cap among common stocks when the panel builder supplies it
(`panel.cache["mcap_rank"]`), else the rank among the panel's own stock
columns. The Corwin-Schultz estimator is the 2-day form without the overnight
adjustment; a negative estimate is set to 0 before averaging.

The table is fixed: nothing here reads fills (R75). Pure functions over arrays
plus `CostModel`, the per-panel adapter the simulator uses.
"""

from __future__ import annotations

import datetime as dt
import math
from dataclasses import dataclass
from typing import Optional

import numpy as np

from server.quant_worker.catalog import primitives
from server.quant_worker.catalog.context import Panel

BP = 1e-4
COMMISSION_BP = 0.0
SELL_FEE_BP = 0.3
ETF_LIQUID_DOLLAR_VOLUME = 500e6
ETF_LIQUID_BP = 1.0
ETF_OTHER_BP = 5.0
# (highest rank in tier, half-spread bp), market-cap rank 1 = largest.
STOCK_TIERS: tuple[tuple[int, float], ...] = ((200, 3.0), (500, 6.0), (1000, 12.0))
STOCK_BEYOND_BP = 12.0
SAFE_ASSET_BP = 1.0
IMPACT_COEFFICIENT = 1.0
# Pre-declared for liquid ETFs, on the conservative side of general collateral (25-50 bp).
SHORT_BORROW_BP_YEAR = 100.0
BORROW_DAYS_PER_YEAR = 252
ADV_WINDOW = 20
ETF_MEDIAN_WINDOW = 63
CS_WINDOW = 21
FALLBACK_SIGMA = 0.30
PROTECTIVE_SPREAD_MULTIPLE = 3.0
ANNUALISATION = 252
# Era multipliers on spread and impact (B1 row 22): (first day, last day, multiple), inclusive.
ERAS: tuple[tuple[dt.date, dt.date, float], ...] = (
    (dt.date.min, dt.date(2001, 3, 31), 3.0),
    (dt.date(2008, 9, 1), dt.date(2009, 6, 30), 2.0),
    (dt.date(2020, 3, 1), dt.date(2020, 4, 30), 2.0),
)
STRESS_MULTIPLIERS = (1.0, 2.0, 3.0)


def borrow_cost(short_value: float, cost_multiplier: float = 1.0) -> float:
    """One session's borrow fee on a short book worth `short_value` dollars (absolute)."""
    if not (short_value > 0):
        return 0.0
    return float(short_value) * SHORT_BORROW_BP_YEAR * BP / BORROW_DAYS_PER_YEAR * cost_multiplier


@dataclass(frozen=True)
class CostBreakdown:
    """Dollar costs per trade, by component (arrays of the trades' shape)."""

    spread: np.ndarray
    impact: np.ndarray
    fees: np.ndarray

    @property
    def total(self) -> np.ndarray:
        return self.spread + self.impact + self.fees


# --- pure table -----------------------------------------------------------------------


def era_multiplier(day: dt.date | np.datetime64) -> float:
    """×3 before 2001-04-01, ×2 in Sep 2008 - Jun 2009 and Mar - Apr 2020, else 1."""
    if isinstance(day, np.datetime64):
        day = day.astype("datetime64[D]").astype(dt.date)
    for first, last, multiple in ERAS:
        if first <= day <= last:
            return multiple
    return 1.0


def era_multipliers(sessions: np.ndarray) -> np.ndarray:
    """`era_multiplier` per session (T,)."""
    days = np.asarray(sessions, dtype="datetime64[D]")
    out = np.ones(days.shape[0])
    for first, last, multiple in ERAS:
        out[(days >= np.datetime64(first, "D")) & (days <= np.datetime64(last, "D"))] = multiple
    return out


def stock_tier_bp(mcap_rank: np.ndarray) -> np.ndarray:
    """Half-spread bp by market-cap rank (1 = largest); NaN or 0 = unranked → 12 bp."""
    rank = np.asarray(mcap_rank, dtype=np.float64)
    out = np.full(rank.shape, STOCK_BEYOND_BP)
    assigned = ~(rank >= 1)  # NaN and < 1 stay at the beyond-1,000 rate
    for top, bp in STOCK_TIERS:
        here = ~assigned & (rank <= top)
        out[here] = bp
        assigned |= here
    return out


def table_half_spread_bp(is_etf: np.ndarray, etf_median_dollar_volume: np.ndarray, mcap_rank: np.ndarray,
                         safe: Optional[np.ndarray] = None) -> np.ndarray:
    """The §6 half-spread tier per symbol, before the Corwin-Schultz floor."""
    is_etf = np.asarray(is_etf, dtype=bool)
    mdv = np.nan_to_num(np.asarray(etf_median_dollar_volume, dtype=np.float64), nan=0.0)
    out = np.where(is_etf, np.where(mdv > ETF_LIQUID_DOLLAR_VOLUME, ETF_LIQUID_BP, ETF_OTHER_BP), stock_tier_bp(mcap_rank))
    if safe is not None:
        out = np.where(np.asarray(safe, dtype=bool), SAFE_ASSET_BP, out)
    return out


def half_spread_bp(table_bp: np.ndarray, cs_half_bp: np.ndarray, is_stock: np.ndarray) -> np.ndarray:
    """The tier, floored for stocks by the Corwin-Schultz half-spread (bp)."""
    floor = np.where(np.asarray(is_stock, dtype=bool), np.nan_to_num(np.asarray(cs_half_bp, dtype=np.float64), nan=0.0), 0.0)
    return np.maximum(np.asarray(table_bp, dtype=np.float64), floor)


def corwin_schultz(high: np.ndarray, low: np.ndarray) -> np.ndarray:
    """Daily 2-day Corwin-Schultz (2012) spread estimates S (fractions), assigned to the
    second day of each pair: row 0 is NaN. Negative estimates are set to 0; NaN
    where a high or low is missing or not positive.

    β = ln(H₀/L₀)² + ln(H₁/L₁)²; γ = ln(max(H₀,H₁)/min(L₀,L₁))²;
    α = (√(2β) − √β)/(3 − 2√2) − √(γ/(3 − 2√2)); S = 2(eᵅ − 1)/(1 + eᵅ)."""
    high = np.asarray(high, dtype=np.float64)
    low = np.asarray(low, dtype=np.float64)
    out = np.full(high.shape, np.nan)
    if high.shape[0] < 2:
        return out
    with np.errstate(divide="ignore", invalid="ignore"):
        hl = np.log(high / low) ** 2
        beta = hl[1:] + hl[:-1]
        gamma = np.log(np.fmax(high[1:], high[:-1]) / np.fmin(low[1:], low[:-1])) ** 2
        k = 3.0 - 2.0 * math.sqrt(2.0)
        alpha = (np.sqrt(2.0 * beta) - np.sqrt(beta)) / k - np.sqrt(gamma / k)
        spread = 2.0 * (np.exp(alpha) - 1.0) / (1.0 + np.exp(alpha))
    bad = ~((high[1:] > 0) & (low[1:] > 0) & (high[:-1] > 0) & (low[:-1] > 0)) | ~np.isfinite(spread)
    spread = np.where(bad, np.nan, np.maximum(spread, 0.0))
    out[1:] = spread
    return out


def trailing_nanmean(x: np.ndarray, window: int) -> np.ndarray:
    """Mean of the valid values among the last `window` rows (inclusive); NaN if none."""
    x = np.asarray(x, dtype=np.float64)
    valid = ~np.isnan(x)
    csum = np.cumsum(np.where(valid, x, 0.0), axis=0)
    ccount = np.cumsum(valid, axis=0).astype(np.float64)
    total, count = csum.copy(), ccount.copy()
    if x.shape[0] > window:
        total[window:] -= csum[:-window]
        count[window:] -= ccount[:-window]
    with np.errstate(invalid="ignore", divide="ignore"):
        out = total / count
    out[count == 0] = np.nan
    return out


def cs_half_spread_bp(high: np.ndarray, low: np.ndarray, window: int = CS_WINDOW) -> np.ndarray:
    """Half the Corwin-Schultz spread, averaged over the last `window` sessions ≤ t, in bp."""
    return trailing_nanmean(corwin_schultz(high, low), window) / 2.0 / BP


def impact_fraction(notional: np.ndarray, sigma_annual: np.ndarray, adv: np.ndarray) -> np.ndarray:
    """`IMPACT_COEFFICIENT · σ_d · √(|q| / ADV)` as a fraction of notional; 0 where ADV ≤ 0."""
    q = np.abs(np.asarray(notional, dtype=np.float64))
    adv = np.asarray(adv, dtype=np.float64)
    sigma_d = np.asarray(sigma_annual, dtype=np.float64) / math.sqrt(ANNUALISATION)
    with np.errstate(invalid="ignore", divide="ignore"):
        out = IMPACT_COEFFICIENT * sigma_d * np.sqrt(q / adv)
    return np.where((adv > 0) & np.isfinite(out), out, 0.0)


def trade_costs(notional: np.ndarray, *, sell: np.ndarray, half_spread_bp: np.ndarray, sigma_annual: np.ndarray,
                adv: np.ndarray, era: np.ndarray | float = 1.0, cost_multiplier: float = 1.0,
                spread_multiple: np.ndarray | float = 1.0) -> CostBreakdown:
    """Dollar costs of trades of |notional| dollars: spread and impact scale with the
    era multiplier; every component scales with `cost_multiplier`; `spread_multiple`
    is 3 for a protective exit. Commission is 0."""
    q = np.abs(np.asarray(notional, dtype=np.float64))
    era = np.asarray(era, dtype=np.float64)
    spread = q * np.asarray(half_spread_bp, dtype=np.float64) * BP * spread_multiple * era * cost_multiplier
    impact = q * impact_fraction(q, sigma_annual, adv) * era * cost_multiplier
    fees = q * (np.where(np.asarray(sell, dtype=bool), SELL_FEE_BP, 0.0) + COMMISSION_BP) * BP * cost_multiplier
    return CostBreakdown(spread=spread, impact=impact, fees=fees)


def market_cap_rank(marketcap: np.ndarray, eligible: np.ndarray) -> np.ndarray:
    """Rank (1 = largest) of each eligible symbol's market cap in one session, ties to
    the lower column; NaN where ineligible or the cap is missing."""
    cap = np.asarray(marketcap, dtype=np.float64)
    ok = np.asarray(eligible, dtype=bool) & np.isfinite(cap) & (cap > 0)
    out = np.full(cap.shape, np.nan)
    idx = np.nonzero(ok)[0]
    if idx.size:
        order = idx[np.lexsort((idx, -cap[idx]))]
        out[order] = np.arange(1, order.size + 1, dtype=np.float64)
    return out


# --- per-panel adapter ----------------------------------------------------------------


def adv(panel: Panel, window: int = ADV_WINDOW) -> np.ndarray:
    """(T, N) mean dollar volume over the last `window` sessions, a missing bar counting as 0."""
    def compute(cols):
        dv = np.nan_to_num(primitives.dollar_volume(panel)[:, cols], nan=0.0)
        csum = np.cumsum(dv, axis=0)
        total = csum.copy()
        if dv.shape[0] > window:
            total[window:] -= csum[:-window]
        rows = np.minimum(np.arange(1, dv.shape[0] + 1), window).astype(np.float64)
        return total / rows[:, None]
    return panel.memo_columns(f"costs:adv:{window}", compute)


def safe_asset_columns(panel: Panel) -> np.ndarray:
    """Columns that trade at the safe-asset tier: the cash asset class (BIL)."""
    return np.array([kind == "cash" for kind in panel.asset_class], dtype=bool)


class CostModel:
    """The cost table bound to one panel and one stress multiplier."""

    def __init__(self, panel: Panel, cost_multiplier: float = 1.0):
        if not (cost_multiplier > 0 and math.isfinite(cost_multiplier)):
            raise ValueError("cost_multiplier must be positive")
        self.panel = panel
        self.cost_multiplier = float(cost_multiplier)
        self.era = era_multipliers(panel.sessions)
        self.is_etf = np.asarray(panel.is_etf, dtype=bool)
        self.safe = safe_asset_columns(panel)
        self.is_stock = ~self.is_etf & ~self.safe
        if panel.common_stock is not None:
            self._rank_eligible = np.asarray(panel.common_stock, dtype=bool)
        else:
            self._rank_eligible = self.is_stock

    def _cs_half_bp(self) -> np.ndarray:
        panel = self.panel
        return panel.memo_columns(f"costs:cs_half_bp:{CS_WINDOW}",
                                  lambda cols: cs_half_spread_bp(panel.high[:, cols], panel.low[:, cols]))

    def mcap_rank(self, t: int) -> np.ndarray:
        ranks = self.panel.cache.get("mcap_rank")
        if ranks is not None:
            return np.asarray(ranks[t], dtype=np.float64)
        if self.panel.marketcap is None:
            return np.full(self.panel.n_symbols, np.nan)
        return market_cap_rank(self.panel.marketcap[t], self._rank_eligible)

    def half_spread_bp(self, t: int, cols: np.ndarray) -> np.ndarray:
        """Half-spread (bp, before era and stress) for columns `cols` with information at session t."""
        cols = np.asarray(cols, dtype=np.int64)
        if cols.size == 0:
            return np.zeros(0)
        mdv = np.full(cols.size, np.nan)
        etf = self.is_etf[cols]
        if etf.any():
            mdv = primitives.median_dollar_volume(self.panel, t, ETF_MEDIAN_WINDOW)[cols]
        table = table_half_spread_bp(etf, mdv, self.mcap_rank(t)[cols], self.safe[cols])
        return half_spread_bp(table, self._cs_half_bp()[t, cols], self.is_stock[cols])

    def symbol_costs(self, fill_idx: int, cols: np.ndarray, notional: np.ndarray, sell: np.ndarray, *,
                     protective: bool = False) -> CostBreakdown:
        """Costs of fills at session `fill_idx`; inputs read at `fill_idx − 1`."""
        cols = np.asarray(cols, dtype=np.int64)
        info = max(fill_idx - 1, 0)
        sigma = primitives.panel_sigma_star(self.panel)[info, cols] if cols.size else np.zeros(0)
        sigma = np.where(np.isfinite(sigma), sigma, FALLBACK_SIGMA)
        liquidity = adv(self.panel)[info, cols] if cols.size else np.zeros(0)
        if cols.size and np.any(liquidity <= 0):
            own = np.nan_to_num(primitives.dollar_volume(self.panel)[fill_idx, cols], nan=0.0)
            liquidity = np.where(liquidity > 0, liquidity, own)
        multiple = PROTECTIVE_SPREAD_MULTIPLE if protective else 1.0
        return trade_costs(notional, sell=sell, half_spread_bp=self.half_spread_bp(info, cols), sigma_annual=sigma,
                           adv=liquidity, era=self.era[fill_idx], cost_multiplier=self.cost_multiplier,
                           spread_multiple=multiple)

    def safe_asset_costs(self, fill_idx: int, flow: float) -> CostBreakdown:
        """Costs of moving `flow` dollars into (> 0) or out of (< 0) the safe asset: the
        1 bp tier, no impact (BIL's volume dwarfs any order here), the sell fee on sales."""
        q = np.array([abs(flow)])
        return trade_costs(q, sell=np.array([flow < 0]), half_spread_bp=np.array([SAFE_ASSET_BP]), sigma_annual=np.zeros(1),
                           adv=np.ones(1), era=self.era[fill_idx], cost_multiplier=self.cost_multiplier)
