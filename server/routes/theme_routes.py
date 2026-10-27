"""The site default theme (ADR-033).

`GET /theme` is deliberately anonymous - read-only, non-sensitive config that
every visitor needs before they could sign in - so it takes no auth dependency
at all, and the general per-IP rate limit is its guard. The two writes are the
admin's alone (`require_admin`).
"""

from datetime import datetime, timezone
from typing import Union

from fastapi import APIRouter, Depends, Request, Response, status
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from server.auth.dependencies import require_admin
from server.config.settings import TRUSTED_PROXY_NETWORKS
from server.db.database import get_db
from server.models.audit_event import AuditEvent
from server.models.site_theme import SITE_THEME_ID, SiteTheme
from server.models.user import User
from server.schemas.theme import NoSiteTheme, SiteThemeIn, SiteThemeOut
from server.utils.ip_utils import client_ip_from_request

router = APIRouter(prefix="/theme", tags=["Site theme"])
admin_router = APIRouter(prefix="/admin/theme", tags=["Site theme"])

# Five minutes: an admin's change reaches every visitor within that.
CACHE_CONTROL = "public, max-age=300"


def _out(theme: SiteTheme) -> SiteThemeOut:
    updated_at = theme.updated_at
    if updated_at is not None and updated_at.tzinfo is None:
        updated_at = updated_at.replace(tzinfo=timezone.utc)
    return SiteThemeOut(
        mode=theme.mode, primary=theme.primary_hex, secondary=theme.secondary_hex,
        accent=theme.accent_hex, updated_at=updated_at,
    )


def _audit(db: AsyncSession, request: Request, admin: User, event_type: str, details=None) -> None:
    user_agent = request.headers.get("user-agent")
    db.add(AuditEvent(
        event_type=event_type,
        actor_user_id=admin.id,
        ip_address=client_ip_from_request(request, TRUSTED_PROXY_NETWORKS)[:64],
        user_agent=user_agent[:512] if user_agent else None,
        details=details,
    ))


@router.get("", response_model=Union[SiteThemeOut, NoSiteTheme])
async def get_theme(response: Response, db: AsyncSession = Depends(get_db)):
    response.headers["Cache-Control"] = CACHE_CONTROL
    theme = await db.get(SiteTheme, SITE_THEME_ID)
    return _out(theme) if theme is not None else NoSiteTheme()


def _apply(theme: SiteTheme, payload: SiteThemeIn, admin: User) -> None:
    theme.mode = payload.mode
    theme.primary_hex = payload.primary
    theme.secondary_hex = payload.secondary
    theme.accent_hex = payload.accent
    theme.updated_at = datetime.now(timezone.utc)
    theme.updated_by = admin.id


@admin_router.put("", response_model=SiteThemeOut)
async def put_theme(
    payload: SiteThemeIn,
    request: Request,
    db: AsyncSession = Depends(get_db),
    admin: User = Depends(require_admin),
):
    theme = await db.get(SiteTheme, SITE_THEME_ID)
    if theme is None:
        try:
            async with db.begin_nested():
                theme = SiteTheme(id=SITE_THEME_ID)
                _apply(theme, payload, admin)
                db.add(theme)
        except IntegrityError:
            # A second save raced this one to the insert: update its row.
            theme = await db.get(SiteTheme, SITE_THEME_ID, populate_existing=True)
            if theme is None:
                raise
    _apply(theme, payload, admin)
    _audit(db, request, admin, "admin_theme_updated", details={
        "mode": payload.mode, "primary": payload.primary, "secondary": payload.secondary, "accent": payload.accent,
    })
    await db.commit()
    return _out(theme)


@admin_router.delete("", status_code=status.HTTP_204_NO_CONTENT)
async def delete_theme(
    request: Request,
    db: AsyncSession = Depends(get_db),
    admin: User = Depends(require_admin),
) -> Response:
    theme = await db.get(SiteTheme, SITE_THEME_ID)
    if theme is not None:
        await db.delete(theme)
        _audit(db, request, admin, "admin_theme_reset")
        await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)
