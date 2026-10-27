"""The application state machine and its events ledger (R16, spec §2.4).

Every status change is a compare-and-set on `(status, version)`: the UPDATE
names the status and version the caller read, so of two requests racing on one
application exactly one wins and the other gets 409. Every change also writes
one `application_events` row in the same transaction - the ledger the metrics
read, so a status that moved without a row would not be counted.

Phase 2 states (scheduled, submitting, submit_uncertain, awaiting_verification)
exist in the table's CHECK constraint. The tables themselves live in
`states.py`, standard library only so the browser worker can share them (R54):
`TRANSITIONS` is the Phase-1 table and no Phase-1 path enters a Phase-2 state;
the Phase-2 moves are in `PHASE2_TRANSITIONS`, keyed by the actor making them.
"""

from typing import Any, Optional

from sqlalchemy import update
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm.attributes import set_committed_value

from server.models.hunter import HunterApplication, HunterApplicationEvent
from server.services.hunter.common import VERSION_CONFLICT, conflict, utcnow
from server.services.hunter.states import (  # noqa: F401 - re-exported
    EVENT_DETAIL_KEYS,
    STRUCTURED_DETAIL_KEYS,
    LIFECYCLE_TRANSITIONS,
    PHASE2_TRANSITIONS,
    TRANSITIONS,
    is_allowed,
)

OUTCOMES = ("responded", "interviewing", "offer", "rejected", "withdrawn")
RESPONSE_STATES = frozenset({"responded", "interviewing", "offer", "rejected"})
TERMINAL = frozenset({"skipped", "withdrawn", "rejected", "failed"})
# Reaching one of these ends an application's follow-up reminders (R81).
FOLLOW_UP_CLEARING = RESPONSE_STATES | {"withdrawn", "rejected"}


def _clean(details: Optional[dict[str, Any]]) -> Optional[dict[str, Any]]:
    if not details:
        return None
    kept = {key: value for key, value in details.items() if key in EVENT_DETAIL_KEYS and value is not None}
    return {
        key: value if isinstance(value, (int, float, bool)) or (key in STRUCTURED_DETAIL_KEYS and isinstance(value, list))
        else str(value)
        for key, value in kept.items()
    } or None


def can_transition(from_status: str, to_status: str) -> bool:
    return to_status in TRANSITIONS.get(from_status, frozenset())


def record_event(
    db: AsyncSession,
    application: HunterApplication,
    event_type: str,
    *,
    actor: str,
    from_status: Optional[str] = None,
    to_status: Optional[str] = None,
    reason_code: Optional[str] = None,
    actor_ref: Optional[str] = None,
    details: Optional[dict[str, Any]] = None,
) -> None:
    """One ledger row. The caller commits."""
    db.add(
        HunterApplicationEvent(
            application_id=application.id,
            user_id=application.user_id,
            event_type=event_type,
            from_status=from_status,
            to_status=to_status,
            actor=actor,
            actor_ref=actor_ref,
            reason_code=reason_code,
            details=_clean(details),
            created_at=utcnow(),
        )
    )


async def transition(
    db: AsyncSession,
    application: HunterApplication,
    to_status: str,
    *,
    actor: str,
    reason_code: Optional[str] = None,
    block_reason: Optional[str] = None,
    expected_version: Optional[int] = None,
    details: Optional[dict[str, Any]] = None,
    values: Optional[dict[str, Any]] = None,
    allowed: Optional[dict[str, frozenset[str]]] = None,
) -> HunterApplication:
    """Move `application` to `to_status`, or raise 409. The caller commits.

    The move must be in `TRANSITIONS` or in `PHASE2_TRANSITIONS[actor]`
    (`states.is_allowed`), unless the caller names its own `allowed` table -
    the account lifecycle's `LIFECYCLE_TRANSITIONS` - which is then the only
    one consulted.

    `values` are further columns to set in the same UPDATE (timestamps, the
    package, the submitted document). `block_reason` is replaced on every
    transition, so a cleared block never lingers into the next state.
    """
    from_status = application.status
    permitted = (
        to_status in allowed.get(from_status, frozenset())
        if allowed is not None
        else is_allowed(from_status, to_status, actor)
    )
    if not permitted:
        raise conflict("invalid_transition")
    if expected_version is not None and expected_version != application.version:
        raise conflict(VERSION_CONFLICT)
    now = utcnow()
    changes = {
        "status": to_status,
        "status_changed_at": now,
        "block_reason": block_reason,
        "version": application.version + 1,
        **(values or {}),
    }
    if to_status in FOLLOW_UP_CLEARING:
        # The one choke point, so a reply recorded by mail, a suggestion or the
        # user ends the follow-up reminders alike (R81).
        changes["follow_up_due_at"] = None
    result = await db.execute(
        update(HunterApplication)
        .where(
            HunterApplication.id == application.id,
            HunterApplication.user_id == application.user_id,
            HunterApplication.status == from_status,
            HunterApplication.version == application.version,
        )
        .values(**changes)
        .execution_options(synchronize_session=False)
    )
    if result.rowcount != 1:
        await db.rollback()
        raise conflict(VERSION_CONFLICT)
    for name, value in changes.items():
        set_committed_value(application, name, value)
    record_event(
        db,
        application,
        "transition",
        actor=actor,
        from_status=from_status,
        to_status=to_status,
        reason_code=reason_code or block_reason,
        details=details,
    )
    return application


async def walk(
    db: AsyncSession, application: HunterApplication, path: list[str], *, actor: str, **kwargs
) -> HunterApplication:
    """Several transitions in order (queued then tailoring, say), each its own
    compare-and-set and its own event. Keyword arguments go to the last."""
    for step in path[:-1]:
        await transition(db, application, step, actor=actor)
    return await transition(db, application, path[-1], actor=actor, **kwargs)
