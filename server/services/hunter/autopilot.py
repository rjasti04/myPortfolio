"""The autopilot loop: Hunter Phase 2's scheduler (R62).

The `hunter-autopilot` lifespan task, started only when `HUNTER_WORKER_ENABLED`
and skipped under TESTING. Each pass runs these steps in order:

1. `reap` - expired worker leases (R59), then `verification_timeouts` -
   Workday accounts whose verification mail never came (R71);
2. `anomaly_sweep` - an uncertain click or a run of worker anomalies pauses
   the user (R61), then `pause_sweep` - nothing stays `scheduled` while paused -
   `unreported_login_sweep` - a sign-in attempt whose result never arrived fails
   closed - and `portal_attention_sweep` - work waiting on an account that needs
   the user goes to the user;
3. `consent_sweep` - system approvals whose consent lapsed go back (R61), then
   `supersede_portal_suggestions` - one pending portal suggestion per move;
4. `tailor_queued` - background tailoring of queued applications;
5. `auto_approve` - system approvals that pass every R63 condition;
6. `promote_verified` - Workday applications whose account became active;
7. `apply_portal_suggestions` - exact portal status matches (R74).

Every step takes `(session_factory, now)`, so a test drives one at a time on
the test session. Each opens a fresh session per user and catches per user, so
one user's failure - or one step's - stops nothing else. The reaper, the
verification timeouts and the sweeps schedule nothing: they only hand work back
or stop it. The whole loop starts only when `HUNTER_WORKER_ENABLED` is true
(`server/main.py`).
"""

import asyncio
from datetime import datetime, timedelta
from decimal import Decimal
from typing import Callable, Optional

import structlog
from fastapi import HTTPException
from sqlalchemy import func, or_, select

from server.config import settings
from server.models.hunter import (
    HunterAIUsage,
    HunterApplication,
    HunterApplicationEvent,
    HunterDocument,
    HunterPortalAccount,
    HunterPosting,
    HunterProfile,
    HunterSearch,
    HunterStatusSuggestion,
)
from server.models.audit_event import AuditEvent
from server.models.user import User
from server.services.hunter import ai_keys, budget, leases, pace, pipeline, verify
from server.services.hunter.common import utcnow

logger = structlog.get_logger(__name__)

# Background tailoring is one application per user per pass: a pass stays
# short, and the next one is 30 seconds away.
TAILOR_PER_PASS = 1
AUTO_APPROVE_PER_PASS = 5
# How many `ready_for_review` rows one pass looks at per user to find them.
AUTO_APPROVE_SCAN = 100
# ADR-032: the one mode whose approvals may carry unconfirmed L3 claims. Fit
# stands in for the claim brakes, and every claim sent is logged (R2, R3).
AUTONOMOUS = "autonomous"
# What `autonomous` still refuses: a document verification rejected, or one
# never verified at all. `flagged` is the brake it lifts.
AUTONOMOUS_VERIFICATIONS = frozenset({verify.PASS, verify.FLAGGED})
CLAIM_LOG_LIMIT = 200
CLAIM_TEXT_LIMIT = 500
NOT_AUTOMATED = frozenset({"copilot", "paused"})


async def _each_user(session_factory: Callable, user_ids, step: str, work) -> None:
    """Run `work(db, user_id)` per user in its own session; log and move on
    on failure (ids and error types only - never a value)."""
    for user_id in user_ids:
        async with session_factory() as db:
            try:
                await work(db, user_id)
            except Exception as exc:  # noqa: BLE001 - one user must not stop the step
                await db.rollback()
                logger.error("hunter_autopilot_step_failed", step=step, user_id=str(user_id), error=type(exc).__name__)


async def _profile(db, user_id) -> Optional[HunterProfile]:
    return (await db.execute(select(HunterProfile).where(HunterProfile.user_id == user_id))).scalar_one_or_none()


async def _override(db, application: HunterApplication, column):
    if application.search_id is None:
        return None
    return await db.scalar(
        select(column).where(HunterSearch.id == application.search_id, HunterSearch.user_id == application.user_id)
    )


async def _active_users(session_factory: Callable) -> list:
    """Users automation may act for: a mode that is neither `copilot` nor
    `paused`, no pause, no admin suspension."""
    async with session_factory() as db:
        return list(
            (
                await db.execute(
                    select(HunterProfile.user_id).where(
                        HunterProfile.apply_mode.not_in(tuple(NOT_AUTOMATED)),
                        HunterProfile.paused_at.is_(None),
                        HunterProfile.admin_suspended_at.is_(None),
                    )
                )
            ).scalars()
        )


