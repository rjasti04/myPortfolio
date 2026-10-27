"""The API side of scheduling: pace inputs, the lease reaper, consent, pause and
anomaly detection (R56, R59, R61).

The worker claims and fences its own leases (S17). What lives here is what the
API decides about them: when an application may run (`pace_inputs` feeds the
pure `pace.next_slot`), what happens to a lease the worker let expire
(`reap`), and when automation must stop (`auto_pause`, `check_anomalies`).
Nothing here commits unless its docstring says so; the caller owns the
transaction.
"""

from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Optional, Union

import structlog
from fastapi import HTTPException
from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from server.config import settings
from server.models.audit_event import AuditEvent
from server.models.hunter import HunterApplication, HunterApplicationEvent, HunterPortalAccount, HunterProfile
from server.services.hunter import pace, pipeline
from server.services.hunter.common import as_utc, utcnow, write_audit
from server.services.hunter.lifecycle import INACTIVE

logger = structlog.get_logger(__name__)

AUTO_MODES = frozenset({"auto_strong", "auto_all", "autonomous"})
# Approved and on their way to the employer: what counts against a company's
# caps before anything was submitted.
IN_FLIGHT = ("scheduled", "submitting", "submit_uncertain", "awaiting_verification")
# Open at the employer: in flight, or submitted with no final answer yet.
OPEN = IN_FLIGHT + ("submitted", "responded", "interviewing", "offer")
COMPANY_WINDOW = timedelta(days=30)
CONSENT_EXPIRING = timedelta(days=5)

# R61: three of these in a row from the worker pause automation.
ANOMALY_REASONS = frozenset({
    "adapter_error", "form_changed", "page_timeout", "navigation_blocked", "confirmation_missing",
    "captcha_present", "login_wall", "portal_login_failed",
})
ANOMALY_RUN = 3
AUTO_ANOMALY = "auto_anomaly"
USER_PAUSE = "user"
RESUMED_AUDIT = "hunter.automation.resumed"


# --- pace -------------------------------------------------------------------------------


@dataclass
class PaceInputs:
    config: pace.PaceConfig
    clicks: int
    last_click: Optional[datetime]
    company_recent: int
    company_open: int

    def next_slot(self, now: datetime) -> Union[pace.Slot, pace.Refusal]:
        return pace.next_slot(
            self.config, now, self.clicks, self.last_click, self.company_recent, self.company_open
        )


def config_for(profile: HunterProfile) -> pace.PaceConfig:
    return pace.PaceConfig(
        timezone=profile.pace_timezone or "UTC",
        start_min=profile.pace_active_start_min,
        end_min=profile.pace_active_end_min,
        active_days=profile.pace_active_days,
        max_per_day=profile.pace_max_per_day,
        admin_max_per_day=profile.admin_max_per_day,
        min_interval_minutes=profile.pace_min_interval_minutes,
        next_eligible_at=as_utc(profile.next_eligible_at),
        per_company_cap_30d=profile.per_company_cap_30d,
        max_open_per_company=profile.max_open_per_company,
    )


