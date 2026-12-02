"""Seeded stationary block bootstrap and T2/T3 trade-order resampling (B2 "Resampling"; R32).

**Stationary bootstrap** (Politis & Romano 1994): a path is a chain of blocks
from the source series, wrapped circularly; each block starts at a uniform
random index and its length is geometric with mean `mean_block` (default 20
sessions) - at every step a new block starts with probability `1/mean_block`.
It keeps volatility clustering and short-range dependence that an iid
resample would destroy (B1 row 16).

**Determinism.** One `np.random.default_rng(seed)` per call, consumed in
fixed chunks of `CHUNK` paths (per chunk: the start indices, then the
new-block draws), so the same seed, `n_paths`, length and source give the same
paths bit for bit. Chunking bounds memory at 10,000 paths × 18 years.

**Prefixes.** `bootstrap_statistics` draws one path set of length
`max(T, 5 × 252)`; Sharpe and max DD use the first T sessions and P(loss)
over h years the first h × 252 - a prefix of a stationary-bootstrap path is
itself one.

**Trade-order resampling** exists only for `sma_timing` and
`momentum_rotation` (T2, T3): their round trips are whole-slot positions.
Any other template raises ValueError - overlapping portfolio positions are
not independent trades.
"""

from __future__ import annotations

import math
from typing import Any, Iterator, Optional, Sequence

import numpy as np

from server.quant_worker.engine import metrics
from server.quant_worker.engine.result import RoundTrip

DEFAULT_PATHS = 10_000
DEFAULT_MEAN_BLOCK = 20
CHUNK = 1_000
HORIZONS_YEARS = (1, 3, 5)
TRADE_RESAMPLING_TEMPLATES = frozenset({"sma_timing", "momentum_rotation"})


def block_indices(rng: np.random.Generator, n: int, n_paths: int, length: int, mean_block: float) -> np.ndarray:
    """(n_paths, length) source indices of stationary-bootstrap paths over a length-n series."""
    if n < 1 or length < 1 or n_paths < 1:
        raise ValueError("need a non-empty source, length and path count")
    if mean_block < 1:
        raise ValueError("mean_block must be >= 1")
    starts = rng.integers(0, n, size=(n_paths, length))
    new_block = rng.random((n_paths, length)) < (1.0 / mean_block)
    new_block[:, 0] = True
    positions = np.arange(length)
    block_start = np.maximum.accumulate(np.where(new_block, positions, 0), axis=1)
    offset = positions[None, :] - block_start
    first = np.take_along_axis(starts, block_start, axis=1)
    return (first + offset) % n


def iter_index_chunks(
    n: int, n_paths: int, length: int, *, mean_block: float = DEFAULT_MEAN_BLOCK, seed: int = 0, chunk: int = CHUNK
) -> Iterator[np.ndarray]:
    """Yield the index blocks of `n_paths` paths, `chunk` at a time, from one seeded generator."""
    rng = np.random.default_rng(seed)
    done = 0
    while done < n_paths:
        size = min(chunk, n_paths - done)
        yield block_indices(rng, n, size, length, mean_block)
        done += size


def resample(
    returns: Any, n_paths: int, length: Optional[int] = None, *, mean_block: float = DEFAULT_MEAN_BLOCK, seed: int = 0
) -> np.ndarray:
    """All paths at once, (n_paths, length) returns (small runs and tests)."""
    r = np.asarray(returns, dtype=float).ravel()
    length = r.size if length is None else length
    return np.vstack([r[idx] for idx in iter_index_chunks(r.size, n_paths, length, mean_block=mean_block, seed=seed)])


# --- vectorised path statistics --------------------------------------------------------


def path_sharpe(paths: np.ndarray, periods_per_year: int = metrics.PERIODS_PER_YEAR) -> np.ndarray:
    sd = paths.std(axis=1, ddof=1)
    with np.errstate(divide="ignore", invalid="ignore"):
        return np.where(sd > 0, paths.mean(axis=1) / sd * math.sqrt(periods_per_year), np.nan)


def path_max_drawdown(paths: np.ndarray) -> np.ndarray:
    w = np.cumprod(1.0 + paths, axis=1)
    w = np.concatenate([np.ones((paths.shape[0], 1)), w], axis=1)
    return (1.0 - w / np.maximum.accumulate(w, axis=1)).max(axis=1)


def path_longest_underwater(paths: np.ndarray) -> np.ndarray:
    """Longest run of sessions below the running peak, per path (wealth starts at 1)."""
    w = np.cumprod(1.0 + paths, axis=1)
    peak = np.maximum.accumulate(np.concatenate([np.ones((paths.shape[0], 1)), w], axis=1), axis=1)[:, 1:]
    under = w < peak
    count = np.cumsum(under, axis=1)
    reset = np.maximum.accumulate(np.where(~under, count, 0), axis=1)
    return (count - reset).max(axis=1)


def path_total_return(paths: np.ndarray) -> np.ndarray:
    return np.prod(1.0 + paths, axis=1) - 1.0


