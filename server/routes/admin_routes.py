from datetime import datetime, timezone
from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from sqlalchemy import and_, func, not_, or_, select
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession

from server.auth.dependencies import (
    permission_condition,
    permissions_of,
    require_admin,
    resolve_role,
    role_condition,
)
from server.auth.permissions import PERMISSION_COLUMNS, Permission
from server.config.settings import TRUSTED_PROXY_NETWORKS
from server.db.database import get_db
from server.models.audit_event import AuditEvent
from server.models.token import RefreshToken
from server.models.user import User
from server.schemas.admin import (
    AccountStatus,
    AdminUserItem,
    AdminUserListResponse,
    PermissionsUpdate,
    PermissionsUpdateResponse,
)
from server.utils.ip_utils import client_ip_from_request

router = APIRouter(prefix="/admin/users", tags=["Admin user management"])


def _as_utc(value: datetime | None) -> datetime | None:
    """A naive timestamp from SQLite read as UTC; a tz-aware one left alone."""
    if value is None:
        return None
    return value if value.tzinfo else value.replace(tzinfo=timezone.utc)


def _lock_in_force(now: datetime):
    """Either lockout tally still holding. Each side is NULL-safe, so the
    negation below is a real boolean rather than an unknown."""
    return or_(
        and_(User.locked_until.is_not(None), User.locked_until > now),
        and_(User.totp_locked_until.is_not(None), User.totp_locked_until > now),
    )


def _status_condition(account_status: AccountStatus, now: datetime):
    """The SQL mirror of `_status`, in the same precedence order."""
    live = and_(User.deleted_at.is_(None), User.is_active.is_(True))
    verified = and_(live, User.email_verified_at.is_not(None))
    if account_status == "deleted":
        return User.deleted_at.is_not(None)
    if account_status == "inactive":
        return and_(User.deleted_at.is_(None), User.is_active.is_(False))
    if account_status == "unverified":
        return and_(live, User.email_verified_at.is_(None))
    if account_status == "locked":
        return and_(verified, _lock_in_force(now))
    return and_(verified, not_(_lock_in_force(now)))


def _locked_until(user: User, now: datetime) -> datetime | None:
    """The later of the two locks, or None once neither holds."""
    locks = [
        lock
        for lock in (_as_utc(user.locked_until), _as_utc(user.totp_locked_until))
        if lock is not None and lock > now
    ]
    return max(locks) if locks else None


def _status(user: User, now: datetime) -> AccountStatus:
    if user.deleted_at is not None:
        return "deleted"
    if not user.is_active:
        return "inactive"
    if user.email_verified_at is None:
        return "unverified"
    if _locked_until(user, now) is not None:
        return "locked"
    return "active"


@router.get("", response_model=AdminUserListResponse)
async def list_users(
    search: str | None = Query(default=None, max_length=100),
    role: Literal["admin", "superuser", "user"] | None = Query(default=None),
    permission: Permission | None = Query(default=None),
    account_status: AccountStatus | None = Query(default=None, alias="status"),
    offset: int = Query(default=0, ge=0, le=1_000_000),
    limit: int = Query(default=25, ge=1, le=100),
    db: AsyncSession = Depends(get_db),
    _admin: User = Depends(require_admin),
):
    now = datetime.now(timezone.utc)
    statement = select(User)
    normalized_search = (search or "").strip()
    if normalized_search:
        # autoescape: a typed `%` or `_` is a character to find, not a wildcard.
        statement = statement.where(
            or_(
                User.email.icontains(normalized_search, autoescape=True),
                User.username.icontains(normalized_search, autoescape=True),
            )
        )
    if role is not None:
        statement = statement.where(role_condition(role))
    if permission is not None:
        # Accounts that hold it - the admin included, as `has_permission` says.
        statement = statement.where(permission_condition(permission))
    if account_status is not None:
        statement = statement.where(_status_condition(account_status, now))

    total = await db.scalar(select(func.count()).select_from(statement.subquery()))
    rows = (
        await db.execute(
            statement.order_by(func.lower(User.email), User.id).offset(offset).limit(limit)
        )
    ).scalars().all()

    # One grouped query for the page, not one per row.
    live_sessions: dict[UUID, int] = {}
    if rows:
        live_sessions = dict(
            (
                await db.execute(
                    select(RefreshToken.user_id, func.count())
                    .where(
                        RefreshToken.user_id.in_([user.id for user in rows]),
                        RefreshToken.is_revoked.is_(False),
                        RefreshToken.expires_at > now,
                    )
                    .group_by(RefreshToken.user_id)
                )
            ).all()
        )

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
                status=_status(user, now),
                is_totp_enabled=bool(user.is_totp_enabled),
                locked_until=_locked_until(user, now),
                live_sessions=live_sessions.get(user.id, 0),
                superuser_granted_at=user.superuser_granted_at,
                permissions=permissions_of(user),
            )
            for user in rows
        ],
        total=total or 0,
        offset=offset,
        limit=limit,
    )


