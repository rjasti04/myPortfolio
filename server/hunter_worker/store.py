"""The worker's own database writes: claim, heartbeat, click journal, and the
non-secret terminal moves (R57, R58, R67; `states.PHASE2_TRANSITIONS['worker']`).

Every statement here has to fit the `hunter_worker` role's grants
(`server/db/worker_grants.py`): whole-table SELECT on applications, postings
and the ledger, but only the pace columns of a profile, only `id, is_active,
deleted_at` of a user, and UPDATE on an application's lease, journal and
status columns alone. So these are Core statements naming their columns -
never an ORM load of a whole `profiles` row - and an UPDATE never asks for
`RETURNING`.

Every write after the claim is **fenced** by the lease token and
`status = 'submitting'`: a worker whose lease was reaped, or a second worker
holding a stale token, changes nothing (R58).
"""

import re
import secrets
import uuid
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from typing import Any, Callable, Optional

import sqlalchemy as sa
from sqlalchemy import and_, func, insert, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import aliased

from server.models.hunter import (
    HunterApplication,
    HunterApplicationEvent,
    HunterDocument,
    HunterPortalAccount,
    HunterPosting,
    HunterProfile,
    HunterStatusSuggestion,
)
from server.hunter_worker import portal_consent
from server.services.hunter import pace, portal_vendors, states

A = HunterApplication
P = HunterProfile
E = HunterApplicationEvent

# `public.users` as the worker's grant sees it: three columns, nothing else.
users = sa.table(
    "users",
    sa.column("id", sa.UUID(as_uuid=True)),
    sa.column("is_active", sa.Boolean),
    sa.column("deleted_at", sa.DateTime(timezone=True)),
)

ACTOR = "worker"
# The click path needs this much lease left, or it does not click (R58).
CLICK_MIN_REMAINING = timedelta(seconds=20)
# The consent an auto-approval rests on lapses after this long (R61), and the
# reaper's attempt ceiling. Defaults only: the runner passes the configured
# HUNTER_CONSENT_MAX_AGE_DAYS and HUNTER_MAX_ATTEMPTS (`config.py`).
CONSENT_MAX_AGE = timedelta(days=30)
MAX_ATTEMPTS = 3
RETRY_BACKOFF = timedelta(minutes=10)
# A pace refusal has no next slot; the row is looked at again this much later
# and, meanwhile, the API's autopilot may hand it back to the user.
REFUSAL_DEFER = timedelta(hours=1)
# How many due rows one claim call looks at before giving up for this poll.
MAX_CANDIDATES = 10
# The company counts `leases.pace_inputs` uses, mirrored over Core.
IN_FLIGHT = ("scheduled", "submitting", "submit_uncertain", "awaiting_verification")
OPEN = IN_FLIGHT + ("submitted", "responded", "interviewing", "offer")
COMPANY_WINDOW = timedelta(days=30)

_LEASE_CLEARED = {"lease_owner": None, "lease_token": None, "lease_expires_at": None}


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


def _utc(value: Optional[datetime]) -> Optional[datetime]:
    if value is None:
        return None
    return value.replace(tzinfo=timezone.utc) if value.tzinfo is None else value.astimezone(timezone.utc)


@dataclass
class Job:
    """One leased unit of work. `kind` picks the runner's handler; S22's
    account jobs carry `subject_kind='account'`."""

    kind: str
    subject_id: Any
    user_id: Any
    lease_token: str
    lease_expires_at: datetime
    attempt: int = 1
    subject_kind: str = "application"
    apply_url: Optional[str] = None
    target: Optional[str] = None
    executor: Optional[str] = None
    company_key: Optional[str] = None
    document_id: Any = None
    posting_id: Any = None
    clicked: bool = False
    # An account job's portal: tenant host, site path, tenant id, login URL and
    # company name (`portal_accounts`, no secret column).
    account: Optional[dict[str, Any]] = None

    @property
    def subject(self) -> dict[str, str]:
        return {"kind": self.subject_kind, "id": str(self.subject_id)}

    def remaining(self, now: datetime) -> timedelta:
        return self.lease_expires_at - now