# --- 1. the reaper --------------------------------------------------------------------------


async def reap(session_factory: Callable, now: datetime) -> dict:
    async with session_factory() as db:
        return await leases.reap(db, now)


async def verification_timeouts(session_factory: Callable, now: datetime) -> int:
    """R71: hands back what waits on an account unverified after 24 hours.
    Only ever hands work back, so it runs without the worker too."""
    from server.services.hunter import portal_accounts

    async with session_factory() as db:
        return await portal_accounts.verification_timeout_sweep(db, now)


# --- 2. anomalies (R61) ----------------------------------------------------------------------


# Users whose worker outcomes are this recent are re-checked each pass. A day,
# not minutes: a `submit_uncertain` the worker wrote while the API was down
# must still pause and be audited when it comes back (review #17). Outcomes
# before the user's last resume never count (`leases.pause_on_uncertain`).
ANOMALY_LOOKBACK = timedelta(hours=24)


async def anomaly_sweep(session_factory: Callable, now: datetime) -> None:
    """For every user with a recent move out of `submitting` (the worker's
    own, or the broker's): any `submit_uncertain` among them pauses at once
    and is audited (`leases.pause_on_uncertain`), else a run of anomalies
    does (`leases.check_anomalies`). This sweep is the only caller of both, so
    a pause lands within one pass (30 s) of the outcome that earned it."""
    async with session_factory() as db:
        user_ids = list(
            (
                await db.execute(
                    select(HunterApplicationEvent.user_id)
                    .where(
                        HunterApplicationEvent.event_type == "transition",
                        HunterApplicationEvent.from_status == "submitting",
                        HunterApplicationEvent.actor.in_(("worker", "system")),
                        HunterApplicationEvent.created_at >= now - ANOMALY_LOOKBACK,
                    )
                    .distinct()
                )
            ).scalars()
        )

    async def work(db, user_id):
        await leases.pause_on_uncertain(db, user_id, now - ANOMALY_LOOKBACK)
        await leases.check_anomalies(db, user_id)
        await db.commit()

    await _each_user(session_factory, user_ids, "anomaly_sweep", work)


# --- 3. consent -----------------------------------------------------------------------------


async def consent_sweep(session_factory: Callable, now: datetime) -> None:
    """System-approved `scheduled` rows of a user whose consent lapsed go back
    to `ready_for_review (consent_expired)`. A user's own approval stands."""
    async with session_factory() as db:
        user_ids = list(
            (
                await db.execute(
                    select(HunterApplication.user_id)
                    .where(HunterApplication.status == "scheduled", HunterApplication.approved_by == "system")
                    .distinct()
                )
            ).scalars()
        )

    async def work(db, user_id):
        profile = await _profile(db, user_id)
        if profile is not None and leases.consent_valid(profile, now):
            return
        rows = (
            await db.execute(
                select(HunterApplication).where(
                    HunterApplication.user_id == user_id,
                    HunterApplication.status == "scheduled",
                    HunterApplication.approved_by == "system",
                )
            )
        ).scalars().all()
        for application in rows:
            await pipeline.transition(
                db, application, "ready_for_review", actor="system", block_reason="consent_expired",
                values={
                    "scheduled_at": None, "approved_snapshot_sha256": None, "approved_at": None,
                    "approved_by": None, "executor": "user",
                },
            )
            pipeline.record_event(db, application, "consent_expired", actor="system", reason_code="consent_expired")
        await db.commit()

    await _each_user(session_factory, user_ids, "consent_sweep", work)


# --- 4. background tailoring ----------------------------------------------------------------


async def _backlog(db, user_id) -> int:
    return int(
        await db.scalar(
            select(func.count(HunterApplication.id)).where(
                HunterApplication.user_id == user_id,
                HunterApplication.status.in_(("ready_for_review", "scheduled")),
            )
        )
        or 0
    )


async def _budget_headroom(db, profile: HunterProfile, now: datetime) -> int:
    """Micro-dollars left today, without creating today's ledger row."""
    row = await db.scalar(
        select(HunterAIUsage).where(
            HunterAIUsage.user_id == profile.user_id, HunterAIUsage.usage_date == budget.local_day(profile, now)
        )
    )
    used = (row.spent_micro_usd + row.reserved_micro_usd) if row is not None else 0
    return budget.daily_budget_micro(profile) - used


