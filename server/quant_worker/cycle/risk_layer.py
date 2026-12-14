"""The live risk layer (intent §9-§11 step 3 and 5, A0, C1-C2; R60-R64 on the cycle side).

Per paper deployment (`plan_deployment`), mirroring the simulator's
`_Book._signal` / `_risk_rebalance` / `_send_carry` / `_assemble` / `_send`:

1. **Exposure scale** (`scale_for`): `alloc.risk.deployment_scale` - risk
   scale `min(1, budget_vol / ex-ante)` × drawdown ladder × realised-vol
   scaling × the account multiplier × the ramp (`state.ramp.fraction`, CB12;
   a deployment with no ramp state runs at `policy.RAMP_START`).
   `budget_vol` is the owner's `risk_budgets.budget_vol` or, when NULL, the
   step-16 conversion: the deployment's `clusters.cluster_budgets`
   contribution ÷ its share of the paper book's capital.
2. **Targets in dollars**: on a signal day the template's weights × scale ×
   NAV; otherwise, when the scale moved by `RISK_REBALANCE_TOLERANCE` (or came
   back to 1), the holdings rescaled; otherwise the carried dollars re-sent
   (never flipping a position). Nothing else trades.
3. **Guards**: no increase for a symbol that is not OK in the panel, in a
   re-entry block, or while the kill switch or an account reduce-only trigger
   holds; no order at all for a frozen symbol, a queued risk exit, a symbol
   with an open order or one already ordered this session, or one with no close.
4. **A0 and the deployment's dollar layer**: skip |delta $| < $25; risk exits →
   sells → buys, |delta $| descending; then max $ per position and the gross
   refusal (allocated capital), the max $ per order clip and the daily cap -
   the clipped and deferred dollars are the deployment's carry. The order and
   daily caps hold at the limit price (Q5, R96): they clip an upper bound of
   the journalled notional (`notional_factor`: a buy's collar limit is at most
   close × 1.05, a sell's is under the close); position and gross stay at the
   close, as exposure.

On the netted orders (`dollar_layer`, `portfolio_layer`), §11's pre-trade
order: the global dollar layer, the C2 portfolio limits, the env ceilings.
The dollar layers measure and cut each order at `qty × limit_price`, the
notional the journal records (R96); C2 measures exposure at the reference
price. A cut order keeps its per-deployment shares in proportion (`resize`).
"""

from __future__ import annotations

import math
import uuid
from dataclasses import dataclass, field, replace
from decimal import Decimal
from typing import Any, Mapping, Optional, Sequence

import numpy as np

from server.quant_worker.alloc import budgets, clusters, limits, netting, policy, portfolio, risk, thresholds
from server.quant_worker.alloc.limits import DollarCaps, DollarLimits, EnvCeilings
from server.quant_worker.catalog import registry
from server.quant_worker.cycle import orders as order_math
from server.quant_worker.cycle.context import Deployment, dec
from server.quant_worker.cycle.market import PanelView
from server.quant_worker.cycle.targets import TargetPlan
from server.quant_worker.engine.simulator import RISK_REBALANCE_TOLERANCE

ZERO = Decimal(0)


# --- budgets and scale -------------------------------------------------------------------------------------------


def derived_budget_vols(deps: Sequence[Deployment], returns: np.ndarray, account_vol_target: float) -> dict[uuid.UUID, Optional[float]]:
    """Each paper deployment's `budget_vol`: the owner's value, else the step-16 conversion."""
    if not deps:
        return {}
    families = [registry.spec(d.template).family for d in deps]
    kinds = [registry.spec(d.template).universe_kind for d in deps]
    overrides = [d.cluster_override for d in deps]
    ids = clusters.assign_clusters(returns, families, kinds, overrides)
    contributions = clusters.cluster_budgets(ids, account_vol_target)
    capital = [float(d.funding) for d in deps]
    total = sum(c for c in capital if c > 0)
    out: dict[uuid.UUID, Optional[float]] = {}
    for d, contribution, cap in zip(deps, contributions, capital, strict=True):
        if d.budget_vol is not None:
            out[d.id] = float(d.budget_vol)
        elif total > 0 and cap > 0:
            out[d.id] = contribution / (cap / total)
        else:
            out[d.id] = None
    return out


