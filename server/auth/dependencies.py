from fastapi import Depends, HTTPException, status
from fastapi.security import OAuth2PasswordBearer
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import and_, false, func, not_, or_
from sqlalchemy.future import select
from functools import cache
from typing import Literal, Optional
from server.db.database import get_db
from server.models.user import User
from server.auth.permissions import PERMISSION_COLUMNS, Permission
from server.auth.security import verify_token
from server.config.settings import ADMIN_EMAIL
import structlog
import uuid

logger = structlog.get_logger(__name__)
oauth2_scheme = OAuth2PasswordBearer(tokenUrl="/auth/login")
optional_oauth2_scheme = OAuth2PasswordBearer(tokenUrl="/auth/login", auto_error=False)

async def get_current_user(
    token: str = Depends(oauth2_scheme),
    db: AsyncSession = Depends(get_db)
) -> User:
    try:
        payload = verify_token(token, "access")
        user_id_str: str = payload.get("sub")
        if user_id_str is None:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Could not validate credentials",
                headers={"WWW-Authenticate": "Bearer"},
            )
        try:
            user_id = uuid.UUID(user_id_str)
        except ValueError:
            raise HTTPException(status_code=401, detail="Invalid user ID format") from None
    except HTTPException:
        raise
    except Exception as e:
        logger.error("jwt_validation_error", error=str(e))
        # `from None`: the cause is logged above, and chaining it onto the
        # response risks leaking parser internals to an unauthenticated caller.
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Could not validate credentials",
            headers={"WWW-Authenticate": "Bearer"},
        ) from None

    result = await db.execute(select(User).where(User.id == user_id))
    user = result.scalars().first()

    if user is None:
        # 401, not 404. The token is well-formed and correctly signed but names
        # a row that no longer exists - a hard-purged account, reachable when
        # `register_user` clears one soft-deleted more than 30 days ago. That is
        # a rejected credential, and the rest of the codebase already says so:
        # `refresh_user_token` answers 401 for exactly this case. A 404 also
        # reads to a client as "no such endpoint", so the browser could not tell
        # a dead credential from a routing mistake and left the stale token in
        # storage forever.
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Could not validate credentials",
            headers={"WWW-Authenticate": "Bearer"},
        )
    if not user.is_active:
        raise HTTPException(status_code=400, detail="Inactive user")

    return user

async def get_current_session_jti(
    token: str = Depends(optional_oauth2_scheme),
) -> Optional[str]:
    """The refresh-token jti this access token was minted alongside.

    Identifies which of the caller's sessions is making the request, which is
    what lets `GET /auth/sessions` mark one row `is_current` and what lets
    "log out all other devices" keep the caller signed in. Returns None for a
    token issued before the `sid` claim shipped, or for anything unreadable -
    this only ever *narrows* a revocation, so failing to resolve it costs the
    caller their own session rather than sparing somebody else's.

    Deliberately does no authorisation of its own: it is always paired with
    `get_current_user`, which is what actually rejects a bad token.
    """
    if not token:
        return None
    try:
        return verify_token(token, "access").get("sid")
    except HTTPException:
        return None


async def get_optional_current_user(
    token: str = Depends(optional_oauth2_scheme),
    db: AsyncSession = Depends(get_db)
) -> Optional[User]:
    if not token:
        return None
    try:
        return await get_current_user(token=token, db=db)
    except HTTPException:
        return None


def resolve_role(user: User) -> Literal["admin", "superuser", "user"]:
    """The highest role that applies to this user.

    - admin: verified email matches ADMIN_EMAIL (configuration, never the DB).
    - superuser: holds a superuser_granted_at grant.
    - user: everyone else.

    An empty ADMIN_EMAIL is the kill switch: no admin, and superuser grants are
    ignored (they survive in the DB but resolve to 'user' until re-enabled).
    The role is resolved from the live DB row on every request, never from a
    JWT claim, so a revocation takes effect immediately.
    """
    if ADMIN_EMAIL and (user.email or "").strip().lower() == ADMIN_EMAIL:
        # Verified address required: login already refuses unverified accounts,
        # but an explicit check here closes the resolver independently.
        if user.email_verified_at is not None:
            return "admin"
    if ADMIN_EMAIL and user.superuser_granted_at is not None:
        return "superuser"
    return "user"


def role_condition(role: Literal["admin", "superuser", "user"]):
    """The SQL mirror of `resolve_role`, for filtering the user list by role.

    Kept beside the resolver so the rule lives in one module, and a test checks
    the two agree for every combination of address, verification and grant.
    Emails are stored lowercase, but the comparison lowers them anyway, as the
    resolver does.
    """
    if not ADMIN_EMAIL:
        is_admin = false()
        is_superuser = false()
    else:
        is_admin = and_(
            func.lower(func.trim(User.email)) == ADMIN_EMAIL,
            User.email_verified_at.is_not(None),
        )
        is_superuser = and_(not_(is_admin), User.superuser_granted_at.is_not(None))
    if role == "admin":
        return is_admin
    if role == "superuser":
        return is_superuser
    return not_(or_(is_admin, is_superuser))


def has_permission(user: User, permission: Permission) -> bool:
    """Whether this account holds `permission` right now (ADR-037).

    The admin holds all five; a superuser holds exactly the permissions whose
    column is true; anyone else holds none. Under the kill switch (empty
    ADMIN_EMAIL) `resolve_role` makes everyone a user, so nobody holds anything
    - and the columns are left as they are, to apply again once it is lifted.
    Read from the live row, like the role, so a revocation takes effect on the
    next request and the next background pass.
    """
    role = resolve_role(user)
    if role == "admin":
        return True
    if role == "superuser":
        return bool(getattr(user, PERMISSION_COLUMNS[permission]))
    return False


def permissions_of(user: User) -> list[Permission]:
    """Every permission `has_permission` grants this account, in canonical order."""
    return [permission for permission in Permission if has_permission(user, permission)]


def permission_condition(permission: Permission):
    """The SQL mirror of `has_permission`, for filtering the user list.

    Includes the admin, who holds every permission. Built from `role_condition`
    so the kill switch and the admin's verified-address rule stay in one place.
    """
    column = getattr(User, PERMISSION_COLUMNS[permission])
    return or_(role_condition("admin"), and_(role_condition("superuser"), column.is_(True)))


async def require_admin(current_user: User = Depends(get_current_user)) -> User:
    """Gate for admin-only routes (user list, role management).

    Fails closed when ADMIN_EMAIL is set empty (the kill switch).
    """
    if resolve_role(current_user) != "admin":
        logger.warning("admin_access_denied", user_id=str(current_user.id))
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Not permitted.")
    return current_user


@cache
def require_permission(permission: Permission):
    """Gate for a route open to the admin and superusers holding `permission`.

    Cached, so each permission has exactly one dependency object: a router-level
    `Depends(require_permission(p))` and a route-level one that returns the user
    resolve to the same callable, and FastAPI runs it once per request. The 403
    is the same whichever permission is missing, so a probing account learns
    nothing about which areas exist. Fails closed under the kill switch.
    """

    async def dependency(current_user: User = Depends(get_current_user)) -> User:
        if not has_permission(current_user, permission):
            logger.warning(
                "permission_denied", user_id=str(current_user.id), permission=permission.value
            )
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Not permitted.")
        return current_user

    dependency.__name__ = f"require_permission_{permission.value}"
    return dependency
