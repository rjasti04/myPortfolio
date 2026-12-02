"""R59: the lease reaper, under a frozen clock (`now` is passed in).

The claim and the fencing tests (R57, R58) belong to the worker step, S17.
"""

import uuid
from datetime import timedelta

import pytest
from sqlalchemy import select

from server.models.audit_event import AuditEvent
from server.models.hunter import HunterApplication, HunterPortalAccount
from server.services.hunter import leases
from tests.backend.hunter_automation_helpers import MONDAY_10, events, get_profile, make_package, set_profile
from tests.backend.hunter_helpers import db_session, make_account

NOW = MONDAY_10


async def _submitting(user_id, *, expires=NOW - timedelta(seconds=1), clicked=None, attempts=1, company=None):
    return await make_package(
        user_id, status="submitting", company=company, approved_snapshot_sha256="a" * 64, approved_by="user", executor="form_bot",
        lease_owner="worker-1", lease_token=uuid.uuid4().hex, lease_expires_at=expires,
        attempt_count=attempts, submit_clicked_at=clicked,
    )


async def _reap():
    async with db_session() as db:
        return await leases.reap(db, NOW)


async def _app(application_id) -> HunterApplication:
    async with db_session() as db:
        return await db.get(HunterApplication, application_id)


@pytest.mark.asyncio
async def test_an_unclicked_expired_lease_is_rescheduled(async_client):
    account = await make_account(async_client, "reap-retry")
    await set_profile(account.user_id)
    application_id = await _submitting(account.user_id)
    outcome = await _reap()
    assert outcome.get("rescheduled") == 1
    application = await _app(application_id)
    assert application.status == "scheduled"
    assert application.lease_token is None and application.lease_expires_at is None and application.lease_owner is None
    assert application.scheduled_at is not None
    assert ("lease_expired", None, "system", None) in await events(application_id)


@pytest.mark.asyncio
async def test_a_live_lease_is_left_alone(async_client):
    account = await make_account(async_client, "reap-live")
    await set_profile(account.user_id)
    application_id = await _submitting(account.user_id, expires=NOW + timedelta(seconds=30))
    await _reap()
    assert (await _app(application_id)).status == "submitting"


@pytest.mark.asyncio
async def test_attempts_exhausted_hands_it_to_the_user(async_client):
    account = await make_account(async_client, "reap-exhausted")
    await set_profile(account.user_id)
    application_id = await _submitting(account.user_id, attempts=3)
    await _reap()
    application = await _app(application_id)
    assert application.status == "awaiting_submission"
    assert application.block_reason == "attempts_exhausted"
    assert application.lease_token is None


@pytest.mark.asyncio
async def test_a_clicked_lease_becomes_uncertain_and_pauses(async_client):
    account = await make_account(async_client, "reap-clicked")
    await set_profile(account.user_id, apply_mode="auto_all")
    application_id = await _submitting(account.user_id, clicked=NOW - timedelta(minutes=2))
    other = await make_package(account.user_id, status="scheduled", approved_snapshot_sha256="b" * 64, scheduled_at=NOW)
    outcome = await _reap()
    assert outcome.get("submit_uncertain") == 1

    application = await _app(application_id)
    assert application.status == "submit_uncertain"
    assert application.lease_token is None
    # Never retried: the click may have reached the employer.
    assert (await _app(other)).status == "ready_for_review"
    assert ("auto_paused", None, "system", "auto_anomaly") in await events(other)
    profile = await get_profile(account.user_id)
    assert profile.paused_at is not None and profile.paused_reason == "auto_anomaly"
    async with db_session() as db:
        audit = (
            await db.execute(
                select(AuditEvent).where(
                    AuditEvent.subject_user_id == account.user_id,
                    AuditEvent.event_type == "hunter.worker.submit_uncertain",
                )
            )
        ).scalars().all()
    assert len(audit) == 1 and audit[0].details["application_id"] == str(application_id)


@pytest.mark.asyncio
async def test_the_account_inactive_pause_is_never_overwritten(async_client):
    account = await make_account(async_client, "reap-inactive")
    await set_profile(account.user_id, paused_at=NOW - timedelta(days=1), paused_reason="account_inactive")
    await _submitting(account.user_id, clicked=NOW - timedelta(minutes=2))
    await _reap()
    assert (await get_profile(account.user_id)).paused_reason == "account_inactive"


@pytest.mark.asyncio
async def test_a_company_cap_hands_it_to_the_user(async_client):
    account = await make_account(async_client, "reap-cap")
    await set_profile(account.user_id, per_company_cap_30d=1)
    application_id = await _submitting(account.user_id, company="Capped Corp")
    await make_package(account.user_id, status="submitted", submitted_at=NOW - timedelta(days=3), company="Capped Corp")
    await _reap()
    application = await _app(application_id)
    assert application.status == "awaiting_submission" and application.block_reason == "company_cap"