def ex_ante(view: PanelView, weights: Mapping[int, float]) -> float:
    cols = [(view.col[p], w) for p, w in weights.items() if p in view.col and w]
    if not cols:
        return math.nan
    lo = max(0, view.t - budgets.EWMA_WINDOW + 1)
    idx = np.array([c for c, _ in cols], dtype=np.int64)
    w = np.array([w for _, w in cols], dtype=np.float64)
    return budgets.ex_ante_vol(view.simple_returns()[lo:view.t + 1][:, idx], w)


def ramp_fraction(dep: Deployment) -> float:
    ramp = (dep.state or {}).get("ramp")
    if isinstance(ramp, Mapping) and ramp.get("fraction") is not None:
        return min(1.0, max(0.0, float(ramp["fraction"])))
    return policy.RAMP_START


def scale_for(plan: TargetPlan, view: PanelView, *, budget_vol: Optional[float], returns: Sequence[float],
              account_multiplier: float) -> risk.DeploymentScale:
    dep = plan.deployment
    thr = risk.thresholds_from_settings(dep.risk_settings)
    state = dep.worker_state("risk")
    peak = max(float(state.get("peak_nav") or plan.nav), plan.nav)
    weights = plan.weights if plan.signal_day and plan.weights is not None else {
        p: v / plan.nav for p, v in plan.held_dollars.items()}
    history = np.asarray([r for r in returns if r is not None], dtype=np.float64)
    return risk.deployment_scale(
        thr, budget_vol=budget_vol, ex_ante=ex_ante(view, weights), drawdown=thresholds.drawdown(plan.nav, peak),
        vol_fast=thresholds.realised_vol(history, thr.vol_fast_window),
        vol_slow=thresholds.realised_vol(history, thr.vol_slow_window),
        vol_scaled=bool(state.get("vol_scaled", False)), account_multiplier=account_multiplier,
        ramp=ramp_fraction(dep))


# --- one deployment's intents ------------------------------------------------------------------------------------


@dataclass
class DeploymentOrders:
    intents: list[netting.Intent] = field(default_factory=list)
    dollars: dict[int, float] = field(default_factory=dict)  # signed $ per permaticker after the layer
    carry: dict[str, float] = field(default_factory=dict)
    scale_in_force: Optional[float] = None
    log: dict[str, Any] = field(default_factory=dict)