@dataclass(frozen=True)
class Document:
    id: Any
    content: bytes
    sha256: str
    mime: str
    filename: str
    locked: bool


def _event(job_or_ids, event_type: str, now: datetime, *, from_status=None, to_status=None, reason=None,
           details: Optional[dict] = None):
    application_id, user_id = job_or_ids
    kept = {
        key: (value if isinstance(value, (int, float, bool)) else str(value))
        for key, value in (details or {}).items()
        if key in states.WORKER_EVENT_DETAIL_KEYS and value is not None
    }
    return insert(E).values(
        application_id=application_id, user_id=user_id, event_type=event_type, actor=ACTOR,
        from_status=from_status, to_status=to_status, reason_code=reason, details=kept or None,
        created_at=now, updated_at=now,
    )


def _is_postgres(db) -> bool:
    return db.get_bind().dialect.name == "postgresql"


async def _pace_inputs(db, user_id, application_id, company_key, profile_row, now: datetime):
    day_start, day_end = pace.local_day_bounds(profile_row.pace_timezone, now)
    clicked = (E.user_id == user_id, E.event_type == "submit_clicked")
    clicks = await db.scalar(
        select(func.count(E.id)).where(*clicked, E.created_at >= day_start, E.created_at < day_end)
    )
    last_click = await db.scalar(select(func.max(E.created_at)).where(*clicked))
    company_recent = company_open = 0
    if company_key:
        same = (A.user_id == user_id, A.company_key == company_key, A.id != application_id)
        company_recent = await db.scalar(
            select(func.count(A.id)).where(
                *same,
                A.status.in_(IN_FLIGHT)
                | (A.submitted_at.is_not(None) & (A.submitted_at >= now - COMPANY_WINDOW)),
            )
        )
        company_open = await db.scalar(select(func.count(A.id)).where(*same, A.status.in_(OPEN)))
    config = pace.PaceConfig(
        timezone=profile_row.pace_timezone or "UTC",
        start_min=profile_row.pace_active_start_min,
        end_min=profile_row.pace_active_end_min,
        active_days=profile_row.pace_active_days,
        max_per_day=profile_row.pace_max_per_day,
        admin_max_per_day=profile_row.admin_max_per_day,
        min_interval_minutes=profile_row.pace_min_interval_minutes,
        next_eligible_at=_utc(profile_row.next_eligible_at),
        per_company_cap_30d=profile_row.per_company_cap_30d,
        max_open_per_company=profile_row.max_open_per_company,
    )
    return pace.next_slot(
        config, now, int(clicks or 0), _utc(last_click), int(company_recent or 0), int(company_open or 0)
    )


def _candidate_query(now: datetime, skip_ids: set, skip_users: set, only_users=None):
    busy = aliased(A)
    statement = (
        select(
            A.id, A.user_id, A.version, A.attempt_count, A.company_key, A.approved_by, A.apply_url,
            A.target, A.executor, A.document_id, A.posting_id,
            P.auto_mode_confirmed_at, P.pace_timezone, P.pace_active_start_min, P.pace_active_end_min,
            P.pace_active_days, P.pace_max_per_day, P.admin_max_per_day, P.pace_min_interval_minutes,
            P.next_eligible_at, P.per_company_cap_30d, P.max_open_per_company,
        )
        .join(P, P.user_id == A.user_id)
        .join(users, users.c.id == A.user_id)
        .where(
            A.status == "scheduled",
            A.scheduled_at.is_not(None),
            A.scheduled_at <= now,
            users.c.is_active == sa.true(),
            users.c.deleted_at.is_(None),
            P.apply_mode != "paused",
            P.paused_at.is_(None),
            P.admin_suspended_at.is_(None),
            ~select(busy.id).where(busy.user_id == A.user_id, busy.status == "submitting").exists(),
        )
        .order_by(A.scheduled_at, A.id)
        .limit(1)
    )
    if skip_ids:
        statement = statement.where(A.id.not_in(skip_ids))
    if skip_users:
        statement = statement.where(A.user_id.not_in(skip_users))
    if only_users is not None:
        statement = statement.where(A.user_id.in_(list(only_users)))
    return statement


