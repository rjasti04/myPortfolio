"""The owner's limits, thresholds, budgets and kill switch (intent §9-§10, C1-C2;
spec "PR 3 contract" route table and A10).

Step-up (R44): anything that raises risk spends a grant, anything that lowers
it never does. Each write compares the request with the stored row - or, with
no row, the §10 defaults and the C2 table (`server/quant_worker/alloc/
policy.py`) - as exact Decimals, and spends a grant only when some value moves
toward more risk. The grant is spent after every validation and before the
write, so a refused request costs nothing (A7). First-time dollar limits are
free: there is nothing stored to raise.

"Committed capital" is the paper book: deployments trading on paper, running
or paused (`status = 'paper'`, or `'paused'` with `mode = 'paper'`). A paused
shadow deployment holds no capital.
"""

import asyncio
import time
from decimal import Decimal
from typing import Any, Awaitable, Callable, Optional

import structlog

from fastapi import Request
from sqlalchemy import func, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from server.models.quant import (
    QuantControls,
    QuantDeployment,
    QuantDeploymentLimits,
    QuantDeploymentRisk,
    QuantGlobalLimits,
    QuantPortfolioRiskLimit,
    QuantRiskBudget,
)
from server.quant_worker.alloc import policy
from server.schemas.quant import (
    BudgetOut,
    BudgetsIn,
    BudgetsOut,
    ControlsOut,
    DollarLimitsIn,
    DollarLimitsOut,
    GlobalLimitsIn,
    GlobalLimitsOut,
    GlobalLimitsRow,
    KillSwitchIn,
    PortfolioLimitOut,
    PortfolioLimitsIn,
    PortfolioLimitsOut,
    RiskBudgetOut,
    RiskThresholdsIn,
    RiskThresholdsOut,
)
from server.services.hunter.step_up import spend_step_up
from server.services.quant import common
from server.services.quant.common import dec, invalid, unprocessable, utcnow

logger = structlog.get_logger(__name__)

ZERO = Decimal("0")
# The API's arming is a lease (R95, R111): rewritten every ARMING_REFRESH_SECONDS while the API
# runs; the worker honours it for ARMING_LEASE_SECONDS after `api_armed_at`
# (`quant_worker.cycle.context.API_ARMING_LEASE`, the same five minutes). A failed write is
# retried after each of ARMING_RETRY_SECONDS, then every ARMING_REFRESH_SECONDS, forever.
ARMING_REFRESH_SECONDS = 60
ARMING_RETRY_SECONDS = (5, 15, 30)
ARMING_LEASE_SECONDS = 300
# Also a readiness code: raising a committed deployment's capital past the cap is refused alike.
CAPITAL_UNAVAILABLE = "capital_unavailable"
RISK_FIELDS = tuple(policy.THRESHOLD_DEFAULTS)
_DECIMAL_RISK = ("stop_loss_pct", "trailing_stop_value", "breakdown_multiple", "daily_loss_pct", "vol_breach_multiple")


def committed_condition():
    """Deployments that hold paper capital: paper, or paused from paper."""
    return or_(QuantDeployment.status == "paper",
               (QuantDeployment.status == "paused") & (QuantDeployment.mode == "paper"))


def holds_capital(deployment: QuantDeployment) -> bool:
    return deployment.status == "paper" or (deployment.status == "paused" and deployment.mode == "paper")


async def committed(db: AsyncSession, exclude=None) -> tuple[Decimal, int]:
    """(Σ allocated capital, count) over the deployments that hold paper capital."""
    total = select(func.coalesce(func.sum(QuantDeploymentLimits.allocated_capital), 0)).join(
        QuantDeployment, QuantDeployment.id == QuantDeploymentLimits.deployment_id).where(committed_condition())
    count = select(func.count()).select_from(QuantDeployment).where(committed_condition())
    if exclude is not None:
        total = total.where(QuantDeployment.id != exclude)
        count = count.where(QuantDeployment.id != exclude)
    return dec(await db.scalar(total)) or ZERO, int(await db.scalar(count) or 0)


# --- readers ------------------------------------------------------------------------------------


def dollar_limits_out(row: Optional[QuantDeploymentLimits]) -> Optional[DollarLimitsOut]:
    if row is None:
        return None
    return DollarLimitsOut(
        allocated_capital=dec(row.allocated_capital), max_order_notional=dec(row.max_order_notional),
        max_daily_notional=dec(row.max_daily_notional), max_position_notional=dec(row.max_position_notional),
        updated_at=row.updated_at,
    )


