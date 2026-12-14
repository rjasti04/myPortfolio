"""What a cycle reads, and the writes that change a deployment or the kill switch.

Reads (all SELECT, R2): the running deployments - `shadow`, `paper`, and
`paused` (a paused deployment holds its positions and keeps its risk exits) -
with their active version, `deployment_limits`, `deployment_risk`,
`risk_budgets` and funding (`allocated_capital` + Σ `capital_movements`
effective by the session, Q4); `global_limits`; `portfolio_risk_limits`;
`controls` (a missing row reads as the kill switch engaged, `controls_missing`;
the worker never inserts it; `api_paper_armed`, the API's half of the paper
gate, reads false when unset, R95, and counts only while `api_armed_at` is within
`API_ARMING_LEASE` of the worker's clock, R111 - a stopped API stops refreshing it,
so the worker disarms within five minutes); the latest data snapshot; the paper sub-ledgers
(`virtual_positions`, `position_risk_state`); `instruments`.

Writes, each inside the `quant_worker` grants:

- `update_state`: `deployments.state` and `updated_at` only. The worker merges
  its own keys (`WORKER_STATE_KEYS`: strategy, risk, paper, carry, shadow) into
  the row as it stands and never writes `ramp` or `stop` (A9);
- `pause`: `status` -> `paused` from `shadow` or `paper` only, with the pause
  columns (the guard trigger allows nothing else);
- `engage_kill_switch`: the engage columns, false -> true only. The worker
  never releases it (R66).
"""

from __future__ import annotations

import datetime as dt
import uuid
from dataclasses import dataclass, field
from decimal import Decimal
from typing import Any, Iterable, Mapping, Optional

from sqlalchemy import and_, func, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from server.models.quant import (
    QuantCapitalMovement,
    QuantControls,
    QuantDataSnapshot,
    QuantDeployment,
    QuantDeploymentLimits,
    QuantDeploymentRisk,
    QuantDeploymentVersion,
    QuantGlobalLimits,
    QuantInstrument,
    QuantPortfolioRiskLimit,
    QuantPositionRiskState,
    QuantRiskBudget,
    QuantVirtualPosition,
)
from server.quant_worker.broker import factory as broker_factory
from server.quant_worker.engine.research import VersionInfo

RUNNING_STATUSES = ("shadow", "paper", "paused")
WORKER_STATE_KEYS = ("strategy", "risk", "paper", "carry", "shadow")
WORKER = "worker"
# How long the API's arming holds after `api_armed_at` (R111). The API refreshes it every
# minute (`server.services.quant.limits.ARMING_REFRESH_SECONDS`; its ARMING_LEASE_SECONDS
# is this same value), so a restart does not disarm, and a stopped API disarms in five.
API_ARMING_LEASE = dt.timedelta(minutes=5)
# How far ahead of the worker's clock `api_armed_at` may be and still count: the API's clock is
# not checked against anything, so a lease dated in the future earns only this much slack.
API_ARMING_SKEW = dt.timedelta(seconds=60)
ZERO = Decimal(0)

# The `deployment_risk` columns `alloc.risk.thresholds_from_settings` reads.
RISK_SETTING_COLUMNS = (
    "stop_loss_pct", "trailing_stop_kind", "trailing_stop_value", "reentry_cooldown_sessions",
    "losing_stop_cooldown_sessions", "stop_check", "drawdown_ladder", "active_breakdown", "breakdown_multiple",
    "daily_loss_pct", "vol_breach_multiple",
)


def dec(value: Any) -> Decimal:
    """A Decimal from a DB numeric, a float (its shortest repr), an int or a string."""
    if value is None:
        return ZERO
    if isinstance(value, Decimal):
        return value
    if isinstance(value, float):
        return Decimal(repr(value))
    return Decimal(str(value))


def opt_float(value: Any) -> Optional[float]:
    return None if value is None else float(value)


@dataclass(frozen=True)
class DeploymentLimitsRow:
    allocated_capital: float
    max_order: float
    max_daily: float
    max_position: float


@dataclass(frozen=True)
class GlobalLimitsRow:
    total_capital_cap: float
    max_order: float
    max_daily: float
    max_active_deployments: int
    account_vol_target: float


@dataclass(frozen=True)
class LimitRowView:
    """A `portfolio_risk_limits` row as `portfolio.LimitTable.from_policy` reads it."""

    soft: Optional[float]
    hard: Optional[float]
    enabled: bool = True