@pytest.mark.asyncio
async def test_expired_portal_account_leases_are_cleared(async_client):
    account = await make_account(async_client, "reap-portal")
    ids = []
    async with db_session() as db:
        for expires in (NOW - timedelta(seconds=5), NOW + timedelta(minutes=5)):
            row = HunterPortalAccount(
                id=uuid.uuid4(), user_id=account.user_id, vendor="workday", portal_key=f"workday:{uuid.uuid4().hex}",
                login_email="ada@example.com", origin="bot_created", lease_token=uuid.uuid4().hex,
                lease_expires_at=expires,
            )
            db.add(row)
            ids.append(row.id)
        await db.commit()
    await _reap()
    async with db_session() as db:
        expired, live = [await db.get(HunterPortalAccount, i) for i in ids]
        assert expired.lease_token is None and expired.lease_expires_at is None
        assert live.lease_token is not None


# --- the worker's claim and fencing (R57, R58; S17) ----------------------------------------
#
# These run on their own file-backed SQLite database: the suite's shared
# in-memory one is a single connection, on which two "racing" sessions would
# share one transaction and prove nothing. Here each session has its own
# connection and SQLite's write lock serialises the claimers.

import asyncio as _asyncio  # noqa: E402
import hashlib as _hashlib  # noqa: E402
import tempfile as _tempfile  # noqa: E402

import pytest_asyncio  # noqa: E402
from sqlalchemy import func as _func  # noqa: E402
from sqlalchemy.exc import IntegrityError  # noqa: E402
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine  # noqa: E402
from sqlalchemy.pool import NullPool  # noqa: E402

from server.db.database import Base  # noqa: E402
from server.db.schemas import HUNTER_SCHEMA, QUANT_SCHEMA  # noqa: E402
from server.hunter_worker import store as worker_store  # noqa: E402
from server.models.hunter import HunterApplicationEvent, HunterProfile  # noqa: E402
from server.models.user import User  # noqa: E402
from server.services.hunter.common import utcnow  # noqa: E402


@pytest_asyncio.fixture
async def worker_db():
    directory = _tempfile.mkdtemp(prefix="hl")
    engine = create_async_engine(
        f"sqlite+aiosqlite:///{directory}/claims.db", poolclass=NullPool, connect_args={"timeout": 15},
    ).execution_options(schema_translate_map={HUNTER_SCHEMA: None, QUANT_SCHEMA: None})
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    yield async_sessionmaker(bind=engine, class_=AsyncSession, expire_on_commit=False)
    await engine.dispose()


async def _worker_user(factory, *, active=True, deleted=False, **profile):
    user_id = uuid.uuid4()
    async with factory() as db:
        db.add(User(id=user_id, email=f"{user_id.hex[:10]}@example.com", hashed_password="x", is_active=active,
                    deleted_at=utcnow() if deleted else None))
        db.add(HunterProfile(
            id=uuid.uuid4(), user_id=user_id, contact_email="a@example.com", pace_active_start_min=0,
            pace_active_end_min=1440, pace_active_days=127, pace_min_interval_minutes=15, pace_max_per_day=25,
            per_company_cap_30d=5, max_open_per_company=10, **profile,
        ))
        await db.commit()
    return user_id


async def _worker_app(factory, user_id, *, status="scheduled", approved_by="user", due=None, **values):
    application_id = uuid.uuid4()
    async with factory() as db:
        db.add(HunterApplication(
            id=application_id, user_id=user_id, posting_id=uuid.uuid4(), status=status, target="greenhouse",
            apply_url="https://boards.greenhouse.io/acme/jobs/1", company_key=f"c-{application_id.hex[:6]}",
            approved_snapshot_sha256=_hashlib.sha256(b"p").hexdigest(), approved_by=approved_by,
            scheduled_at=due or utcnow() - timedelta(minutes=1), version=1, **values,
        ))
        await db.commit()
    return application_id


async def _worker_row(factory, application_id):
    async with factory() as db:
        return await db.get(HunterApplication, application_id)


@pytest.mark.asyncio
async def test_two_claimers_race_one_winner_per_user(worker_db):
    alice = await _worker_user(worker_db)
    first = await _worker_app(worker_db, alice)
    second = await _worker_app(worker_db, alice)
    jobs = await _asyncio.gather(*(worker_store.claim_next(worker_db, f"w{i}", 90) for i in range(2)))
    winners = [job for job in jobs if job is not None]
    assert len(winners) == 1 and winners[0].subject_id in (first, second)
    statuses = {(await _worker_row(worker_db, app_id)).status for app_id in (first, second)}
    assert statuses == {"submitting", "scheduled"}

    bob, carol = await _worker_user(worker_db), await _worker_user(worker_db)
    for user in (bob, carol):
        await _worker_app(worker_db, user)
    jobs = await _asyncio.gather(*(
        worker_store.claim_next(worker_db, f"w{i}", 90, only_users=[bob, carol]) for i in range(2)
    ))
    assert sorted(str(job.user_id) for job in jobs) == sorted([str(bob), str(carol)])
    async with worker_db() as db:
        claimed = (await db.execute(select(_func.count(HunterApplicationEvent.id)).where(
            HunterApplicationEvent.event_type == "lease_claimed"))).scalar()
    assert claimed == 3


