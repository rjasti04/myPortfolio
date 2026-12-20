"""`/api/quant/*` - Quant, the admin's research and paper-trading desk (ADR-035;
intent §14; spec "PR 3 contract").

One router, two router-level guards in this order: `quant_enabled`, so the
whole surface answers 404 while `QUANT_ENABLED` is off (R43) before any auth is
consulted, then `require_quant` - the admin, or a superuser granted the Quant
permission (ADR-037, amending R42) - so a route added later cannot ship without
it. The role and the permission are read from the live row on every request
(ADR-026).

A Quant superuser gets research access to the owner's one shared workspace:
every read, plus creating and editing deployments, preregistration, shadow,
backtests and the holdout run, each recorded under their own id. Every
trading control keeps a route-level `require_admin` on top: step-up,
activate (its step-up gate is `require_admin`), pause, stop, the deployment
and account limits, risk thresholds, budgets, the kill switch and alert
acknowledgement. A route added later that can move money must take it too.

Step-up (R44, A7): `/activate` always spends a grant (the dependency form,
gated on `require_admin`, R45); the conditional ones - raising a limit or a
budget, loosening a threshold or a portfolio limit, releasing the kill switch,
liquidate-now - are decided and spent by the services after validation and
before the write. `POST /quant/step-up` grants on the caller's session, on the
strict auth rate budget like Hunter's.

Thin handlers: the work is in `server/services/quant/`. No response carries a
secret.
"""

from typing import Literal, Optional
from uuid import UUID

from fastapi import APIRouter, Body, Depends, HTTPException, Query, Request, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from server.auth.dependencies import get_current_session_jti, require_admin, require_permission
from server.auth.permissions import Permission
from server.db.database import get_db
from server.models.user import User
from server.schemas.quant import (
    ActivateIn,
    AlertAckIn,
    AlertOut,
    AlertsOut,
    BacktestOut,
    BacktestRequest,
    BacktestsOut,
    BudgetsIn,
    BrokerCheckIn,
    BudgetsOut,
    CatalogOut,
    ControlsOut,
    DataHealthOut,
    DeploymentCreate,
    DeploymentOut,
    DeploymentPatch,
    DeploymentPreviewOut,
    DeploymentsOut,
    DollarLimitsIn,
    ExposureOut,
    FillsOut,
    GlobalLimitsIn,
    GlobalLimitsOut,
    JobOut,
    JobsOut,
    KillSwitchIn,
    NavOut,
    OrdersOut,
    OverviewOut,
    PauseIn,
    PortfolioLimitsIn,
    PortfolioLimitsOut,
    PreregistrationIn,
    PresetsOut,
    RiskEventsOut,
    RiskThresholdsIn,
    StepUpIn,
    StepUpOut,
    StopIn,
    TemplateKey,
    TickerSearchOut,
    TickerValidateIn,
    TickerValidateOut,
    UniverseCheckIn,
    UniverseCheckOut,
)
from server.services.hunter import step_up as step_up_service
from server.services.hunter.step_up import require_step_up
from server.services.quant import common, deployments, limits, monitoring, presets, research, tickers

SEARCH_CACHE = "private, max-age=3600"


async def quant_enabled() -> None:
    """404 `not_found` while the feature flag is off - read at request time (R43)."""
    if not common.quant_enabled():
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="not_found")


# Cached by `require_permission`, so the router-level guard and a research
# route's `user` parameter are one dependency, resolved once per request.
require_quant = require_permission(Permission.QUANT)

router = APIRouter(prefix="/quant", tags=["Quant"], dependencies=[Depends(quant_enabled), Depends(require_quant)])


# --- step-up, catalog, presets, tickers ---------------------------------------------------------


@router.post("/step-up", response_model=StepUpOut)
async def step_up(
    data: StepUpIn,
    request: Request,
    user: User = Depends(require_admin),
    sid: Optional[str] = Depends(get_current_session_jti),
    db: AsyncSession = Depends(get_db),
):
    return await step_up_service.grant_step_up(
        db, user, data, sid, request, audit_event="quant.step_up.granted", attempt_tag="quant_step_up"
    )


