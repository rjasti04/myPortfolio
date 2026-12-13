"""`/api/hunter/*` - Hunter Phase 3 interview prep: text-only practice sessions and cited company
briefs (spec §2.1b; R113-R115).

Every route on `router` requires `require_hunter`, set once on the router
exactly as in `hunter_routes.py`, so a route added later cannot ship without
it; `main.py` mounts it under `/api` and at the root like every router.

Practice only: no audio, no streaming, and no route that takes a live
question and returns an answer (R114).
"""

from typing import Optional
from uuid import UUID

from fastapi import APIRouter, Depends, Query, Request, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from server.auth.dependencies import require_permission
from server.auth.permissions import Permission
from server.db.database import get_db
from server.models.user import User
from server.schemas.hunter_prep import (
    AnswerIn,
    BriefIn,
    BriefOut,
    BriefsOut,
    PrepSessionIn,
    PrepSessionOut,
    PrepSessionsOut,
    PrepSummaryOut,
    TurnOut,
)
from server.services.hunter import briefs as briefs_service
from server.services.hunter import prep as prep_service

# The Hunter permission (ADR-037). `require_permission` is cached, so this is
# the same dependency object in every Hunter router and in `require_step_up`.
require_hunter = require_permission(Permission.HUNTER)
router = APIRouter(prefix="/hunter", tags=["Hunter"], dependencies=[Depends(require_hunter)])


# --- mock interviews (R113, R114) -----------------------------------------------------


@router.get("/prep/sessions", response_model=PrepSessionsOut)
async def list_prep_sessions(
    application_id: Optional[UUID] = Query(default=None),
    user: User = Depends(require_hunter),
    db: AsyncSession = Depends(get_db),
):
    return await prep_service.list_sessions(db, user, application_id)


@router.post("/prep/sessions", response_model=PrepSessionOut, status_code=status.HTTP_201_CREATED)
async def create_prep_session(
    data: PrepSessionIn, request: Request, user: User = Depends(require_hunter), db: AsyncSession = Depends(get_db)
):
    return await prep_service.create_session(db, user, data, request)


@router.get("/prep/sessions/{session_id}", response_model=PrepSessionOut)
async def get_prep_session(session_id: UUID, user: User = Depends(require_hunter), db: AsyncSession = Depends(get_db)):
    return await prep_service.get_session(db, user, session_id)


@router.delete("/prep/sessions/{session_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_prep_session(
    session_id: UUID, user: User = Depends(require_hunter), db: AsyncSession = Depends(get_db)
):
    await prep_service.delete_session(db, user, session_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post("/prep/sessions/{session_id}/answers", response_model=TurnOut)
async def answer_prep_question(
    session_id: UUID, data: AnswerIn, user: User = Depends(require_hunter), db: AsyncSession = Depends(get_db)
):
    return await prep_service.answer(db, user, session_id, data)


@router.post("/prep/sessions/{session_id}/complete", response_model=PrepSummaryOut)
async def complete_prep_session(
    session_id: UUID, user: User = Depends(require_hunter), db: AsyncSession = Depends(get_db)
):
    return await prep_service.complete(db, user, session_id)


# --- cited company briefs (R115) ------------------------------------------------------


@router.get("/prep/briefs", response_model=BriefsOut)
async def list_briefs(
    application_id: Optional[UUID] = Query(default=None),
    user: User = Depends(require_hunter),
    db: AsyncSession = Depends(get_db),
):
    return await briefs_service.list_briefs(db, user, application_id)


@router.post("/prep/briefs", response_model=BriefOut, status_code=status.HTTP_201_CREATED)
async def create_brief(
    data: BriefIn, request: Request, user: User = Depends(require_hunter), db: AsyncSession = Depends(get_db)
):
    return await briefs_service.create_brief(db, user, data, request)


@router.get("/prep/briefs/{brief_id}", response_model=BriefOut)
async def get_brief(brief_id: UUID, user: User = Depends(require_hunter), db: AsyncSession = Depends(get_db)):
    return await briefs_service.get_brief(db, user, brief_id)


@router.delete("/prep/briefs/{brief_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_brief(brief_id: UUID, user: User = Depends(require_hunter), db: AsyncSession = Depends(get_db)):
    await briefs_service.delete_brief(db, user, brief_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)