async def _slot_free() -> bool:
    """Whether visitor chat leaves a background slot now. The call itself
    takes its own slot (`budget.run_metered`); this only avoids starting a
    tailoring that would be parked as `ai_busy`."""
    from server.config.bedrock import try_acquire_background_slot

    slot = await try_acquire_background_slot(min_free=2)
    if slot is None:
        return False
    await slot.release()
    return True


async def tailor_queued(session_factory: Callable, now: datetime) -> None:
    """Tailor the oldest `queued` application of each automated user, at the
    search's rewrite level or the profile default, while the backlog, the AI
    budget and a background slot allow. Errors become the application's
    `needs_input` block, exactly as a user's own request would leave it."""
    if not settings.HUNTER_WORKER_ENABLED:
        return
    from server.schemas.hunter import TailorIn
    from server.services.hunter import applications as applications_service

    async def work(db, user_id):
        profile = await _profile(db, user_id)
        if profile is None:
            return
        room = min(TAILOR_PER_PASS, profile.max_ready_backlog - await _backlog(db, user_id))
        if room <= 0:
            return
        # A user's own Bedrock key bills their account, not the daily budget (ADR-030).
        own_key_active = await ai_keys.has_active_key(db, user_id)
        tailor_max_tokens = budget.effective_max_tokens(profile, "tailor", own_key_active)
        if not own_key_active and await _budget_headroom(
            db, profile, now
        ) < budget.estimate_micro(0, tailor_max_tokens):
            return
        queued = (
            await db.execute(
                select(HunterApplication)
                .where(
                    HunterApplication.user_id == user_id,
                    (HunterApplication.status == "queued")
                    | ((HunterApplication.status == "needs_input") & (HunterApplication.block_reason == "ai_busy")),
                )
                .order_by(HunterApplication.status_changed_at, HunterApplication.id)
                .limit(20)
            )
        ).scalars().all()
        user = await db.get(User, user_id)
        for application in queued:
            if room <= 0 or user is None:
                return
            if leases.effective_mode(profile, now, await _override(db, application, HunterSearch.apply_mode_override)) in NOT_AUTOMATED:
                continue
            if not await _slot_free():
                return
            try:
                # `rewrite_level=None`: the search's override, else the profile default.
                await applications_service.tailor_application(db, user, application.id, TailorIn(), is_autopilot=True)
            except HTTPException as exc:
                logger.info("hunter_autopilot_tailor_refused", user_id=str(user_id), detail=str(exc.detail)[:48])
            room -= 1

    await _each_user(session_factory, await _active_users(session_factory), "tailor_queued", work)


# --- 5. auto-approval (R63) -----------------------------------------------------------------


async def _executor(db, application: HunterApplication) -> Optional[str]:
    """The same executor a user's approval would get (R55; Workday waits for S22)."""
    from server.services.hunter import applications as applications_service

    return applications_service._executor(application, await db.get(HunterPosting, application.posting_id))


async def _autonomous_vendor(db, profile: HunterProfile, application: HunterApplication, now: datetime) -> Optional[str]:
    """The portal vendor an `autonomous` approval may route through itself
    (spec 2026-10-28, R18, R19): the apply URL is a tenant of a vendor Hunter
    applies through, the target agrees, and the user's Autonomous opt-in for
    that vendor holds. None otherwise."""
    from server.services.hunter import executors, portal_gate

    posting = await db.get(HunterPosting, application.posting_id)
    apply_url = application.apply_url or (posting.apply_url if posting is not None else None)
    vendor = executors.portal_vendor(apply_url)
    if vendor is None or not portal_gate.autonomous_accounts_available(profile, vendor, now):
        return None
    if executors.executor_for(application.target, apply_url, portal_vendors={vendor}) != executors.PORTAL_BOT:
        return None
    return vendor


async def _would_create_account(db, user: User, application: HunterApplication, posting) -> bool:
    """Whether routing `application` through its portal would write a new
    `bot_created` account (`portal_accounts.ensure_for_application`)."""
    from server.services.hunter import executors, portal_accounts, portal_vendors, vault

    apply_url = application.apply_url or (posting.apply_url if posting is not None else None)
    vendor = executors.portal_vendor(apply_url)
    if vendor is None:
        return False
    entry = portal_vendors.VENDORS[vendor]
    if not entry.creates_accounts and entry.auth != portal_vendors.EMAIL_CODE:
        return False
    portal_key = vault.portal_identity(vendor, apply_url)[0]
    account = await portal_accounts.account_for(db, user.id, portal_key)
    return account is None or account.state == "purged"