def plan_deployment(plan: TargetPlan, view: PanelView, *, scale: float, scale_in_force: Optional[float],
                    carry: Mapping[str, float], no_growth: set[int], no_trade: set[int], caps: DollarLimits,
                    daily_remaining: float, fractionable: Mapping[int, bool]) -> DeploymentOrders:
    out = DeploymentOrders(scale_in_force=scale_in_force)
    held = plan.held_dollars
    if plan.signal_day and plan.weights is not None:
        target = {p: w * scale * plan.nav for p, w in plan.weights.items()}
        out.scale_in_force = scale
        kind = "signal"
    elif scale_in_force and scale_in_force > 0 and (
            abs(scale / scale_in_force - 1.0) >= RISK_REBALANCE_TOLERANCE or (scale == 1.0 and scale_in_force < 1.0)):
        ratio = scale / scale_in_force
        target = {p: v * ratio for p, v in held.items()}
        out.scale_in_force = scale
        kind = "risk_rebalance"
    elif any(float(v) for v in carry.values()):
        target = dict(held)
        for key, amount in carry.items():
            p, amount = int(key), float(amount)
            h = held.get(p, 0.0)
            reduce, grow = limits.split_reduction(np.array([amount]), np.array([h]))
            grow = 0.0 if amount * h < 0 else float(grow[0])
            target[p] = h + float(reduce[0]) + grow
        kind = "carry"
    else:
        out.log["kind"] = "none"
        return out
    out.log["kind"] = kind

    symbols = sorted(set(target) | set(held))
    deltas: dict[int, float] = {}
    for p in symbols:
        h, t = held.get(p, 0.0), target.get(p, 0.0)
        if p in no_growth:  # the simulator's `_guard`: reductions pass, increases do not
            t = min(max(t, min(0.0, h)), max(0.0, h))
        if p in no_trade or view.close_unadj(p) is None:
            continue
        deltas[p] = t - h
    keep = [p for p in deltas if limits.skip_small(np.array([deltas[p]]))[0]]
    keep.sort(key=lambda p: order_math.priority_key(order_math.REBALANCE, deltas[p], p))
    if not keep:
        return out
    d = np.array([deltas[p] for p in keep])
    requested = d.copy()
    h = np.array([held.get(p, 0.0) for p in keep])
    d, refused_pos = limits.limit_position(d, h, caps.position_cap)
    d, refused_gross = limits.refuse_increases(d, h, gross_held=float(sum(abs(v) for v in held.values())),
                                               limit=caps.gross_limit(plan.nav))
    f = notional_factor(d)  # R96: close dollars -> the most the journal can record for them
    d, clipped = limits.clip_order(d * f, caps.order_cap)
    d, deferred = limits.apply_daily_cap(d, daily_remaining)
    d, clipped, deferred = d / f, clipped / f, deferred / f
    carried = clipped + deferred
    out.carry = {str(p): float(c) for p, c in zip(keep, carried, strict=True) if abs(c) > 0}
    out.log.update({
        "refused": {str(p): float(r) for p, r in zip(keep, refused_pos + refused_gross, strict=True) if r},
        "clipped": {str(p): float(c) for p, c in zip(keep, clipped, strict=True) if c},
        "deferred": {str(p): float(c) for p, c in zip(keep, deferred, strict=True) if c},
    })
    for k, p in enumerate(keep):
        if not limits.skip_small(np.array([d[k]]))[0]:
            continue
        close = dec(view.close_unadj(p))
        full_exit = target.get(p, 0.0) == 0.0 and p in plan.held_shares and d[k] == requested[k]
        if full_exit:
            qty = -plan.held_shares[p]
        else:
            qty = order_math.round_qty(dec(float(d[k])) / close, fractionable.get(p, False))
            if d[k] < 0:
                qty = -order_math.round_qty(dec(float(-d[k])) / close, fractionable.get(p, False))
        if qty == 0:
            continue
        out.intents.append(netting.Intent(plan.deployment.id, p, qty))
        out.dollars[p] = float(d[k])
    return out


# --- the netted orders -------------------------------------------------------------------------------------------


BUY_NOTIONAL_FACTOR = 1.0 + float(order_math.COLLAR)


def notional_factor(delta: np.ndarray) -> np.ndarray:
    """Per close-dollar delta, the factor to an upper bound of its journalled notional (`qty × limit_price`):
    a buy's collar limit is at most close × (1 + COLLAR), a sell's is below the close (R96)."""
    return np.where(np.asarray(delta, dtype=np.float64) > 0, BUY_NOTIONAL_FACTOR, 1.0)


def resize(order: order_math.PlannedOrder, dollars: float, fractionable: bool, *,
           at_limit: bool = False) -> Optional[order_math.PlannedOrder]:
    """The order cut to `|dollars|` at its reference price (or, `at_limit`, at its limit price - the notional
    the journal records), its shares re-split pro rata."""
    want = abs(dollars)
    price = order.limit_price if at_limit else order.reference_price
    current = float(order.qty * price)
    if want >= current - 1e-9:
        return order
    qty = order_math.round_qty(dec(want) / price, fractionable)
    if qty <= 0:
        return None
    sign = Decimal(1) if order.side == "buy" else Decimal(-1)
    parts = netting.split_pro_rata(qty, {d: abs(q) for d, q in order.allocations.items()})
    return replace(order, qty=qty, allocations={d: sign * q for d, q in parts.items() if q})


def _signed(order: order_math.PlannedOrder) -> float:
    return float(order.qty * order.reference_price) * (1 if order.side == "buy" else -1)