@router.get("/catalog", response_model=CatalogOut)
async def catalog():
    return presets.catalog_out()


@router.get("/presets", response_model=PresetsOut)
async def list_presets():
    return presets.presets_out()


@router.get("/tickers/search", response_model=TickerSearchOut)
async def search_tickers(
    response: Response,
    q: str = Query(..., min_length=1, max_length=16, pattern=r"^[A-Za-z0-9.\-]+$"),
    template: Optional[TemplateKey] = None,
    db: AsyncSession = Depends(get_db),
):
    as_of, results = await tickers.search(db, q, template)
    response.headers["Cache-Control"] = SEARCH_CACHE
    return TickerSearchOut(query=tickers.normalise(q), template=template, as_of=as_of, results=results)


@router.post("/tickers/validate", response_model=TickerValidateOut)
async def validate_tickers(data: TickerValidateIn, db: AsyncSession = Depends(get_db)):
    result = await tickers.validate(db, data.template, data.tickers, data.asset_classes)
    return TickerValidateOut(valid=result.valid, tickers=[tickers.normalise(t) for t in data.tickers],
                             asset_classes=result.asset_classes, issues=result.issues)


@router.post("/tickers/broker-check", response_model=JobOut, status_code=status.HTTP_202_ACCEPTED)
async def broker_check(
    data: BrokerCheckIn, request: Request, response: Response, user: User = Depends(require_quant),
    db: AsyncSession = Depends(get_db),
):
    """R138 (D8): queue the worker's read-only lookup of Alpaca's tradable and fractionable flags
    for these funds, or answer the check already queued or running (200 then, not 202)."""
    job, created = await research.enqueue_broker_check(db, user, data.tickers, request)
    if not created:
        response.status_code = status.HTTP_200_OK
    return job


@router.post("/universe/check", response_model=UniverseCheckOut)
async def check_universe(data: UniverseCheckIn, db: AsyncSession = Depends(get_db)):
    """R136, R137: the wizard's Universe step. The universe judged as Create would judge it -
    blocking refusals first, warnings apart, machine-readable codes and rule families - and, for
    a list preset refused over named tickers only, what using it without them would create.
    Writes nothing."""
    return await deployments.check_universe(db, data)


# --- deployments --------------------------------------------------------------------------------


@router.get("/deployments", response_model=DeploymentsOut)
async def list_deployments(db: AsyncSession = Depends(get_db)):
    return await deployments.list_deployments(db)


@router.post("/deployments", response_model=DeploymentOut, status_code=status.HTTP_201_CREATED)
async def create_deployment(
    data: DeploymentCreate, request: Request, user: User = Depends(require_quant), db: AsyncSession = Depends(get_db)
):
    return await deployments.create(db, user, data, request)


@router.post("/deployments/preview", response_model=DeploymentPreviewOut)
async def preview_deployment(data: DeploymentCreate, db: AsyncSession = Depends(get_db)):
    """R128: the config hash Create would store for this body and the deployment versions that
    already have it. Writes nothing; Create's refusals apply."""
    return await deployments.preview(db, data)


@router.get("/deployments/{deployment_id}", response_model=DeploymentOut)
async def get_deployment(deployment_id: UUID, db: AsyncSession = Depends(get_db)):
    return await deployments.deployment_out(db, deployment_id)


@router.patch("/deployments/{deployment_id}", response_model=DeploymentOut)
async def patch_deployment(
    deployment_id: UUID, data: DeploymentPatch, request: Request, user: User = Depends(require_quant),
    db: AsyncSession = Depends(get_db),
):
    return await deployments.patch(db, user, deployment_id, data, request)


@router.put("/deployments/{deployment_id}/preregistration", response_model=DeploymentOut)
async def put_preregistration(
    deployment_id: UUID, data: PreregistrationIn, request: Request, user: User = Depends(require_quant),
    db: AsyncSession = Depends(get_db),
):
    return await deployments.preregister(db, user, deployment_id, data, request)