def _risk_values(row: Optional[QuantDeploymentRisk]) -> dict[str, Any]:
    if row is None:
        return dict(policy.THRESHOLD_DEFAULTS)
    values = {name: getattr(row, name) for name in RISK_FIELDS}
    for name in _DECIMAL_RISK:
        values[name] = dec(values[name])
    return values


def risk_out(row: Optional[QuantDeploymentRisk]) -> RiskThresholdsOut:
    return RiskThresholdsOut(**_risk_values(row), is_default=row is None,
                             updated_at=None if row is None else row.updated_at)


def budget_out(row: Optional[QuantRiskBudget]) -> RiskBudgetOut:
    if row is None:
        return RiskBudgetOut(budget_vol=None, cluster_override=None, is_default=True)
    return RiskBudgetOut(budget_vol=dec(row.budget_vol), cluster_override=row.cluster_override, is_default=False)


def controls_out(row: Optional[QuantControls]) -> ControlsOut:
    if row is None:
        return ControlsOut(kill_switch_engaged=False, engaged_at=None, engaged_by=None, engaged_reason=None,
                           released_at=None, updated_at=None)
    return ControlsOut(
        kill_switch_engaged=bool(row.kill_switch_engaged), engaged_at=row.engaged_at, engaged_by=row.engaged_by,
        engaged_reason=row.engaged_reason, released_at=row.released_at, updated_at=row.updated_at,
    )


async def _get(db: AsyncSession, model, key, *, lock: bool = False):
    """One row by primary key, re-read from the database (`populate_existing`), optionally
    `FOR UPDATE` (PostgreSQL; SQLite renders no lock and serialises writers anyway)."""
    statement = select(model).where(list(model.__table__.primary_key.columns)[0] == key)
    if lock:
        statement = statement.with_for_update()
    return (await db.execute(statement.execution_options(populate_existing=True))).scalar_one_or_none()


async def controls_row(db: AsyncSession, *, lock: bool = False) -> Optional[QuantControls]:
    return await _get(db, QuantControls, 1, lock=lock)


def api_armed() -> bool:
    """The API's half of the paper-trading gate (R95): the surface is on and paper trading is armed."""
    return common.quant_enabled() and common.paper_trading_enabled()


async def publish_arming(db: AsyncSession) -> Optional[bool]:
    """Write `api_paper_armed` and a fresh `api_armed_at` onto the controls row for the worker
    to read (R95; the lease the worker honours, R111).

    Written whether or not `QUANT_ENABLED` is set: going dark is what disarms the
    worker. Returns the value written, or None when there is no row (the worker
    already reads a missing row as the kill switch engaged)."""
    armed = api_armed()
    result = await db.execute(update(QuantControls).where(QuantControls.id == 1)
                              .values(api_paper_armed=armed, api_armed_at=utcnow()))
    await db.commit()
    return armed if result.rowcount else None


async def run_arming_publisher(*, session_factory=None, refresh: float = ARMING_REFRESH_SECONDS,
                               retry=ARMING_RETRY_SECONDS, lease: float = ARMING_LEASE_SECONDS,
                               sleep=asyncio.sleep, clock=time.monotonic) -> None:
    """Keep the arming lease fresh for as long as the API runs (lifespan, outside TESTING; R111).

    Never gives up: a failed write is retried (5, 15, 30 s, then every `refresh`), logged by
    type only (no URL, no SQL), and once failures outlast the lease `quant_arming_lease_lapsed`
    is logged at error - the worker has disarmed by then, and raises the owner's alert itself.
    A stopped API stops refreshing, so the worker disarms within the lease."""
    from server.db.database import AsyncSessionLocal

    factory = session_factory or AsyncSessionLocal
    failures, lapsed, last_value = 0, False, object()
    last_ok = clock()
    try:
        while True:
            try:
                async with factory() as db:
                    armed = await publish_arming(db)
            except Exception as exc:  # noqa: BLE001 - retried forever; the lapse is reported below
                failures += 1
                logger.warning("quant_arming_publish_failed", attempt=failures, error=type(exc).__name__)
                if not lapsed and clock() - last_ok >= lease:
                    lapsed = True
                    logger.error("quant_arming_lease_lapsed", failures=failures)
                wait = retry[failures - 1] if failures <= len(retry) else refresh
            else:
                if failures or armed != last_value:
                    logger.info("quant_arming_published", armed=armed, after_failures=failures)
                failures, lapsed, last_value, last_ok = 0, False, armed, clock()
                wait = refresh
            await sleep(wait)
    except asyncio.CancelledError:
        logger.info("quant_arming_publisher_cancelled")
        raise


