"""`/api/hunter/*` - Hunter Phase 3 resume experiments and retargeting: A/B tests between master
resumes, their results, and the periodic retargeting suggestions (spec §2.1b;
R105-R108).

Every route on `router` requires `require_hunter`, set once on the router
exactly as in `hunter_routes.py`, so a route added later cannot ship without
it; `main.py` mounts it under `/api` and at the root like every router.

Every suggestion is a deterministic rule over the user's own outcomes; no
route here calls Bedrock.
"""

from uuid import UUID

from fastapi import APIRouter, Depends, Response
from sqlalchemy.ext.asyncio import AsyncSession

from server.auth.dependencies import require_permission
from server.auth.permissions import Permission
from server.db.database import get_db
from server.models.user import User
from server.schemas.hunter_insights import (
    DismissIn,
    ExperimentIn,
    ExperimentOut,
    ExperimentsOut,
    ExperimentStopIn,
    RetargetReportOut,
)
from server.services.hunter import retarget as retarget_service
from server.services.hunter import variants as variants_service

# The Hunter permission (ADR-037). `require_permission` is cached, so this is
# the same dependency object in every Hunter router and in `require_step_up`.
require_hunter = require_permission(Permission.HUNTER)
router = APIRouter(prefix="/hunter", tags=["Hunter"], dependencies=[Depends(require_hunter)])


@router.get("/experiments", response_model=ExperimentsOut)
async def list_experiments(
    response: Response, user: User = Depends(require_hunter), db: AsyncSession = Depends(get_db)
):
    """Newest first, each with its results (R105, R107)."""
    response.headers["Cache-Control"] = "no-store"
    return await variants_service.list_experiments(db, user)


@router.post("/experiments", response_model=ExperimentOut, status_code=201)
async def create_experiment(
    data: ExperimentIn, user: User = Depends(require_hunter), db: AsyncSession = Depends(get_db)
):
    """409 `experiment_active` while one runs; 422 `invalid_variant` unless two
    or three distinct, owned, unarchived masters."""
    return await variants_service.create(db, user, data)


@router.get("/experiments/{experiment_id}", response_model=ExperimentOut)
async def get_experiment(
    experiment_id: UUID, response: Response, user: User = Depends(require_hunter),
    db: AsyncSession = Depends(get_db),
):
    response.headers["Cache-Control"] = "no-store"
    return await variants_service.get_experiment(db, user, experiment_id)


@router.post("/experiments/{experiment_id}/stop", response_model=ExperimentOut)
async def stop_experiment(
    experiment_id: UUID, data: ExperimentStopIn, user: User = Depends(require_hunter),
    db: AsyncSession = Depends(get_db),
):
    """Adopting needs verdict `leader` (409 `no_winner`) and activates it."""
    return await variants_service.stop(db, user, experiment_id, data)


@router.get("/insights/retargeting", response_model=RetargetReportOut)
async def retargeting(
    response: Response, user: User = Depends(require_hunter), db: AsyncSession = Depends(get_db)
):
    """The newest report, generated first when it is a period old (R108)."""
    response.headers["Cache-Control"] = "no-store"
    return await retarget_service.current(db, user)


@router.post("/insights/retargeting/{report_id}/dismiss", response_model=RetargetReportOut)
async def dismiss_suggestion(
    report_id: UUID, data: DismissIn, user: User = Depends(require_hunter), db: AsyncSession = Depends(get_db)
):
    return await retarget_service.dismiss(db, user, report_id, data.suggestion_id)
