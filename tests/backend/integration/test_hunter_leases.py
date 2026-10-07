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
