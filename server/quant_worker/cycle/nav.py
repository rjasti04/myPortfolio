"""`post_close`'s update step: NAVs, the shadow books, close-based stops and the
deployment and account triggers (Q4; intent §9-§10; R63-R64 on the cycle side).

- **Shadow** (Q4 as amended): every running deployment's shadow book is the
  backtest of the same days - `engine.simulator.simulate` with the
  deployment's own configuration (template, params, members, dollar limits,
  thresholds, budget) from `state.shadow.started_on` (its first `post_close`)
  to the snapshot session, in a thread. `state.shadow` caches
  `{started_on, last_session, nav, peak, initial_nav}`. It never touches the broker.
- **`deployment_nav_daily`**: a paper deployment's row is its sub-ledger at
  the official close (cash + Σ shares × `close_unadj`; a symbol the panel
  lacks is valued at the broker's price) with `detail.shadow_nav` and
  `detail.shadow_return`; a shadow deployment's row is its shadow book. The
  day's return leaves out a funding transfer (Q4), and so does the drawdown
  ladder's `peak_nav`, which moves with the transfer (`next_peak`, R98).
- **Close-based stops** (§10): `alloc.risk.evaluate_position` on each paper
  holding at the close; the high water and stop levels go to
  `position_risk_state`, a hit is queued in `state.risk.pending_exits` for the
  next protective cycle and recorded as a `risk_events` row.
- **Deployment triggers**: `alloc.risk.deployment_triggers` - daily loss,
  `breakdown_multiple` against the activation backtest's worst drawdown -
  pause the deployment with the trigger's name as the fixed `pause_reason`.
  `active_breakdown` needs the backtest's worst benchmark-relative drawdown,
  which no stored metric holds yet, so it is not evaluated live.
- **`account_nav_daily`** and the account triggers (§9, R63): equity is the
  ledger's (Σ paper NAVs + the unallocated cash), `broker_equity` the
  broker's; a kill trigger engages the kill switch (P1). The hysteresis state
  and the action are kept in `detail` for the next rebalance. Drawdown is from
  the all-time peak equity (`account_peak`, R97), not the 260-session window.
- **Partial update** (R99): after a reconciliation break the cycle passes the
  deployments holding a broken symbol in `cy.nav_excluded`; they keep only
  their shadow book, and no account row is written while any is left out.
"""

from __future__ import annotations

import asyncio
import datetime as dt
import math
from decimal import Decimal
from typing import Any, Optional

import numpy as np
from sqlalchemy import func, insert, select, update

from server.models.quant import (
    QuantAccountNavDaily,
    QuantBacktestRun,
    QuantDeploymentNavDaily,
    QuantFill,
    QuantFillAllocation,
)
from server.quant_worker.alloc import account as account_rules
from server.quant_worker.alloc import clusters, risk, thresholds
from server.quant_worker.alloc.limits import DollarCaps, DollarLimits
from server.quant_worker.cycle import ledger, risk_layer
from server.quant_worker.cycle.context import ZERO, Deployment, dec
from server.quant_worker.cycle.events import jsonable, write_risk_event
from server.quant_worker.cycle.market import PanelView
from server.quant_worker.engine.costs import CostModel
from server.quant_worker.engine.simulator import DeploymentConfig, simulate

MONEY = Decimal("0.01")
HISTORY = 260
DEFAULT_SHADOW_NAV = 1_000_000.0


async def nav_history(cy, deployment_ids) -> dict[Any, list[tuple[dt.date, float, Optional[float], dict]]]:
    """(session, nav, daily_return, detail) per deployment, oldest first, sessions before this one."""
    out: dict[Any, list] = {d: [] for d in deployment_ids}
    if not deployment_ids:
        return out
    async with cy.factory() as session:
        rows = (await session.execute(
            select(QuantDeploymentNavDaily.deployment_id, QuantDeploymentNavDaily.session_date,
                   QuantDeploymentNavDaily.nav, QuantDeploymentNavDaily.daily_return, QuantDeploymentNavDaily.detail)
            .where(QuantDeploymentNavDaily.deployment_id.in_(list(deployment_ids)),
                   QuantDeploymentNavDaily.session_date < cy.day)
            .order_by(QuantDeploymentNavDaily.session_date))).all()
    for dep_id, day, nav, ret, detail in rows:
        out[dep_id].append((day, float(nav), ret, dict(detail or {})))
    return {d: rows[-HISTORY:] for d, rows in out.items()}


