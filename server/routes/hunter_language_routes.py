"""`/api/hunter/*` - Hunter Phase 3 translation and LinkedIn text: translated resumes and text,
their DOCX rendering, and LinkedIn headline and About drafts (spec §2.1b;
R119-R121).

Every route on `router` requires `require_superuser`, set once on the router
exactly as in `hunter_routes.py`, so a route added later cannot ship without
it; `main.py` mounts it under `/api` and at the root like every router.

Hunter never posts to LinkedIn or reads it; the user copies the text.
"""

from fastapi import APIRouter, Depends

from server.auth.dependencies import require_superuser

router = APIRouter(prefix="/hunter", tags=["Hunter"], dependencies=[Depends(require_superuser)])
