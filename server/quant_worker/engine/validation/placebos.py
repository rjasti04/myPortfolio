"""Placebo tests (intent B2 "Placebo"; R33).

A placebo feeds the strategy data with the edge removed; a strategy that still
"wins" has a bug or a look-ahead. Four, each seeded (R26):

(a) **Random walk** (every template). Each column's adjusted close is replaced
    by a geometric random walk with that column's realised daily log-return
    volatility (over its own bars) and the cash index's drift - so its
    arithmetic expected return equals cash and the expected excess return is
    0 - keeping the column's bar pattern (inception, STALE gaps, delisting);
    `Panel.with_prices`. Fundamentals, market caps and factors are left as
    they are (they now carry no information about these prices). The
    strategy's **gross** (before-cost) Sharpe in excess of cash must lie
    within `±z·√(252/n)` of 0 - z = 3 standard errors of an annualised Sharpe
    near 0 measured on n daily returns. Gross, so a high-turnover strategy is
    not failed for paying costs on noise.
(b) **Block-shuffled returns** (trend templates: B2 names the trend edge). The
    panel's daily log returns are cut into contiguous blocks of `block` (20)
    sessions and the blocks are permuted - one permutation for every column,
    so cross-asset correlation and volatility clustering inside a block
    survive while autocorrelation across blocks is destroyed. A column keeps
    its own bar pattern (a shuffled-in gap where it had a bar becomes a 0
    return). Shuffling keeps each asset's mean, so a long-only trend follower
    would still earn its share of an asset's drift; to test the *timing* edge
    alone, each column's mean log return is replaced by the cash drift
    (−σ²/2, as in (a)) after the shuffle - the spread around the mean, its
    clustering and the cross-section are untouched. The edge must vanish:
    gross excess Sharpe <= z·√(252/n).
(c) **Shuffled scores** (factor templates). Measured on `SimResult.signals`
    rather than by re-simulating: at each month-end signal day (thinned as the
    IC is, `metrics.thin_to_month_end`) the scores of the names that have one
    are permuted across those names (seeded), and the top-minus-bottom
    quintile spread of the next 21-session returns is computed for the
    permuted and the real scores. Behaves when the permuted spread's
    Newey-West t-statistic is within ±z (needs >= 3 dates with >= 5 names).
    It checks the cross-sectional measurement path (score alignment,
    forward-return dates) for a look-ahead; it is cheap, which is why it was
    chosen over a wrapper strategy.
(d) **Random-signal portfolios** (every template), vectorised over the panel's
    member returns, no simulation: `n_portfolios` (1,000) books that trade on
    the sessions the strategy traded. On each, a fresh random book is drawn -
    as many names (chosen uniformly among the members with a bar) as the
    strategy held after that session's fills, equal-weighted to the strategy's
    gross exposure, signed long or short in the strategy's short share - and
    the random book moves toward it by the fraction λ that makes its turnover
    equal the strategy's turnover that session (λ <= 1; the whole way when
    even that is not enough). So exposure, holdings count and turnover follow
    the strategy's. Between trading sessions weights are held constant. Costs
    are the strategy's own cost per unit of turnover (Σ cost returns / Σ
    turnover) times each book's turnover. `random_signal_percentile` is the
    strategy's net excess Sharpe's rank among the books' as a **fraction in
    [0, 1]** (ties count half) - the unit `gates.GateThresholds.
    placebo_percentile_min` (0.95) compares against.

`behave` is True when every placebo that applies to the template's family -
(a), plus (b) for trend or (c) for factor - behaves; an applicable placebo that
could not be computed does not behave (the default answer is reject).
"""

from __future__ import annotations

import math
from typing import Any, Optional, Sequence

import numpy as np

from server.quant_worker.catalog import registry
from server.quant_worker.catalog.context import Panel
from server.quant_worker.engine import metrics
from server.quant_worker.engine.result import SimResult
from server.quant_worker.engine.simulator import DeploymentConfig, panel_marks, simulate
from server.quant_worker.engine.validation.benchmarks import cash_returns, columns_of, marks

Z = 3.0
BLOCK = 20
N_PORTFOLIOS = 1_000
FORWARD_SESSIONS = metrics.SESSIONS_PER_MONTH
MIN_SPREAD_NAMES = metrics.QUINTILE_MIN_NAMES
MIN_SPREAD_DATES = 3


def tolerance(n: int, z: float = Z) -> float:
    """z standard errors of an annualised Sharpe near 0 on n daily returns: z·√(252/n)."""
    return z * math.sqrt(metrics.PERIODS_PER_YEAR / n) if n > 0 else math.inf