async def account_history(cy) -> list[tuple[dt.date, float, Optional[float], dict]]:
    async with cy.factory() as session:
        rows = (await session.execute(
            select(QuantAccountNavDaily.session_date, QuantAccountNavDaily.equity, QuantAccountNavDaily.daily_return,
                   QuantAccountNavDaily.detail)
            .where(QuantAccountNavDaily.session_date < cy.day)
            .order_by(QuantAccountNavDaily.session_date))).all()
    return [(r[0], float(r[1]), r[2], dict(r[3] or {})) for r in rows][-HISTORY:]


async def account_peak(cy) -> Optional[float]:
    """The highest equity of every stored session before this one (R97): no row limit, so a peak
    older than `HISTORY` sessions still anchors the drawdown ladder."""
    async with cy.factory() as session:
        value = await session.scalar(select(func.max(QuantAccountNavDaily.equity))
                                     .where(QuantAccountNavDaily.session_date < cy.day))
    return None if value is None else float(value)


def next_peak(risk_state: dict, day: dt.date, nav: float, transfer: float) -> float:
    """A deployment's peak NAV after this session (R98): the previous peak moved by the session's funding
    transfer, so a withdrawal is not a loss nor a deposit a gain. `peak_base` keeps the peak this session
    started from, so a re-run of the same session applies its transfer once."""
    if risk_state.get("peak_day") == day.isoformat() and "peak_base" in risk_state:
        base = float(risk_state["peak_base"])
    else:
        base = float(risk_state.get("peak_nav") or 0.0)
    peak = max(base + transfer, nav) if base > 0 else nav
    risk_state.update({"peak_nav": peak, "peak_base": base, "peak_day": day.isoformat()})
    return peak


def returns_matrix(histories: list[list[tuple]]) -> np.ndarray:
    """Deployments' daily returns aligned by session (NaN where one has none)."""
    days = sorted({row[0] for rows in histories for row in rows})
    index = {d: i for i, d in enumerate(days)}
    out = np.full((len(days), len(histories)), np.nan)
    for k, rows in enumerate(histories):
        for day, _, ret, _ in rows:
            if ret is not None:
                out[index[day], k] = float(ret)
    return out


def account_inputs(equity: float, history: list[tuple], intraday: Optional[float], dep_returns: np.ndarray,
                   n_deployments: int, *, peak: Optional[float] = None) -> account_rules.AccountInputs:
    """`peak`: the all-time peak (`account_peak`); `history` alone may be truncated to `HISTORY`."""
    equities = [row[1] for row in history] + [equity]
    rolling = equities[-1] / equities[-22] - 1.0 if len(equities) >= 22 and equities[-22] > 0 else None
    peak = max(equities + ([peak] if peak is not None else []))
    drawdown = equity / peak - 1.0 if peak > 0 else None
    rets = np.asarray([row[2] for row in history if row[2] is not None], dtype=np.float64)
    vol = thresholds.realised_vol(rets, 20)
    corr = None
    if dep_returns.ndim == 2 and dep_returns.shape[1] >= 2:
        corr = clusters.mean_pairwise_correlation(dep_returns)
    return account_rules.AccountInputs(
        intraday_return=intraday, rolling_21d_return=rolling, drawdown=drawdown,
        realised_vol_20d=None if not math.isfinite(vol) else vol,
        mean_pairwise_corr=None if corr is None or not math.isfinite(corr) else corr, n_deployments=n_deployments)


# --- the shadow --------------------------------------------------------------------------------------------------


