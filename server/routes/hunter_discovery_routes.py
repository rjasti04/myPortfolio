"""`/api/hunter/*` - Hunter Phase 2 discovery: polling status per search and "poll now"
(spec §2.1a; R79).

Every route on `router` requires `require_superuser`, set once on the router
exactly as in `hunter_routes.py`, so a route added later cannot ship without
it; `main.py` mounts it under `/api` and at the root like every router.
"""

from uuid import UUID

from fastapi import APIRouter, Depends, Request, Response
from sqlalchemy.ext.asyncio import AsyncSession

from server.auth.dependencies import require_superuser
from server.db.database import get_db
from server.models.user import User
from server.schemas.hunter_discovery import DiscoveryStatusOut, PollNowOut
from server.services.hunter import discovery as discovery_service

router = APIRouter(prefix="/hunter", tags=["Hunter"], dependencies=[Depends(require_superuser)])


@router.get("/discovery/status", response_model=DiscoveryStatusOut)
async def discovery_status(
    response: Response, user: User = Depends(require_superuser), db: AsyncSession = Depends(get_db)
):
    response.headers["Cache-Control"] = "no-store"
    return await discovery_service.status(db, user)


@router.post("/searches/{search_id}/poll-now", response_model=PollNowOut, status_code=202)
async def poll_now(
    search_id: UUID, request: Request, user: User = Depends(require_superuser), db: AsyncSession = Depends(get_db)
):
    """Schedules the search's boards for the loop's next tick; 429
    `poll_too_soon` within 10 minutes of the last request for this search."""
    return await discovery_service.poll_now(db, user, search_id, request)