async def global_row(db: AsyncSession, *, lock: bool = False) -> Optional[QuantGlobalLimits]:
    """The singleton. Locking it serialises every write that weighs committed capital or the
    active count against it: activations, capital raises and global-limit changes."""
    return await _get(db, QuantGlobalLimits, 1, lock=lock)


async def locked_deployment(db: AsyncSession, deployment_id) -> QuantDeployment:
    """The deployment, re-read under a row lock, or 404 `not_found`."""
    row = await _get(db, QuantDeployment, deployment_id, lock=True)
    if row is None:
        raise common.not_found()
    return row


async def with_step_up(db: AsyncSession, user, sid: Optional[str], plan: Callable[[], Awaitable[tuple[Any, bool]]]):
    """Run a write's `plan` - read its rows under lock, validate (raising the route's refusal
    codes), and return `(state, needs_step_up)` - and spend a grant when it says so.

    `spend_step_up` commits, which releases the plan's row locks, so after a spend the plan
    runs again on freshly locked rows: a refusal it now raises is the caller's refusal (same
    code), and its state is what gets written. Whether the second run still calls for a
    step-up does not matter - the grant is already spent. Without a spend the first run's
    locks are held through the write's commit."""
    state, needed = await plan()
    if needed:
        await spend_step_up(db, user, sid)
        state, _ = await plan()
    return state


def global_row_out(row: Optional[QuantGlobalLimits]) -> Optional[GlobalLimitsRow]:
    if row is None:
        return None
    return GlobalLimitsRow(
        total_capital_cap=dec(row.total_capital_cap), max_order_notional=dec(row.max_order_notional),
        max_daily_notional=dec(row.max_daily_notional), max_active_deployments=int(row.max_active_deployments),
        account_vol_target=dec(row.account_vol_target), updated_at=row.updated_at,
    )


async def global_limits_out(db: AsyncSession) -> GlobalLimitsOut:
    allocated, active = await committed(db)
    return GlobalLimitsOut(limits=global_row_out(await global_row(db)), allocated_total=allocated,
                           active_deployments=active)


# --- per-deployment dollar limits and thresholds --------------------------------------------------


_LIMIT_FIELDS = ("allocated_capital", "max_order_notional", "max_daily_notional", "max_position_notional")


async def put_deployment_limits(db: AsyncSession, user, sid: Optional[str], deployment_id, data: DollarLimitsIn,
                                request: Optional[Request]) -> None:
    """422 `order_above_daily`, `position_above_capital`, `above_global_limit`, and - for a
    deployment that holds paper capital - `capital_unavailable` when the other committed
    deployments plus this one's new capital would exceed the total cap. All before any spend."""
    if data.max_order_notional > data.max_daily_notional:
        raise unprocessable(common.ORDER_ABOVE_DAILY)
    if data.max_position_notional > data.allocated_capital:
        raise unprocessable(common.POSITION_ABOVE_CAPITAL)

    async def plan():
        glob = await global_row(db, lock=True)  # first, in the same order `/activate` takes it
        deployment = await locked_deployment(db, deployment_id)
        if glob is not None:
            if (data.allocated_capital > dec(glob.total_capital_cap)
                    or data.max_order_notional > dec(glob.max_order_notional)
                    or data.max_daily_notional > dec(glob.max_daily_notional)):
                raise unprocessable(common.ABOVE_GLOBAL_LIMIT)
            if holds_capital(deployment):
                others, _ = await committed(db, exclude=deployment.id)
                if others + data.allocated_capital > dec(glob.total_capital_cap):
                    raise unprocessable(CAPITAL_UNAVAILABLE)
        row = await _get(db, QuantDeploymentLimits, deployment_id, lock=True)
        raised = row is not None and any(getattr(data, f) > dec(getattr(row, f)) for f in _LIMIT_FIELDS)
        return row, raised

    row = await with_step_up(db, user, sid, plan)
    now = utcnow()
    if row is None:
        row = QuantDeploymentLimits(deployment_id=deployment_id, created_at=now)
        db.add(row)
    for f in _LIMIT_FIELDS:
        setattr(row, f, getattr(data, f))
    row.updated_by, row.updated_at = user.id, now
    common.audit(db, user, "deployment.limits_set", request, deployment_id=deployment_id)
    await db.commit()