# R20's window: a rolling 24 hours, so neither a midnight nor a change of the
# pace's timezone (the user's to set) opens a fresh allowance.
ACCOUNT_CAP_WINDOW = timedelta(hours=24)
ACCOUNT_CREATED_EVENT = "hunter.vault.account_created"


async def _accounts_created_recently(db, profile: HunterProfile, now: datetime) -> int:
    """R20: `bot_created` accounts made for the user in the 24 hours before
    `now`. The ledger is the `hunter.vault.account_created` audit row written on
    every creation - a forgotten tombstone brought back included, whose own
    `created_at` is its first creation's - joined with the account rows made in
    the window, each account counted once."""
    since = now - ACCOUNT_CAP_WINDOW
    audited = (
        await db.execute(
            select(AuditEvent.details).where(
                AuditEvent.subject_user_id == profile.user_id,
                AuditEvent.event_type == ACCOUNT_CREATED_EVENT,
                AuditEvent.created_at >= since,
            )
        )
    ).scalars().all()
    created = {
        str(details.get("account_id"))
        for details in audited
        if isinstance(details, dict) and details.get("origin") == "bot_created" and details.get("account_id")
    }
    rows = (
        await db.execute(
            select(HunterPortalAccount.id).where(
                HunterPortalAccount.user_id == profile.user_id,
                HunterPortalAccount.origin == "bot_created",
                HunterPortalAccount.created_at >= since,
            )
        )
    ).scalars().all()
    created.update(str(account_id) for account_id in rows)
    return len(created)


def _answers_resolved(plan) -> bool:
    """Every planned answer is settled and none was drafted by the model: no
    `ask`, no special answer without a saved or declined value, no required
    plain answer left empty."""
    for item in plan or []:
        if item.get("source") in ("ask", "ai_draft") or item.get("answer_mode") == "ask":
            return False
        if item.get("answer_mode") == "saved" and not item.get("masked") and item.get("required"):
            if item.get("value") in (None, "", []):
                return False
    return True


async def auto_approve_reason(
    db, profile: HunterProfile, application: HunterApplication, now: datetime
) -> Optional[str]:
    """Why the autopilot may not approve `application` (R63), or None when it
    may. Each condition is one named reason, so a test can hit each one."""
    mode = leases.effective_mode(profile, now, await _override(db, application, HunterSearch.apply_mode_override))
    if mode not in leases.AUTO_MODES:
        return "not_auto_mode"
    if not leases.consent_valid(profile, now):
        return "consent_expired"
    if leases.is_paused(profile):
        return "paused"
    if (profile.warmup_remaining or 0) > 0:
        return "warmup"
    autonomous = mode == AUTONOMOUS
    if application.unverified_claims and not autonomous:
        return "unverified_claims"
    if (application.rewrite_level is None or application.rewrite_level > 2) and not autonomous:
        return "rewrite_level"
    document = await db.get(HunterDocument, application.document_id) if application.document_id else None
    status = (document.verification or {}).get("status") if document is not None else None
    if status not in (AUTONOMOUS_VERIFICATIONS if autonomous else {verify.PASS}):
        return "verification"
    if not _answers_resolved(application.answers_plan):
        return "answers_unresolved"
    # R18: only `autonomous`, with the vendor's Autonomous opt-in, routes a
    # portal job through its account itself; `auto_strong` and `auto_all` never do.
    portal = await _executor(db, application) is None
    if portal and not (autonomous and await _autonomous_vendor(db, profile, application, now) is not None):
        return "no_executor"
    if mode in ("auto_strong", AUTONOMOUS) and (
        application.fit_score is None or application.fit_score < profile.auto_min_fit_score
    ):
        return "fit_below_minimum"
    scheduled = await db.scalar(
        select(func.count(HunterApplication.id)).where(
            HunterApplication.user_id == profile.user_id, HunterApplication.status == "scheduled"
        )
    )
    if (scheduled or 0) >= profile.max_ready_backlog:
        return "backlog_full"
    if portal and await _account_cap_reached(db, profile, application, now):
        # R20: the last 24 hours' accounts are made; it waits for the window or the user.
        return "account_cap"
    return None


