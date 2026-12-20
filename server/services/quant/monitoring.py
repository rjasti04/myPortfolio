"""Monitoring reads and the alert inbox (intent §11-§12, §14).

Simple bounded reads of what the worker writes. The order, fill, position and
NAV ledgers stay empty until PR 4's trading cycle fills them; the shapes are
final now so the page is built once.
"""

from datetime import datetime
from decimal import Decimal
from typing import Optional

from fastapi import Request
from pydantic import ValidationError
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from server.models.quant import (
    QuantAccountNavDaily,
    QuantAlert,
    QuantDataSnapshot,
    QuantDeployment,
    QuantDeploymentNavDaily,
    QuantFill,
    QuantInstrument,
    QuantOrder,
    QuantRiskEvent,
    QuantVirtualPosition,
    QuantWorkerHeartbeat,
)
from server.quant_worker.data.calendar import MARKET_TZ
from server.schemas.quant import (
    AccountNavPoint,
    AlertAckIn,
    AlertOut,
    AlertsOut,
    DataHealthOut,
    DeploymentNavPoint,
    DeploymentNavSeries,
    ExposureOut,
    FillOut,
    FillsOut,
    HeartbeatOut,
    InstrumentsStatus,
    NavOut,
    OrderOut,
    OrdersOut,
    OverviewOut,
    PositionOut,
    RiskEventOut,
    RiskEventsOut,
    RunningJobOut,
    SnapshotOut,
    TickerExposureOut,
)
from server.services.quant import common, deployments, limits, tickers
from server.services.quant.common import as_utc, conflict, dec, paper_trading_enabled, utcnow

LEDGER_LIMIT = 200
NAV_SESSIONS = 756
SNAPSHOTS_SHOWN = 20
RUNNING_SHOWN = 10
# R148: the most permatickers one latest-snapshot read looks up. The worker keeps five examples
# an issue (`data/snapshots.py` MAX_EXAMPLES); this bounds the IN list whatever the row holds.
TICKERS_LOOKED_UP = 200
RECENT_RISK_EVENTS = 5
ALERTS_LIMIT = 200


def _f(value) -> Optional[float]:
    return None if value is None else float(value)


# --- shared pieces ------------------------------------------------------------------------------


def snapshot_out(row: QuantDataSnapshot, tickers: Optional[dict[str, str]] = None) -> SnapshotOut:
    issues = row.issues
    count = len(issues) if isinstance(issues, (list, dict)) else 0
    return SnapshotOut(id=row.id, kind=row.kind, session_date=row.session_date, status=row.status, issue_count=count,
                       row_counts=row.row_counts if isinstance(row.row_counts, dict) else None, issues=issues,
                       created_at=row.created_at, tickers=tickers or {})


def _example_permatickers(issues) -> set[int]:
    """R148: the permaticker each issue example opens with - the worker's examples are
    `[permaticker, ...]` rows (`data/snapshots.py`), or bare permatickers for held symbols."""
    found: set[int] = set()
    for item in issues if isinstance(issues, list) else []:
        examples = item.get("examples") if isinstance(item, dict) else None
        for example in examples if isinstance(examples, list) else []:
            first = example[0] if isinstance(example, list) and example else example
            if isinstance(first, int) and not isinstance(first, bool) and 0 < first < 2**63:
                found.add(first)
                if len(found) >= TICKERS_LOOKED_UP:
                    return found
    return found


async def latest_snapshot_out(db: AsyncSession, row: QuantDataSnapshot) -> SnapshotOut:
    """The latest snapshot with its examples' tickers (R148): one bounded read of `instruments`."""
    ids = _example_permatickers(row.issues)
    names = {}
    if ids:
        names = {str(p): t for p, t in (await db.execute(
            select(QuantInstrument.permaticker, QuantInstrument.ticker).where(QuantInstrument.permaticker.in_(ids))
        )).all()}
    return snapshot_out(row, names)


async def latest_snapshot(db: AsyncSession) -> Optional[QuantDataSnapshot]:
    return (await db.execute(
        select(QuantDataSnapshot).order_by(QuantDataSnapshot.session_date.desc(), QuantDataSnapshot.created_at.desc())
        .limit(1)
    )).scalar_one_or_none()


async def heartbeat(db: AsyncSession) -> Optional[HeartbeatOut]:
    row = (await db.execute(
        select(QuantWorkerHeartbeat).order_by(QuantWorkerHeartbeat.beat_at.desc()).limit(1)
        .execution_options(populate_existing=True)
    )).scalar_one_or_none()
    if row is None:
        return None
    age = max(0.0, (utcnow() - as_utc(row.beat_at)).total_seconds())
    return HeartbeatOut(worker_id=row.worker_id, beat_at=row.beat_at, age_seconds=age,
                        current_job_id=row.current_job_id, code_version=row.code_version,
                        running=_running(row.state))


