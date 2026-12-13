"""`/api/hunter/*` - Hunter Phase 3 sponsor data: the H-1B / LCA lookup for a company or an
application and the list of loaded imports (spec §2.1b; R116-R118).

Every route on `router` requires `require_hunter`, set once on the router
exactly as in `hunter_routes.py`, so a route added later cannot ship without
it; `main.py` mounts it under `/api` and at the root like every router.

Read-only. The data is loaded by the operator CLI
(`python -m server.services.hunter.sponsors import`), never over HTTP.
"""

from typing import Optional
from uuid import UUID

from fastapi import APIRouter, Depends, Query, Response
from fastapi.exceptions import RequestValidationError
from sqlalchemy.ext.asyncio import AsyncSession

from server.auth.dependencies import require_permission
from server.auth.permissions import Permission
from server.db.database import get_db
from server.models.user import User
from server.schemas.hunter_sponsors import SponsorLookupOut, SponsorStatusOut
from server.services.hunter import sponsors as sponsors_service

# The Hunter permission (ADR-037). `require_permission` is cached, so this is
# the same dependency object in every Hunter router and in `require_step_up`.
require_hunter = require_permission(Permission.HUNTER)
router = APIRouter(prefix="/hunter", tags=["Hunter"], dependencies=[Depends(require_hunter)])


def _no_store(response: Response) -> None:
    response.headers["Cache-Control"] = "no-store"


@router.get("/sponsors/status", response_model=SponsorStatusOut)
async def sponsor_status(response: Response, db: AsyncSession = Depends(get_db)):
    """Whether any sponsor data is loaded, and every import's provenance (R117, R118)."""
    _no_store(response)
    return await sponsors_service.status(db)


@router.get("/sponsors/lookup", response_model=SponsorLookupOut)
async def sponsor_lookup(
    response: Response,
    company: Optional[str] = Query(default=None, min_length=1, max_length=200),
    application_id: Optional[UUID] = Query(default=None),
    user: User = Depends(require_hunter),
    db: AsyncSession = Depends(get_db),
):
    """R117: exactly one of `company` and `application_id` (else 422); an
    application that is not the caller's is 404."""
    if (company is None) == (application_id is None):
        raise RequestValidationError([{
            "type": "value_error", "loc": ("query", "company"),
            "msg": "give exactly one of company or application_id", "input": None,
        }])
    _no_store(response)
    return await sponsors_service.lookup(db, user, company=company, application_id=application_id)