async def _move_scheduled(db, row, to_status: str, now: datetime, reason: str) -> bool:
    result = await db.execute(
        update(A)
        .where(A.id == row.id, A.status == "scheduled", A.version == row.version)
        .values(status=to_status, status_changed_at=now, block_reason=reason, scheduled_at=None,
                version=A.version + 1)
        .execution_options(synchronize_session=False)
    )
    if result.rowcount != 1:
        await db.rollback()
        return False
    await db.execute(_event((row.id, row.user_id), "transition", now, from_status="scheduled",
                            to_status=to_status, reason=reason))
    await db.commit()
    return True


async def claim_next(
    session_factory: Callable,
    worker_id: str,
    lease_seconds: int,
    now: Optional[datetime] = None,
    *,
    only_users=None,
    consent_max_age: timedelta = CONSENT_MAX_AGE,
) -> Optional[Job]:
    """The oldest due `scheduled` application this worker may submit, leased to
    it, or None (R57).

    The row is locked with `FOR UPDATE SKIP LOCKED` on PostgreSQL, so two
    workers never look at the same one; the UPDATE is a compare-and-set on
    `(status, version)` either way. Before claiming, the pace is re-read from
    the ledger: a failing gate moves `scheduled_at` on and claims nothing. A
    second claim for a user who already has a `submitting` row trips
    `uq_hunter_applications_one_submitting` and is "not claimable now".
    `only_users` scopes the search (the test suites share one database).
    """
    now = now or utcnow()
    skip_ids: set = set()
    skip_users: set = set()
    async with session_factory() as db:
        for _ in range(MAX_CANDIDATES):
            statement = _candidate_query(now, skip_ids, skip_users, only_users)
            if _is_postgres(db):
                statement = statement.with_for_update(skip_locked=True, of=A)
            row = (await db.execute(statement)).first()
            if row is None:
                await db.rollback()
                return None
            skip_ids.add(row.id)

            confirmed = _utc(row.auto_mode_confirmed_at)
            if row.approved_by == "system" and (confirmed is None or now - confirmed > consent_max_age):
                await _move_scheduled(db, row, "ready_for_review", now, "consent_expired")
                continue

            slot = await _pace_inputs(db, row.user_id, row.id, row.company_key, row, now)
            if isinstance(slot, pace.Refusal) or slot.at > now:
                later = now + REFUSAL_DEFER if isinstance(slot, pace.Refusal) else slot.at
                result = await db.execute(
                    update(A)
                    .where(A.id == row.id, A.status == "scheduled", A.version == row.version)
                    .values(scheduled_at=later)
                    .execution_options(synchronize_session=False)
                )
                if result.rowcount == 1:
                    await db.commit()
                else:
                    await db.rollback()
                continue

            token = secrets.token_urlsafe(32)
            expires = now + timedelta(seconds=lease_seconds)
            attempt = int(row.attempt_count or 0) + 1
            try:
                result = await db.execute(
                    update(A)
                    .where(A.id == row.id, A.status == "scheduled", A.version == row.version)
                    .values(
                        status="submitting", status_changed_at=now, block_reason=None,
                        lease_owner=worker_id[:64], lease_token=token, lease_expires_at=expires,
                        attempt_count=attempt, submit_started_at=now, version=A.version + 1,
                        # A click journaled by an earlier attempt (resolved by the
                        # user since) must not make the reaper read this one as
                        # clicked. `first_click_at` keeps the first click ever.
                        submit_clicked_at=None,
                    )
                    .execution_options(synchronize_session=False)
                )
                if result.rowcount != 1:
                    await db.rollback()
                    continue
                ids = (row.id, row.user_id)
                details = {"worker_id": worker_id[:64], "attempt": attempt}
                await db.execute(_event(ids, "transition", now, from_status="scheduled", to_status="submitting",
                                        details=details))
                await db.execute(_event(ids, "lease_claimed", now, details=details))
                await db.commit()
            except IntegrityError:
                # The one-submitting index: this user already has a job in flight.
                await db.rollback()
                skip_users.add(row.user_id)
                continue
            return Job(
                kind="application", subject_id=row.id, user_id=row.user_id, lease_token=token,
                lease_expires_at=expires, attempt=attempt, apply_url=row.apply_url, target=row.target,
                executor=row.executor, company_key=row.company_key, document_id=row.document_id,
                posting_id=row.posting_id,
            )
        await db.rollback()
    return None


