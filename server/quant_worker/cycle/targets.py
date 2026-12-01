"""Targets for the paper book (intent §11 step 2, Appendix A; Q4), mirroring the
simulator's `_Book._signal` so a live book and its backtest decide alike:

- the deployment's members are its version's tickers (or every panel column for
  a rule universe), as `_Book` builds them;
- `held` is the sub-ledger's shares valued at the snapshot's official close,
  as fractions of the sub-ledger's NAV (its cash plus those values);
- a signal day is the snapshot session being one of the template's
  `signal_days`; on it the template's `targets()` runs with `state` from
  `deployments.state["strategy"]` and the deployment's own daily returns, and
  its weights are checked as the simulator checks them (N finite weights,
  nothing on a non-member).

Pure and blocking (the strategy is NumPy): the runner calls `compute` in a thread.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from decimal import Decimal
from typing import Any, Optional, Sequence

import numpy as np

from server.quant_worker.catalog import registry
from server.quant_worker.catalog.context import SignalContext
from server.quant_worker.cycle.context import Context, Deployment
from server.quant_worker.cycle.market import PanelView


class TargetsUnavailable(ValueError):
    """The deployment cannot be valued or signalled on this panel; it is skipped this cycle."""


@dataclass
class TargetPlan:
    deployment: Deployment
    nav: float
    cash: float
    held_shares: dict[int, Decimal]
    held_dollars: dict[int, float]
    signal_day: bool
    members: np.ndarray
    weights: Optional[dict[int, float]] = None  # permaticker -> raw target weight (signal days)
    state: Optional[dict[str, Any]] = None  # the template's new state
    notes: dict[str, Any] = field(default_factory=dict)


def members_of(view: PanelView, dep: Deployment) -> np.ndarray:
    version = dep.version
    if version is None:
        raise TargetsUnavailable("no active version")
    if version.rule_universe:
        return np.arange(view.panel.n_symbols, dtype=np.int64)
    missing = [t for t in version.tickers if t not in view.panel.tickers]
    if missing:
        raise TargetsUnavailable("a member is not in the panel")
    return np.array([view.panel.column(t) for t in version.tickers], dtype=np.int64)


def value_book(view: PanelView, held: dict[int, Decimal], cash: Decimal) -> tuple[float, dict[int, float]]:
    """(NAV, held $ per permaticker) at the snapshot's official close."""
    dollars: dict[int, float] = {}
    for perma, qty in held.items():
        price = view.close_unadj(perma)
        if price is None:
            raise TargetsUnavailable("a held symbol has no close in the panel")
        dollars[perma] = float(qty) * price
    return float(cash) + sum(dollars.values()), dollars


def compute(view: PanelView, ctx: Context, dep: Deployment, cash: Decimal, returns: Sequence[float],
            stored_weights: Optional[dict[int, float]] = None) -> TargetPlan:
    """The deployment's plan at the snapshot. `stored_weights`: this cycle's target row
    already exists (a resumed cycle) - reuse it and do not call the template again."""
    held = {p: pos.qty for p, pos in ctx.held(dep.id).items()}
    nav, dollars = value_book(view, held, cash)
    if not nav > 0:
        raise TargetsUnavailable("the sub-ledger's NAV is not positive")
    members = members_of(view, dep)
    version = dep.version
    strategy = registry.strategy(version.template)
    params = registry.validate_params(version.template, version.params)
    days = np.asarray(strategy.signal_days(view.panel, params), dtype=np.int64)
    signal_day = bool(np.any(days == view.t))
    plan = TargetPlan(dep, nav, float(cash), held, dollars, signal_day, members)
    if not signal_day:
        return plan
    if stored_weights is not None:
        plan.weights = dict(stored_weights)
        return plan
    n = view.panel.n_symbols
    held_w = np.zeros(n)
    for perma, value in dollars.items():
        col = view.col.get(perma)
        if col is not None:
            held_w[col] = value / nav
    result = strategy.targets(SignalContext(
        panel=view.panel, t=view.t, members=members.copy(), held=held_w,
        returns=np.asarray(list(returns) or [0.0], dtype=np.float64),
        state=dict(dep.worker_state("strategy"))), params)
    weights = np.asarray(result.weights, dtype=np.float64)
    if weights.shape != (n,) or not np.all(np.isfinite(weights)):
        raise TargetsUnavailable("the template's targets are not N finite weights")
    mask = np.zeros(n, dtype=bool)
    mask[members] = True
    if np.any(weights[~mask] != 0):
        raise TargetsUnavailable("the template weighted a non-member")
    plan.weights = {int(view.panel.permatickers[c]): float(weights[c]) for c in np.nonzero(weights)[0]}
    plan.state = dict(result.state)
    plan.notes = {"frozen": [int(view.panel.permatickers[c]) for c in result.frozen]}
    return plan
