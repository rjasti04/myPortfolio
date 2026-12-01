"""Hierarchical risk budgeting across deployments (intent §9 "Method", Appendix C1; R61).

C1's steps, as pure NumPy:

1. **Clusters** (`assign_clusters`): deployments whose 126-day return
   correlation is ≥ 0.6, or that share a family and universe type, form one
   cluster (transitively); the owner's `risk_budgets.cluster_override` wins.
2. **Budgets** (`cluster_budgets`): an equal risk budget per cluster, split
   equally inside it, against the account's 10% vol target. The owner's
   `risk_budgets.budget_vol` overrides a deployment's budget only downward.
3. **Scaling** is `budgets.risk_scale` (`min(1, budget_vol / ex-ante vol)`),
   applied daily by `risk.deployment_scale`; never above 1.
4. **Re-allocation** (`drift_breach`): a deployment whose realised share of
   risk stays above 1.5x its budget share for 21 sessions running triggers a
   *proposal* (a `risk_events` row, scope `allocation`); the owner applies it.
   Nothing here moves capital.

`risk_contributions` and `cluster_parity_weights` are the analysis C1's worked
example rests on: with equal dollars across T1 / F1 / F3 the two correlated
equity sleeves carry ~89% of the risk; cluster risk parity gives T1 and the
F1+F3 cluster equal shares. `correlation_rule` is C2's "mean pairwise 20-day
correlation > 0.7 → treat all as one cluster: budgets x 1/sqrt(k)".

SciPy is not a dependency: the parity solve is a cyclical coordinate descent
(a fixed point that converges for a positive-definite covariance).
"""

from __future__ import annotations

import math
from typing import Optional, Sequence

import numpy as np

from server.quant_worker.alloc.budgets import ACCOUNT_VOL_TARGET

CLUSTER_WINDOW = 126
CLUSTER_THRESHOLD = 0.6
MIN_OVERLAP = 20  # fewer common sessions than this and a pair is not linked by correlation
CORRELATION_WINDOW = 20
CORRELATION_LIMIT = 0.7
DRIFT_MULTIPLE = 1.5
DRIFT_SESSIONS = 21
AUTO_PREFIX = "auto:"


# --- 1. clusters -----------------------------------------------------------------------


def _pair_correlation(a: np.ndarray, b: np.ndarray, min_overlap: int) -> float:
    both = np.isfinite(a) & np.isfinite(b)
    if int(both.sum()) < max(2, min_overlap):
        return math.nan
    x, y = a[both], b[both]
    sx, sy = float(np.std(x)), float(np.std(y))
    if sx == 0.0 or sy == 0.0:
        return math.nan
    return float(np.mean((x - x.mean()) * (y - y.mean())) / (sx * sy))


def correlation_matrix(returns: np.ndarray, window: int = CLUSTER_WINDOW, min_overlap: int = MIN_OVERLAP) -> np.ndarray:
    """(K, K) Pearson correlation of the last `window` rows of `returns` (L, K),
    pairwise over the sessions both have; NaN where fewer than `min_overlap`
    common sessions or a flat series. The diagonal is 1."""
    r = np.asarray(returns, dtype=np.float64)
    if r.ndim != 2:
        raise ValueError("returns must be (L, K)")
    r = r[-window:] if window > 0 else r
    k = r.shape[1]
    out = np.eye(k)
    for i in range(k):
        for j in range(i + 1, k):
            out[i, j] = out[j, i] = _pair_correlation(r[:, i], r[:, j], min_overlap)
    return out