@dataclass
class Deployment:
    id: uuid.UUID
    name: str
    template: str
    status: str
    mode: str
    schedule: str
    universe_kind: str
    universe_preset: Optional[str]
    state: dict[str, Any]
    version: Optional[VersionInfo]
    limits: Optional[DeploymentLimitsRow]
    risk_settings: dict[str, Any]
    budget_vol: Optional[float]
    cluster_override: Optional[str]
    funding: Decimal
    activation_backtest_run_id: Optional[uuid.UUID]

    @property
    def in_paper_book(self) -> bool:
        return broker_factory.in_paper_book({"status": self.status, "mode": self.mode})

    @property
    def trading(self) -> bool:
        """Takes new targets: `status = paper`. A paused paper deployment only exits."""
        return self.status == "paper"

    @property
    def stop_check(self) -> str:
        return str(self.risk_settings.get("stop_check") or "close")

    def worker_state(self, key: str) -> dict[str, Any]:
        value = (self.state or {}).get(key)
        return dict(value) if isinstance(value, Mapping) else {}


@dataclass
class LedgerPosition:
    deployment_id: uuid.UUID
    permaticker: int
    symbol: str
    qty: Decimal
    avg_cost: Optional[Decimal]
    cost_basis: Decimal
    exists: bool = True  # a row is in `virtual_positions`


@dataclass
class RiskRow:
    deployment_id: uuid.UUID
    permaticker: int
    entry_price: Optional[Decimal] = None
    high_water_price: Optional[Decimal] = None
    stop_price: Optional[Decimal] = None
    trailing_stop_price: Optional[Decimal] = None
    entered_on: Optional[dt.date] = None
    last_stop_on: Optional[dt.date] = None
    cooldown_until: Optional[dt.date] = None
    split_factor: Decimal = Decimal(1)
    exists: bool = True


@dataclass(frozen=True)
class SnapshotRow:
    id: uuid.UUID
    session_date: dt.date
    status: str


@dataclass(frozen=True)
class InstrumentRow:
    permaticker: int
    ticker: str
    fractionable: bool
    tradable: Optional[bool]


@dataclass
class Context:
    session_date: dt.date
    snapshot: Optional[SnapshotRow]
    deployments: list[Deployment]
    global_limits: Optional[GlobalLimitsRow]
    portfolio_limits: dict[str, LimitRowView]
    kill_switch: bool
    kill_engaged_at: Optional[dt.datetime]
    controls_missing: bool = False  # no `controls` row: read as engaged (fail closed), never inserted
    api_paper_armed: bool = False  # the API's half of the paper gate (R95) within its lease (R111)
    api_arming_lapsed: bool = False  # the API armed it, but `api_armed_at` is past the lease (R111)
    ledger: dict[tuple[uuid.UUID, int], LedgerPosition] = field(default_factory=dict)
    risk_rows: dict[tuple[uuid.UUID, int], RiskRow] = field(default_factory=dict)
    instruments: dict[int, InstrumentRow] = field(default_factory=dict)

    @property
    def paper_book(self) -> list[Deployment]:
        return [d for d in self.deployments if d.in_paper_book]

    def deployment(self, deployment_id) -> Deployment:
        for d in self.deployments:
            if d.id == deployment_id:
                return d
        raise KeyError(deployment_id)

    def frozen(self) -> dict[int, dict[str, Any]]:
        """Every frozen permaticker (a union over the running deployments' `state.risk.frozen`)."""
        out: dict[int, dict[str, Any]] = {}
        for d in self.deployments:
            for key, info in (d.worker_state("risk").get("frozen") or {}).items():
                out.setdefault(int(key), dict(info) if isinstance(info, Mapping) else {})
        return out

    def held(self, deployment_id) -> dict[int, LedgerPosition]:
        return {p: pos for (d, p), pos in self.ledger.items() if d == deployment_id and pos.qty != 0}

    def book_qty(self) -> dict[int, Decimal]:
        """Σ paper sub-ledger shares per permaticker (the reconciliation's ledger side)."""
        paper = {d.id for d in self.paper_book}
        out: dict[int, Decimal] = {}
        for (d, p), pos in self.ledger.items():
            if d in paper and pos.qty != 0:
                out[p] = out.get(p, ZERO) + pos.qty
        return out

    def symbol_of(self, permaticker: int) -> Optional[str]:
        inst = self.instruments.get(permaticker)
        if inst is not None:
            return inst.ticker
        for (_, p), pos in self.ledger.items():
            if p == permaticker:
                return pos.symbol
        return None


async def latest_snapshot(session: AsyncSession) -> Optional[SnapshotRow]:
    row = (await session.execute(
        select(QuantDataSnapshot.id, QuantDataSnapshot.session_date, QuantDataSnapshot.status)
        .order_by(QuantDataSnapshot.session_date.desc(), QuantDataSnapshot.created_at.desc())
        .limit(1)
    )).first()
    return None if row is None else SnapshotRow(row.id, row.session_date, row.status)


