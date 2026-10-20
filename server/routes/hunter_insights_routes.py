"""`/api/hunter/*` - Hunter Phase 3 resume experiments and retargeting: A/B tests between master
resumes, their results, and the periodic retargeting suggestions (spec §2.1b;
R105-R108).

Every route on `router` requires `require_superuser`, set once on the router
exactly as in `hunter_routes.py`, so a route added later cannot ship without
it; `main.py` mounts it under `/api` and at the root like every router.

Every suggestion is a deterministic rule over the user's own outcomes; no
route here calls Bedrock.
"""

from fastapi import APIRouter, Depends

from server.auth.dependencies import require_superuser

router = APIRouter(prefix="/hunter", tags=["Hunter"], dependencies=[Depends(require_superuser)])
