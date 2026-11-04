"""The site default theme (ADR-033).

`GET /theme` is deliberately anonymous - read-only, non-sensitive config that
every visitor needs before they could sign in - so it takes no auth dependency
at all, and the general per-IP rate limit is its guard. The two writes are the
admin's alone (`require_admin`), as is the saved-theme library under
`/admin/theme/presets`, which never touches the published `site_theme` row.
"""

from datetime import datetime, timezone
from typing import Optional, Union
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from fastapi.responses import JSONResponse
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from server.auth.dependencies import require_admin
from server.config.settings import TRUSTED_PROXY_NETWORKS
from server.db.database import get_db
from server.models.audit_event import AuditEvent
from server.models.site_theme import PRESET_LIMIT, SITE_THEME_ID, SiteTheme, SiteThemePreset
from server.models.user import User
from server.schemas.theme import NoSiteTheme, PresetIn, PresetList, PresetOut, SiteThemeIn, SiteThemeOut
from server.utils.ip_utils import client_ip_from_request

router = APIRouter(prefix="/theme", tags=["Site theme"])
admin_router = APIRouter(prefix="/admin/theme", tags=["Site theme"])

# Five minutes: an admin's change reaches every visitor within that.
CACHE_CONTROL = "public, max-age=300"


def _aware(value: Optional[datetime]) -> Optional[datetime]:
    # SQLite hands back naive datetimes; Postgres already carries the zone.
    if value is not None and value.tzinfo is None:
        return value.replace(tzinfo=timezone.utc)
    return value


def _out(theme: SiteTheme) -> SiteThemeOut:
    return SiteThemeOut(
        mode=theme.mode, primary=theme.primary_hex, secondary=theme.secondary_hex,
        accent=theme.accent_hex, updated_at=_aware(theme.updated_at),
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


# --- The admin's saved-theme library -------------------------------------------------
#
# A preset is a named palette the admin can load back into the editor. Saving,
# renaming or deleting one never publishes anything: only `PUT /admin/theme`
# writes the `site_theme` row that `GET /theme` serves.


def _preset_out(preset: SiteThemePreset) -> PresetOut:
    # `created_by` is deliberately not part of the response.
    return PresetOut(
        id=preset.id, name=preset.name, mode=preset.mode, primary=preset.primary_hex,
        secondary=preset.secondary_hex, accent=preset.accent_hex,
        created_at=_aware(preset.created_at), updated_at=_aware(preset.updated_at),
    )


def _apply_preset(preset: SiteThemePreset, payload: PresetIn, now: datetime) -> None:
    preset.name = payload.name
    preset.name_key = payload.name.lower()
    preset.mode = payload.mode
    preset.primary_hex = payload.primary
    preset.secondary_hex = payload.secondary
    preset.accent_hex = payload.accent
    preset.updated_at = now


def _preset_exists(name: str, preset_id: UUID) -> JSONResponse:
    # The id lets the client offer "replace it" without a second lookup.
    return JSONResponse(status_code=status.HTTP_409_CONFLICT, content={
        "detail": f'A saved theme named "{name}" already exists.',
        "code": "preset_exists",
        "preset_id": str(preset_id),
    })


async def _find_by_key(db: AsyncSession, name_key: str) -> Optional[SiteThemePreset]:
    return await db.scalar(select(SiteThemePreset).where(SiteThemePreset.name_key == name_key))


async def _raced_duplicate(db: AsyncSession, payload: PresetIn) -> Optional[JSONResponse]:
    """A duplicate slipped past the pre-check and hit `uq_site_theme_preset_name_key`:
    roll back and answer with the row that won. None when no such row exists, so
    the constraint that fired was another one and the caller re-raises."""
    await db.rollback()
    existing = await _find_by_key(db, payload.name.lower())
    return _preset_exists(existing.name, existing.id) if existing is not None else None


@admin_router.get("/presets", response_model=PresetList)
async def list_presets(
    db: AsyncSession = Depends(get_db),
    admin: User = Depends(require_admin),
):
    rows = (await db.execute(
        select(SiteThemePreset).order_by(SiteThemePreset.created_at, SiteThemePreset.id)
    )).scalars().all()
    return PresetList(items=[_preset_out(row) for row in rows], limit=PRESET_LIMIT)


@admin_router.post("/presets", response_model=PresetOut, status_code=status.HTTP_201_CREATED)
async def create_preset(
    payload: PresetIn,
    request: Request,
    db: AsyncSession = Depends(get_db),
    admin: User = Depends(require_admin),
):
    existing = await _find_by_key(db, payload.name.lower())
    if existing is not None:
        return _preset_exists(existing.name, existing.id)
    # A soft cap: two concurrent admin saves at 23 can both pass this count and
    # leave 25. Admin-only and harmless, so it is not worth a lock; the unique
    # name, which does matter, is held by the database constraint.
    count = await db.scalar(select(func.count()).select_from(SiteThemePreset))
    if count >= PRESET_LIMIT:
        return JSONResponse(status_code=status.HTTP_409_CONFLICT, content={
            "detail": f"You can keep up to {PRESET_LIMIT} saved themes. Delete one first.",
            "code": "preset_limit",
        })
    now = datetime.now(timezone.utc)
    preset = SiteThemePreset(created_at=now, created_by=admin.id)
    _apply_preset(preset, payload, now)
    db.add(preset)
    try:
        await db.flush()
    except IntegrityError:
        conflict = await _raced_duplicate(db, payload)
        if conflict is None:
            raise
        return conflict
    _audit(db, request, admin, "admin_theme_preset_created", details={
        "name": preset.name, "preset_id": str(preset.id),
    })
    await db.commit()
    return _preset_out(preset)


@admin_router.put("/presets/{preset_id}", response_model=PresetOut)
async def replace_preset(
    preset_id: UUID,
    payload: PresetIn,
    request: Request,
    db: AsyncSession = Depends(get_db),
    admin: User = Depends(require_admin),
):
    preset = await db.get(SiteThemePreset, preset_id)
    if preset is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Saved theme not found.")
    # Its own name in another case is a rename, not a clash.
    existing = await _find_by_key(db, payload.name.lower())
    if existing is not None and existing.id != preset.id:
        return _preset_exists(existing.name, existing.id)
    _apply_preset(preset, payload, datetime.now(timezone.utc))
    try:
        await db.flush()
    except IntegrityError:
        conflict = await _raced_duplicate(db, payload)
        if conflict is None:
            raise
        return conflict
    _audit(db, request, admin, "admin_theme_preset_updated", details={
        "name": preset.name, "preset_id": str(preset.id),
    })
    await db.commit()
    return _preset_out(preset)


@admin_router.delete("/presets/{preset_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_preset(
    preset_id: UUID,
    request: Request,
    db: AsyncSession = Depends(get_db),
    admin: User = Depends(require_admin),
) -> Response:
    preset = await db.get(SiteThemePreset, preset_id)
    if preset is not None:
        details = {"name": preset.name, "preset_id": str(preset.id)}
        await db.delete(preset)
        _audit(db, request, admin, "admin_theme_preset_deleted", details=details)
        await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)