def _log_returns(close: np.ndarray, carried: Optional[np.ndarray] = None) -> np.ndarray:
    """Log returns of the carried-forward close (`carried`, if the caller has it memoised: the
    same values), NaN where there is no bar; formed in place (R116)."""
    m = marks(close) if carried is None else carried
    out = np.full(close.shape, np.nan)
    with np.errstate(invalid="ignore", divide="ignore"):
        np.divide(m[1:], m[:-1], out=out[1:])
        np.log(out[1:], out=out[1:])
    del m
    out[np.isnan(close)] = np.nan
    return out


def _rebuild(close: np.ndarray, log_r: np.ndarray, out: Optional[np.ndarray] = None) -> np.ndarray:
    """Prices from each column's first close and `log_r` on its later bars (NaN pattern kept).
    `log_r` is the caller's scratch and is consumed: its NaNs and missing bars become 0 steps in
    place (R116). `out`, if given, receives the prices (a placebo panel's scratch-file array)."""
    have = ~np.isnan(close)
    steps = np.nan_to_num(log_r, copy=False, nan=0.0)
    steps[~have] = 0.0
    first = np.argmax(have, axis=0)
    if out is None:
        out = np.empty(close.shape)
    out.fill(np.nan)
    for j in range(close.shape[1]):
        if not have[:, j].any():
            continue
        f = first[j]
        steps[f, j] = 0.0
        out[f:, j] = close[f, j] * np.exp(np.cumsum(steps[f:, j]))
    out[~have] = np.nan
    return out


def _sigma(log_r: np.ndarray) -> np.ndarray:
    sigma = np.array([np.nanstd(c, ddof=1) if np.isfinite(c).sum() > 1 else 0.0 for c in log_r.T])
    return np.nan_to_num(sigma, nan=0.0)


def _cash_drift(panel: Panel) -> np.ndarray:
    """The cash index's daily log return (row 0 = 0): the drift a placebo price earns."""
    c = np.asarray(panel.cash, dtype=float)
    drift = np.zeros(c.size)
    with np.errstate(invalid="ignore", divide="ignore"):
        drift[1:] = np.log(c[1:] / c[:-1])
    return np.nan_to_num(drift, nan=0.0, posinf=0.0, neginf=0.0)


def random_walk_panel(panel: Panel, seed: int) -> Panel:
    """(a)'s panel: vol-matched random walks with the cash drift (module docstring)."""
    rng = np.random.default_rng(seed)
    sigma = _sigma(_log_returns(panel.close, panel_marks(panel)))
    # drift − σ²/2 + σ·noise, formed in the noise array a row at a time (R116): each element is
    # the same (drift − σ²/2) + σ·noise as the whole-array expression gave.
    walk = rng.standard_normal(panel.close.shape)
    walk *= sigma[None, :]
    drift, half_var = _cash_drift(panel), 0.5 * sigma ** 2
    for t in range(walk.shape[0]):
        walk[t] += drift[t] - half_var
    return panel.with_prices(_rebuild(panel.close, walk, panel.wide()), volume=panel.volume)


def block_shuffled_panel(panel: Panel, seed: int, block: int = BLOCK, *, demean: bool = True) -> Panel:
    """(b)'s panel: blocks of `block` sessions of log returns, permuted together, each column's
    drift replaced by the cash drift (`demean`)."""
    rng = np.random.default_rng(seed)
    log_r = _log_returns(panel.close, panel_marks(panel))
    n = log_r.shape[0]
    starts = np.arange(1, n, block)
    order = rng.permutation(starts.size)
    rows = np.concatenate([np.arange(starts[k], min(starts[k] + block, n)) for k in order]) if starts.size else []
    shuffled = np.full(log_r.shape, np.nan)
    shuffled[1:] = log_r[np.asarray(rows, dtype=np.int64)]
    if demean:
        # Each column's own mean log return is replaced by the cash drift (as in (a)), so a
        # long-biased strategy is not credited with an asset's drift - only its timing is tested.
        sigma = _sigma(log_r)
        mean = np.nan_to_num(np.nanmean(np.where(np.isfinite(log_r[1:]), log_r[1:], np.nan), axis=0), nan=0.0) \
            if n > 1 else np.zeros(log_r.shape[1])
        shuffled = shuffled - mean[None, :] + _cash_drift(panel)[:, None] - 0.5 * sigma[None, :] ** 2
    return panel.with_prices(_rebuild(panel.close, shuffled, panel.wide()), volume=panel.volume)