def assign_clusters(returns: np.ndarray, families: Sequence[Optional[str]], universe_types: Sequence[Optional[str]],
                    overrides: Optional[Sequence[Optional[str]]] = None, *, threshold: float = CLUSTER_THRESHOLD,
                    window: int = CLUSTER_WINDOW, min_overlap: int = MIN_OVERLAP) -> list[str]:
    """A cluster id per deployment (column of `returns`).

    Two deployments are linked when their `window`-day correlation is ≥
    `threshold`, or when both have the same non-null family **and** universe
    type; clusters are the connected groups. A deployment with an owner
    override takes that id verbatim and is left out of the automatic linking.
    Automatic ids are `"auto:1"`, `"auto:2"`, … in order of each cluster's first
    member, so the result is deterministic."""
    r = np.asarray(returns, dtype=np.float64)
    if r.ndim != 2:
        raise ValueError("returns must be (L, K)")
    k = r.shape[1]
    if len(families) != k or len(universe_types) != k:
        raise ValueError("families and universe_types need one entry per deployment")
    overrides = list(overrides) if overrides is not None else [None] * k
    if len(overrides) != k:
        raise ValueError("overrides needs one entry per deployment")

    parent = list(range(k))

    def find(i: int) -> int:
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    def union(i: int, j: int) -> None:
        a, b = find(i), find(j)
        if a != b:
            parent[max(a, b)] = min(a, b)

    auto = [i for i in range(k) if not overrides[i]]
    corr = correlation_matrix(r, window, min_overlap) if len(auto) > 1 else np.eye(k)
    for x, i in enumerate(auto):
        for j in auto[x + 1:]:
            same_kind = families[i] is not None and universe_types[i] is not None and (
                families[i] == families[j] and universe_types[i] == universe_types[j])
            rho = corr[i, j]
            if same_kind or (math.isfinite(rho) and rho >= threshold):
                union(i, j)

    names: dict[int, str] = {}
    out = []
    for i in range(k):
        if overrides[i]:
            out.append(str(overrides[i]))
            continue
        root = find(i)
        if root not in names:
            names[root] = f"{AUTO_PREFIX}{len(names) + 1}"
        out.append(names[root])
    return out


# --- 2. budgets ------------------------------------------------------------------------


def cluster_budgets(cluster_ids: Sequence[str], account_vol_target: float = ACCOUNT_VOL_TARGET,
                    overrides: Optional[Sequence[Optional[float]]] = None) -> list[float]:
    """Each deployment's risk budget: `account_vol_target` / (number of clusters)
    / (members of its cluster) - its target contribution to account vol, so the
    budgets sum to the target. An owner override (`risk_budgets.budget_vol`)
    replaces a budget only when it is smaller (scale-down only)."""
    if not account_vol_target > 0:
        raise ValueError("account_vol_target must be > 0")
    ids = list(cluster_ids)
    if not ids:
        return []
    sizes: dict[str, int] = {}
    for cid in ids:
        sizes[cid] = sizes.get(cid, 0) + 1
    per_cluster = account_vol_target / len(sizes)
    out = [per_cluster / sizes[cid] for cid in ids]
    if overrides is not None:
        if len(overrides) != len(ids):
            raise ValueError("overrides needs one entry per deployment")
        for i, value in enumerate(overrides):
            if value is not None:
                value = float(value)
                if not value > 0:
                    raise ValueError("a budget override must be > 0")
                out[i] = min(out[i], value)
    return out


def risk_contributions(weights: np.ndarray, cov: np.ndarray) -> np.ndarray:
    """Each holding's share of portfolio variance, wᵢ(Σw)ᵢ / wᵀΣw; sums to 1
    (all zeros when the portfolio has no variance)."""
    w = np.asarray(weights, dtype=np.float64)
    sigma = np.asarray(cov, dtype=np.float64)
    marginal = sigma @ w
    variance = float(w @ marginal)
    if not variance > 0:
        return np.zeros_like(w)
    return w * marginal / variance


def portfolio_vol(weights: np.ndarray, cov: np.ndarray) -> float:
    """√(wᵀΣw) in the covariance's units (annualised when `cov` is)."""
    w = np.asarray(weights, dtype=np.float64)
    return math.sqrt(max(float(w @ np.asarray(cov, dtype=np.float64) @ w), 0.0))


def covariance_from(vols: Sequence[float], corr: np.ndarray) -> np.ndarray:
    """Σ = D·R·D from vols and a correlation matrix."""
    d = np.diag(np.asarray(vols, dtype=np.float64))
    return d @ np.asarray(corr, dtype=np.float64) @ d


