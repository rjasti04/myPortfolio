"""Small pieces every Hunter service shares: the clock, coded HTTP refusals and
the audit writer."""

from datetime import datetime, timezone
from typing import Any, Optional

from fastapi import HTTPException, Request, status
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.ext.asyncio import AsyncSession

from server.config.settings import TRUSTED_PROXY_NETWORKS
from server.models.audit_event import AuditEvent
from server.utils.ip_utils import client_ip_from_request

# The refusals the UI branches on carry these codes as `detail`.
STEP_UP_REQUIRED = "step_up_required"
PHASE_UNAVAILABLE = "phase_unavailable"
SNAPSHOT_MISMATCH = "snapshot_mismatch"
CLAIMS_UNACKNOWLEDGED = "l3_claims_unacknowledged"
VERSION_CONFLICT = "version_conflict"
AI_BUDGET_EXHAUSTED = "ai_budget_exhausted"
AI_BUSY = "ai_busy"
# A user's own Bedrock API key (ADR-030). Each fits the 48-character
# `block_reason` and `ai_keys.last_error` columns.
AI_KEY_REFUSED = "ai_key_refused"
AI_KEY_THROTTLED = "ai_key_throttled"
AI_KEY_MODEL_UNAVAILABLE = "ai_key_model_unavailable"
AI_KEY_UNREADABLE = "ai_key_unreadable"
AI_KEY_NO_DOCUMENTS = "ai_key_no_documents"
AI_KEY_LIMIT = "ai_key_limit"
AI_KEY_LABEL_TAKEN = "ai_key_label_taken"
AI_KEY_RATE_LIMITED = "ai_key_rate_limited"
AI_KEYS_NOT_CONFIGURED = "ai_keys_not_configured"


def dialect_insert(db: AsyncSession):
    """The INSERT construct with `on_conflict_do_nothing` for this database -
    the idiom `event_controller` uses, since SQLite runs the test suite."""
    return sqlite_insert if db.get_bind().dialect.name == "sqlite" else pg_insert


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


def as_utc(value: Optional[datetime]) -> Optional[datetime]:
    """A naive timestamp from SQLite read as UTC; an aware one left alone."""
    if value is None:
        return None
    return value if value.tzinfo else value.replace(tzinfo=timezone.utc)


def coded(status_code: int, code: str) -> HTTPException:
    return HTTPException(status_code=status_code, detail=code)


def not_found() -> HTTPException:
    """404 for "missing" and "not yours" alike - never 403 for another user's id,
    which would confirm the id exists (spec §2.2)."""
    return HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="not_found")


def conflict(code: str) -> HTTPException:
    return coded(status.HTTP_409_CONFLICT, code)


def unavailable(code: str) -> HTTPException:
    return coded(status.HTTP_503_SERVICE_UNAVAILABLE, code)


def unprocessable(code: str) -> HTTPException:
    # The literal, not the starlette constant: its name changed between releases.
    return coded(422, code)


def too_many(code: str) -> HTTPException:
    return coded(status.HTTP_429_TOO_MANY_REQUESTS, code)


def write_audit(
    db: AsyncSession,
    user_id,
    event_type: str,
    request: Optional[Request] = None,
    details: Optional[dict[str, Any]] = None,
) -> None:
    """One `audit_events` row for a sensitive Hunter action. The caller commits.

    `details` carries ids and kinds only - never a secret, an answer value or a
    mailbox address beyond what the row's subject already identifies.
    """
    ip_address = user_agent = None
    if request is not None:
        ip_address = client_ip_from_request(request, TRUSTED_PROXY_NETWORKS)[:64]
        agent = request.headers.get("user-agent")
        user_agent = agent[:512] if agent else None
    db.add(
        AuditEvent(
            # Set here rather than left to the server default, so the per-hour
            # limits that count these rows compare like with like on SQLite.
            created_at=utcnow(),
            event_type=event_type,
            actor_user_id=user_id,
            subject_user_id=user_id,
            ip_address=ip_address,
            user_agent=user_agent,
            details=details or None,
        )
    )