def _fenced(job: Job):
    return and_(A.id == job.subject_id, A.lease_token == job.lease_token, A.status == "submitting")


async def extend_lease(
    session_factory: Callable, job: Job, lease_seconds: int, now: Optional[datetime] = None
) -> Optional[datetime]:
    """The heartbeat (R58): the new expiry, or None when the lease is lost."""
    now = now or utcnow()
    expires = now + timedelta(seconds=lease_seconds)
    if job.subject_kind == "account":
        return await _extend_account(session_factory, job, expires, now)
    async with session_factory() as db:
        result = await db.execute(
            update(A)
            .where(_fenced(job), A.lease_expires_at > now)
            .values(lease_expires_at=expires)
            .execution_options(synchronize_session=False)
        )
        if result.rowcount != 1:
            await db.rollback()
            return None
        await db.commit()
    job.lease_expires_at = expires
    return expires


async def journal_click(session_factory: Callable, job: Job, now: Optional[datetime] = None) -> bool:
    """Write the click before it happens (R67): `first_click_at` if unset,
    `submit_clicked_at` and one `submit_clicked` ledger row, committed. False -
    and so no click - unless the lease is ours with 20 s left (R58)."""
    now = now or utcnow()
    async with session_factory() as db:
        result = await db.execute(
            update(A)
            .where(_fenced(job), A.lease_expires_at >= now + CLICK_MIN_REMAINING)
            # `version` moves with the journal, so the API reaper's (status,
            # version) compare-and-set cannot settle a lease it read before this
            # click as unclicked.
            .values(first_click_at=func.coalesce(A.first_click_at, now), submit_clicked_at=now,
                    version=A.version + 1)
            .execution_options(synchronize_session=False)
        )
        if result.rowcount != 1:
            await db.rollback()
            return False
        await db.execute(_event((job.subject_id, job.user_id), "submit_clicked", now,
                                details={"attempt": job.attempt}))
        await db.commit()
    job.clicked = True
    return True


async def finish(
    session_factory: Callable,
    job: Job,
    to_status: str,
    *,
    reason: Optional[str] = None,
    scheduled_at: Optional[datetime] = None,
    now: Optional[datetime] = None,
    details: Optional[dict] = None,
    event_reason: Optional[str] = None,
    refund_attempt: bool = False,
) -> bool:
    """Leave `submitting` for one of the worker's own statuses, releasing the
    lease. Never `submitted` - only the broker records that - and never back
    to `scheduled` once the click is journaled. `event_reason` is the ledger's
    reason when it differs from the block reason; `refund_attempt` gives back
    the attempt the claim counted (a shutdown is not the job's failure)."""
    if not states.is_allowed("submitting", to_status, ACTOR):
        raise ValueError(f"the worker may not move submitting -> {to_status}")
    now = now or utcnow()
    values: dict[str, Any] = {
        "status": to_status, "status_changed_at": now, "block_reason": reason, "version": A.version + 1,
        **_LEASE_CLEARED,
    }
    conditions = [_fenced(job)]
    if to_status == "scheduled":
        values["scheduled_at"] = scheduled_at or now
        conditions.append(A.submit_clicked_at.is_(None))
    if reason:
        values["last_error"] = reason[:500]
    if refund_attempt:
        values["attempt_count"] = sa.case((A.attempt_count > 0, A.attempt_count - 1), else_=0)
    async with session_factory() as db:
        result = await db.execute(
            update(A).where(*conditions).values(**values).execution_options(synchronize_session=False)
        )
        if result.rowcount != 1:
            await db.rollback()
            return False
        await db.execute(_event((job.subject_id, job.user_id), "transition", now, from_status="submitting",
                                to_status=to_status, reason=event_reason or reason,
                                details={"attempt": job.attempt, **(details or {})}))
        await db.commit()
    return True