def _equal_risk(cov: np.ndarray, *, tol: float = 1e-12, max_iter: int = 10_000) -> np.ndarray:
    """Long-only equal-risk-contribution weights (sum 1) by cyclical coordinate
    descent: yₖ = (−cₖ + √(cₖ² + 4Σₖₖbₖ)) / 2Σₖₖ with cₖ = Σ_{j≠k} Σₖⱼyⱼ, bₖ = 1/m."""
    m = cov.shape[0]
    diag = np.diag(cov)
    if np.any(~(diag > 0)):
        raise ValueError("every cluster needs a positive variance")
    b = 1.0 / m
    y = 1.0 / np.sqrt(diag)
    y /= y.sum()
    for _ in range(max_iter):
        before = y.copy()
        for k in range(m):
            c = float(cov[k] @ y) - cov[k, k] * y[k]
            y[k] = (-c + math.sqrt(c * c + 4.0 * cov[k, k] * b)) / (2.0 * cov[k, k])
        if float(np.max(np.abs(y - before))) <= tol * float(np.max(np.abs(y))):
            break
    return y / y.sum()


def cluster_parity_weights(cov: np.ndarray, cluster_ids: Sequence[str]) -> np.ndarray:
    """Capital weights (sum 1) that give every cluster the same share of risk,
    with equal capital inside each cluster (C1's "cluster risk parity").

    Each cluster is treated as its equal-weighted composite (covariance AᵀΣA),
    the composites are solved for equal risk contribution, and each cluster's
    capital is split equally among its members."""
    sigma = np.asarray(cov, dtype=np.float64)
    ids = list(cluster_ids)
    k = len(ids)
    if sigma.shape != (k, k):
        raise ValueError("cov must be (K, K) with one cluster id per column")
    order = list(dict.fromkeys(ids))
    members = np.zeros((k, len(order)))
    for i, cid in enumerate(ids):
        members[i, order.index(cid)] = 1.0
    sizes = members.sum(axis=0)
    a = members / sizes
    composite = a.T @ sigma @ a
    capital = _equal_risk(composite)
    return a @ capital


# --- C2: correlation collapse, and 4. drift ------------------------------------------


def mean_pairwise_correlation(returns: np.ndarray, window: int = CORRELATION_WINDOW,
                              min_overlap: int = CORRELATION_WINDOW) -> float:
    """Mean of the off-diagonal `window`-day correlations of deployment returns
    (L, K), over the pairs that have one; NaN with fewer than two deployments."""
    corr = correlation_matrix(returns, window, min_overlap)
    k = corr.shape[0]
    if k < 2:
        return math.nan
    upper = corr[np.triu_indices(k, 1)]
    upper = upper[np.isfinite(upper)]
    return float(upper.mean()) if upper.size else math.nan


def correlation_rule(mean_pairwise: float, k: int, limit: float = CORRELATION_LIMIT) -> float:
    """C2: when the mean pairwise 20-day correlation exceeds `limit` (strictly),
    all deployments are one cluster and every budget is multiplied by 1/√k;
    otherwise 1."""
    if k < 1 or mean_pairwise is None or not math.isfinite(mean_pairwise) or not mean_pairwise > limit:
        return 1.0
    return 1.0 / math.sqrt(k)


def drift_breach(contribution_history: Sequence[float], budget_share: float, *, multiple: float = DRIFT_MULTIPLE,
                 sessions: int = DRIFT_SESSIONS) -> bool:
    """True when each of the last `sessions` realised risk-contribution shares
    (oldest first) is above `multiple` x `budget_share` - the trigger for a
    re-allocation *proposal* (C1 step 4). A missing session breaks the run."""
    if sessions < 1 or not budget_share > 0:
        return False
    tail = np.asarray(contribution_history, dtype=np.float64)[-sessions:]
    if tail.size < sessions:
        return False
    return bool(np.all(np.isfinite(tail) & (tail > multiple * budget_share)))


def drift_breaches(contribution_history: np.ndarray, budget_shares: Sequence[float], *,
                   multiple: float = DRIFT_MULTIPLE, sessions: int = DRIFT_SESSIONS) -> list[bool]:
    """`drift_breach` per deployment over a (T, K) history of contribution shares."""
    hist = np.asarray(contribution_history, dtype=np.float64)
    if hist.ndim != 2 or hist.shape[1] != len(budget_shares):
        raise ValueError("history must be (T, K) with one budget share per column")
    return [drift_breach(hist[:, i], budget_shares[i], multiple=multiple, sessions=sessions)
            for i in range(hist.shape[1])]