def shadow_config(view: PanelView, dep: Deployment, start: int, initial_nav: float, *, glob, budget_vol) -> DeploymentConfig:
    version = dep.version
    lim = dep.limits
    caps = DollarLimits(
        deployment=DollarCaps(capital=initial_nav, max_order=max(lim.max_order, 1e-9), max_daily=max(lim.max_daily, 1e-9),
                              max_position=max(lim.max_position, 1e-9)) if lim is not None else DollarCaps(),
        account=DollarCaps(max_order=max(glob.max_order, 1e-9), max_daily=max(glob.max_daily, 1e-9))
        if glob is not None else DollarCaps())
    return DeploymentConfig(
        name=str(dep.id), template=version.template, params=version.params,
        members=None if version.rule_universe else version.tickers, start=start, end=view.t,
        initial_nav=initial_nav, limits=caps, thresholds=risk.thresholds_from_settings(dep.risk_settings),
        budget_vol=budget_vol, universe=version.universe)


def run_shadow(view: PanelView, dep: Deployment, *, glob, budget_vol) -> dict[str, Any]:
    """Blocking: the shadow book through the snapshot session."""
    shadow = dep.worker_state("shadow")
    day = view.session
    started = dt.date.fromisoformat(shadow["started_on"]) if shadow.get("started_on") else day
    initial = float(shadow.get("initial_nav") or (float(dep.funding) if dep.funding > 0 else DEFAULT_SHADOW_NAV))
    start = int(np.searchsorted(view.panel.sessions.astype("datetime64[D]"), np.datetime64(started, "D")))
    out = {"started_on": started.isoformat(), "last_session": day.isoformat(), "initial_nav": initial}
    if start >= view.t:
        out.update({"nav": initial, "peak": initial, "return": 0.0, "cash": initial, "gross": 0.0})
        return out
    result = simulate(view.panel, shadow_config(view, dep, start, initial, glob=glob, budget_vol=budget_vol))
    nav = np.asarray(result.nav, dtype=np.float64)
    out.update({"nav": float(nav[-1]), "peak": float(max(initial, nav.max())), "return": float(result.returns[-1]),
                "cash": float(result.cash_weight[-1] * nav[-1]), "gross": float(result.gross_exposure[-1] * nav[-1])})
    return out


# --- writes ------------------------------------------------------------------------------------------------------


async def upsert_deployment_nav(session, dep_id, day: dt.date, values: dict[str, Any]) -> None:
    exists = await session.scalar(select(QuantDeploymentNavDaily.session_date).where(
        QuantDeploymentNavDaily.deployment_id == dep_id, QuantDeploymentNavDaily.session_date == day))
    if exists is None:
        await session.execute(insert(QuantDeploymentNavDaily).values(deployment_id=dep_id, session_date=day, **values))
    else:
        await session.execute(update(QuantDeploymentNavDaily).where(
            QuantDeploymentNavDaily.deployment_id == dep_id, QuantDeploymentNavDaily.session_date == day)
            .values(**values).execution_options(synchronize_session=False))


async def upsert_account_nav(session, day: dt.date, values: dict[str, Any]) -> None:
    exists = await session.scalar(select(QuantAccountNavDaily.session_date).where(QuantAccountNavDaily.session_date == day))
    if exists is None:
        await session.execute(insert(QuantAccountNavDaily).values(session_date=day, **values))
    else:
        await session.execute(update(QuantAccountNavDaily).where(QuantAccountNavDaily.session_date == day)
                              .values(**values).execution_options(synchronize_session=False))


def _money(x: float | Decimal) -> Decimal:
    return dec(x).quantize(MONEY)


async def worst_backtest_drawdown(cy, dep: Deployment) -> Optional[float]:
    if dep.activation_backtest_run_id is None:
        return None
    async with cy.factory() as session:
        metrics = await session.scalar(select(QuantBacktestRun.metrics).where(
            QuantBacktestRun.id == dep.activation_backtest_run_id))
    value = (metrics or {}).get("max_dd") if isinstance(metrics, dict) else None
    if value is None or not math.isfinite(float(value)):
        return None
    return -abs(float(value))