def _version_info(version: QuantDeploymentVersion, deployment: QuantDeployment) -> VersionInfo:
    tickers = version.tickers if isinstance(version.tickers, list) else []
    return VersionInfo(
        id=version.id, deployment_id=deployment.id, version=version.version, template=deployment.template,
        name=deployment.name, universe_kind=deployment.universe_kind, universe_preset=deployment.universe_preset,
        params=dict(version.params or {}), tickers=tuple(str(t) for t in tickers), universe=version.universe,
        config_hash=version.config_hash, offline_trials=int(version.offline_trials or 0),
        preregistration=version.preregistration,
    )


def api_arming(controls: Any, now: dt.datetime) -> tuple[bool, bool]:
    """(armed, lapsed) from a `controls` row (R95, R111): armed only when `api_paper_armed`
    is true and `api_armed_at` is at most `API_ARMING_LEASE` behind `now` and at most
    `API_ARMING_SKEW` ahead of it (a lease dated far ahead cannot outlive a stopped API);
    lapsed when it was armed but is not fresh. No row, false or NULL: (False, False)."""
    if controls is None or not controls.api_paper_armed:
        return False, False
    at = controls.api_armed_at
    if at is None:
        return False, True
    if at.tzinfo is None:
        at = at.replace(tzinfo=dt.timezone.utc)
    fresh = -API_ARMING_SKEW <= now - at <= API_ARMING_LEASE
    return fresh, not fresh


async def load_context(session: AsyncSession, session_date: dt.date, *,
                       now: Optional[dt.datetime] = None) -> Context:
    deployments_rows = (await session.execute(
        select(QuantDeployment).where(QuantDeployment.status.in_(RUNNING_STATUSES)).order_by(QuantDeployment.name)
    )).scalars().all()
    ids = [d.id for d in deployments_rows]
    versions: dict[uuid.UUID, QuantDeploymentVersion] = {}
    limits: dict[uuid.UUID, QuantDeploymentLimits] = {}
    risks: dict[uuid.UUID, QuantDeploymentRisk] = {}
    budgets: dict[uuid.UUID, QuantRiskBudget] = {}
    moved: dict[uuid.UUID, Decimal] = {}
    if ids:
        pairs = [(d.id, d.active_version) for d in deployments_rows if d.active_version is not None]
        if pairs:
            rows = (await session.execute(select(QuantDeploymentVersion).where(or_(*[
                and_(QuantDeploymentVersion.deployment_id == did, QuantDeploymentVersion.version == ver)
                for did, ver in pairs
            ])))).scalars().all()
            versions = {v.deployment_id: v for v in rows}
        limits = {r.deployment_id: r for r in (await session.execute(
            select(QuantDeploymentLimits).where(QuantDeploymentLimits.deployment_id.in_(ids)))).scalars()}
        risks = {r.deployment_id: r for r in (await session.execute(
            select(QuantDeploymentRisk).where(QuantDeploymentRisk.deployment_id.in_(ids)))).scalars()}
        budgets = {r.deployment_id: r for r in (await session.execute(
            select(QuantRiskBudget).where(QuantRiskBudget.deployment_id.in_(ids)))).scalars()}
        moved = {row[0]: dec(row[1]) for row in (await session.execute(
            select(QuantCapitalMovement.deployment_id, func.sum(QuantCapitalMovement.amount))
            .where(QuantCapitalMovement.deployment_id.in_(ids), QuantCapitalMovement.effective_date <= session_date)
            .group_by(QuantCapitalMovement.deployment_id)
        )).all()}

    deployments = []
    for row in deployments_rows:
        lim = limits.get(row.id)
        risk_row = risks.get(row.id)
        budget = budgets.get(row.id)
        settings = {} if risk_row is None else {c: getattr(risk_row, c) for c in RISK_SETTING_COLUMNS}
        version = versions.get(row.id)
        deployments.append(Deployment(
            id=row.id, name=row.name, template=row.template, status=row.status, mode=row.mode,
            schedule=row.schedule, universe_kind=row.universe_kind, universe_preset=row.universe_preset,
            state=dict(row.state or {}), version=None if version is None else _version_info(version, row),
            limits=None if lim is None else DeploymentLimitsRow(
                float(lim.allocated_capital), float(lim.max_order_notional), float(lim.max_daily_notional),
                float(lim.max_position_notional)),
            risk_settings=settings,
            budget_vol=None if budget is None else opt_float(budget.budget_vol),
            cluster_override=None if budget is None else budget.cluster_override,
            funding=(ZERO if lim is None else dec(lim.allocated_capital)) + moved.get(row.id, ZERO),
            activation_backtest_run_id=row.activation_backtest_run_id,
        ))

    glob = await session.get(QuantGlobalLimits, 1)
    controls = await session.get(QuantControls, 1)
    armed, lapsed = api_arming(controls, now or dt.datetime.now(dt.timezone.utc))
    plimits = {r.limit_key: LimitRowView(opt_float(r.soft), opt_float(r.hard), bool(r.enabled))
               for r in (await session.execute(select(QuantPortfolioRiskLimit))).scalars()}
    ctx = Context(
        session_date=session_date,
        snapshot=await latest_snapshot(session),
        deployments=deployments,
        global_limits=None if glob is None else GlobalLimitsRow(
            float(glob.total_capital_cap), float(glob.max_order_notional), float(glob.max_daily_notional),
            int(glob.max_active_deployments), float(glob.account_vol_target)),
        portfolio_limits=plimits,
        kill_switch=bool(controls is None or controls.kill_switch_engaged),
        kill_engaged_at=None if controls is None else controls.engaged_at,
        controls_missing=controls is None,
        api_paper_armed=armed,
        api_arming_lapsed=lapsed,
    )
    await load_ledger(session, ctx)
    return ctx


