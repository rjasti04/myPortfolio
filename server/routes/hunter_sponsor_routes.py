"""`/api/hunter/*` - Hunter Phase 3 sponsor data: the H-1B / LCA lookup for a company or an
application and the list of loaded imports (spec §2.1b; R116-R118).

Every route on `router` requires `require_superuser`, set once on the router
exactly as in `hunter_routes.py`, so a route added later cannot ship without
it; `main.py` mounts it under `/api` and at the root like every router.

Read-only. The data is loaded by the operator CLI
(`python -m server.services.hunter.sponsors import`), never over HTTP.
"""

from fastapi import APIRouter, Depends

from server.auth.dependencies import require_superuser

router = APIRouter(prefix="/hunter", tags=["Hunter"], dependencies=[Depends(require_superuser)])
