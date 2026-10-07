"""`/api/hunter/*` - Hunter Phase 2 exports and follow-ups: the CSV/XLSX download and the
follow-up reminders (spec §2.1a; R81, R83). Routes arrive in S20.

Every route on `router` requires `require_superuser`, set once on the router
exactly as in `hunter_routes.py`, so a route added later cannot ship without
it; `main.py` mounts it under `/api` and at the root like every router.
"""

from fastapi import APIRouter, Depends

from server.auth.dependencies import require_superuser

router = APIRouter(prefix="/hunter", tags=["Hunter"], dependencies=[Depends(require_superuser)])