async def retry_later(
    session_factory: Callable, job: Job, reason: str, now: Optional[datetime] = None, *,
    max_attempts: int = MAX_ATTEMPTS,
) -> str:
    """A `Retry` outcome: back to `scheduled` with a back-off, or - at the
    attempt ceiling, or after a click - the status that says so. Returns it."""
    now = now or utcnow()
    if job.clicked:
        await finish(session_factory, job, "submit_uncertain", reason="confirmation_missing", now=now)
        return "submit_uncertain"
    if job.attempt >= max_attempts:
        await finish(session_factory, job, "awaiting_submission", reason="attempts_exhausted", now=now)
        return "awaiting_submission"
    later = now + RETRY_BACKOFF * job.attempt
    await finish(session_factory, job, "scheduled", reason=reason, scheduled_at=later, now=now)
    return "scheduled"


async def release_for_shutdown(session_factory: Callable, job: Job, now: Optional[datetime] = None) -> bool:
    """SIGTERM before the click: back to `scheduled`, due now, with the
    attempt refunded and no block reason. False when the click was journaled
    or the lease is gone - the reaper's case."""
    now = now or utcnow()
    return await finish(
        session_factory, job, "scheduled", scheduled_at=now, now=now, event_reason="shutdown", refund_attempt=True,
    )


async def read_document(session_factory: Callable, job: Job) -> Optional[Document]:
    """The locked resume the job uploads, from the columns the role may read."""
    if job.document_id is None:
        return None
    D = HunterDocument
    async with session_factory() as db:
        row = (
            await db.execute(
                select(D.id, D.content, D.sha256, D.mime, D.filename, D.locked_at).where(
                    D.id == job.document_id, D.user_id == job.user_id
                )
            )
        ).first()
    if row is None:
        return None
    return Document(row.id, bytes(row.content), row.sha256, row.mime, row.filename, row.locked_at is not None)


async def read_posting(session_factory: Callable, job: Job) -> Optional[dict[str, Any]]:
    """What an adapter may want to know about the posting: no JD, no answers."""
    if job.posting_id is None:
        return None
    async with session_factory() as db:
        row = (
            await db.execute(
                select(
                    HunterPosting.id, HunterPosting.title, HunterPosting.company, HunterPosting.external_id,
                    HunterPosting.form_schema_sha256,
                ).where(HunterPosting.id == job.posting_id, HunterPosting.user_id == job.user_id)
            )
        ).first()
    return dict(row._mapping) if row is not None else None



# --- portal account jobs (R70, R71, R74, R94) ---------------------------------------------------
#
# Fenced like an application: every write after the claim names the account's
# lease token, so a reaped or stale lease changes nothing. The worker's grant on
# `portal_accounts` is UPDATE of `state`, the lease and the status-check clock
# alone; `status_suggestions` is INSERT only (no SELECT, so no RETURNING).

PA = HunterPortalAccount
S = HunterStatusSuggestion
ACCOUNT_KINDS = {
    "account_create": "pending_creation",
    "account_verify": "awaiting_verification",
    "status_check": "active",
}
ACCOUNT_COLUMNS = ("tenant_host", "site_path", "tenant_id", "login_url", "company_name")
# Two matches a portal row can make with an application (R74).
SUGGESTION_EXACT, SUGGESTION_FUZZY = "1.00", "0.60"
_FOLD = re.compile(r"\s+")


def _account_fenced(job: Job):
    return and_(PA.id == job.subject_id, PA.lease_token == job.lease_token)


def _lease_free(now: datetime):
    return sa.or_(PA.lease_expires_at.is_(None), PA.lease_expires_at <= now)


