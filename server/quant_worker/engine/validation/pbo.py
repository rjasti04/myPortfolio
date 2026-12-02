"""Probability of backtest overfitting by CSCV (B2 "Overfitting"; R31).

Combinatorially symmetric cross-validation (Bailey, Borwein, López de Prado &
Zhu 2017) over a (T × n_configs) matrix of per-session returns, one column per
configuration of the B3 grid:

1. Split the T rows into `n_blocks` (16) contiguous blocks. T need not divide:
   `np.array_split` makes the first `T mod 16` blocks one row longer.
2. For each of the C(16, 8) = 12,870 choices of 8 blocks as in-sample (IS),
   the other 8 are out-of-sample (OOS). Performance = Sharpe (mean / sample
   std; no annualisation - it does not change a rank).
3. n* = the IS-best config (ties: the lowest column index). Its OOS relative
   rank ω = rank / (n_configs + 1), rank 1 = worst OOS, ties sharing their
   average rank; logit λ = ln(ω / (1 - ω)).
4. PBO = share of splits with λ ≤ 0 - the IS winner at or below the OOS median.

Sharpe of a degenerate set (zero std): ±inf by the sign of its mean, 0 when the
mean is 0 too. Sums and sums of squares per block make every split one matrix
product, so 12,870 splits over a few hundred configs take well under a second.
"""

from __future__ import annotations

import itertools
from dataclasses import dataclass
from typing import Any

import numpy as np

DEFAULT_BLOCKS = 16


@dataclass(frozen=True)
class PboResult:
    pbo: float
    n_splits: int
    n_blocks: int
    n_configs: int
    logits: np.ndarray  # (n_splits,)
    winners: np.ndarray  # (n_splits,) IS-best column per split

    def as_dict(self) -> dict[str, Any]:
        """JSON-able summary for `diagnostics["pbo"]` (gates read `pbo.pbo`)."""
        finite = self.logits[np.isfinite(self.logits)]
        q = np.percentile(finite, [5, 25, 50, 75, 95]) if finite.size else [None] * 5
        counts = np.bincount(self.winners, minlength=self.n_configs)
        return {
            "pbo": float(self.pbo),
            "n_splits": self.n_splits,
            "n_blocks": self.n_blocks,
            "n_configs": self.n_configs,
            "logit_mean": float(finite.mean()) if finite.size else None,
            "logit_p5": None if q[0] is None else float(q[0]),
            "logit_p25": None if q[1] is None else float(q[1]),
            "logit_median": None if q[2] is None else float(q[2]),
            "logit_p75": None if q[3] is None else float(q[3]),
            "logit_p95": None if q[4] is None else float(q[4]),
            "most_selected_config": int(counts.argmax()),
            "most_selected_share": float(counts.max() / self.n_splits),
        }


def _sharpe(sums: np.ndarray, squares: np.ndarray, n: np.ndarray) -> np.ndarray:
    """Sharpe per (split, config) from summed blocks. `n` is (splits, 1)."""
    m = sums / n
    var = np.clip((squares - n * m * m) / (n - 1), 0.0, None)
    sd = np.sqrt(var)
    scale = np.maximum(np.abs(m), 1e-300)
    degenerate = sd <= 1e-12 * scale
    with np.errstate(divide="ignore", invalid="ignore"):
        sr = np.where(degenerate, np.sign(m) * np.inf, m / np.where(degenerate, 1.0, sd))
    return np.where(degenerate & (m == 0), 0.0, sr)


def cscv(returns: Any, n_blocks: int = DEFAULT_BLOCKS) -> PboResult:
    """PBO over a (T × n_configs) return matrix (module docstring)."""
    R = np.asarray(returns, dtype=float)
    if R.ndim != 2 or R.shape[1] < 2:
        raise ValueError("need a (T x n_configs) matrix with at least two configs")
    if n_blocks < 2 or n_blocks % 2:
        raise ValueError("n_blocks must be even and >= 2")
    T, n_cfg = R.shape
    if T < 2 * n_blocks:
        raise ValueError(f"need at least {2 * n_blocks} rows for {n_blocks} blocks")
    if not np.isfinite(R).all():
        raise ValueError("returns must be finite")
    blocks = np.array_split(np.arange(T), n_blocks)
    b_sum = np.vstack([R[b].sum(axis=0) for b in blocks])
    b_sq = np.vstack([(R[b] ** 2).sum(axis=0) for b in blocks])
    b_n = np.array([b.size for b in blocks], dtype=float)

    combos = list(itertools.combinations(range(n_blocks), n_blocks // 2))
    mask = np.zeros((len(combos), n_blocks))
    for i, c in enumerate(combos):
        mask[i, list(c)] = 1.0
    oos = 1.0 - mask
    is_sr = _sharpe(mask @ b_sum, mask @ b_sq, (mask @ b_n)[:, None])
    oos_sr = _sharpe(oos @ b_sum, oos @ b_sq, (oos @ b_n)[:, None])

    winners = np.argmax(is_sr, axis=1)  # first maximum on ties
    chosen = oos_sr[np.arange(len(combos)), winners][:, None]
    # Average-tie rank of the winner's OOS Sharpe among all configs (1 = worst); exact
    # in floating point (integers and halves), so "at or below the median" is exact too.
    rank = (oos_sr < chosen).sum(axis=1) + ((oos_sr == chosen).sum(axis=1) + 1) / 2.0
    omega = rank / (n_cfg + 1.0)
    logits = np.log(omega / (1.0 - omega))
    pbo = float(np.mean(2.0 * rank <= n_cfg + 1.0))
    return PboResult(pbo, len(combos), n_blocks, n_cfg, logits, winners)