def _looser_off_or_larger(old: Optional[Decimal], new: Optional[Decimal]) -> bool:
    """A magnitude rule (stop %, daily loss %, multiples): switching it off or raising it loosens."""
    if old is None:
        return False
    return new is None or new > old


def thresholds_loosened(old: dict[str, Any], new: dict[str, Any]) -> bool:
    """Whether any §10 threshold moves toward more risk (R44; intent §10 last bullet)."""
    if _looser_off_or_larger(old["stop_loss_pct"], new["stop_loss_pct"]):
        return True
    if old["trailing_stop_kind"] is not None:
        if new["trailing_stop_kind"] != old["trailing_stop_kind"]:
            return True  # switched off, or pct <-> atr: not comparable, so treated as a loosening
        if new["trailing_stop_value"] > old["trailing_stop_value"]:
            return True
    if new["reentry_cooldown_sessions"] < old["reentry_cooldown_sessions"]:
        return True
    if new["losing_stop_cooldown_sessions"] < old["losing_stop_cooldown_sessions"]:
        return True
    if old["stop_check"] == "intraday" and new["stop_check"] != "intraday":
        return True
    if (old["drawdown_ladder"] and not new["drawdown_ladder"]) or (old["active_breakdown"] and not new["active_breakdown"]):
        return True
    return any(_looser_off_or_larger(old[name], new[name])
               for name in ("breakdown_multiple", "daily_loss_pct", "vol_breach_multiple"))


async def put_risk(db: AsyncSession, user, sid: Optional[str], deployment_id, data: RiskThresholdsIn,
                   request: Optional[Request]) -> None:
    new = data.model_dump()

    async def plan():
        await locked_deployment(db, deployment_id)
        row = await _get(db, QuantDeploymentRisk, deployment_id, lock=True)
        return row, thresholds_loosened(_risk_values(row), new)

    row = await with_step_up(db, user, sid, plan)
    now = utcnow()
    if row is None:
        row = QuantDeploymentRisk(deployment_id=deployment_id, created_at=now)
        db.add(row)
    for name in RISK_FIELDS:
        setattr(row, name, new[name])
    row.updated_by, row.updated_at = user.id, now
    common.audit(db, user, "deployment.risk_set", request, deployment_id=deployment_id)
    await db.commit()


# --- global limits --------------------------------------------------------------------------------

_GLOBAL_FIELDS = ("total_capital_cap", "max_order_notional", "max_daily_notional", "max_active_deployments",
                  "account_vol_target")


async def put_global(db: AsyncSession, user, sid: Optional[str], data: GlobalLimitsIn,
                     request: Optional[Request]) -> GlobalLimitsOut:
    # The per-deployment route's rule, before any spend: an order cap above the daily cap
    # could never bind.
    if data.max_order_notional > data.max_daily_notional:
        raise unprocessable(common.ORDER_ABOVE_DAILY)

    async def plan():
        row = await global_row(db, lock=True)
        return row, row is not None and any(Decimal(getattr(data, f)) > dec(getattr(row, f)) for f in _GLOBAL_FIELDS)

    row = await with_step_up(db, user, sid, plan)
    now = utcnow()
    if row is None:
        row = QuantGlobalLimits(id=1, created_at=now)
        db.add(row)
    for f in _GLOBAL_FIELDS:
        setattr(row, f, getattr(data, f))
    row.updated_by, row.updated_at = user.id, now
    common.audit(db, user, "global_limits_set", request)
    await db.commit()
    return await global_limits_out(db)


# --- portfolio limits (C2, A10) -------------------------------------------------------------------


def _looser(direction: str, candidate: Optional[Decimal], reference: Optional[Decimal]) -> bool:
    """`candidate` is looser than `reference` (None = no level, which is the loosest)."""
    if reference is None:
        return False
    if candidate is None:
        return True
    return candidate > reference if direction == "max" else candidate < reference