async def pace_inputs(
    db: AsyncSession, profile: HunterProfile, application: Optional[HunterApplication], now: datetime
) -> PaceInputs:
    """Everything `pace.next_slot` needs, from the ledger (spec: "Pace is
    ledger-based"). `application` is the one being placed - excluded from its
    company's counts - or None for "the next slot in general"."""
    user_id = profile.user_id
    day_start, day_end = pace.local_day_bounds(profile.pace_timezone, now)
    clicked = (
        HunterApplicationEvent.user_id == user_id,
        HunterApplicationEvent.event_type == "submit_clicked",
    )
    clicks = await db.scalar(
        select(func.count(HunterApplicationEvent.id)).where(
            *clicked,
            HunterApplicationEvent.created_at >= day_start,
            HunterApplicationEvent.created_at < day_end,
        )
    )
    last_click = await db.scalar(select(func.max(HunterApplicationEvent.created_at)).where(*clicked))
    company_recent = company_open = 0
    if application is not None and application.company_key:
        same_company = (
            HunterApplication.user_id == user_id,
            HunterApplication.company_key == application.company_key,
            HunterApplication.id != application.id,
        )
        company_recent = await db.scalar(
            select(func.count(HunterApplication.id)).where(
                *same_company,
                (HunterApplication.status.in_(IN_FLIGHT))
                | (
                    HunterApplication.submitted_at.is_not(None)
                    & (HunterApplication.submitted_at >= now - COMPANY_WINDOW)
                ),
            )
        )
        company_open = await db.scalar(
            select(func.count(HunterApplication.id)).where(*same_company, HunterApplication.status.in_(OPEN))
        )
    return PaceInputs(
        config=config_for(profile),
        clicks=int(clicks or 0),
        last_click=as_utc(last_click),
        company_recent=int(company_recent or 0),
        company_open=int(company_open or 0),
    )


async def slot_for(
    db: AsyncSession, profile: HunterProfile, application: Optional[HunterApplication], now: datetime
) -> Union[pace.Slot, pace.Refusal]:
    return (await pace_inputs(db, profile, application, now)).next_slot(now)


def refusal_block(refusal: pace.Refusal) -> str:
    """The block reason a pace refusal leaves on an application handed back
    to the user. An empty window cannot be saved (the profile validates it),
    so it reads as "no automation for this one"."""
    return pace.COMPANY_CAP if refusal.reason == pace.COMPANY_CAP else "adapter_not_available"


# --- consent and pause ----------------------------------------------------------------------


def consent_state(profile: HunterProfile, now: datetime) -> tuple[str, Optional[datetime]]:
    """`ok`, `expiring` (5 days or fewer left) or `expired`, and when it
    lapses. No confirmation at all is `expired`."""
    confirmed = as_utc(profile.auto_mode_confirmed_at)
    if confirmed is None:
        return "expired", None
    expires = confirmed + timedelta(days=settings.HUNTER_CONSENT_MAX_AGE_DAYS)
    if now >= expires:
        return "expired", expires
    return ("expiring" if expires - now <= CONSENT_EXPIRING else "ok"), expires


def consent_valid(profile: HunterProfile, now: datetime) -> bool:
    return consent_state(profile, now)[0] != "expired"


def is_paused(profile: HunterProfile) -> bool:
    """Automation stops for a paused mode, a pause, or an admin suspension."""
    return profile.apply_mode == "paused" or profile.paused_at is not None or profile.admin_suspended_at is not None


def effective_mode(profile: HunterProfile, now: datetime, override: Optional[str] = None) -> str:
    """The mode automation acts on: the search's override else the profile's,
    `paused` while paused, and `review_each` for an auto mode whose consent
    lapsed (R61)."""
    if is_paused(profile):
        return "paused"
    mode = override or profile.apply_mode
    if mode in AUTO_MODES and not consent_valid(profile, now):
        return "review_each"
    return mode


# A row whose version moves under a return-to-review (the worker's claim, a
# heartbeat) is re-read and tried again this many times.
RETURN_ATTEMPTS = 3


async def return_to_review(db: AsyncSession, user_id, event_type: str, reason: str) -> int:
    """Hand every `scheduled` row of the user back for review, each committed
    on its own. A row that changed meanwhile is re-read and retried (bounded);
    one that left `scheduled` (claimed, unscheduled) is left alone. Returns
    how many moved. Commits."""
    ids = (
        await db.execute(
            select(HunterApplication.id).where(
                HunterApplication.user_id == user_id, HunterApplication.status == "scheduled"
            )
        )
    ).scalars().all()
    moved = 0
    for application_id in ids:
        for _ in range(RETURN_ATTEMPTS):
            application = await db.get(HunterApplication, application_id, populate_existing=True)
            if application is None or application.status != "scheduled":
                break
            try:
                await pipeline.transition(
                    db, application, "ready_for_review", actor="system", reason_code=reason,
                    values={"scheduled_at": None},
                )
                pipeline.record_event(db, application, event_type, actor="system", reason_code=reason)
                await db.commit()
                moved += 1
                break
            except HTTPException:
                # `transition` rolled back its compare-and-set; read again.
                await db.rollback()
    return moved