def _running(state) -> list[RunningJobOut]:
    """R149: the jobs the worker listed at its last beat (`jobs.WorkerState.state`), in its order;
    an entry that does not read as one is skipped rather than failing the page."""
    jobs = state.get("jobs") if isinstance(state, dict) else None
    out: list[RunningJobOut] = []
    # Only the first RUNNING_SHOWN entries are read, so a row of any size costs ten validations.
    for item in jobs[:RUNNING_SHOWN] if isinstance(jobs, list) else []:
        if not isinstance(item, dict):
            continue
        try:
            out.append(RunningJobOut(**{k: item.get(k) for k in ("id", "kind", "deployment_id", "deployment_name",
                                                               "started_at")}))
        except ValidationError:
            continue
    return out


def risk_event_out(row: QuantRiskEvent) -> RiskEventOut:
    return RiskEventOut(id=row.id, deployment_id=row.deployment_id, scope=row.scope, kind=row.kind, action=row.action,
                        detail=row.detail, session_date=row.session_date, occurred_at=row.occurred_at,
                        decision=row.decision, decided_at=row.decided_at)


def alert_out(row: QuantAlert) -> AlertOut:
    return AlertOut(id=row.id, severity=row.severity, kind=row.kind, source=row.source,
                    deployment_id=row.deployment_id, title=row.title, detail=row.detail,
                    first_seen_at=row.first_seen_at, last_seen_at=row.last_seen_at,
                    occurrences=int(row.occurrences or 1), acknowledged_at=row.acknowledged_at, note=row.note)


async def _names(db: AsyncSession) -> dict:
    return dict((await db.execute(select(QuantDeployment.id, QuantDeployment.name))).all())


# --- overview -----------------------------------------------------------------------------------


async def overview(db: AsyncSession) -> OverviewOut:
    allocated, active = await limits.committed(db)
    rows = (await db.execute(
        select(QuantDeployment).order_by(QuantDeployment.created_at, QuantDeployment.name)
        .execution_options(populate_existing=True)
    )).scalars().all()
    nav = (await db.execute(
        select(QuantAccountNavDaily).order_by(QuantAccountNavDaily.session_date.desc()).limit(1)
    )).scalar_one_or_none()
    # The New York session date the worker stamps on each fill, not the UTC date, which
    # turns over at 19:00 or 20:00 ET (R86).
    today = datetime.now(MARKET_TZ).date()
    traded = await db.scalar(
        select(func.coalesce(func.sum(QuantFill.quantity * QuantFill.price), 0)).where(QuantFill.session_date == today))
    open_alerts = await db.scalar(select(func.count()).select_from(QuantAlert).where(QuantAlert.acknowledged_at.is_(None)))
    open_p1 = await db.scalar(select(func.count()).select_from(QuantAlert).where(
        QuantAlert.acknowledged_at.is_(None), QuantAlert.severity == "P1"))
    events = (await db.execute(
        select(QuantRiskEvent).order_by(QuantRiskEvent.occurred_at.desc()).limit(RECENT_RISK_EVENTS)
    )).scalars().all()
    snapshot = await latest_snapshot(db)
    return OverviewOut(
        controls=limits.controls_out(await limits.controls_row(db)), paper_trading_enabled=paper_trading_enabled(),
        global_limits=limits.global_row_out(await limits.global_row(db)), allocated_total=allocated,
        active_deployments=active, deployments=[await deployments.summary(db, d) for d in rows],
        equity=None if nav is None else dec(nav.equity), equity_date=None if nav is None else nav.session_date,
        traded_today=dec(traded) or Decimal("0"), open_alerts=int(open_alerts or 0), open_p1_alerts=int(open_p1 or 0),
        recent_risk_events=[risk_event_out(e) for e in events], heartbeat=await heartbeat(db),
        # The status card prints no issue examples, so the Overview skips the tickers read.
        latest_snapshot=None if snapshot is None else snapshot_out(snapshot),
    )


# --- ledgers ------------------------------------------------------------------------------------


async def exposure(db: AsyncSession) -> ExposureOut:
    names = await _names(db)
    rows = (await db.execute(
        select(QuantVirtualPosition).where(QuantVirtualPosition.quantity != 0)
        .order_by(QuantVirtualPosition.deployment_id, QuantVirtualPosition.permaticker)
    )).scalars().all()
    positions, netted = [], {}
    for row in rows:
        positions.append(PositionOut(
            deployment_id=row.deployment_id, deployment_name=names.get(row.deployment_id, ""),
            permaticker=int(row.permaticker), symbol=row.symbol, quantity=float(row.quantity),
            avg_cost=_f(row.avg_cost), cost_basis=float(row.cost_basis or 0),
        ))
        entry = netted.setdefault(int(row.permaticker), {"symbol": row.symbol, "quantity": 0.0, "cost_basis": 0.0,
                                                         "deployments": 0})
        entry["quantity"] += float(row.quantity)
        entry["cost_basis"] += float(row.cost_basis or 0)
        entry["deployments"] += 1
    by_ticker = sorted(
        (TickerExposureOut(permaticker=p, **v) for p, v in netted.items()),
        key=lambda t: (-abs(t.cost_basis), t.symbol),
    )
    return ExposureOut(positions=positions, by_ticker=by_ticker)


