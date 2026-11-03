from typing import Literal, Optional

from fastapi import APIRouter, Depends, Query

from server.auth.dependencies import require_admin
from server.models.user import User
from server.schemas.admin_logs import AdminLogsResponse
from server.services.log_service import get_admin_logs

router = APIRouter(prefix="/admin/logs", tags=["Admin log monitoring"])


@router.get("", response_model=AdminLogsResponse)
async def list_admin_logs(
    service: Optional[Literal["fastapi", "httpd", "alembic", "system", "all"]] = Query(
        default=None, description="Filter by service name"
    ),
    level: Optional[Literal["DEBUG", "INFO", "WARNING", "ERROR", "CRITICAL", "ALL"]] = Query(
        default=None, description="Filter by minimum severity level"
    ),
    query: Optional[str] = Query(
        default=None, max_length=200, description="Substring search in message or metadata"
    ),
    limit: int = Query(default=50, ge=1, le=200, description="Max entries to return"),
    offset: int = Query(default=0, ge=0, le=10000, description="Pagination offset"),
    _admin: User = Depends(require_admin),
) -> AdminLogsResponse:
    """Returns recent aggregated server and service logs from Valkey/Redis.

    Restricted strictly to administrators (`require_admin`).
    All sensitive credentials, tokens, and cookies are scrubbed server-side.
    """
    return await get_admin_logs(
        service=service,
        level=level,
        query=query,
        limit=limit,
        offset=offset,
    )