# Why a grant is refused, by account status. A revoke is always allowed: taking
# a privilege away from an account in any state can only narrow access.
_GRANT_REFUSALS = {
    "deleted": "Deleted accounts cannot be granted superuser access.",
    "inactive": "Inactive accounts cannot be granted superuser access.",
    "unverified": "Unverified accounts cannot be granted superuser access.",
}


def _stored_permissions(user: User) -> list[Permission]:
    """The permission columns as stored, in canonical order - what the admin is
    editing, as opposed to `permissions_of`, which also applies the role."""
    return [p for p in Permission if getattr(user, PERMISSION_COLUMNS[p])]


@router.put("/{user_id}/permissions", response_model=PermissionsUpdateResponse)
async def set_permissions(
    user_id: UUID,
    payload: PermissionsUpdate,
    request: Request,
    db: AsyncSession = Depends(get_db),
    admin: User = Depends(require_admin),
):
    """Replace an account's permission set (ADR-037). A non-empty set makes it
    a superuser, an empty one makes it a user; the audit row and the change
    share one transaction."""
    target = await db.scalar(select(User).where(User.id == user_id).with_for_update())
    if target is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="User not found.")
    if resolve_role(target) == "admin":
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="The configured admin account cannot be changed.",
        )
    refusal = _GRANT_REFUSALS.get(_status(target, datetime.now(timezone.utc)))
    if payload.permissions and refusal:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=refusal)

    previous = _stored_permissions(target)
    requested = set(payload.permissions)
    wanted = [p for p in Permission if p in requested]
    changed = previous != wanted
    if changed:
        previous_role = resolve_role(target)
        if not previous:
            event_type = "admin_superuser_granted"
            target.superuser_granted_at = datetime.now(timezone.utc)
        elif not wanted:
            event_type = "admin_superuser_revoked"
            target.superuser_granted_at = None
        else:
            # Some to another some: the account stays a superuser, and keeps
            # the date it first became one.
            event_type = "admin_superuser_permissions_changed"
        for permission, column in PERMISSION_COLUMNS.items():
            setattr(target, column, permission in requested)
        next_role = resolve_role(target)
        user_agent = request.headers.get("user-agent")
        db.add(
            AuditEvent(
                event_type=event_type,
                actor_user_id=admin.id,
                subject_user_id=target.id,
                # The same reader the sign-in audit and the rate limiter use, so
                # a named proxy records the admin rather than the proxy.
                ip_address=client_ip_from_request(request, TRUSTED_PROXY_NETWORKS)[:64],
                user_agent=user_agent[:512] if user_agent else None,
                details={
                    "previous_role": previous_role,
                    "new_role": next_role,
                    "previous_permissions": [p.value for p in previous],
                    "new_permissions": [p.value for p in wanted],
                },
            )
        )
        try:
            await db.commit()
        except SQLAlchemyError:
            await db.rollback()
            raise

    result = PermissionsUpdateResponse(
        user_id=target.id,
        role=resolve_role(target),
        superuser_granted_at=target.superuser_granted_at,
        permissions=permissions_of(target),
        changed=changed,
    )
    had_hunter = Permission.HUNTER in previous
    has_hunter = Permission.HUNTER in requested
    if changed and had_hunter != has_hunter:
        # Losing Hunter stops it at once - paused, nothing scheduled, the Gmail
        # grant revoked - and gaining it again lifts only the pause that set.
        # Any other change leaves Hunter alone. After the answer is built: the
        # hook commits or rolls back its own work and must not touch this one.
        from server.services.hunter import lifecycle

        if has_hunter:
            await lifecycle.on_account_active(db, result.user_id)
        else:
            await lifecycle.on_account_inactive(db, result.user_id)
    return result
