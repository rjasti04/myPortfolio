"""`/api/hunter/*` - Hunter Phase 3 contacts: the user's own network, its CSV import, the
interaction log and fixed-template outreach drafts (spec §2.1b; R109-R112).

Every route on `router` requires `require_superuser`, set once on the router
exactly as in `hunter_routes.py`, so a route added later cannot ship without
it; `main.py` mounts it under `/api` and at the root like every router.

Contacts are third-party personal data the user supplied. Nothing is fetched
(a LinkedIn URL is stored, never visited), nothing is sent, and no contact
reaches Bedrock.
"""

from fastapi import APIRouter, Depends

from server.auth.dependencies import require_superuser

router = APIRouter(prefix="/hunter", tags=["Hunter"], dependencies=[Depends(require_superuser)])
