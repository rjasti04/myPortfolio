"""`/api/hunter/*` - Hunter Phase 3 translation and LinkedIn text: translated resumes and text,
their DOCX rendering, and LinkedIn headline and About drafts (spec §2.1b;
R119-R121).

Every route on `router` requires `require_hunter`, set once on the router
exactly as in `hunter_routes.py`, so a route added later cannot ship without
it; `main.py` mounts it under `/api` and at the root like every router.

Hunter never posts to LinkedIn or reads it; the user copies the text.
"""

from typing import Optional
from uuid import UUID

from fastapi import APIRouter, Depends, Query, Response
from sqlalchemy.ext.asyncio import AsyncSession

from server.auth.dependencies import require_permission
from server.auth.permissions import Permission
from server.db.database import get_db
from server.models.user import User
from server.schemas.hunter_language import (
    LinkedInTextIn,
    LinkedInTextOut,
    TranslationIn,
    TranslationOut,
    TranslationsOut,
)
from server.services.hunter import linkedin_text as linkedin_service
from server.services.hunter import translate as translate_service
from server.services.hunter.documents import DOCX_MIME

# The Hunter permission (ADR-037). `require_permission` is cached, so this is
# the same dependency object in every Hunter router and in `require_step_up`.
require_hunter = require_permission(Permission.HUNTER)
router = APIRouter(prefix="/hunter", tags=["Hunter"], dependencies=[Depends(require_hunter)])


def _no_store(response: Response) -> None:
    response.headers["Cache-Control"] = "no-store"
    response.headers["Pragma"] = "no-cache"


# --- translations (R119, R120) --------------------------------------------------------


@router.get("/translations", response_model=TranslationsOut)
async def list_translations(
    response: Response,
    document_id: Optional[UUID] = Query(default=None),
    user: User = Depends(require_hunter),
    db: AsyncSession = Depends(get_db),
):
    _no_store(response)
    return await translate_service.list_translations(db, user, document_id)


@router.post("/translations", response_model=TranslationOut, status_code=201)
async def create_translation(
    data: TranslationIn, user: User = Depends(require_hunter), db: AsyncSession = Depends(get_db)
):
    return await translate_service.create(db, user, data)


@router.get("/translations/{translation_id}", response_model=TranslationOut)
async def get_translation(
    translation_id: UUID,
    response: Response,
    user: User = Depends(require_hunter),
    db: AsyncSession = Depends(get_db),
):
    _no_store(response)
    return await translate_service.get(db, user, translation_id)


@router.delete("/translations/{translation_id}", status_code=204)
async def delete_translation(
    translation_id: UUID, user: User = Depends(require_hunter), db: AsyncSession = Depends(get_db)
):
    await translate_service.delete(db, user, translation_id)
    return Response(status_code=204)


@router.get("/translations/{translation_id}/docx")
async def translation_docx(
    translation_id: UUID, user: User = Depends(require_hunter), db: AsyncSession = Depends(get_db)
):
    content, filename = await translate_service.docx(db, user, translation_id)
    return Response(
        content=content,
        media_type=DOCX_MIME,
        headers={
            "Content-Disposition": f'attachment; filename="{filename}"',
            "Cache-Control": "no-store",
            "Pragma": "no-cache",
        },
    )


# --- LinkedIn text (R121) ---------------------------------------------------------------


@router.post("/linkedin-text", response_model=LinkedInTextOut, status_code=201)
async def create_linkedin_text(
    data: LinkedInTextIn, user: User = Depends(require_hunter), db: AsyncSession = Depends(get_db)
):
    return await linkedin_service.create(db, user, data)
