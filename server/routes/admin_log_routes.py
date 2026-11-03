from typing import Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Query

from server.auth.dependencies import require_admin
from server.models.user import User
from server.schemas.admin_logs import AdminLogsResponse
from server.services.log_service import get_admin_logs

router = APIRouter(prefix="/admin/logs", tags=["Admin log monitoring"])

# `next_cursor` is "<head index>.<entry id>" and an entry id is a 16-hex SHA-1
# prefix with an optional "-n" duplicate suffix. Both are minted here, so
# anything else is a malformed request, not a cursor to guess at.
_CURSOR_PATTERN = r"^\d{1,12}\.[0-9a-f]{16}$"
_ENTRY_ID_PATTERN = r"^[0-9a-f]{16}(-\d{1,6})?$"


@router.get("", response_model=AdminLogsResponse)
async def list_admin_logs(
    service: Literal["fastapi", "httpd", "alembic", "worker", "system", "all"] = Query(
        default="all", description="Only entries from this service"
    ),
    level: Literal["DEBUG", "INFO", "WARNING", "ERROR", "CRITICAL", "ALL"] = Query(
        default="ALL", description="Minimum severity"
    ),
    query: Optional[str] = Query(
        default=None, max_length=200, description="Case-insensitive substring of message, host, request id or raw"
    ),
    request_id: Optional[str] = Query(
        default=None, pattern=r"^[A-Za-z0-9-]{1,64}$", description="Only entries from this API request"
    ),
    limit: int = Query(default=100, ge=1, le=200, description="Max entries to return"),
    before: Optional[str] = Query(
        default=None, max_length=128, pattern=_CURSOR_PATTERN, description="A `next_cursor`: the next older page"
    ),
    after: Optional[str] = Query(
        default=None, max_length=64, pattern=_ENTRY_ID_PATTERN, description="An entry id: only newer entries"
    ),
    _admin: User = Depends(require_admin),
) -> AdminLogsResponse:
    """Recent server and service logs from the Valkey buffer, newest first.

    Restricted to the administrator (`require_admin`). Credentials, tokens and
    cookies are redacted server-side before anything is serialized.
    """
    if before and after:
        raise HTTPException(
            status_code=422,
            detail="Pass either before or after, not both.",
        )
    return await get_admin_logs(
        service=service,
        level=level,
        query=query,
        request_id=request_id,
        limit=limit,
        before=before,
        after=after,
    )