def account_vendors(kind: str) -> tuple[str, ...]:
    """The registry vendors an account job of `kind` may run for (R94): every
    vendor a user may opt in to, `account_create` only where Hunter creates the
    account and `account_verify` only where the vendor confirms it by mail."""
    vendors = []
    for name in portal_vendors.CONSENTABLE:
        entry = portal_vendors.VENDORS[name]
        if kind == "account_create" and not entry.creates_accounts:
            continue
        if kind == "account_verify" and not entry.verify_by_mail:
            continue
        vendors.append(name)
    return tuple(vendors)


def _opted_in(vendor: str, now: datetime):
    """`vendor`'s own opt-in and consent, in SQL (R69, R94). Workday's consent is
    the profile's two columns; every other vendor's is `portal_automation[vendor]`,
    whose version must be the current one and whose ISO-8601 UTC `consent_at`
    compares as text (its first 19 characters are the UTC wall clock). That
    comparison holds only for UTC text, so a value must also end `+00:00` or
    `Z`, be at most 40 characters and not lie in the future (W5): a hand-written
    other offset or junk is filtered here, where Python and SQL cannot disagree
    about its order. `portal_consent.automation_open` re-checks the chosen row
    in Python."""
    entry = P.portal_automation[vendor]
    enabled = entry["enabled"].as_boolean().is_(True)
    latest = now + portal_consent.CONSENT_CLOCK_SKEW
    if vendor == "workday":
        return and_(
            PA.vendor == vendor, enabled,
            P.portal_consent_version.is_not(None),
            P.portal_consent_at >= now - portal_consent.CONSENT_MAX_AGE,
            P.portal_consent_at <= latest,
        )
    since = _utc(now - portal_consent.CONSENT_MAX_AGE).astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S")
    until = _utc(latest).astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S")
    consent_at = entry["consent_at"].as_string()
    return and_(
        PA.vendor == vendor, enabled,
        entry["consent_version"].as_string() == portal_vendors.current_version(vendor),
        consent_at >= since,
        # Text of `until` with any suffix sorts after it, so this is "before `until`'s second".
        consent_at <= until,
        sa.func.length(consent_at) <= portal_consent.CONSENT_AT_MAX_CHARS,
        sa.or_(consent_at.endswith("+00:00"), consent_at.endswith("Z")),
    )


def _account_candidates(kind: str, now: datetime, only_users=None, skip_ids=()):
    statement = (
        select(
            PA.id, PA.user_id, PA.vendor, *(getattr(PA, column) for column in ACCOUNT_COLUMNS),
            P.portal_automation, P.portal_consent_version, P.portal_consent_at,
        )
        .join(P, P.user_id == PA.user_id)
        .join(users, users.c.id == PA.user_id)
        .where(
            PA.state == ACCOUNT_KINDS[kind],
            # MyGreenhouse has one host for everyone (the registry's `single_host`).
            sa.or_(PA.tenant_host.is_not(None), PA.vendor == portal_vendors.MYGREENHOUSE),
            _lease_free(now),
            users.c.is_active == sa.true(),
            users.c.deleted_at.is_(None),
            P.apply_mode != "paused",
            P.paused_at.is_(None),
            P.admin_suspended_at.is_(None),
            # R69, R94: each vendor's own opt-in, in SQL so that rows of users who withdrew or
            # whose consent lapsed cannot fill a page and starve everyone behind them.
            # `portal_consent.automation_open` re-checks the chosen row.
            sa.or_(*(_opted_in(vendor, now) for vendor in account_vendors(kind))),
        )
        .limit(1)
    )
    if kind in ("account_create", "status_check"):
        statement = statement.where(PA.bot_access_enabled == sa.true())
    if kind == "status_check":
        # A never-checked account is due at once.
        statement = statement.where(
            PA.status_checks_enabled == sa.true(),
            sa.or_(PA.next_status_check_at.is_(None), PA.next_status_check_at <= now),
        ).order_by(PA.next_status_check_at.is_not(None), PA.next_status_check_at, PA.id)
    else:
        statement = statement.order_by(PA.updated_at, PA.id)
    if only_users is not None:
        statement = statement.where(PA.user_id.in_(list(only_users)))
    if skip_ids:
        statement = statement.where(PA.id.not_in(list(skip_ids)))
    return statement