async def pause(db: AsyncSession, profile: HunterProfile, reason: str) -> int:
    """Stop automation and hand every `scheduled` row back for review.

    The lifecycle's `account_inactive` pause is never overwritten, and a
    user's pause does not soften an anomaly pause (resuming from that one
    restarts the warm-up). The pause is committed first, so a row racing the
    return to review can never roll it back (review #8). Returns how many
    rows were unscheduled. Commits.
    """
    current = profile.paused_reason if profile.paused_at is not None else None
    if current != INACTIVE and not (current == AUTO_ANOMALY and reason == USER_PAUSE):
        profile.paused_reason = reason
    if profile.paused_at is None:
        profile.paused_at = utcnow()
    user_id, paused_reason = profile.user_id, profile.paused_reason
    await db.commit()
    event_type = "unscheduled" if reason == USER_PAUSE else "auto_paused"
    return await return_to_review(db, user_id, event_type, paused_reason)


async def auto_pause(db: AsyncSession, profile: HunterProfile, reason: str = AUTO_ANOMALY) -> int:
    return await pause(db, profile, reason)


UNCERTAIN_AUDIT = "hunter.worker.submit_uncertain"


async def _resumed_at(db: AsyncSession, user_id) -> Optional[datetime]:
    """When the user last resumed automation: outcomes before it are spent."""
    return as_utc(
        await db.scalar(
            select(func.max(AuditEvent.created_at)).where(
                AuditEvent.subject_user_id == user_id, AuditEvent.event_type == RESUMED_AUDIT
            )
        )
    )


async def pause_on_uncertain(db: AsyncSession, user_id, since: datetime) -> bool:
    """R61: any `submitting -> submit_uncertain` pauses at once, whoever made
    it. The worker can make that move but cannot write `audit_events`, so the
    audit row the reaper writes for its own is written here for the worker's:
    one per application, whichever path saw it first.

    Only moves after `since` and after the user's last resume count, so a
    resume is not undone by the event that caused the pause. True when it
    paused; the caller commits.
    """
    resumed = await _resumed_at(db, user_id)
    statement = select(HunterApplicationEvent.application_id).where(
        HunterApplicationEvent.user_id == user_id,
        HunterApplicationEvent.event_type == "transition",
        HunterApplicationEvent.from_status == "submitting",
        HunterApplicationEvent.to_status == "submit_uncertain",
        HunterApplicationEvent.actor.in_(("worker", "system")),
        HunterApplicationEvent.created_at >= since,
    )
    if resumed is not None:
        statement = statement.where(HunterApplicationEvent.created_at > resumed)
    uncertain = list(dict.fromkeys((await db.execute(statement.order_by(HunterApplicationEvent.id))).scalars()))
    if not uncertain:
        return False
    audited = {
        (details or {}).get("application_id")
        for details in (
            await db.execute(
                select(AuditEvent.details).where(
                    AuditEvent.subject_user_id == user_id, AuditEvent.event_type == UNCERTAIN_AUDIT
                )
            )
        ).scalars()
    }
    for application_id in uncertain:
        if str(application_id) not in audited:
            write_audit(db, user_id, UNCERTAIN_AUDIT, details={"application_id": str(application_id)})
    profile = (await db.execute(select(HunterProfile).where(HunterProfile.user_id == user_id))).scalar_one_or_none()
    if profile is None:
        return False
    if profile.paused_at is not None and profile.paused_reason in (AUTO_ANOMALY, INACTIVE):
        return False
    # Not paused, or paused by the user: an uncertain click makes it an
    # anomaly pause, so the resume restarts the warm-up (review #15).
    await auto_pause(db, profile, AUTO_ANOMALY)
    logger.info("hunter_auto_paused", user_id=str(user_id), reason="submit_uncertain")
    return True


