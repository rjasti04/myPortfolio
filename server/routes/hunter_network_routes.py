"""`/api/hunter/*` - Hunter Phase 3 contacts: the user's own network, its CSV import, the
interaction log and fixed-template outreach drafts (spec §2.1b; R109-R112).

Every route on `router` requires `require_hunter`, set once on the router
exactly as in `hunter_routes.py`, so a route added later cannot ship without
it; `main.py` mounts it under `/api` and at the root like every router.

Contacts are third-party personal data the user supplied. Nothing is fetched
(a LinkedIn URL is stored, never visited), nothing is sent, and no contact
reaches Bedrock. Responses carrying contacts are `no-store`.
"""

from typing import Annotated, Optional
from uuid import UUID

from fastapi import APIRouter, Depends, File, Query, Response, UploadFile, status
from sqlalchemy.ext.asyncio import AsyncSession

from server.auth.dependencies import require_permission
from server.auth.permissions import Permission
from server.db.database import get_db
from server.models.user import User
from server.schemas.hunter_network import (
    ContactIn,
    ContactOut,
    ContactPatch,
    ContactsOut,
    DraftIn,
    DraftOut,
    ImportOut,
    InteractionIn,
    InteractionLogged,
    InteractionsOut,
)
from server.services.hunter import contacts as contacts_service

# The Hunter permission (ADR-037). `require_permission` is cached, so this is
# the same dependency object in every Hunter router and in `require_step_up`.
require_hunter = require_permission(Permission.HUNTER)
router = APIRouter(prefix="/hunter", tags=["Hunter"], dependencies=[Depends(require_hunter)])


def _no_store(response: Response) -> None:
    response.headers["Cache-Control"] = "no-store"
    response.headers["Pragma"] = "no-cache"


# --- contacts (R109, R112) ------------------------------------------------------------


@router.get("/contacts", response_model=ContactsOut)
async def list_contacts(
    response: Response,
    q: Annotated[Optional[str], Query(max_length=100)] = None,
    company_key: Annotated[Optional[str], Query(max_length=200)] = None,
    due: bool = False,
    archived: bool = False,
    user: User = Depends(require_hunter),
    db: AsyncSession = Depends(get_db),
):
    _no_store(response)
    return await contacts_service.list_contacts(db, user, q=q, key=company_key, due=due, archived=archived)


@router.post("/contacts", response_model=ContactOut, status_code=status.HTTP_201_CREATED)
async def create_contact(
    data: ContactIn, user: User = Depends(require_hunter), db: AsyncSession = Depends(get_db)
):
    return await contacts_service.create(db, user, data)


# Declared before `/contacts/{contact_id}` so "import" is never read as an id.
@router.post("/contacts/import", response_model=ImportOut)
async def import_contacts(
    file: UploadFile = File(...), user: User = Depends(require_hunter), db: AsyncSession = Depends(get_db)
):
    return await contacts_service.import_csv(db, user, file)


@router.get("/contacts/{contact_id}", response_model=ContactOut)
async def get_contact(
    contact_id: UUID, response: Response, user: User = Depends(require_hunter), db: AsyncSession = Depends(get_db)
):
    _no_store(response)
    return await contacts_service.get_contact(db, user, contact_id)


@router.patch("/contacts/{contact_id}", response_model=ContactOut)
async def update_contact(
    contact_id: UUID,
    data: ContactPatch,
    user: User = Depends(require_hunter),
    db: AsyncSession = Depends(get_db),
):
    return await contacts_service.update(db, user, contact_id, data)


@router.delete("/contacts/{contact_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_contact(
    contact_id: UUID, user: User = Depends(require_hunter), db: AsyncSession = Depends(get_db)
):
    await contacts_service.delete_contact(db, user, contact_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


# --- interactions and drafts (R109, R111) ---------------------------------------------


@router.get("/contacts/{contact_id}/interactions", response_model=InteractionsOut)
async def list_interactions(
    contact_id: UUID, response: Response, user: User = Depends(require_hunter), db: AsyncSession = Depends(get_db)
):
    _no_store(response)
    return await contacts_service.list_interactions(db, user, contact_id)


@router.post(
    "/contacts/{contact_id}/interactions", response_model=InteractionLogged, status_code=status.HTTP_201_CREATED
)
async def add_interaction(
    contact_id: UUID,
    data: InteractionIn,
    user: User = Depends(require_hunter),
    db: AsyncSession = Depends(get_db),
):
    return await contacts_service.add_interaction(db, user, contact_id, data)


@router.post("/contacts/{contact_id}/draft", response_model=DraftOut)
async def draft_outreach(
    contact_id: UUID,
    data: DraftIn,
    response: Response,
    user: User = Depends(require_hunter),
    db: AsyncSession = Depends(get_db),
):
    _no_store(response)
    return await contacts_service.draft(db, user, contact_id, data)