async def portfolio_out(db: AsyncSession) -> PortfolioLimitsOut:
    rows = {r.limit_key: r for r in (await db.execute(
        select(QuantPortfolioRiskLimit).execution_options(populate_existing=True))).scalars()}
    out = []
    for key, soft_d, hard_d, direction in policy.PORTFOLIO_LIMITS:
        row = rows.get(key)
        out.append(PortfolioLimitOut(
            limit_key=key, direction=direction,
            soft=soft_d if row is None else dec(row.soft), hard=hard_d if row is None else dec(row.hard),
            default_soft=None if soft_d is None else float(soft_d), default_hard=None if hard_d is None else float(hard_d),
            is_default=row is None, updated_at=None if row is None else row.updated_at,
        ))
    return PortfolioLimitsOut(limits=out)


async def put_portfolio(db: AsyncSession, user, sid: Optional[str], data: PortfolioLimitsIn,
                        request: Optional[Request]) -> PortfolioLimitsOut:
    """A level left out (None) takes its C2 value; a C2 limit cannot be switched off (A10)."""
    seen: set[str] = set()
    plan: list[tuple[str, Optional[Decimal], Optional[Decimal], str]] = []
    errors: list[dict[str, Any]] = []
    for index, item in enumerate(data.limits):
        if item.limit_key not in policy.PORTFOLIO_LIMIT_INDEX:
            raise unprocessable(common.UNKNOWN_LIMIT)
        if item.limit_key in seen:
            raise unprocessable(common.DUPLICATE_LIMIT)
        seen.add(item.limit_key)
        soft_d, hard_d, direction = policy.PORTFOLIO_LIMIT_INDEX[item.limit_key]
        soft = soft_d if item.soft is None else item.soft
        hard = hard_d if item.hard is None else item.hard
        for level, value in (("soft", soft), ("hard", hard)):
            if value is not None and ((direction == "max" and value <= 0) or (direction == "loss" and value >= 0)):
                sign = "positive" if direction == "max" else "negative"
                errors.append({"type": "value_error", "loc": ["body", "limits", index, level],
                               "msg": f"a {direction} limit must be {sign}"})
        plan.append((item.limit_key, soft, hard, direction))
    if errors:
        raise invalid(errors)
    for key, soft, hard, direction in plan:
        soft_d, hard_d, _ = policy.PORTFOLIO_LIMIT_INDEX[key]
        if _looser(direction, soft, soft_d) or _looser(direction, hard, hard_d):
            raise unprocessable(common.LOOSER_THAN_DEFAULT)
        if soft is not None and hard is not None and _looser(direction, soft, hard):
            raise unprocessable(common.SOFT_LOOSER_THAN_HARD)

    async def stored():
        rows = {r.limit_key: r for r in (await db.execute(
            select(QuantPortfolioRiskLimit).where(QuantPortfolioRiskLimit.limit_key.in_([p[0] for p in plan]))
            .with_for_update().execution_options(populate_existing=True)
        )).scalars()}
        loosened = False
        for key, soft, hard, direction in plan:
            soft_d, hard_d, _ = policy.PORTFOLIO_LIMIT_INDEX[key]
            row = rows.get(key)
            old_soft, old_hard = (soft_d, hard_d) if row is None else (dec(row.soft), dec(row.hard))
            if _looser(direction, soft, old_soft) or _looser(direction, hard, old_hard):
                loosened = True
        return rows, loosened

    rows = await with_step_up(db, user, sid, stored)

    now = utcnow()
    for key, soft, hard, _direction in plan:
        soft_d, hard_d, _ = policy.PORTFOLIO_LIMIT_INDEX[key]
        row = rows.get(key)
        if soft == soft_d and hard == hard_d:
            if row is not None:
                await db.delete(row)  # back to C2: no row
            continue
        if row is None:
            row = QuantPortfolioRiskLimit(limit_key=key, enabled=True, created_at=now)
            db.add(row)
        row.soft, row.hard, row.enabled = soft, hard, True
        row.updated_by, row.updated_at = user.id, now
    common.audit(db, user, "portfolio_limits_set", request, keys=",".join(p[0] for p in plan))
    await db.commit()
    return await portfolio_out(db)


# --- risk budgets (C1) ----------------------------------------------------------------------------