async def check_anomalies(db: AsyncSession, user_id) -> bool:
    """Pause the user's automation after `ANOMALY_RUN` worker outcomes in a row
    whose reason is in `ANOMALY_REASONS` (R61). True when it paused.

    An outcome is a ledger move out of `submitting` - the worker's own, or the
    broker's `submitted` (actor `system`), which is the success that resets
    the run. Only outcomes since the user last resumed count, so a resume is
    not undone by the run that caused the pause. The caller commits.
    """
    profile = (await db.execute(select(HunterProfile).where(HunterProfile.user_id == user_id))).scalar_one_or_none()
    if profile is None or profile.paused_at is not None:
        return False
    since = await _resumed_at(db, user_id)
    statement = select(HunterApplicationEvent.reason_code, HunterApplicationEvent.to_status).where(
        HunterApplicationEvent.user_id == user_id,
        HunterApplicationEvent.event_type == "transition",
        HunterApplicationEvent.from_status == "submitting",
        HunterApplicationEvent.actor.in_(("worker", "system")),
    )
    if since is not None:
        statement = statement.where(HunterApplicationEvent.created_at > since)
    recent = (await db.execute(statement.order_by(HunterApplicationEvent.id.desc()).limit(ANOMALY_RUN))).all()
    if len(recent) < ANOMALY_RUN or not all(
        to_status != "submitted" and reason in ANOMALY_REASONS for reason, to_status in recent
    ):
        return False
    await auto_pause(db, profile, AUTO_ANOMALY)
    logger.info("hunter_auto_paused", user_id=str(user_id), reason=AUTO_ANOMALY)
    return True


# --- the reaper (R59) ------------------------------------------------------------------------


_LEASE_CLEARED = {"lease_owner": None, "lease_token": None, "lease_expires_at": None}


async def _reap_one(db: AsyncSession, application: HunterApplication, now: datetime) -> str:
    profile = (
        await db.execute(select(HunterProfile).where(HunterProfile.user_id == application.user_id))
    ).scalar_one_or_none()
    attempt = application.attempt_count or 0
    if application.submit_clicked_at is not None:
        # The click may have reached the employer: never retried, only the
        # user can say what happened (R67).
        await pipeline.transition(
            db, application, "submit_uncertain", actor="system", reason_code="lease_expired",
            details={"attempt": attempt}, values=dict(_LEASE_CLEARED),
        )
        pipeline.record_event(db, application, "lease_expired", actor="system", details={"attempt": attempt})
        if profile is not None:
            await auto_pause(db, profile, AUTO_ANOMALY)
        write_audit(
            db, application.user_id, UNCERTAIN_AUDIT,
            details={"application_id": str(application.id), "attempt": attempt},
        )
        return "submit_uncertain"

    pipeline.record_event(db, application, "lease_expired", actor="system", details={"attempt": attempt})
    if attempt >= settings.HUNTER_MAX_ATTEMPTS or profile is None:
        await pipeline.transition(
            db, application, "awaiting_submission", actor="system", block_reason="attempts_exhausted",
            details={"attempt": attempt}, values={**_LEASE_CLEARED, "scheduled_at": None},
        )
        return "attempts_exhausted"
    slot = await slot_for(db, profile, application, now)
    if isinstance(slot, pace.Refusal):
        await pipeline.transition(
            db, application, "awaiting_submission", actor="system", block_reason=refusal_block(slot),
            details={"attempt": attempt}, values={**_LEASE_CLEARED, "scheduled_at": None},
        )
        return slot.reason
    await pipeline.transition(
        db, application, "scheduled", actor="system", reason_code="lease_expired",
        details={"attempt": attempt, "scheduled_at": slot.at.isoformat()},
        values={**_LEASE_CLEARED, "scheduled_at": slot.at},
    )
    if is_paused(profile):
        # Paused since the claim: the row goes back for review like every
        # other scheduled one (R61).
        await return_to_review(db, profile.user_id, "auto_paused", profile.paused_reason or "paused")
    return "rescheduled"


