"""`/api/hunter/*` - Hunter Phase 3 interview prep: text-only practice sessions and cited company
briefs (spec §2.1b; R113-R115).

Every route on `router` requires `require_superuser`, set once on the router
exactly as in `hunter_routes.py`, so a route added later cannot ship without
it; `main.py` mounts it under `/api` and at the root like every router.

Practice only: no audio, no streaming, and no route that takes a live
question and returns an answer (R114).
"""

from fastapi import APIRouter, Depends

from server.auth.dependencies import require_superuser

router = APIRouter(prefix="/hunter", tags=["Hunter"], dependencies=[Depends(require_superuser)])