def gross_excess_sharpe(result: SimResult, cash: np.ndarray) -> tuple[float, int]:
    r = np.asarray(result.gross_returns, dtype=float)[1:] - cash[1:]
    return metrics.sharpe(r), int(r.size)


def _quintile_spread(score: np.ndarray, forward: np.ndarray) -> float:
    n = score.size
    order = np.argsort(score, kind="mergesort")
    bucket = np.empty(n, dtype=int)
    bucket[order] = (np.arange(n) * 5) // n
    return float(forward[bucket == 4].mean() - forward[bucket == 0].mean())


def shuffled_scores(result: SimResult, prices: np.ndarray, seed: int, z: float = Z) -> dict[str, Any]:
    """(c): real vs permuted top-minus-bottom quintile spreads (module docstring)."""
    rng = np.random.default_rng(seed)
    sampled = metrics.thin_to_month_end(result.signals, result.start, result.sessions)
    real, placebo = [], []
    for d in sorted(sampled):
        fwd = metrics.forward_returns(prices, d, FORWARD_SESSIONS)
        if fwd is None:
            continue
        s = np.asarray(sampled[d], dtype=float)
        ok = np.isfinite(s) & np.isfinite(fwd)
        if ok.sum() < MIN_SPREAD_NAMES:
            continue
        real.append(_quintile_spread(s[ok], fwd[ok]))
        placebo.append(_quintile_spread(rng.permutation(s[ok]), fwd[ok]))
    out: dict[str, Any] = {"n_dates": len(placebo), "forward_sessions": FORWARD_SESSIONS, "seed": seed,
                           "spread_mean": None, "spread_t": None, "real_spread_mean": None, "real_spread_t": None,
                           "tolerance_t": z, "behaves": False}
    if len(placebo) >= MIN_SPREAD_DATES:
        t = metrics.newey_west_t(placebo)
        out.update(spread_mean=float(np.mean(placebo)), spread_t=t, real_spread_mean=float(np.mean(real)),
                   real_spread_t=metrics.newey_west_t(real), behaves=bool(math.isfinite(t) and abs(t) <= z))
    return out


def random_signal_portfolios(result: SimResult, panel: Panel, members: Optional[Sequence[str]], cash: np.ndarray, *,
                             n_portfolios: int = N_PORTFOLIOS, seed: int = 0) -> dict[str, Any]:
    """(d): the strategy's net excess Sharpe against `n_portfolios` random books (module docstring)."""
    rng = np.random.default_rng(seed)
    start, end = result.start, result.end
    cols = columns_of(panel, members)
    # A rule universe's members are every column: slices, not gathered copies (R116).
    pick = slice(None) if np.array_equal(cols, np.arange(panel.n_symbols)) else cols
    m = panel_marks(panel)[start:end + 1, pick]
    # Each name's daily return, then its excess over cash, formed in one array in place (R116):
    # the same divisions and subtractions as before, with no second and third (T, N) copy.
    X = np.zeros(m.shape)
    with np.errstate(invalid="ignore", divide="ignore"):
        np.divide(m[1:], m[:-1], out=X[1:])
    del m
    np.subtract(X[1:], 1.0, out=X[1:])
    X[~np.isfinite(X)] = 0.0
    X -= cash[:, None]  # excess return of each name over cash
    avail = np.isfinite(panel.close[start:end + 1, pick])
    # A gathered copy, as before, not a view: its column-major layout fixes the order in which
    # `gross` below adds a row's weights, and a view would round the last bit differently.
    W = np.asarray(result.weights, dtype=float)[:, cols]
    turnover = np.asarray(result.turnover, dtype=float)
    gross = np.abs(W).sum(axis=1)
    total_turnover = float(turnover.sum())
    kappa = float(np.asarray(result.cost_returns, dtype=float).sum() / total_turnover) if total_turnover > 0 else 0.0
    net = np.asarray(result.returns, dtype=float)
    strategy_sharpe = metrics.sharpe(net[1:] - cash[1:])

    rows = W.shape[0]
    P, M = int(n_portfolios), cols.size
    excess = np.zeros((P, rows))
    book = np.zeros((P, M))
    # Two reused (P, M) buffers (R116): the draws land in `scratch` (`out=` takes the same
    # numbers from the stream), and the target, its distance from the book and the move are
    # formed in `move` - the same elementwise operations as before, not eight new arrays a day.
    scratch = np.empty((P, M))
    move = np.empty((P, M))
    trade_rows = [int(r) for r in np.nonzero(turnover > 1e-12)[0]]
    previous = 0
    for r in trade_rows + [rows]:
        if r > previous:  # weights held over rows previous+1 .. r
            seg = slice(previous + 1, min(r, rows - 1) + 1)
            if seg.start < seg.stop:
                excess[:, seg] += book @ X[seg].T
        if r >= rows:
            break
        held = np.abs(W[r]) > 1e-9
        k = int(min(held.sum(), avail[r].sum()))
        if k > 0 and gross[r] > 0:
            keys = rng.random(out=scratch)
            keys[:, ~avail[r]] = np.inf
            # The k-th smallest key of each row: a value, whatever partition finds it.
            threshold = np.partition(keys, k - 1, axis=1)[:, k - 1:k]
            chosen = keys <= threshold
            del threshold
            short_share = float(np.abs(np.minimum(W[r], 0.0)).sum() / gross[r])
            if short_share > 0:
                short = rng.random(out=scratch) < short_share
                np.multiply(chosen, np.where(short, -1.0, 1.0), out=move)
                del short
            else:
                np.multiply(chosen, 1.0, out=move)
            del chosen
            move *= gross[r] / k  # the target
        else:
            move.fill(0.0)
        np.subtract(move, book, out=move)  # target - book
        distance = np.abs(move, out=scratch).sum(axis=1)
        lam = np.where(distance > 0, np.minimum(1.0, turnover[r] / np.where(distance > 0, distance, 1.0)), 0.0)
        np.multiply(lam[:, None], move, out=move)
        book += move
        excess[:, r] -= kappa * lam * distance
        previous = r
    sharpes = np.array([metrics.sharpe(path[1:]) for path in excess])
    finite = sharpes[np.isfinite(sharpes)]
    percentile = None
    if math.isfinite(strategy_sharpe) and finite.size:
        percentile = float(((finite < strategy_sharpe).sum() + 0.5 * (finite == strategy_sharpe).sum()) / finite.size)
    q = np.percentile(finite, [5, 50, 95]) if finite.size else [None] * 3
    return metrics.jsonable({
        "n_portfolios": P, "seed": seed, "strategy_sharpe": strategy_sharpe, "cost_per_turnover": kappa,
        "trading_sessions": len(trade_rows), "p5": q[0], "p50": q[1], "p95": q[2], "percentile": percentile,
    })


