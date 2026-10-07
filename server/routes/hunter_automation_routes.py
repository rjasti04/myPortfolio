"""`/api/hunter/*` - Hunter Phase 2 automation: status, consent, pause and resume, portal
automation and the application moves that schedule or resolve a submission
(spec §2.1a; R55, R60, R61, R67, R69, R72, R74, R82). Routes arrive in S16 and S22.

Every route on `router` requires `require_superuser`, set once on the router
exactly as in `hunter_routes.py`, so a route added later cannot ship without
it; `main.py` mounts it under `/api` and at the root like every router.
"""

from fastapi import APIRouter, Depends

from server.auth.dependencies import require_superuser

router = APIRouter(prefix="/hunter", tags=["Hunter"], dependencies=[Depends(require_superuser)])
