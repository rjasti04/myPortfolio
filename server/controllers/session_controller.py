from uuid import UUID
from datetime import datetime, timezone
import structlog
from fastapi import Request, HTTPException, Depends, Response
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.future import select
from sqlalchemy import update
from server.db.database import get_db
from server.models.session import UserSession
from server.schemas.session import SessionCreate, SessionEnd
from server.config.settings import TRUSTED_PROXY_NETWORKS
from server.auth.session_token import (
    require_session_access,
    session_cookie_name,
    session_cookie_renewable,
    sign_session,
    surplus_session_cookies,
)
from server.utils.ip_utils import client_ip_from_request

logger = structlog.get_logger(__name__)

def _now() -> datetime:
    return datetime.now(timezone.utc)


# The cookie lives a day; the session lives as long as its tab keeps
# heartbeating, which is why the heartbeat sets it again.
SESSION_COOKIE_MAX_AGE = 60 * 60 * 24


def _set_session_cookie(response: Response, request: Request, session_id: UUID) -> None:
    """Sets the cookie that carries `session_id`'s token.

    The cookie is what lets EventSource - which cannot send headers - stop
    carrying the token in the query string, where it ended up in the access log
    and in browser history. HttpOnly keeps it out of reach of any script on the
    page, including a compromised third-party bundle. Secure only over TLS:
    plain-HTTP local development would otherwise drop it.
    """
    response.set_cookie(
        key=session_cookie_name(session_id),
        value=sign_session(session_id),
        httponly=True,
        samesite="strict",
        secure=request.url.scheme == "https",
        path="/",
        max_age=SESSION_COOKIE_MAX_AGE,
    )


async def create_session(
    payload: SessionCreate,
    request: Request,
    response: Response,
    db: AsyncSession = Depends(get_db),
):
    """
    Creates a new row in user_sessions and returns the generated session_id.
    Client IP is auto-detected from the request.
    """
    request_id = request.scope.get("request_id", "unknown")
    client_ip = client_ip_from_request(request, TRUSTED_PROXY_NETWORKS)

    user_agent_truncated = payload.user_agent[:512] if payload.user_agent else None
    session_db = UserSession(
        ip_address=client_ip,
        user_agent=user_agent_truncated,
        device_type=payload.device_type
    )
    db.add(session_db)
    await db.commit()
    await db.refresh(session_db)

    logger.info(
        "session_created",
        request_id=request_id,
        session_id=str(session_db.session_id),
        device_type=payload.device_type,
        ip_address=client_ip[:15] + "..." if len(client_ip) > 15 else client_ip
    )
    # The capability token is issued exactly once, here. Everything scoped to
    # this session requires it from now on.
    token = sign_session(session_db.session_id)

    # Also set as a cookie, for EventSource (see _set_session_cookie).
    secure = request.url.scheme == "https"
    for name in surplus_session_cookies(request):
        response.delete_cookie(name, path="/", secure=secure, httponly=True, samesite="strict")
    _set_session_cookie(response, request, session_db.session_id)

    # Still in the body: the client keeps it in sessionStorage for the
    # X-Session-Token header on fetch calls, which is the stricter check of the
    # two and does not depend on cookie policy.
    return {
        "session_id": str(session_db.session_id),
        "session_token": token,
        "started_at": session_db.started_at,
    }


async def session_heartbeat(
    session_id: UUID,
    request: Request,
    response: Response,
    db: AsyncSession = Depends(get_db),
    _: UUID = Depends(require_session_access),
):
    """Call periodically (e.g. every 60 s) to keep the session alive.

    Also sets the session's cookie again. It was issued once, at creation,
    with a one-day lifetime, while a tab - or an installed app - that stays
    open or reloads keeps its session for as long as it heartbeats. After a
    day the header-authenticated calls kept working but EventSource, which
    has only the cookie, was refused and the live stream died
    (20261001-C6). Only a caller that already holds the token gets here, and
    a cookie the per-browser cap retired stays retired while the jar is full
    (`session_cookie_renewable`).
    """
    result = await db.execute(
        update(UserSession)
        .where(UserSession.session_id == session_id)
        .values(
            last_active_at=_now(),
            is_active=True,
            ended_at=None,
            end_reason=None
        )
    )
    await db.commit()

    if result.rowcount == 0:
        raise HTTPException(404, "Session not found")

    if session_cookie_renewable(request, session_id):
        _set_session_cookie(response, request, session_id)
    return {"status": "ok", "last_active_at": _now()}


async def end_session(
    session_id: UUID,
    payload: SessionEnd,
    request: Request,
    db: AsyncSession = Depends(get_db),
    _: UUID = Depends(require_session_access),
):
    """Marks the session inactive and records ended_at + end_reason."""
    result = await db.execute(
        update(UserSession)
        .where(UserSession.session_id == session_id)
        .values(
            is_active=False,
            ended_at=_now(),
            last_active_at=_now(),
            end_reason=payload.end_reason
        )
    )
    await db.commit()

    if result.rowcount == 0:
        raise HTTPException(404, "Session not found")

    return {"status": "ended", "ended_at": _now()}


async def get_session(
    session_id: UUID,
    request: Request,
    db: AsyncSession = Depends(get_db),
    _: UUID = Depends(require_session_access),
):
    result = await db.execute(select(UserSession).where(UserSession.session_id == session_id))
    session = result.scalars().first()

    if not session:
        raise HTTPException(404, "Session not found")

    return {
        "session_id": session.session_id,
        "started_at": session.started_at,
        "ended_at": session.ended_at,
        "is_active": session.is_active,
        "device_type": session.device_type,
        "user_agent": session.user_agent,
        "last_active_at": session.last_active_at,
        "end_reason": session.end_reason
    }