async def budgets_out(db: AsyncSession, stage_of) -> BudgetsOut:
    """Every deployment not stopped, with its override or the default. `stage_of` derives A6's stage."""
    glob = await global_row(db)
    rows = (await db.execute(
        select(QuantDeployment, QuantRiskBudget)
        .outerjoin(QuantRiskBudget, QuantRiskBudget.deployment_id == QuantDeployment.id)
        .where(QuantDeployment.status != "stopped")
        .order_by(QuantDeployment.created_at, QuantDeployment.name)
        .execution_options(populate_existing=True)
    )).all()
    budgets = []
    for deployment, budget in rows:
        budgets.append(BudgetOut(
            deployment_id=deployment.id, deployment_name=deployment.name, stage=await stage_of(db, deployment),
            budget_vol=None if budget is None else dec(budget.budget_vol),
            cluster_override=None if budget is None else budget.cluster_override, is_default=budget is None,
        ))
    return BudgetsOut(account_vol_target=None if glob is None else float(glob.account_vol_target), budgets=budgets)


def budget_needs_step_up(row: Optional[QuantRiskBudget], budget_vol: Optional[Decimal],
                         cluster: Optional[str]) -> bool:
    """Everything but lowering an existing `budget_vol` with the cluster unchanged raises risk
    (a new override, a removal back to the default, a cluster move)."""
    if row is None or row.budget_vol is None or budget_vol is None:
        return True
    return not (budget_vol <= dec(row.budget_vol) and cluster == row.cluster_override)


async def put_budgets(db: AsyncSession, user, sid: Optional[str], data: BudgetsIn, request: Optional[Request],
                      stage_of) -> BudgetsOut:
    ids = [b.deployment_id for b in data.budgets]
    if len(set(ids)) != len(ids):
        raise invalid([{"type": "value_error", "loc": ["body", "budgets"], "msg": "deployment ids must be distinct"}])

    async def plan():
        found = set((await db.execute(
            select(QuantDeployment.id).where(QuantDeployment.id.in_(ids)).with_for_update())).scalars())
        if len(found) != len(ids):
            raise common.not_found()
        rows = {r.deployment_id: r for r in (await db.execute(
            select(QuantRiskBudget).where(QuantRiskBudget.deployment_id.in_(ids))
            .with_for_update().execution_options(populate_existing=True))).scalars()}
        return rows, any(budget_needs_step_up(rows.get(b.deployment_id), b.budget_vol, b.cluster_override)
                         for b in data.budgets)

    rows = await with_step_up(db, user, sid, plan)
    now = utcnow()
    for b in data.budgets:
        row = rows.get(b.deployment_id)
        if b.budget_vol is None and b.cluster_override is None:
            if row is not None:
                await db.delete(row)
            continue
        if row is None:
            row = QuantRiskBudget(deployment_id=b.deployment_id, created_at=now)
            db.add(row)
        row.budget_vol, row.cluster_override = b.budget_vol, b.cluster_override
        row.updated_by, row.updated_at = user.id, now
        common.audit(db, user, "budget_set", request, deployment_id=b.deployment_id)
    await db.commit()
    return await budgets_out(db, stage_of)


# --- the kill switch (CB11) -----------------------------------------------------------------------


async def set_kill_switch(db: AsyncSession, user, sid: Optional[str], data: KillSwitchIn,
                          request: Optional[Request]) -> ControlsOut:
    """Engaging never needs a step-up; releasing an engaged switch always does. A switch found
    released on the re-check after the spend (a concurrent release) is left as it is."""

    async def plan():
        row = await controls_row(db, lock=True)
        return row, not data.engaged and bool(row is not None and row.kill_switch_engaged)

    row = await with_step_up(db, user, sid, plan)
    engaged = bool(row is not None and row.kill_switch_engaged)
    now = utcnow()
    if data.engaged:
        if row is None:
            row = QuantControls(id=1, kill_switch_engaged=False)
            db.add(row)
        if not engaged:
            row.kill_switch_engaged, row.engaged_at, row.engaged_by = True, now, "owner"
        if data.reason is not None or not engaged:
            row.engaged_reason = data.reason
        row.updated_at = now
        common.audit(db, user, "kill_switch.engaged", request)
        await db.commit()
    elif engaged:
        row.kill_switch_engaged, row.released_at, row.released_by, row.updated_at = False, now, user.id, now
        common.audit(db, user, "kill_switch.released", request)
        await db.commit()
    return controls_out(await controls_row(db))
