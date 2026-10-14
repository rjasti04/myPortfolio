from datetime import datetime, timezone
from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from sqlalchemy import and_, func, not_, or_, select
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession

from server.auth.dependencies import require_admin, resolve_role, role_condition
from server.config.settings import TRUSTED_PROXY_NETWORKS
from server.db.database import get_db
from server.models.audit_event import AuditEvent
from server.models.token import RefreshToken
from server.models.user import User
from server.schemas.admin import (
    AccountStatus,
    AdminUserItem,
    AdminUserListResponse,
    SuperuserGrantRequest,
    SuperuserGrantResponse,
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


@router.patch("/{user_id}/superuser", response_model=SuperuserGrantResponse)
async def set_superuser(
    user_id: UUID,
    payload: SuperuserGrantRequest,
    request: Request,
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
    refusal = _GRANT_REFUSALS.get(_status(target, datetime.now(timezone.utc)))
    if payload.enabled and refusal:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=refusal)

    currently_enabled = target.superuser_granted_at is not None
    changed = currently_enabled != payload.enabled
    if changed:
        previous_role = resolve_role(target)
        target.superuser_granted_at = datetime.now(timezone.utc) if payload.enabled else None
        next_role = resolve_role(target)
        user_agent = request.headers.get("user-agent")
        db.add(
            AuditEvent(
                event_type=(
                    "admin_superuser_granted" if payload.enabled else "admin_superuser_revoked"
                ),
                actor_user_id=admin.id,
                subject_user_id=target.id,
                # The same reader the sign-in audit and the rate limiter use, so
                # a named proxy records the admin rather than the proxy.
                ip_address=client_ip_from_request(request, TRUSTED_PROXY_NETWORKS)[:64],
                user_agent=user_agent[:512] if user_agent else None,
                details={"previous_role": previous_role, "new_role": next_role},
            )
        )
        try:
            await db.commit()
        except SQLAlchemyError:
            await db.rollback()
            raise

    result = SuperuserGrantResponse(
        user_id=target.id,
        role=resolve_role(target),
        superuser_granted_at=target.superuser_granted_at,
        changed=changed,
    )
    if changed:
        # Hunter (ADR-027) is superuser-only: a revoke stops it at once - paused,
        # nothing scheduled, the Gmail grant revoked - and a new grant lifts
        # only the pause a revoke set. After the answer is built: the hook
        # commits or rolls back its own work and must not touch this one.
        from server.services.hunter import lifecycle

        if payload.enabled:
            await lifecycle.on_account_active(db, result.user_id)
        else:
            await lifecycle.on_account_inactive(db, result.user_id)
    return result