def _quantiles(x: np.ndarray, prefix: str) -> dict[str, Optional[float]]:
    x = x[np.isfinite(x)]
    if not x.size:
        return {f"{prefix}_p5": None, f"{prefix}_p50": None, f"{prefix}_p95": None, f"{prefix}_mean": None}
    p5, p50, p95 = np.percentile(x, [5, 50, 95])
    return {f"{prefix}_p5": float(p5), f"{prefix}_p50": float(p50), f"{prefix}_p95": float(p95),
            f"{prefix}_mean": float(x.mean())}


def bootstrap_statistics(
    returns: Any,
    *,
    excess: Any = None,
    n_paths: int = DEFAULT_PATHS,
    mean_block: float = DEFAULT_MEAN_BLOCK,
    seed: int = 0,
    horizons_years: Sequence[int] = HORIZONS_YEARS,
    periods_per_year: int = metrics.PERIODS_PER_YEAR,
) -> dict[str, Any]:
    """Sharpe (on `excess` when given - resampled with the same indices) and max DD
    distributions over the sample length, and P(loss) over each horizon in years."""
    r = np.asarray(returns, dtype=float).ravel()
    x = r if excess is None else np.asarray(excess, dtype=float).ravel()
    if x.size != r.size:
        raise ValueError("excess must align with returns")
    n = r.size
    length = max(n, max(horizons_years, default=0) * periods_per_year)
    sharpes, dds = [], []
    losses = dict.fromkeys(horizons_years, 0)
    for idx in iter_index_chunks(n, n_paths, length, mean_block=mean_block, seed=seed):
        head = idx[:, :n]
        sharpes.append(path_sharpe(x[head], periods_per_year))
        dds.append(path_max_drawdown(r[head]))
        for h in horizons_years:
            losses[h] += int((path_total_return(r[idx[:, : h * periods_per_year]]) < 0).sum())
    out: dict[str, Any] = {"n_paths": n_paths, "mean_block": mean_block, "seed": seed}
    out.update(_quantiles(np.concatenate(sharpes), "sharpe"))
    out.update(_quantiles(np.concatenate(dds), "max_dd"))
    out["p_loss"] = {f"{h}y": losses[h] / n_paths for h in horizons_years}
    return out


def horizon_distributions(
    returns: Any, horizon: int, *, n_paths: int = DEFAULT_PATHS, mean_block: float = DEFAULT_MEAN_BLOCK, seed: int = 0
) -> dict[str, np.ndarray]:
    """Bootstrap distributions over `horizon` sessions of max DD, longest time under water
    (sessions) and cumulative return - A7's envelope (monitor/kill.py)."""
    r = np.asarray(returns, dtype=float).ravel()
    if horizon < 1:
        raise ValueError("horizon must be >= 1 session")
    dd, tuw, cum = [], [], []
    for idx in iter_index_chunks(r.size, n_paths, horizon, mean_block=mean_block, seed=seed):
        paths = r[idx]
        dd.append(path_max_drawdown(paths))
        tuw.append(path_longest_underwater(paths))
        cum.append(path_total_return(paths))
    return {"max_dd": np.concatenate(dd), "longest_underwater": np.concatenate(tuw), "cum_return": np.concatenate(cum)}


# --- trade-order resampling (T2/T3 only) -----------------------------------------------


def trade_bootstrap(
    round_trips: Sequence[RoundTrip],
    template: str,
    *,
    n_paths: int = DEFAULT_PATHS,
    seed: int = 0,
    position_weight: float = 1.0,
) -> dict[str, Any]:
    """Resample closed round trips with replacement, in random order, and compound
    `1 + position_weight · ret` along each path (the NAV share a trade carries: 1/N
    assets for T2, 1/K slots for T3; the caller sets it). Returns the distributions of
    the mean trade return, total return and max DD, and the win rate.

    Raises ValueError for any template but `sma_timing` and `momentum_rotation`."""
    if template not in TRADE_RESAMPLING_TEMPLATES:
        raise ValueError(
            f"trade-order resampling is only for sma_timing and momentum_rotation, not {template!r}: "
            "overlapping portfolio positions are not independent trades"
        )
    rets = np.array([t.ret for t in round_trips if not t.open], dtype=float)
    out: dict[str, Any] = {"n_trades": int(rets.size), "n_paths": n_paths, "seed": seed,
                           "win_rate": float((rets > 0).mean()) if rets.size else None}
    if rets.size < 2:
        return out
    rng = np.random.default_rng(seed)
    means, totals, dds = [], [], []
    done = 0
    while done < n_paths:
        size = min(CHUNK, n_paths - done)
        drawn = rets[rng.integers(0, rets.size, size=(size, rets.size))]
        means.append(drawn.mean(axis=1))
        totals.append(path_total_return(drawn * position_weight))
        dds.append(path_max_drawdown(drawn * position_weight))
        done += size
    out.update(_quantiles(np.concatenate(means), "mean_trade"))
    out.update(_quantiles(np.concatenate(totals), "total_return"))
    out.update(_quantiles(np.concatenate(dds), "max_dd"))
    return out