async def orders(db: AsyncSession) -> OrdersOut:
    rows = (await db.execute(select(QuantOrder).order_by(QuantOrder.created_at.desc()).limit(LEDGER_LIMIT))).scalars()
    return OrdersOut(orders=[OrderOut(
        id=r.id, cycle_id=r.cycle_id, client_order_id=r.client_order_id, permaticker=int(r.permaticker),
        symbol=r.symbol, side=r.side, order_type=r.order_type, time_in_force=r.time_in_force, intent=r.intent,
        quantity=float(r.quantity), limit_price=_f(r.limit_price), notional=_f(r.notional), status=r.status,
        filled_quantity=float(r.filled_quantity or 0), avg_fill_price=_f(r.avg_fill_price),
        submitted_at=r.submitted_at, created_at=r.created_at,
    ) for r in rows])


async def fills(db: AsyncSession) -> FillsOut:
    rows = (await db.execute(select(QuantFill).order_by(QuantFill.filled_at.desc()).limit(LEDGER_LIMIT))).scalars()
    return FillsOut(fills=[FillOut(
        id=r.id, order_id=r.order_id, source=r.source, permaticker=int(r.permaticker), symbol=r.symbol, side=r.side,
        quantity=float(r.quantity), price=float(r.price), filled_at=r.filled_at, session_date=r.session_date,
    ) for r in rows])


async def nav(db: AsyncSession) -> NavOut:
    account = (await db.execute(
        select(QuantAccountNavDaily).order_by(QuantAccountNavDaily.session_date.desc()).limit(NAV_SESSIONS)
    )).scalars().all()
    names = await _names(db)
    series = []
    for deployment_id, name in sorted(names.items(), key=lambda kv: kv[1]):
        points = (await db.execute(
            select(QuantDeploymentNavDaily).where(QuantDeploymentNavDaily.deployment_id == deployment_id)
            .order_by(QuantDeploymentNavDaily.session_date.desc()).limit(NAV_SESSIONS)
        )).scalars().all()
        if not points:
            continue
        series.append(DeploymentNavSeries(deployment_id=deployment_id, deployment_name=name, points=[
            DeploymentNavPoint(session_date=p.session_date, nav=float(p.nav), gross_exposure=float(p.gross_exposure),
                               daily_return=p.daily_return, drawdown=p.drawdown, risk_scale=p.risk_scale,
                               risk_budget_use=p.risk_budget_use)
            for p in reversed(points)]))
    return NavOut(account=[
        AccountNavPoint(session_date=a.session_date, equity=float(a.equity), cash=float(a.cash),
                        gross_exposure=float(a.gross_exposure), daily_return=a.daily_return, drawdown=a.drawdown)
        for a in reversed(account)], deployments=series)


async def risk_events(db: AsyncSession, limit: int = LEDGER_LIMIT) -> RiskEventsOut:
    rows = (await db.execute(
        select(QuantRiskEvent).order_by(QuantRiskEvent.occurred_at.desc()).limit(min(max(limit, 1), LEDGER_LIMIT))
    )).scalars()
    return RiskEventsOut(events=[risk_event_out(r) for r in rows])


async def data_health(db: AsyncSession) -> DataHealthOut:
    snapshots = (await db.execute(
        select(QuantDataSnapshot).order_by(QuantDataSnapshot.session_date.desc(), QuantDataSnapshot.created_at.desc())
        .limit(SNAPSHOTS_SHOWN)
    )).scalars().all()
    count = await db.scalar(select(func.count()).select_from(QuantInstrument))
    return DataHealthOut(
        latest=await latest_snapshot_out(db, snapshots[0]) if snapshots else None,
        snapshots=[snapshot_out(s) for s in snapshots],
        heartbeat=await heartbeat(db),
        instruments=InstrumentsStatus(count=int(count or 0), as_of=await tickers.reference_as_of(db)),
    )


# --- alerts -------------------------------------------------------------------------------------


async def alerts(db: AsyncSession, state: str = "open") -> AlertsOut:
    statement = select(QuantAlert).execution_options(populate_existing=True)
    if state == "open":
        statement = statement.where(QuantAlert.acknowledged_at.is_(None))
    rows = (await db.execute(
        statement.order_by(QuantAlert.last_seen_at.desc(), QuantAlert.id).limit(ALERTS_LIMIT))).scalars()
    open_count = await db.scalar(select(func.count()).select_from(QuantAlert).where(QuantAlert.acknowledged_at.is_(None)))
    return AlertsOut(alerts=[alert_out(r) for r in rows], open_count=int(open_count or 0))


async def acknowledge(db: AsyncSession, user, alert_id, data: AlertAckIn, request: Optional[Request]) -> AlertOut:
    row = await db.get(QuantAlert, alert_id)
    if row is None:
        raise common.not_found()
    if row.acknowledged_at is not None:
        raise conflict(common.ALREADY_ACKNOWLEDGED)
    now = utcnow()
    row.acknowledged_at, row.acknowledged_by, row.note, row.updated_at = now, user.id, data.note, now
    common.audit(db, user, "alert.acknowledged", request, alert_id=row.id)
    await db.commit()
    row = (await db.execute(
        select(QuantAlert).where(QuantAlert.id == alert_id).execution_options(populate_existing=True))).scalar_one()
    return alert_out(row)