# --- the update step ---------------------------------------------------------------------------------------------


async def update_step(cy) -> None:
    view: PanelView = cy.view
    ctx = cy.ctx
    running = [d for d in ctx.deployments if d.version is not None]
    histories = await nav_history(cy, [d.id for d in running])
    budget_vols = cy.budget_vols or {}

    shadows: dict[Any, dict] = {}
    for dep in running:
        try:
            shadows[dep.id] = await asyncio.to_thread(run_shadow, view, dep, glob=ctx.global_limits,
                                                      budget_vol=budget_vols.get(dep.id, dep.budget_vol))
        except ValueError as exc:
            await cy.event("shadow_failed", {"deployment": dep.name, "error": type(exc).__name__}, deployment_id=dep.id)
            cy.alert(f"worker:shadow_failed:{dep.id}", "P2", "shadow_failed",
                     f"The shadow book of {dep.name} could not be computed", {"cycle_id": cy.id})

    excluded = cy.nav_excluded if cy.partial_update else set()
    paper = [d for d in ctx.paper_book if cy.broker is not None and d.id not in excluded]
    broker_prices = {p.symbol: dec(p.current_price or p.lastday_price or p.avg_entry_price)
                     for p in (cy.positions or [])}
    navs: dict[Any, float] = {}
    async with cy.factory() as session:
        for dep in running:
            shadow = shadows.get(dep.id)
            history = histories.get(dep.id, [])
            if dep.id in excluded:  # R99: its sub-ledger is under a reconciliation break
                if shadow is not None:
                    ledger.wstate(dep, "shadow").update({k: shadow[k] for k in ("started_on", "last_session", "nav",
                                                                                 "peak", "initial_nav")})
                    await ledger.flush_state(session, dep, "shadow")
                continue
            if dep in paper:
                cash = ledger.paper_cash(dep)
                gross, value = ZERO, ZERO
                for perma, pos in ctx.held(dep.id).items():
                    price = view.close_unadj(perma)
                    price = dec(price) if price is not None else broker_prices.get(pos.symbol, pos.avg_cost or ZERO)
                    value += pos.qty * price
                    gross += abs(pos.qty * price)
                nav = cash + value
                funded = dec(ledger.wstate(dep, "paper").get("funded", dep.funding))
                prev = history[-1] if history else None
                transfer = funded - dec(prev[3].get("funded", funded)) if prev else ZERO
                day_return = float((nav - transfer) / dec(prev[1]) - 1) if prev and prev[1] > 0 else None
                risk_state = ledger.wstate(dep, "risk")
                peak = next_peak(risk_state, cy.day, float(nav), float(transfer))
                drawdown = thresholds.drawdown(float(nav), peak)
                navs[dep.id] = float(nav)
                detail = {"book": "paper", "funded": str(funded), "ramp_fraction": risk_layer.ramp_fraction(dep)}
                if shadow is not None:
                    # Unscaled: the monitor compares paper with ramp_fraction × shadow_return.
                    detail.update({"shadow_nav": shadow["nav"], "shadow_return": shadow["return"]})
                detail.update(await fill_stats(cy, session, dep, view))
                await upsert_deployment_nav(session, dep.id, cy.day, {
                    "nav": _money(nav), "cash": _money(cash), "gross_exposure": _money(gross),
                    "daily_return": day_return, "drawdown": drawdown,
                    "risk_scale": risk_state.get("scale"), "detail": jsonable(detail)})
                await close_stops(cy, session, dep, view)
                await deployment_triggers(cy, session, dep, day_return, drawdown)
            elif shadow is not None:
                prev = history[-1] if history else None
                await upsert_deployment_nav(session, dep.id, cy.day, {
                    "nav": _money(shadow["nav"]), "cash": _money(shadow["cash"]), "gross_exposure": _money(shadow["gross"]),
                    "daily_return": shadow["return"] if prev else None,
                    "drawdown": thresholds.drawdown(shadow["nav"], shadow["peak"]), "detail": {"book": "shadow"}})
            if shadow is not None:
                ledger.wstate(dep, "shadow").update({k: shadow[k] for k in ("started_on", "last_session", "nav", "peak",
                                                                             "initial_nav")})
            await ledger.flush_state(session, dep, "shadow", "risk", "paper")
        await session.commit()

    if paper and cy.account is not None and not excluded:
        await account_update(cy, navs, histories)


