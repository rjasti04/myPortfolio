"""Step-up authentication service and route dependencies for Hunter (R20).

Protects sensitive actions (credential reveal, vault export, account forget)
requiring password and optional TOTP verification within the past 300 seconds.
Grants are single-use per action and bound to the caller's active session.
"""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Any, Callable, Optional
import uuid

from fastapi import Depends, HTTPException, status
from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession
import structlog

from server.auth.dependencies import get_current_session_jti, require_superuser
from server.config.settings import HUNTER_STEP_UP_MAX_AGE_SECONDS
from server.db.database import get_db
from server.models.token import RefreshToken
from server.models.user import User
from server.services.auth_service import (
    CODE_LOCKED_DETAIL,
    CODE_TALLY,
    check_current_password,
    clear_tally,
    consume_totp,
    record_failure,
    reserve_attempt,
)

logger = structlog.get_logger(__name__)


def _as_utc(dt: datetime) -> datetime:
    """Ensure datetime is timezone-aware UTC."""
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


async def perform_step_up(
    db: AsyncSession,
    current_user: User,
    sid: Optional[str],
    password: str,
    totp_code: Optional[str] = None,
) -> dict[str, Any]:
    """Validates password and optional TOTP, granting step-up on the current session."""
    if not sid:
        logger.warning("step_up_missing_sid", user_id=str(current_user.id))
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="step_up_required",
        )

    now = datetime.now(timezone.utc)
    conditions = [RefreshToken.token_jti == sid]
    try:
        conditions.append(RefreshToken.id == uuid.UUID(sid))
    except (ValueError, TypeError):
        pass

    result = await db.execute(
        select(RefreshToken).where(
            RefreshToken.user_id == current_user.id,
            RefreshToken.is_revoked == False,
            or_(*conditions),
        )
    )
    session = result.scalars().first()
    if not session or _as_utc(session.expires_at) <= now:
        logger.warning("step_up_invalid_session", user_id=str(current_user.id), sid=sid)
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="step_up_required",
        )

    # Password check with account lockout tally enforcement
    await check_current_password(db, current_user, password, now, "step_up")

    # If 2FA enabled, verify TOTP with code lockout tally enforcement
    if current_user.is_totp_enabled:
        if not totp_code or not totp_code.strip():
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="2FA code required",
            )
        code = totp_code.strip()
        if not await reserve_attempt(db, current_user, CODE_TALLY, now, "step_up_rejected_code_locked"):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=CODE_LOCKED_DETAIL,
            )
        if not await consume_totp(db, current_user, code):
            record_failure(db, current_user, CODE_TALLY, now, "account_locked_due_to_failed_step_up")
            await db.commit()
            logger.warning("step_up_invalid_totp_code", user_id=str(current_user.id))
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Invalid 2FA code",
            )
        clear_tally(db, current_user, CODE_TALLY)

    # Grant step-up timestamp
    session.step_up_at = now
    await db.commit()
    logger.info("step_up_granted", user_id=str(current_user.id), sid=sid)

    return {
        "status": "ok",
        "step_up_at": now.isoformat(),
        "expires_in": HUNTER_STEP_UP_MAX_AGE_SECONDS,
    }


def require_step_up(action: str) -> Callable[..., Any]:
    """FastAPI route dependency ensuring single-use step-up verification."""

    async def _dependency(
        current_user: User = Depends(require_superuser),
        sid: Optional[str] = Depends(get_current_session_jti),
        db: AsyncSession = Depends(get_db),
    ) -> RefreshToken:
        if not sid:
            logger.warning("step_up_missing_sid_for_action", action=action, user_id=str(current_user.id))
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="step_up_required",
            )

        conditions = [RefreshToken.token_jti == sid]
        try:
            conditions.append(RefreshToken.id == uuid.UUID(sid))
        except (ValueError, TypeError):
            pass

        now = datetime.now(timezone.utc)
        result = await db.execute(
            select(RefreshToken).where(
                RefreshToken.user_id == current_user.id,
                RefreshToken.is_revoked == False,
                or_(*conditions),
            )
        )
        session = result.scalars().first()
        if not session or _as_utc(session.expires_at) <= now or session.step_up_at is None:
            logger.warning("step_up_required_unfulfilled", action=action, user_id=str(current_user.id), sid=sid)
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="step_up_required",
            )

        step_up_age = (now - _as_utc(session.step_up_at)).total_seconds()
        if step_up_age > HUNTER_STEP_UP_MAX_AGE_SECONDS or step_up_age < 0:
            logger.warning(
                "step_up_expired",
                action=action,
                user_id=str(current_user.id),
                sid=sid,
                age=step_up_age,
            )
            # Expired: clear step_up_at
            session.step_up_at = None
            await db.commit()
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="step_up_required",
            )

        # Single-use per action: consume the grant
        session.step_up_at = None
        await db.commit()
        logger.info("step_up_consumed", action=action, user_id=str(current_user.id), sid=sid)
        return session

    return _dependency