async def _account_cap_reached(db, profile: HunterProfile, application: HunterApplication, now: datetime) -> bool:
    """R20: routing this autonomous portal job would create an account past
    `HUNTER_AUTONOMOUS_ACCOUNTS_PER_DAY` in the rolling 24 hours."""
    user = await db.get(User, profile.user_id)
    if user is None:
        return False
    posting = await db.get(HunterPosting, application.posting_id) if application.posting_id else None
    return await _would_create_account(db, user, application, posting) and (
        await _accounts_created_recently(db, profile, now) >= settings.HUNTER_AUTONOMOUS_ACCOUNTS_PER_DAY
    )


def claim_log(claims) -> list[dict]:
    """The unconfirmed claims an autonomous approval sends, as the
    `auto_approved` event records them (R3): `{id, text, reason}`, bounded."""
    return [
        {
            "id": str(claim.get("id") or "")[:64],
            "text": str(claim.get("text") or "")[:CLAIM_TEXT_LIMIT],
            "reason": str(claim.get("reason") or "")[:CLAIM_TEXT_LIMIT],
        }
        for claim in (claims or [])[:CLAIM_LOG_LIMIT]
        if isinstance(claim, dict)
    ]


async def auto_approve(session_factory: Callable, now: datetime) -> None:
    """System approvals (R63): `approved_by='system'`, event `auto_approved`,
    `ready_for_review -> scheduled` at the next slot. Anything that fails a
    condition stays for the user."""
    if not settings.HUNTER_WORKER_ENABLED:
        return
    from server.services.hunter import applications as applications_service

    async def work(db, user_id):
        profile = await _profile(db, user_id)
        if profile is None or not leases.consent_valid(profile, now) or (profile.warmup_remaining or 0) > 0:
            return
        # Oldest first, but past the ones that stay for the user: ineligible
        # old rows must not starve newer eligible ones (review #7).
        candidate_ids = (
            await db.execute(
                select(HunterApplication.id)
                .where(
                    HunterApplication.user_id == user_id,
                    HunterApplication.status == "ready_for_review",
                    HunterApplication.document_id.is_not(None),
                    HunterApplication.package_sha256.is_not(None),
                    # A click was journaled once: whether it reached the employer is for the user to say,
                    # so nothing here approves the application again by itself.
                    HunterApplication.first_click_at.is_(None),
                )
                .order_by(HunterApplication.status_changed_at, HunterApplication.id)
                .limit(AUTO_APPROVE_SCAN)
            )
        ).scalars().all()
        approved = 0
        for application_id in candidate_ids:
            if approved >= AUTO_APPROVE_PER_PASS:
                return
            application = await db.get(HunterApplication, application_id, populate_existing=True)
            if application is None or application.status != "ready_for_review":
                continue
            if await auto_approve_reason(db, profile, application, now) is not None:
                continue
            slot = await leases.slot_for(db, profile, application, now)
            if not isinstance(slot, pace.Slot):
                continue
            # The pause, suspension and consent as they are now, in this
            # transaction - not the snapshot read before the loop (review #18).
            await db.refresh(profile)
            if leases.is_paused(profile) or not leases.consent_valid(profile, now):
                return
            # The mode may have changed since the check above (it read the
            # pass's snapshot): decide again on the fresh profile, so the claim
            # brakes hold outside Autonomous (R2).
            if await auto_approve_reason(db, profile, application, now) is not None:
                continue
            executor = await _executor(db, application)
            portal_values: dict = {}
            waiting = False
            if executor is None:
                # R18: an `autonomous` portal job (the reason above let only that
                # through), through its account as the user's approval would route it.
                user = await db.get(User, user_id)
                posting = await db.get(HunterPosting, application.posting_id)
                if user is None:
                    continue
                executor, portal_values, waiting = await applications_service._portal_route(
                    db, user, application, posting, profile, now
                )
                if executor is None:
                    continue
            document = await db.get(HunterDocument, application.document_id)
            if document.locked_at is None:
                document.locked_at = utcnow()
            mode = leases.effective_mode(profile, now, await _override(db, application, HunterSearch.apply_mode_override))
            details = {"package_sha256": application.package_sha256, "executor": executor}
            if mode == AUTONOMOUS:
                details["autonomous"] = True
            if application.unverified_claims:
                # ADR-032: every claim the user never confirmed, on the record -
                # whatever the mode, so nothing can be sent unlogged (R3).
                details["unconfirmed_claims"] = claim_log(application.unverified_claims)
            pipeline.record_event(db, application, "auto_approved", actor="system", details=details)
            approval = {
                "approved_snapshot_sha256": application.package_sha256,
                "approved_at": utcnow(),
                "approved_by": "system",
                "executor": executor,
                "apply_mode_at_decision": mode,
                "attempt_count": 0,
                **portal_values,
            }
            if waiting:
                # The account is still to be created or verified; `promote_verified`
                # schedules this once it is `active` (R18, as `applications.approve`).
                await pipeline.transition(
                    db, application, "awaiting_verification", actor="system", block_reason="portal_account_pending",
                    details={"executor": executor}, values=approval,
                )
            else:
                await pipeline.transition(
                    db, application, "scheduled", actor="system",
                    details={"executor": executor, "scheduled_at": slot.at.isoformat()},
                    values={**approval, "scheduled_at": slot.at},
                )
            await db.commit()
            approved += 1

    await _each_user(session_factory, await _active_users(session_factory), "auto_approve", work)