# How many rows one claim looks past when the Python re-check refuses what SQL chose (W5).
ACCOUNT_CLAIM_SKIPS = 8


async def claim_account(
    session_factory: Callable, kind: str, worker_id: str, lease_seconds: int, now: Optional[datetime] = None,
    *, only_users=None,
) -> Optional[Job]:
    """The next account due `kind`'s work, leased to this worker, or None.
    A compare-and-set on the state and a free lease; `SKIP LOCKED` on
    PostgreSQL as for applications."""
    now = now or utcnow()
    async with session_factory() as db:
        # R69: automation still on and consented (also in the query; this is the belt to its braces).
        # Without it the tenant is not visited at all, whatever state the account is in. A row the
        # query chose and Python refuses is looked past, a few at most, so one user's hand-written
        # value cannot hold the queue for everyone behind it (W5).
        skipped: list = []
        row = None
        for _ in range(ACCOUNT_CLAIM_SKIPS):
            statement = _account_candidates(kind, now, only_users, skipped)
            if _is_postgres(db):
                statement = statement.with_for_update(skip_locked=True, of=PA)
            row = (await db.execute(statement)).first()
            if row is None or portal_consent.automation_open(
                row.portal_automation, row.portal_consent_version, row.portal_consent_at, now, vendor=row.vendor,
            ):
                break
            skipped.append(row.id)
            row = None
        if row is None:
            await db.rollback()
            return None
        token = secrets.token_urlsafe(32)
        expires = now + timedelta(seconds=lease_seconds)
        result = await db.execute(
            update(PA)
            .where(PA.id == row.id, PA.state == ACCOUNT_KINDS[kind], _lease_free(now))
            .values(lease_token=token, lease_expires_at=expires)
            .execution_options(synchronize_session=False)
        )
        if result.rowcount != 1:
            await db.rollback()
            return None
        await db.commit()
    return Job(
        kind=kind, subject_kind="account", subject_id=row.id, user_id=row.user_id, lease_token=token,
        lease_expires_at=expires,
        account={"vendor": row.vendor, **{column: getattr(row, column) for column in ACCOUNT_COLUMNS}},
    )


async def _extend_account(session_factory: Callable, job: Job, expires: datetime, now: datetime):
    async with session_factory() as db:
        result = await db.execute(
            update(PA)
            .where(_account_fenced(job), PA.lease_expires_at > now)
            .values(lease_expires_at=expires)
            .execution_options(synchronize_session=False)
        )
        if result.rowcount != 1:
            await db.rollback()
            return None
        await db.commit()
    job.lease_expires_at = expires
    return expires


async def release_account(
    session_factory: Callable,
    job: Job,
    *,
    hold_seconds: int = 0,
    state: Optional[str] = None,
    next_status_check_at: Optional[datetime] = None,
    now: Optional[datetime] = None,
) -> bool:
    """End an account job. `hold_seconds` keeps the lease (and so the account)
    out of every claim that long - the verification poll's pace - instead of
    clearing it; `state` is the worker's own fail-closed move,
    `needs_attention`, and nothing else."""
    if state not in (None, "needs_attention"):
        raise ValueError(f"the worker may not move an account to {state}")
    now = now or utcnow()
    values: dict[str, Any] = (
        {"lease_expires_at": now + timedelta(seconds=hold_seconds)}
        if hold_seconds else {"lease_token": None, "lease_expires_at": None}
    )
    if state is not None:
        values["state"] = state
    if next_status_check_at is not None:
        values["next_status_check_at"] = next_status_check_at
        values["last_status_check_at"] = now
    async with session_factory() as db:
        # Never onto a tombstone: an account forgotten while this job ran stays purged.
        result = await db.execute(
            update(PA).where(_account_fenced(job), PA.state.not_in(("purged", "deletion_requested")))
            .values(**values).execution_options(synchronize_session=False)
        )
        if result.rowcount != 1:
            await db.rollback()
            return False
        await db.commit()
    return True


