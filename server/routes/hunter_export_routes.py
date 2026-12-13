"""`/api/hunter/*` - Hunter Phase 2 exports and follow-ups: the CSV/XLSX download and the
follow-up reminders (spec §2.1a; R81, R83).

Every route on `router` requires `require_hunter`, set once on the router
exactly as in `hunter_routes.py`, so a route added later cannot ship without
it; `main.py` mounts it under `/api` and at the root like every router - ahead
of `hunter_routes.router`, whose `GET /applications/{application_id}` would
otherwise take `/applications/export` and refuse "export" as an id.

Hunter sends no mail: the follow-up routes list reminders with a drafted text
and record what the user did with it.
"""

from datetime import datetime
from typing import Optional
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from sqlalchemy.ext.asyncio import AsyncSession

from server.auth.dependencies import require_permission
from server.auth.permissions import Permission
from server.db.database import get_db
from server.models.hunter._base import APPLICATION_STATUSES
from server.models.user import User
from server.schemas.hunter_export import ExportFormat, FollowUpsOut, FollowUpStateOut
from server.services.hunter import export as export_service
from server.services.hunter import followups as followups_service

# The Hunter permission (ADR-037). `require_permission` is cached, so this is
# the same dependency object in every Hunter router and in `require_step_up`.
require_hunter = require_permission(Permission.HUNTER)
router = APIRouter(prefix="/hunter", tags=["Hunter"], dependencies=[Depends(require_hunter)])


def _no_store(response: Response) -> None:
    response.headers["Cache-Control"] = "no-store"
    response.headers["Pragma"] = "no-cache"


# --- follow-ups (R81) -----------------------------------------------------------------


@router.get("/follow-ups", response_model=FollowUpsOut)
async def list_follow_ups(
    response: Response, user: User = Depends(require_hunter), db: AsyncSession = Depends(get_db)
):
    _no_store(response)
    return await followups_service.list_due(db, user)


@router.post("/follow-ups/{application_id}/sent", response_model=FollowUpStateOut)
async def follow_up_sent(
    application_id: UUID, user: User = Depends(require_hunter), db: AsyncSession = Depends(get_db)
):
    return await followups_service.mark_sent(db, user, application_id)


@router.post("/follow-ups/{application_id}/dismiss", response_model=FollowUpStateOut)
async def follow_up_dismiss(
    application_id: UUID, user: User = Depends(require_hunter), db: AsyncSession = Depends(get_db)
):
    return await followups_service.dismiss(db, user, application_id)


# --- export (R83) ---------------------------------------------------------------------


@router.get("/applications/export")
async def export_applications(
    request: Request,
    export_format: ExportFormat = Query(default="csv", alias="format"),
    status_filter: Optional[str] = Query(default=None, alias="status", max_length=24),
    since: Optional[datetime] = Query(default=None),
    user: User = Depends(require_hunter),
    db: AsyncSession = Depends(get_db),
):
    if status_filter is not None and status_filter not in APPLICATION_STATUSES:
        raise HTTPException(status_code=422, detail="unknown_status")
    exported = await export_service.export_applications(
        db, user, export_format, status_filter=status_filter, since=since, request=request
    )
    headers = {
        "Content-Disposition": f'attachment; filename="{exported.filename}"',
        "Cache-Control": "no-store",
        "Pragma": "no-cache",
    }
    if exported.truncated:
        headers["X-Hunter-Truncated"] = "true"
    return Response(content=exported.content, media_type=exported.media_type, headers=headers)