async def fill_stats(cy, session, dep: Deployment, view: PanelView) -> dict[str, Any]:
    """The session's paper fills for one deployment (step 19a's monitor reads these):
    `traded_notional` Σ |qty × price|; `costs`, realised slippage against the session's
    official close (adverse positive); `model_costs`, the cost model's estimate for the
    same trades - read from `engine/costs.py`, never fed back into it (R75). Empty when
    the session had no fill; a key that cannot be computed is left out."""
    rows = (await session.execute(
        select(QuantFill.permaticker, QuantFillAllocation.quantity, QuantFillAllocation.price)
        .join(QuantFill, QuantFill.id == QuantFillAllocation.fill_id)
        .where(QuantFillAllocation.deployment_id == dep.id, QuantFill.source == "broker",
               QuantFill.session_date == cy.day))).all()
    if not rows:
        return {}
    out: dict[str, Any] = {}
    traded = sum((abs(dec(q) * dec(p)) for _, q, p in rows), ZERO)
    out["traded_notional"] = float(traded)
    slippage, complete = ZERO, True
    by_symbol: dict[int, float] = {}
    for perma, qty, price in rows:
        close = view.close_unadj(int(perma))
        by_symbol[int(perma)] = by_symbol.get(int(perma), 0.0) + float(dec(qty) * dec(price))
        if close is None:
            complete = False
            continue
        slippage += (dec(price) - dec(close)) * dec(qty)  # signed qty: buys +, sells -
    if complete:
        out["costs"] = float(slippage)
    cols = [view.col.get(p) for p in by_symbol]
    if all(c is not None for c in cols):
        notional = np.array(list(by_symbol.values()), dtype=np.float64)
        try:
            estimate = CostModel(view.panel).symbol_costs(view.t, np.array(cols, dtype=np.int64), notional,
                                                           notional < 0)
            total = float(np.sum(estimate.total))
            if math.isfinite(total):
                out["model_costs"] = total
        except (ValueError, IndexError):
            pass
    return out


async def close_stops(cy, session, dep: Deployment, view: PanelView) -> None:
    thr = risk.thresholds_from_settings(dep.risk_settings)
    if not thr.any_position_stop:
        return
    for perma, pos in cy.ctx.held(dep.id).items():
        price = view.close_unadj(perma)
        if price is None or pos.qty <= 0:
            continue
        row = ledger.risk_row(cy.ctx, dep.id, perma)
        state = risk.PositionRisk(
            entry_price=None if row.entry_price is None else float(row.entry_price),
            high_water_price=None if row.high_water_price is None else float(row.high_water_price))
        atr = view.atr_unadj(perma, thr.atr_window) if thr.trailing_stop_atr is not None else None
        check = risk.evaluate_position(price, float(pos.qty), state, thr, atr=atr)
        for name in ("high_water_price", "stop_price", "trailing_stop_price"):
            value = getattr(check.risk, name)
            setattr(row, name, None if value is None else dec(value).quantize(ledger.PRICE_QUANTUM))
        await ledger.write_risk_row(session, row)
        if check.exit:
            ledger.risk_part(dep, "pending_exits")[str(perma)] = {
                "symbol": pos.symbol, "rule": check.rule, "close": price, "on": cy.day.isoformat()}
            await write_risk_event(session, scope="position", kind=check.rule, action="protective_exit_queued",
                                   cycle_id=cy.id, session_date=cy.day, now=cy.now(), deployment_id=dep.id,
                                   detail={"permaticker": perma, "symbol": pos.symbol, "close": price})