def _fold(text: Any) -> str:
    return _FOLD.sub(" ", str(text or "")).strip().casefold()


async def record_job_ref(session_factory: Callable, job: Job, ref: str) -> bool:
    """The portal requisition id of the application being submitted (R73, R97)."""
    async with session_factory() as db:
        result = await db.execute(
            update(A).where(_fenced(job)).values(portal_job_ref=ref[:200])
            .execution_options(synchronize_session=False)
        )
        if result.rowcount != 1:
            await db.rollback()
            return False
        await db.commit()
    return True


async def record_portal_statuses(
    session_factory: Callable, job: Job, rows: list[dict], to_state: Callable[[str], Optional[str]],
    *, now: Optional[datetime] = None,
) -> dict[str, int]:
    """Candidate Home's rows onto this user's applications (R74), in one
    transaction fenced by the account lease.

    An exact `portal_job_ref` match on an application of this account (or this
    tenant) writes `portal_status_raw`/`portal_status_at` and, when the status
    is new and maps to a different state, a `confidence 1.00` suggestion. A
    row that matches no requisition but exactly one application by posting
    title and company gets a `0.60` suggestion. A status that maps to nothing
    writes nothing."""
    now = now or utcnow()
    account = job.account or {}
    host = (account.get("tenant_host") or "").lower()
    vendor = account.get("vendor") or "workday"
    company = _fold(account.get("company_name"))
    counts = {"exact": 0, "fuzzy": 0}
    async with session_factory() as db:
        touched = await db.execute(
            update(PA).where(_account_fenced(job), PA.lease_expires_at > now)
            .values(last_status_check_at=now).execution_options(synchronize_session=False)
        )
        if touched.rowcount != 1:
            await db.rollback()
            return counts
        apps = (await db.execute(
            select(A.id, A.status, A.portal_account_id, A.portal_job_ref, A.portal_status_raw, A.apply_url,
                   HunterPosting.title, HunterPosting.company)
            .outerjoin(HunterPosting, HunterPosting.id == A.posting_id)
            .where(A.user_id == job.user_id)
        )).all()
        mine = [
            app for app in apps
            if app.portal_account_id == job.subject_id
            or (host and (app.apply_url or "").lower().startswith(f"https://{host}/"))
        ]
        exact_ids: set = set()

        def suggestion(app, state: str, confidence: str, rule: str, ref: str):
            return insert(S).values(
                id=uuid.uuid4(), user_id=job.user_id, application_id=app.id, source="portal",
                source_ref=f"{vendor}:{ref}"[:255], from_state=app.status, to_state=state,
                confidence=Decimal(confidence), rule_id=rule, status="pending", created_at=now, updated_at=now,
            )

        for row in rows:
            state = to_state(row.get("status"))
            ref = (row.get("ref") or "").strip()
            matched = [app for app in mine if ref and _fold(app.portal_job_ref) == _fold(ref)]
            if matched:
                for app in matched:
                    exact_ids.add(app.id)
                    if state is None:
                        continue
                    raw = (row.get("status") or "")[:200]
                    await db.execute(
                        update(A).where(A.id == app.id, A.user_id == job.user_id)
                        .values(portal_status_raw=raw, portal_status_at=now)
                        .execution_options(synchronize_session=False)
                    )
                    # No SELECT on suggestions: a status already recorded is not suggested twice.
                    if state != app.status and _fold(app.portal_status_raw) != _fold(raw):
                        await db.execute(suggestion(app, state, SUGGESTION_EXACT, "portal_exact", ref))
                        counts["exact"] += 1
                continue
            if state is None or not company or not _fold(row.get("title")):
                continue
            fuzzy = [
                app for app in apps
                if app.id not in exact_ids and _fold(app.title) == _fold(row.get("title"))
                and _fold(app.company) == company
            ]
            if len(fuzzy) == 1 and fuzzy[0].status != state:
                await db.execute(suggestion(fuzzy[0], state, SUGGESTION_FUZZY, "portal_title_company", ref))
                counts["fuzzy"] += 1
        await db.commit()
    return counts
