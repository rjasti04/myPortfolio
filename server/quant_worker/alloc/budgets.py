"""Risk budgets: de-lever only (intent §9 "Method", C1 step 3, C2 "Ex-ante vol"; R27).

Each deployment's exposure is multiplied daily by
`min(1, budget_vol / ex-ante vol)`: budgets are ceilings and nothing levers
above gross 1.0. The ex-ante vol is the deployment's weights against an EWMA
covariance of member daily returns ≤ t (span 125, C2).

The covariance is the zero-mean (RiskMetrics) EWMA: Σ = Σⱼ cⱼ·rⱼ·rⱼᵀ with
cⱼ ∝ λ^(age), λ = 1 − 2/(span + 1), the weights normalised to sum to 1 over the
window used (`EWMA_WINDOW` rows; older weights are below 2e-4 and dropped).
Because the mean is zero, wᵀΣw = Σⱼ cⱼ·(wᵀrⱼ)², which is how `ex_ante_vol`
computes it - O(window × K) rather than O(window × K²). A missing return
counts as 0.

Clusters, budget splits and re-allocation (C1 steps 1, 2 and 4) are PR 4's
(step 16) and build on these functions.
"""

from __future__ import annotations

import math
from typing import Optional

import numpy as np

ANNUALISATION = 252
EWMA_SPAN = 125
EWMA_WINDOW = 500
ACCOUNT_VOL_TARGET = 0.10  # C1 step 2


def ewma_weights(n_rows: int, span: int = EWMA_SPAN) -> np.ndarray:
    """Normalised EWMA weights for `n_rows` rows, oldest first."""
    if n_rows <= 0:
        return np.zeros(0)
    lam = 1.0 - 2.0 / (span + 1.0)
    w = lam ** np.arange(n_rows - 1, -1, -1, dtype=np.float64)
    return w / w.sum()


def ewma_covariance(returns: np.ndarray, span: int = EWMA_SPAN) -> np.ndarray:
    """(K, K) daily covariance from `returns` (L, K), rows ≤ t oldest first."""
    r = np.nan_to_num(np.asarray(returns, dtype=np.float64))
    if r.ndim == 1:
        r = r[:, None]
    c = ewma_weights(r.shape[0], span)
    return (r * c[:, None]).T @ r


def ex_ante_vol(returns: np.ndarray, weights: np.ndarray, span: int = EWMA_SPAN) -> float:
    """Annualised √(wᵀΣw) for weights (K,) against member returns (L, K); NaN with no rows."""
    r = np.asarray(returns, dtype=np.float64)
    if np.isnan(r).any():
        r = np.nan_to_num(r)
    if r.ndim == 1:
        r = r[:, None]
    if r.shape[0] == 0:
        return math.nan
    portfolio = r @ np.asarray(weights, dtype=np.float64)
    variance = float(np.dot(ewma_weights(r.shape[0], span), portfolio * portfolio))
    return math.sqrt(max(variance, 0.0) * ANNUALISATION)


def risk_scale(budget_vol: Optional[float], ex_ante: float) -> float:
    """`min(1, budget_vol / ex-ante vol)`: never above 1 (de-lever only); 1 when either is unknown."""
    if budget_vol is None or not (math.isfinite(ex_ante) and ex_ante > 0):
        return 1.0
    return min(1.0, float(budget_vol) / ex_ante)