# --- 6. Workday applications whose account became active -----------------------------------


async def promote_verified(session_factory: Callable, now: datetime) -> None:
    """`awaiting_verification -> scheduled` once the portal account is
    `active` (R70), at the next slot; a company cap hands it to the user."""
    if not settings.HUNTER_WORKER_ENABLED:
        return

    async def work(db, user_id):
        profile = await _profile(db, user_id)
        if profile is None:
            return
        rows = (
            await db.execute(
                select(HunterApplication)
                .join(HunterPortalAccount, HunterPortalAccount.id == HunterApplication.portal_account_id)
                .where(
                    HunterApplication.user_id == user_id,
                    HunterApplication.status == "awaiting_verification",
                    HunterPortalAccount.user_id == user_id,
                    HunterPortalAccount.state == "active",
                )
            )
        ).scalars().all()
        for application in rows:
            if application.first_click_at is not None:
                # It was clicked before it waited here: the user decides, not a second automatic run.
                await pipeline.transition(
                    db, application, "awaiting_submission", actor="system", block_reason="confirmation_missing",
                )
                await db.commit()
                continue
            slot = await leases.slot_for(db, profile, application, now)
            if isinstance(slot, pace.Slot):
                await pipeline.transition(
                    db, application, "scheduled", actor="system",
                    details={"scheduled_at": slot.at.isoformat()}, values={"scheduled_at": slot.at},
                )
            else:
                await pipeline.transition(
                    db, application, "awaiting_submission", actor="system", block_reason=leases.refusal_block(slot),
                )
            await db.commit()

    await _each_user(session_factory, await _active_users(session_factory), "promote_verified", work)


# --- 7. exact portal suggestions (R74) ------------------------------------------------------


# The four states `portal_status.PORTAL_STATUS_MAP` can produce; never `submitted`.
PORTAL_SUGGESTED_STATES = frozenset({"interviewing", "offer", "rejected", "withdrawn"})


async def apply_portal_suggestions(session_factory: Callable, now: datetime) -> None:
    """A `pending` portal suggestion at confidence 1.00 is applied as an
    `auto_applied` transition where `TRANSITIONS` allows the move; anything
    else stays pending for the user. `submitted` never applies here: it needs
    the sealed record only the user's "I applied" or the broker makes."""
    if not settings.HUNTER_WORKER_ENABLED:
        return
    async with session_factory() as db:
        user_ids = list(
            (
                await db.execute(
                    select(HunterStatusSuggestion.user_id)
                    .where(HunterStatusSuggestion.status == "pending", HunterStatusSuggestion.source == "portal")
                    .distinct()
                )
            ).scalars()
        )

    async def work(db, user_id):
        suggestions = (
            await db.execute(
                select(HunterStatusSuggestion)
                .where(
                    HunterStatusSuggestion.user_id == user_id,
                    HunterStatusSuggestion.status == "pending",
                    HunterStatusSuggestion.source == "portal",
                    HunterStatusSuggestion.confidence == Decimal("1.00"),
                )
                .order_by(HunterStatusSuggestion.created_at)
            )
        ).scalars().all()
        # One query for every suggestion's application, not one per suggestion.
        wanted = {suggestion.application_id for suggestion in suggestions}
        applications = {
            application.id: application
            for application in (
                await db.execute(
                    select(HunterApplication).where(
                        HunterApplication.id.in_(wanted), HunterApplication.user_id == user_id
                    )
                )
            ).scalars()
        } if wanted else {}
        for suggestion in suggestions:
            application = applications.get(suggestion.application_id)
            if (
                application is None
                # What the scraper can mean, for a portal application that is where the suggestion says
                # it is. Anything else (a forged row included) stays pending for the user.
                or suggestion.to_state not in PORTAL_SUGGESTED_STATES
                or application.portal_account_id is None
                or suggestion.from_state != application.status
                or suggestion.to_state not in pipeline.TRANSITIONS.get(application.status, frozenset())
            ):
                continue
            values = {f"{suggestion.to_state}_at": utcnow()} if suggestion.to_state in pipeline.OUTCOMES else {}
            await pipeline.transition(
                db, application, suggestion.to_state, actor="system", reason_code=suggestion.rule_id,
                details={"suggestion_id": suggestion.id, "source": "portal"}, values=values,
                allowed=pipeline.TRANSITIONS,
            )
            suggestion.status = "auto_applied"
            suggestion.decided_at = utcnow()
            await db.commit()

    await _each_user(session_factory, user_ids, "apply_portal_suggestions", work)