async def load_ledger(session: AsyncSession, ctx: Context) -> None:
    """(Re)read the paper sub-ledgers and their risk rows, and the instruments they name."""
    paper = [d.id for d in ctx.paper_book]
    ctx.ledger, ctx.risk_rows = {}, {}
    if paper:
        for vp in (await session.execute(
            select(QuantVirtualPosition).where(QuantVirtualPosition.deployment_id.in_(paper))
        )).scalars():
            ctx.ledger[(vp.deployment_id, int(vp.permaticker))] = LedgerPosition(
                vp.deployment_id, int(vp.permaticker), vp.symbol, dec(vp.quantity),
                None if vp.avg_cost is None else dec(vp.avg_cost), dec(vp.cost_basis))
        for r in (await session.execute(
            select(QuantPositionRiskState).where(QuantPositionRiskState.deployment_id.in_(paper))
        )).scalars():
            ctx.risk_rows[(r.deployment_id, int(r.permaticker))] = RiskRow(
                r.deployment_id, int(r.permaticker),
                *(None if getattr(r, c) is None else dec(getattr(r, c))
                  for c in ("entry_price", "high_water_price", "stop_price", "trailing_stop_price")),
                entered_on=r.entered_on, last_stop_on=r.last_stop_on, cooldown_until=r.cooldown_until,
                split_factor=dec(r.split_factor or 1))
    await load_instruments(session, ctx, {p for (_, p) in ctx.ledger})


async def load_instruments(session: AsyncSession, ctx: Context, permatickers: Iterable[int]) -> None:
    wanted = sorted({int(p) for p in permatickers} - set(ctx.instruments))
    if not wanted:
        return
    for row in (await session.execute(select(QuantInstrument).where(QuantInstrument.permaticker.in_(wanted)))).scalars():
        ctx.instruments[int(row.permaticker)] = InstrumentRow(
            int(row.permaticker), row.ticker, bool(row.alpaca_fractionable), row.alpaca_tradable)


# --- writes ------------------------------------------------------------------------------------------------------


async def update_state(session: AsyncSession, deployment: Deployment, changes: Mapping[str, Any]) -> None:
    """Merge the worker's keys into `deployments.state` as it stands now (the caller commits).

    Re-read under the row lock so an owner write (the ramp, a stop) between the
    cycle's read and this write is kept, not overwritten."""
    bad = set(changes) - set(WORKER_STATE_KEYS)
    if bad:
        raise ValueError(f"the worker does not write state keys {sorted(bad)}")
    current = await session.scalar(
        select(QuantDeployment.state).where(QuantDeployment.id == deployment.id).with_for_update()
    )
    merged = dict(current or {})
    merged.update(changes)
    await session.execute(
        update(QuantDeployment).where(QuantDeployment.id == deployment.id).values(state=merged)
        .execution_options(synchronize_session=False)
    )
    deployment.state = merged


async def pause(session: AsyncSession, deployment: Deployment, reason: str, now: dt.datetime) -> bool:
    """`paused` by the worker with a fixed reason; only from `shadow` or `paper`. True if it changed."""
    outcome = await session.execute(
        update(QuantDeployment)
        .where(QuantDeployment.id == deployment.id, QuantDeployment.status.in_(("shadow", "paper")))
        .values(status="paused", paused_at=now, paused_by=WORKER, pause_reason=reason[:500])
        .execution_options(synchronize_session=False)
    )
    if outcome.rowcount:
        deployment.status = "paused"
        return True
    return False


async def engage_kill_switch(session: AsyncSession, reason: str, now: dt.datetime) -> bool:
    """Engage the kill switch (false -> true only). True if this call engaged it."""
    outcome = await session.execute(
        update(QuantControls)
        .where(QuantControls.id == 1, QuantControls.kill_switch_engaged.is_(False))
        .values(kill_switch_engaged=True, engaged_at=now, engaged_by=WORKER, engaged_reason=reason[:500])
        .execution_options(synchronize_session=False)
    )
    return bool(outcome.rowcount)