async def _expired_ids(db: AsyncSession, now: datetime) -> list:
    return list(
        (
            await db.execute(
                select(HunterApplication.id).where(
                    HunterApplication.status == "submitting", HunterApplication.lease_expires_at < now
                )
            )
        ).scalars()
    )


async def reap(db: AsyncSession, now: datetime) -> dict[str, int]:
    """Handle every `submitting` row whose lease expired before `now`, and
    clear expired portal-account leases. Commits after each row, so one bad
    row stops nothing else."""
    expired = await _expired_ids(db, now)
    outcomes: dict[str, int] = {}
    for application_id in expired:
        try:
            application = await db.get(HunterApplication, application_id, populate_existing=True)
            # Re-checked on the row as it is now (review #1): a heartbeat
            # between the sweep's select and this read renewed the lease, and
            # the click journal decides uncertain-or-retry from this read.
            expires = as_utc(application.lease_expires_at) if application is not None else None
            if application is None or application.status != "submitting" or expires is None or expires >= now:
                continue
            outcome = await _reap_one(db, application, now)
            await db.commit()
            outcomes[outcome] = outcomes.get(outcome, 0) + 1
        except Exception as exc:  # noqa: BLE001 - one row must not stop the sweep
            await db.rollback()
            logger.error("hunter_reap_failed", application_id=str(application_id), error=type(exc).__name__)
    cleared = await db.execute(
        update(HunterPortalAccount)
        .where(HunterPortalAccount.lease_expires_at.is_not(None), HunterPortalAccount.lease_expires_at < now)
        .values(lease_token=None, lease_expires_at=None)
        .execution_options(synchronize_session=False)
    )
    await db.commit()
    if cleared.rowcount:
        outcomes["portal_leases_cleared"] = cleared.rowcount
    return outcomes


# --- GET /automation/status and the pause routes (R61) -------------------------------------


async def automation_status(db: AsyncSession, profile: HunterProfile, now: datetime) -> dict:
    """The fields of `AutomationStatusOut` (spec §2.1a)."""
    from server.services.hunter import broker, portal_gate

    worker = broker.worker_status()
    state, expires = consent_state(profile, now)
    inputs = await pace_inputs(db, profile, None, now)
    slot = inputs.next_slot(now) if settings.HUNTER_WORKER_ENABLED else None
    return {
        "worker_enabled": bool(settings.HUNTER_WORKER_ENABLED),
        "worker_online": bool(worker.get("online")),
        "last_ping_at": worker.get("last_ping_at"),
        "consent_state": state,
        "consent_expires_at": expires,
        "paused_at": profile.paused_at,
        "paused_reason": profile.paused_reason if profile.paused_at is not None else None,
        "warmup_remaining": profile.warmup_remaining or 0,
        "effective_mode": effective_mode(profile, now),
        "next_slot": slot.at if isinstance(slot, pace.Slot) else None,
        "clicks_today": inputs.clicks,
        "portal_automation_available": portal_gate.available(profile, now),
        "portal_automation_offered": bool(settings.HUNTER_PORTAL_AUTOMATION_ENABLED),
    }


def resume(db: AsyncSession, profile: HunterProfile, request=None) -> None:
    """Clear a pause the user may clear (the caller has checked that and spent
    the step-up). An anomaly pause restarts a short warm-up. The caller
    commits."""
    if profile.paused_reason == AUTO_ANOMALY:
        profile.warmup_remaining = 3
    reason = profile.paused_reason
    profile.paused_at = None
    profile.paused_reason = None
    # `check_anomalies` counts only outcomes after this row.
    write_audit(db, profile.user_id, RESUMED_AUDIT, request, details={"paused_reason": reason})