# --- 8. housekeeping sweeps ----------------------------------------------------------------


async def pause_sweep(session_factory: Callable, now: datetime) -> None:
    """`scheduled` rows of a paused or suspended user go back for review: a
    worker retry or a promotion can put a row back to `scheduled` after the
    pause's own return-to-review ran (review #20)."""
    async with session_factory() as db:
        user_ids = list(
            (
                await db.execute(
                    select(HunterApplication.user_id)
                    .join(HunterProfile, HunterProfile.user_id == HunterApplication.user_id)
                    .where(
                        HunterApplication.status == "scheduled",
                        (HunterProfile.paused_at.is_not(None))
                        | (HunterProfile.admin_suspended_at.is_not(None))
                        | (HunterProfile.apply_mode == "paused"),
                    )
                    .distinct()
                )
            ).scalars()
        )

    async def work(db, user_id):
        profile = await _profile(db, user_id)
        if profile is not None and leases.is_paused(profile):
            await leases.return_to_review(db, user_id, "auto_paused", profile.paused_reason or "paused")

    await _each_user(session_factory, user_ids, "pause_sweep", work)


PORTAL_ATTENTION_REASON = "portal_login_failed"


async def portal_attention_sweep(session_factory: Callable, now: datetime) -> None:
    """Applications waiting on a portal account the worker set to
    `needs_attention` - `awaiting_verification`, or `scheduled` for the portal
    bot - go to the user as `awaiting_submission (portal_login_failed)`. The
    worker cannot move them, and the account carries no reason, so the one
    generic reason stands for all."""
    async with session_factory() as db:
        user_ids = list(
            (
                await db.execute(
                    select(HunterPortalAccount.user_id).where(HunterPortalAccount.state == "needs_attention").distinct()
                )
            ).scalars()
        )

    async def work(db, user_id):
        from server.services.hunter import portal_accounts

        accounts = (
            await db.execute(
                select(HunterPortalAccount).where(
                    HunterPortalAccount.user_id == user_id, HunterPortalAccount.state == "needs_attention"
                )
            )
        ).scalars().all()
        for account in accounts:
            await portal_accounts.hand_back(db, account, ("awaiting_verification",), PORTAL_ATTENTION_REASON)
            portal_scheduled = (
                await db.execute(
                    select(HunterApplication.id).where(
                        HunterApplication.user_id == user_id,
                        HunterApplication.portal_account_id == account.id,
                        HunterApplication.status == "scheduled",
                        HunterApplication.executor == "portal_bot",
                    )
                )
            ).scalars().all()
            if portal_scheduled:
                await portal_accounts.hand_back(db, account, ("scheduled",), PORTAL_ATTENTION_REASON)

    await _each_user(session_factory, user_ids, "portal_attention_sweep", work)


UNREPORTED_LOGIN_GRACE = timedelta(minutes=15)