def placebos(panel: Panel, config: DeploymentConfig, result: SimResult, *, strategy=None, seed: int = 0,
             n_portfolios: int = N_PORTFOLIOS, block: int = BLOCK, z: float = Z) -> dict[str, Any]:
    """`diagnostics["placebos"]` for one run (module docstring)."""
    family = registry.spec(config.template).family
    start, end = result.start, result.end
    cash = cash_returns(panel, start, end)

    walk_result = simulate(random_walk_panel(panel, seed), config, strategy=strategy)
    sr_a, n_a = gross_excess_sharpe(walk_result, cash)
    tol_a = tolerance(n_a, z)
    walk = {"applicable": True, "seed": seed, "gross_sharpe": sr_a, "n_sessions": n_a, "tolerance": tol_a,
            "behaves": bool(math.isfinite(sr_a) and abs(sr_a) <= tol_a) or (
                not math.isfinite(sr_a) and not np.any(walk_result.gross_exposure))}

    shuffle: dict[str, Any] = {"applicable": family == "trend", "block": block, "seed": seed + 1}
    if family == "trend":
        shuffled = simulate(block_shuffled_panel(panel, seed + 1, block), config, strategy=strategy)
        sr_b, n_b = gross_excess_sharpe(shuffled, cash)
        sr_orig, _ = gross_excess_sharpe(result, cash)
        tol_b = tolerance(n_b, z)
        shuffle.update(original_gross_sharpe=sr_orig, gross_sharpe=sr_b, n_sessions=n_b, tolerance=tol_b,
                       behaves=bool(math.isfinite(sr_b) and sr_b <= tol_b) or (
                           not math.isfinite(sr_b) and not np.any(shuffled.gross_exposure)))

    scores: dict[str, Any] = {"applicable": family == "factor"}
    if family == "factor":
        scores.update(shuffled_scores(result, panel.close, seed + 2, z))

    members = config.members
    random = random_signal_portfolios(result, panel, members, cash, n_portfolios=n_portfolios, seed=seed + 3)
    applicable = [walk] + [p for p in (shuffle, scores) if p.get("applicable")]
    behave = all(p.get("behaves") is True for p in applicable)
    return metrics.jsonable({
        "behave": behave,
        "random_signal_percentile": random["percentile"],
        "z": z,
        "random_walk": walk,
        "block_shuffle": shuffle,
        "shuffled_scores": scores,
        "random_signal": random,
    })