@router.put("/deployments/{deployment_id}/limits", response_model=DeploymentOut)
async def put_deployment_limits(
    deployment_id: UUID, data: DollarLimitsIn, request: Request, user: User = Depends(require_admin),
    sid: Optional[str] = Depends(get_current_session_jti), db: AsyncSession = Depends(get_db),
):
    await limits.put_deployment_limits(db, user, sid, deployment_id, data, request)
    return await deployments.deployment_out(db, deployment_id)


@router.put("/deployments/{deployment_id}/risk", response_model=DeploymentOut)
async def put_deployment_risk(
    deployment_id: UUID, data: RiskThresholdsIn, request: Request, user: User = Depends(require_admin),
    sid: Optional[str] = Depends(get_current_session_jti), db: AsyncSession = Depends(get_db),
):
    await limits.put_risk(db, user, sid, deployment_id, data, request)
    return await deployments.deployment_out(db, deployment_id)


@router.post("/deployments/{deployment_id}/shadow", response_model=DeploymentOut)
async def shadow_deployment(
    deployment_id: UUID, request: Request, user: User = Depends(require_quant), db: AsyncSession = Depends(get_db)
):
    return await deployments.shadow(db, user, deployment_id, request)


@router.post("/deployments/{deployment_id}/activate", response_model=DeploymentOut)
async def activate_deployment(
    deployment_id: UUID,
    request: Request,
    data: Optional[ActivateIn] = Body(None),
    user: User = Depends(require_step_up("quant_activate", gate=require_admin)),
    db: AsyncSession = Depends(get_db),
):
    return await deployments.activate(db, user, deployment_id, data or ActivateIn(), request)


@router.post("/deployments/{deployment_id}/pause", response_model=DeploymentOut)
async def pause_deployment(
    deployment_id: UUID, request: Request, data: Optional[PauseIn] = Body(None),
    user: User = Depends(require_admin), db: AsyncSession = Depends(get_db),
):
    return await deployments.pause(db, user, deployment_id, data or PauseIn(), request)


@router.post("/deployments/{deployment_id}/stop", response_model=DeploymentOut)
async def stop_deployment(
    deployment_id: UUID, data: StopIn, request: Request, user: User = Depends(require_admin),
    sid: Optional[str] = Depends(get_current_session_jti), db: AsyncSession = Depends(get_db),
):
    return await deployments.stop(db, user, sid, deployment_id, data, request)


# --- account-wide limits, budgets, kill switch --------------------------------------------------


@router.get("/limits", response_model=GlobalLimitsOut)
async def get_global_limits(db: AsyncSession = Depends(get_db)):
    return await limits.global_limits_out(db)


@router.put("/limits", response_model=GlobalLimitsOut)
async def put_global_limits(
    data: GlobalLimitsIn, request: Request, user: User = Depends(require_admin),
    sid: Optional[str] = Depends(get_current_session_jti), db: AsyncSession = Depends(get_db),
):
    return await limits.put_global(db, user, sid, data, request)


@router.get("/portfolio-limits", response_model=PortfolioLimitsOut)
async def get_portfolio_limits(db: AsyncSession = Depends(get_db)):
    return await limits.portfolio_out(db)


@router.put("/portfolio-limits", response_model=PortfolioLimitsOut)
async def put_portfolio_limits(
    data: PortfolioLimitsIn, request: Request, user: User = Depends(require_admin),
    sid: Optional[str] = Depends(get_current_session_jti), db: AsyncSession = Depends(get_db),
):
    return await limits.put_portfolio(db, user, sid, data, request)


@router.get("/budgets", response_model=BudgetsOut)
async def get_budgets(db: AsyncSession = Depends(get_db)):
    return await limits.budgets_out(db, deployments.stage_of)


@router.put("/budgets", response_model=BudgetsOut)
async def put_budgets(
    data: BudgetsIn, request: Request, user: User = Depends(require_admin),
    sid: Optional[str] = Depends(get_current_session_jti), db: AsyncSession = Depends(get_db),
):
    return await limits.put_budgets(db, user, sid, data, request, deployments.stage_of)


