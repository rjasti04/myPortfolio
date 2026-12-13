"""Step-up re-authentication for Hunter's most sensitive actions (R20).

A bearer token is not enough to read a stored password: one lifted from a
browser would otherwise hand over every portal login in the vault. Reveal,
export and forget therefore need the password - and the TOTP code, when 2FA is
on - re-entered within `HUNTER_STEP_UP_MAX_AGE_SECONDS` on the very session
making the request.

The grant lives on the caller's own `refresh_tokens` row (`step_up_at`), found
through the access token's `sid` claim, so it cannot be carried to another
device, and it dies with the session: a revoked or expired row grants nothing.
A grant is spent by the first action that uses it - each reveal, export or
forget needs its own - which is what "single-use per action" means here.

Phase 2 adds `enable_auto_mode` (turning an automatic mode on through `PUT
/profile`, or `POST /automation/confirm`) and resuming a paused automation
(R60, R61). Both need one only conditionally, so they call `spend_step_up`.

Saving a password the user typed (a vault import, or a rotation to one) spends
a grant too: the vault refuses the account's own password there, and without a
step-up that refusal would answer "is this the account password?" for anyone
holding a stolen bearer token, outside every lockout tally.
"""

from datetime import timedelta
from typing import Optional

from fastapi import Depends, HTTPException, Request, status
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from server.auth.dependencies import get_current_session_jti, require_permission
from server.auth.permissions import Permission
from server.config.settings import HUNTER_STEP_UP_MAX_AGE_SECONDS
from server.db.database import get_db
from server.models.token import RefreshToken
from server.models.user import User
from server.schemas.hunter import StepUpIn, StepUpOut
from server.services import auth_service
from server.services.hunter.common import STEP_UP_REQUIRED, as_utc, coded, utcnow, write_audit


def _step_up_required() -> HTTPException:
    return coded(status.HTTP_403_FORBIDDEN, STEP_UP_REQUIRED)


async def _live_session(db: AsyncSession, user: User, sid: Optional[str], now) -> RefreshToken:
    """The caller's own session row: theirs, not revoked, not expired."""
    if not sid:
        raise _step_up_required()
    row = (
        await db.execute(
            select(RefreshToken).where(RefreshToken.token_jti == sid, RefreshToken.user_id == user.id)
        )
    ).scalar_one_or_none()
    if row is None or row.is_revoked or as_utc(row.expires_at) <= now:
        raise _step_up_required()
    return row


async def grant_step_up(
    db: AsyncSession,
    user: User,
    data: StepUpIn,
    sid: Optional[str],
    request: Optional[Request] = None,
    *,
    audit_event: str = "hunter.step_up.granted",
    attempt_tag: str = "hunter_step_up",
) -> StepUpOut:
    """Re-check the password (and TOTP) and mark the caller's session.

    Held to the same lockout tallies as login and every other re-check
    (`auth_service.check_current_password`, `reserve_attempt`), and on the
    strict per-IP auth budget (`AUTH_RATE_LIMITED_PATHS`), so the step-up is
    not a cheaper place to guess a password than the login form.

    `audit_event` and `attempt_tag` name the caller in the audit trail and the
    lockout log; Hunter keeps the defaults, Quant passes its own (ADR-035, A7).
    The grant itself is one per session either way.
    """
    now = utcnow()
    session_row = await _live_session(db, user, sid, now)
    await auth_service.check_current_password(db, user, data.password, now, attempt_tag)

    if not user.is_totp_enabled:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="totp_required_for_step_up")
    if not data.code:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="code_required")
    if not await auth_service.reserve_attempt(
        db, user, auth_service.CODE_TALLY, now, f"{attempt_tag}_rejected_code_locked"
    ):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=auth_service.CODE_LOCKED_DETAIL)
    if not await auth_service.consume_totp(db, user, data.code):
        auth_service.record_failure(
            db, user, auth_service.CODE_TALLY, now, f"account_locked_due_to_failed_{attempt_tag}"
        )
        await db.commit()
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid 2FA code")
    auth_service.clear_tally(db, user, auth_service.CODE_TALLY)

    granted = await db.execute(
        update(RefreshToken)
        .where(RefreshToken.id == session_row.id, RefreshToken.is_revoked.is_(False))
        .values(step_up_at=now)
        .execution_options(synchronize_session=False)
    )
    if granted.rowcount != 1:
        await db.commit()
        raise _step_up_required()
    write_audit(db, user.id, audit_event, request)
    await db.commit()
    return StepUpOut(
        step_up_expires_at=now + timedelta(seconds=HUNTER_STEP_UP_MAX_AGE_SECONDS),
        max_age_seconds=HUNTER_STEP_UP_MAX_AGE_SECONDS,
    )


async def spend_step_up(db: AsyncSession, user: User, sid: Optional[str]) -> None:
    """Spend the caller's step-up grant, or raise 403 `step_up_required`.

    Refused when the token has no `sid`, when the session row is not the
    caller's or is revoked or expired, when no grant was made, or when it is
    older than the maximum age. The grant is cleared with a compare-and-set on
    the value just read, so two requests racing on one grant cannot both pass.
    Commits, so a grant is spent even if the action then fails.
    """
    now = utcnow()
    row = await _live_session(db, user, sid, now)
    granted_at = as_utc(row.step_up_at)
    if granted_at is None or (now - granted_at).total_seconds() > HUNTER_STEP_UP_MAX_AGE_SECONDS:
        raise _step_up_required()
    spent = await db.execute(
        update(RefreshToken)
        .where(RefreshToken.id == row.id, RefreshToken.step_up_at == row.step_up_at)
        .values(step_up_at=None)
        .execution_options(synchronize_session=False)
    )
    if spent.rowcount != 1:
        raise _step_up_required()
    await db.commit()


def require_step_up(action: str, gate=require_permission(Permission.HUNTER)):
    """Dependency for a route that always needs a fresh step-up; spends the
    grant through `spend_step_up`. A route that needs one only for some
    requests calls `spend_step_up` itself.

    `gate` is the dependency the caller must pass first: the Hunter permission
    by default (the same cached object the Hunter routers use, ADR-037),
    `require_admin` for Quant (R45), so a superuser holding a grant - or the
    Quant permission - still cannot spend it on an admin-only action."""

    async def dependency(
        user: User = Depends(gate),
        sid: Optional[str] = Depends(get_current_session_jti),
        db: AsyncSession = Depends(get_db),
    ) -> User:
        await spend_step_up(db, user, sid)
        return user

    dependency.__name__ = f"require_step_up_{action}"
    return dependency
