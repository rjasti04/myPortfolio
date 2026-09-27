from datetime import datetime, timezone
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import func, or_, select
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession

from server.auth.dependencies import require_admin, resolve_role
from server.db.database import get_db
from server.models.audit_event import AuditEvent
from server.models.user import User
from server.schemas.admin import (
    AdminUserItem,
    AdminUserListResponse,
    SuperuserGrantRequest,
    SuperuserGrantResponse,
)

router = APIRouter(prefix="/admin/users", tags=["Admin user management"])


@router.get("", response_model=AdminUserListResponse)
async def list_users(
    search: str | None = Query(default=None, max_length=100),
    offset: int = Query(default=0, ge=0, le=1_000_000),
    limit: int = Query(default=25, ge=1, le=100),
    db: AsyncSession = Depends(get_db),
    _admin: User = Depends(require_admin),
):
    statement = select(User)
    normalized_search = (search or "").strip()
    if normalized_search:
        pattern = f"%{normalized_search}%"
        statement = statement.where(
            or_(User.email.ilike(pattern), User.username.ilike(pattern))
        )

    total = await db.scalar(select(func.count()).select_from(statement.subquery()))
    result = await db.execute(
        statement.order_by(func.lower(User.email), User.id).offset(offset).limit(limit)
    )
    rows = result.scalars().all()
    return AdminUserListResponse(
        items=[
            AdminUserItem(
                id=user.id,
                email=user.email,
                username=user.username,
                created_at=user.created_at,
                last_login=user.last_login,
                email_verified_at=user.email_verified_at,
                is_active=user.is_active,
                deleted_at=user.deleted_at,
                role=resolve_role(user),
            )
            for user in rows
        ],
        total=total or 0,
        offset=offset,
        limit=limit,
    )


@router.patch("/{user_id}/superuser", response_model=SuperuserGrantResponse)
async def set_superuser(
    user_id: UUID,
    payload: SuperuserGrantRequest,
    db: AsyncSession = Depends(get_db),
    admin: User = Depends(require_admin),
):
    target = await db.scalar(select(User).where(User.id == user_id).with_for_update())
    if target is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="User not found.")
    if resolve_role(target) == "admin":
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="The configured admin account cannot be changed.",
        )
    if payload.enabled and target.deleted_at is not None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Deleted accounts cannot be granted superuser access.",
        )

    currently_enabled = target.superuser_granted_at is not None
    changed = currently_enabled != payload.enabled
    if changed:
        previous_role = resolve_role(target)
        target.superuser_granted_at = datetime.now(timezone.utc) if payload.enabled else None
        next_role = resolve_role(target)
        db.add(
            AuditEvent(
                event_type=(
                    "admin_superuser_granted" if payload.enabled else "admin_superuser_revoked"
                ),
                actor_user_id=admin.id,
                subject_user_id=target.id,
                details={"previous_role": previous_role, "new_role": next_role},
            )
        )
        try:
            await db.commit()
        except SQLAlchemyError:
            await db.rollback()
            raise

    return SuperuserGrantResponse(
        user_id=target.id,
        role=resolve_role(target),
        superuser_granted_at=target.superuser_granted_at,
        changed=changed,
    )