async def deployment_triggers(cy, session, dep: Deployment, day_return: Optional[float], drawdown: float) -> None:
    if dep.status != "paper":
        return
    thr = risk.thresholds_from_settings(dep.risk_settings)
    limit = cy.ctx.portfolio_limits.get("deployment_daily_loss")
    portfolio_daily = limit.hard if limit is not None and limit.enabled else None
    reasons = risk.deployment_triggers(
        thr, day_return=day_return, drawdown=drawdown, worst_backtest_dd=await worst_backtest_drawdown(cy, dep),
        active_breakdown=False, portfolio_daily_loss=portfolio_daily if portfolio_daily is not None else -0.05)
    if not reasons:
        return
    reason = reasons[0]
    await write_risk_event(session, scope="deployment", kind=reason, action="pause", cycle_id=cy.id,
                           session_date=cy.day, now=cy.now(), deployment_id=dep.id,
                           detail={"day_return": day_return, "drawdown": drawdown, "reasons": reasons})
    cy.deferred_pauses.append((dep, reason))
    cy.alert(f"worker:pause:{dep.id}:{reason}", "P2", "deployment_paused",
             f"{dep.name} paused by the worker: {reason}", {"cycle_id": cy.id, "reasons": reasons})


async def account_update(cy, navs: dict[Any, float], histories: dict) -> None:
    account = cy.account
    history = await account_history(cy)
    unallocated = dec(cy.account_detail.get("unallocated_cash", "0"))
    equity = float(sum(navs.values())) + float(unallocated)
    prev = history[-1] if history else None
    day_return = equity / prev[1] - 1.0 if prev and prev[1] > 0 else None
    full_history = history + [(cy.day, equity, day_return, {})]
    all_time = await account_peak(cy)
    peak = max([row[1] for row in full_history] + ([all_time] if all_time is not None else []))
    rets = np.asarray([row[2] for row in full_history if row[2] is not None], dtype=np.float64)
    vol = thresholds.realised_vol(rets, 20)
    paper_ids = [d.id for d in cy.ctx.paper_book]
    matrix = returns_matrix([histories.get(d, []) for d in paper_ids]) if paper_ids else np.zeros((0, 0))
    inputs = account_inputs(equity, history, None, matrix, len(paper_ids), peak=all_time)
    prior = (prev[3].get("account_state") if prev else None) or {}
    action = account_rules.account_actions(inputs, cy.limit_table(), prior)
    gross = sum((abs(dec(p.market_value)) for p in (cy.positions or [])), ZERO)
    detail = {**cy.account_detail, "account_state": action.state,
              "account_action": {"reduce_only": action.reduce_only, "kill": action.kill,
                                 "budget_multiplier": action.budget_multiplier, "degross_to": action.degross_to,
                                 "reasons": list(action.reasons)}}
    async with cy.factory() as session:
        await upsert_account_nav(session, cy.day, {
            "equity": _money(equity), "cash": _money(dec(account.cash)), "gross_exposure": _money(gross),
            "broker_equity": _money(dec(account.equity)), "daily_return": day_return,
            "drawdown": equity / peak - 1.0 if peak > 0 else None,
            "realised_vol_20d": vol if math.isfinite(vol) else None, "detail": jsonable(detail)})
        if action.reasons:
            await write_risk_event(session, scope="account", kind="account_triggers",
                                   action="kill_switch" if action.kill else "budget_multiplier", cycle_id=cy.id,
                                   session_date=cy.day, now=cy.now(), detail={"reasons": list(action.reasons),
                                                                              "multiplier": action.budget_multiplier})
        await session.commit()
    if action.kill:
        await cy.engage_kill("account_trigger:" + ",".join(action.reasons))
        cy.alert("worker:account_kill", "P1", "account_trigger",
                 "An account loss trigger engaged the kill switch", {"cycle_id": cy.id, "reasons": list(action.reasons)})