async def unreported_login_sweep(session_factory: Callable, now: datetime) -> None:
    """R72: a sign-in whose result never arrived is a failure. The broker spends
    the account's one attempt before it releases the password, and the worker's
    report can be lost (a dropped lease, a restart, a crash). An `active` account
    still holding that spent attempt a job's whole budget later gets what a
    reported failure gets: `needs_attention`, the bot off, and the applications
    waiting on it back with the user. Fail closed, never a second attempt.

    The attempt's age is the broker's own `sign_in_started_at`, which the worker
    cannot write; `last_login_at` is in its UPDATE grant, so a compromised worker
    could hold it in the future to keep a spent attempt from ever failing. A
    spent attempt with no broker stamp (one from before the stamp existed) is
    failed at once."""
    stale = or_(
        HunterPortalAccount.sign_in_started_at.is_(None),
        HunterPortalAccount.sign_in_started_at <= now - UNREPORTED_LOGIN_GRACE,
    )
    async with session_factory() as db:
        user_ids = list(
            (
                await db.execute(
                    select(HunterPortalAccount.user_id)
                    .where(
                        HunterPortalAccount.state == "active",
                        HunterPortalAccount.consecutive_login_failures >= 1,
                        stale,
                    )
                    .distinct()
                )
            ).scalars()
        )

    async def work(db, user_id):
        from server.services.hunter import portal_accounts

        accounts = (
            await db.execute(
                select(HunterPortalAccount).where(
                    HunterPortalAccount.user_id == user_id,
                    HunterPortalAccount.state == "active",
                    HunterPortalAccount.consecutive_login_failures >= 1,
                    stale,
                )
            )
        ).scalars().all()
        for account in accounts:
            await portal_accounts.record_login_failure(db, account)
            logger.warning("hunter_portal_login_unreported", account_id=str(account.id))

    await _each_user(session_factory, user_ids, "unreported_login_sweep", work)


async def supersede_portal_suggestions(session_factory: Callable, now: datetime) -> None:
    """Of several `pending` portal suggestions for one application and one
    target state, only the newest stays; the older ones are `superseded`."""
    async with session_factory() as db:
        user_ids = list(
            (
                await db.execute(
                    select(HunterStatusSuggestion.user_id)
                    .where(HunterStatusSuggestion.status == "pending", HunterStatusSuggestion.source == "portal")
                    .group_by(
                        HunterStatusSuggestion.user_id, HunterStatusSuggestion.application_id,
                        HunterStatusSuggestion.to_state,
                    )
                    .having(func.count(HunterStatusSuggestion.id) > 1)
                    .distinct()
                )
            ).scalars()
        )

    async def work(db, user_id):
        rows = (
            await db.execute(
                select(HunterStatusSuggestion)
                .where(
                    HunterStatusSuggestion.user_id == user_id,
                    HunterStatusSuggestion.status == "pending",
                    HunterStatusSuggestion.source == "portal",
                )
                .order_by(HunterStatusSuggestion.created_at.desc(), HunterStatusSuggestion.id.desc())
            )
        ).scalars().all()
        seen = set()
        for row in rows:
            key = (row.application_id, row.to_state)
            if key in seen:
                row.status = "superseded"
                row.decided_at = utcnow()
            seen.add(key)
        await db.commit()

    await _each_user(session_factory, user_ids, "supersede_portal_suggestions", work)


# --- the loop -------------------------------------------------------------------------------


STEPS = (
    reap, verification_timeouts, anomaly_sweep, pause_sweep, unreported_login_sweep, portal_attention_sweep,
    consent_sweep,
    supersede_portal_suggestions, tailor_queued, auto_approve, promote_verified, apply_portal_suggestions,
)


async def run_pass(session_factory: Callable, now: Optional[datetime] = None) -> None:
    """One autopilot pass: every step in order, each isolated (R62)."""
    moment = now or utcnow()
    for step in STEPS:
        try:
            await step(session_factory, moment)
        except Exception as exc:  # noqa: BLE001 - one step must not stop the next
            logger.error("hunter_autopilot_step_failed", step=step.__name__, error=type(exc).__name__)


async def run_autopilot(session_factory: Optional[Callable] = None) -> None:
    """Started from the lifespan; skipped under TESTING."""
    from server.db.database import AsyncSessionLocal

    factory = session_factory or AsyncSessionLocal
    while True:
        try:
            await run_pass(factory)
        except Exception as exc:  # noqa: BLE001 - one bad pass must not end the loop
            logger.error("hunter_autopilot_pass_failed", error=type(exc).__name__)
        await asyncio.sleep(settings.HUNTER_AUTOPILOT_INTERVAL_SECONDS)