@router.get("/kill-switch", response_model=ControlsOut)
async def get_kill_switch(db: AsyncSession = Depends(get_db)):
    return limits.controls_out(await limits.controls_row(db))


@router.post("/kill-switch", response_model=ControlsOut)
async def set_kill_switch(
    data: KillSwitchIn, request: Request, user: User = Depends(require_admin),
    sid: Optional[str] = Depends(get_current_session_jti), db: AsyncSession = Depends(get_db),
):
    return await limits.set_kill_switch(db, user, sid, data, request)


# --- research -----------------------------------------------------------------------------------


@router.post("/backtests", response_model=JobsOut, status_code=status.HTTP_202_ACCEPTED)
async def request_backtests(
    data: BacktestRequest, request: Request, user: User = Depends(require_quant), db: AsyncSession = Depends(get_db)
):
    return await research.enqueue_backtests(db, user, data, request)


@router.get("/backtests", response_model=BacktestsOut)
async def list_backtests(
    deployment_id: Optional[UUID] = None,
    limit: int = Query(research.LIST_LIMIT_DEFAULT, ge=1, le=research.LIST_LIMIT_MAX),
    db: AsyncSession = Depends(get_db),
):
    return await research.list_runs(db, deployment_id, limit)


@router.get("/backtests/{run_id}", response_model=BacktestOut)
async def get_backtest(run_id: UUID, db: AsyncSession = Depends(get_db)):
    return await research.get_run(db, run_id)


@router.post("/backtests/{run_id}/holdout", response_model=JobOut, status_code=status.HTTP_202_ACCEPTED)
async def request_holdout(
    run_id: UUID, request: Request, user: User = Depends(require_quant), db: AsyncSession = Depends(get_db)
):
    return await research.enqueue_holdout(db, user, run_id, request)


@router.get("/jobs/{job_id}", response_model=JobOut)
async def get_job(job_id: UUID, db: AsyncSession = Depends(get_db)):
    return await research.get_job(db, job_id)


# --- monitoring (PR 4 fills the ledgers) --------------------------------------------------------


@router.get("/overview", response_model=OverviewOut)
async def overview(db: AsyncSession = Depends(get_db)):
    return await monitoring.overview(db)


@router.get("/exposure", response_model=ExposureOut)
async def exposure(db: AsyncSession = Depends(get_db)):
    return await monitoring.exposure(db)


@router.get("/orders", response_model=OrdersOut)
async def orders(db: AsyncSession = Depends(get_db)):
    return await monitoring.orders(db)


@router.get("/fills", response_model=FillsOut)
async def fills(db: AsyncSession = Depends(get_db)):
    return await monitoring.fills(db)


@router.get("/nav", response_model=NavOut)
async def nav(db: AsyncSession = Depends(get_db)):
    return await monitoring.nav(db)


@router.get("/risk-events", response_model=RiskEventsOut)
async def risk_events(
    limit: int = Query(monitoring.LEDGER_LIMIT, ge=1, le=monitoring.LEDGER_LIMIT), db: AsyncSession = Depends(get_db)
):
    return await monitoring.risk_events(db, limit)


@router.get("/data/health", response_model=DataHealthOut)
async def data_health(db: AsyncSession = Depends(get_db)):
    return await monitoring.data_health(db)


@router.get("/alerts", response_model=AlertsOut)
async def list_alerts(state: Literal["open", "all"] = "open", db: AsyncSession = Depends(get_db)):
    return await monitoring.alerts(db, state)


@router.post("/alerts/{alert_id}/ack", response_model=AlertOut)
async def acknowledge_alert(
    alert_id: UUID, request: Request, data: Optional[AlertAckIn] = Body(None),
    user: User = Depends(require_admin), db: AsyncSession = Depends(get_db),
):
    return await monitoring.acknowledge(db, user, alert_id, data or AlertAckIn(), request)