def _signed_notional(order: order_math.PlannedOrder) -> float:
    """Signed `qty × limit_price`: what the journal records and the dollar caps count (Q5, R96)."""
    return float(order.qty * order.limit_price) * (1 if order.side == "buy" else -1)


def dollar_layer(orders: Sequence[order_math.PlannedOrder], *, caps: DollarLimits, equity: float,
                 combined_held: Mapping[int, float], daily_remaining: float,
                 fractionable: Mapping[int, bool]) -> tuple[list[order_math.PlannedOrder], dict[str, Any]]:
    """One account-level dollar layer (global, or the env ceilings) over the netted orders, in priority order."""
    if not orders:
        return [], {}
    d = np.array([_signed_notional(o) for o in orders])
    h = np.array([combined_held.get(o.permaticker, 0.0) for o in orders])
    d, refused = limits.refuse_increases(d, h, gross_held=float(sum(abs(v) for v in combined_held.values())),
                                         limit=caps.gross_limit(equity))
    d, clipped = limits.clip_order(d, caps.order_cap)
    d, deferred = limits.apply_daily_cap(d, daily_remaining)
    out = []
    for order, amount in zip(orders, d, strict=True):
        cut = (resize(order, float(amount), fractionable.get(order.permaticker, False), at_limit=True)
               if abs(amount) > 0 else None)
        if cut is not None:
            out.append(cut)
    log = {"refused": {str(o.permaticker): float(r) for o, r in zip(orders, refused, strict=True) if r},
           "clipped": {str(o.permaticker): float(c) for o, c in zip(orders, clipped, strict=True) if c},
           "deferred": {str(o.permaticker): float(c) for o, c in zip(orders, deferred, strict=True) if c}}
    return out, log


def _cap(value: Optional[float]) -> Optional[float]:
    """An owner cap of 0 blocks (a `DollarCaps` value must be positive, so 0 becomes a hair above it)."""
    return None if value is None else max(float(value), 1e-9)


def global_caps(glob) -> DollarLimits:
    return DollarLimits(account=DollarCaps(capital=_cap(glob.total_capital_cap), max_order=_cap(glob.max_order),
                                           max_daily=_cap(glob.max_daily)))


def env_caps(cfg) -> DollarLimits:
    return DollarLimits(env=EnvCeilings(
        max_order_notional=None if cfg.max_order_notional is None else float(cfg.max_order_notional),
        max_daily_notional=None if cfg.max_daily_notional is None else float(cfg.max_daily_notional),
        max_gross=None if cfg.max_gross is None else float(cfg.max_gross)))


def portfolio_layer(orders: Sequence[order_math.PlannedOrder], *, view: PanelView, equity: float,
                    combined_held: Mapping[int, float], owner_limits: Mapping[str, Any], max_gross: Optional[float],
                    fractionable: Mapping[int, bool]) -> tuple[list[order_math.PlannedOrder], portfolio.CheckResult]:
    """C2 on the netted combined book (R62): risk-reducing parts always pass."""
    symbols = sorted(set(combined_held) | {o.permaticker for o in orders})
    lo = max(0, view.t - budgets.EWMA_WINDOW + 1)
    returns = np.zeros((view.t + 1 - lo, len(symbols)))
    for k, p in enumerate(symbols):
        col = view.col.get(p)
        if col is not None:
            returns[:, k] = view.simple_returns()[lo:view.t + 1, col]
    state = portfolio.PortfolioState(
        equity=equity, positions=dict(combined_held), symbols={p: view.symbol_info(p) for p in symbols},
        returns=returns, return_symbols=symbols, scenarios=view.stress_scenarios(symbols))
    table = portfolio.LimitTable.from_policy(owner_limits, max_gross=max_gross)
    result = portfolio.check(state, {o.permaticker: _signed(o) for o in orders}, table)
    out = []
    for order in orders:
        allowed = result.allowed.get(order.permaticker, 0.0)
        cut = resize(order, allowed, fractionable.get(order.permaticker, False)) if abs(allowed) > 0 else None
        if cut is not None:
            out.append(cut)
    return out, result
