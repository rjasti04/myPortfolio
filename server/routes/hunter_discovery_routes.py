"""`/api/hunter/*` - Hunter Phase 2 discovery: polling status per search and "poll now"
(spec §2.1a; R79), and the boards a user follows (spec 2026-10-28, R29).

Every route on `router` requires `require_hunter`, set once on the router
exactly as in `hunter_routes.py`, so a route added later cannot ship without
it; `main.py` mounts it under `/api` and at the root like every router.
"""

from uuid import UUID

from fastapi import APIRouter, Depends, Request, Response
from sqlalchemy.ext.asyncio import AsyncSession

from server.auth.dependencies import require_permission
from server.auth.permissions import Permission
from server.db.database import get_db
from server.models.user import User
from server.schemas.hunter_discovery import BoardIn, BoardOut, BoardPatch, DiscoveryStatusOut, PollNowOut
from server.services.hunter import board_registry
from server.services.hunter import discovery as discovery_service

# The Hunter permission (ADR-037). `require_permission` is cached, so this is
# the same dependency object in every Hunter router and in `require_step_up`.
require_hunter = require_permission(Permission.HUNTER)
router = APIRouter(prefix="/hunter", tags=["Hunter"], dependencies=[Depends(require_hunter)])


@router.get("/discovery/status", response_model=DiscoveryStatusOut)
async def discovery_status(
    response: Response, user: User = Depends(require_hunter), db: AsyncSession = Depends(get_db)
):
    response.headers["Cache-Control"] = "no-store"
    return await discovery_service.status(db, user)


@router.post("/searches/{search_id}/poll-now", response_model=PollNowOut, status_code=202)
async def poll_now(
    search_id: UUID, request: Request, user: User = Depends(require_hunter), db: AsyncSession = Depends(get_db)
):
    """Schedules the search's boards for the loop's next tick; 429
    `poll_too_soon` within 10 minutes of the last request for this search."""
    return await discovery_service.poll_now(db, user, search_id, request)


@router.post("/boards", response_model=BoardOut)
async def add_board(data: BoardIn, user: User = Depends(require_hunter), db: AsyncSession = Depends(get_db)):
    """Follow the board a careers or board URL names; nothing is fetched. 422
    `unknown_board` or `boards_limit`, 429 `too_many_boards`."""
    return await board_registry.add_board(db, user, data)


@router.patch("/boards/{board_id}", response_model=BoardOut)
async def patch_board(
    board_id: UUID, data: BoardPatch, user: User = Depends(require_hunter), db: AsyncSession = Depends(get_db)
):
    """Mute or unmute the caller's own follow of a board; 404 when they follow none."""
    return await board_registry.set_muted(db, user, board_id, data.muted)