@pytest.mark.asyncio
async def test_unclaimable_rows_are_left_alone(worker_db):
    paused = await _worker_user(worker_db, paused_at=utcnow(), paused_reason="user")
    suspended = await _worker_user(worker_db, admin_suspended_at=utcnow())
    mode_paused = await _worker_user(worker_db, apply_mode="paused")
    inactive = await _worker_user(worker_db, active=False)
    deleted = await _worker_user(worker_db, deleted=True)
    rows = [await _worker_app(worker_db, user) for user in (paused, suspended, mode_paused, inactive, deleted)]
    future = await _worker_user(worker_db)
    rows.append(await _worker_app(worker_db, future, due=utcnow() + timedelta(hours=1)))
    assert await worker_store.claim_next(worker_db, "w", 90) is None
    for application_id in rows:
        assert (await _worker_row(worker_db, application_id)).status == "scheduled"


@pytest.mark.asyncio
async def test_a_failing_pace_gate_reschedules_without_claiming(worker_db):
    later = utcnow() + timedelta(hours=3)
    user = await _worker_user(worker_db, next_eligible_at=later)
    application_id = await _worker_app(worker_db, user)
    assert await worker_store.claim_next(worker_db, "w", 90, only_users=[user]) is None
    row = await _worker_row(worker_db, application_id)
    assert row.status == "scheduled" and row.attempt_count == 0
    assert abs((leases_utc(row.scheduled_at) - later).total_seconds()) < 1


def leases_utc(value):
    from server.services.hunter.common import as_utc

    return as_utc(value)


@pytest.mark.asyncio
async def test_a_lapsed_consent_hands_the_row_back(worker_db):
    user = await _worker_user(worker_db, apply_mode="auto_all", auto_mode_confirmed_at=utcnow() - timedelta(days=40))
    application_id = await _worker_app(worker_db, user, approved_by="system")
    assert await worker_store.claim_next(worker_db, "w", 90, only_users=[user]) is None
    row = await _worker_row(worker_db, application_id)
    assert row.status == "ready_for_review" and row.block_reason == "consent_expired"


@pytest.mark.asyncio
async def test_a_stale_token_changes_nothing(worker_db):
    user = await _worker_user(worker_db)
    await _worker_app(worker_db, user)
    job = await worker_store.claim_next(worker_db, "w", 90, only_users=[user])
    before = await _worker_row(worker_db, job.subject_id)
    stale = worker_store.Job(**{**job.__dict__, "lease_token": "stale"})
    assert await worker_store.extend_lease(worker_db, stale, 90) is None
    assert await worker_store.journal_click(worker_db, stale) is False
    assert await worker_store.finish(worker_db, stale, "awaiting_submission", reason="adapter_error") is False
    after = await _worker_row(worker_db, job.subject_id)
    assert (after.status, after.lease_expires_at, after.submit_clicked_at, after.version) == (
        before.status, before.lease_expires_at, None, before.version
    )
    # The real token still works, and a journaled click is never retried.
    assert await worker_store.journal_click(worker_db, job) is True
    assert await worker_store.retry_later(worker_db, job, "page_timeout") == "submit_uncertain"
    assert (await _worker_row(worker_db, job.subject_id)).status == "submit_uncertain"


@pytest.mark.asyncio
async def test_the_index_rejects_a_second_submitting_row(worker_db):
    user = await _worker_user(worker_db)
    lease = {"status": "submitting", "lease_token": "t", "lease_expires_at": utcnow() + timedelta(seconds=90)}
    await _worker_app(worker_db, user, **lease)
    with pytest.raises(IntegrityError):
        await _worker_app(worker_db, user, **{**lease, "lease_token": "u"})


# --- review #1: the reaper re-checks the row it re-read -------------------------------------


@pytest.mark.asyncio
async def test_a_lease_renewed_after_the_sweep_selected_it_is_left_alone(async_client, monkeypatch):
    account = await make_account(async_client, "reap-renewed")
    await set_profile(account.user_id)
    # The worker's heartbeat lands between the sweep's select and its re-read:
    # the row the reaper reads holds a live lease again.
    application_id = await _submitting(account.user_id, expires=NOW + timedelta(seconds=60),
                                       clicked=NOW - timedelta(seconds=5))

    async def selected_before_the_heartbeat(db, now):
        return [application_id]

    monkeypatch.setattr(leases, "_expired_ids", selected_before_the_heartbeat)
    assert await _reap() == {}
    application = await _app(application_id)
    assert application.status == "submitting" and application.lease_token is not None
    assert (await get_profile(account.user_id)).paused_at is None
