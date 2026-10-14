"""Which Workday accounts the worker may drive, and what its release may touch
(review round 2: the opt-in and the consent are checked where the work is
claimed, and a forgotten account stays forgotten)."""

import uuid
from datetime import timedelta

import pytest
from sqlalchemy import select

from server.hunter_worker import portal_consent, store
from server.models.hunter import HunterPortalAccount
from server.services.hunter import portal_gate
from tests.backend.hunter_helpers import db_session
from tests.backend.hunter_worker_helpers import add_profile, session_factory, staff

KIND_STATE = {
    "account_create": "pending_creation",
    "account_verify": "awaiting_verification",
    "status_check": "active",
}
OPTED_IN = {"workday": {"enabled": True}}


async def _account(async_client, label, kind, **profile):
    owner = await staff(async_client, label)
    await add_profile(owner.user_id, **profile)
    account_id = uuid.uuid4()
    async with db_session() as db:
        db.add(HunterPortalAccount(
            id=account_id, user_id=owner.user_id, vendor="workday", tenant_id="acme",
            tenant_host="acme.wd5.myworkdayjobs.com", site_path="External",
            portal_key=f"workday:acme.wd5.myworkdayjobs.com:{uuid.uuid4().hex[:6]}", company_name="Acme",
            login_url="https://acme.wd5.myworkdayjobs.com/External", login_email="ada@example.com",
            origin="bot_created", state=KIND_STATE[kind], bot_access_enabled=True, status_checks_enabled=True,
        ))
        await db.commit()
    return owner.user_id, account_id


def _consented(days_ago=0):
    return {
        "portal_automation": OPTED_IN, "portal_consent_version": "v",
        "portal_consent_at": store.utcnow() - timedelta(days=days_ago),
    }


@pytest.mark.asyncio
@pytest.mark.parametrize("kind", list(KIND_STATE))
@pytest.mark.parametrize(
    "profile, claimed",
    [
        (_consented(), True),
        (_consented(29), True),
        (_consented(31), False),  # the consent lapsed
        ({"portal_automation": {"workday": {"enabled": False}}, "portal_consent_version": "v",
          "portal_consent_at": store.utcnow()}, False),  # the user turned it off
        ({"portal_automation": None, "portal_consent_version": "v", "portal_consent_at": store.utcnow()}, False),
        ({"portal_automation": OPTED_IN}, False),  # opted in but never consented
        ({}, False),
    ],
    ids=["fresh", "day-29", "lapsed", "off", "never-set", "no-consent", "bare-profile"],
)
async def test_an_account_job_needs_the_opt_in_and_a_fresh_consent(async_client, kind, profile, claimed):
    user_id, account_id = await _account(async_client, "acct-gate", kind, **profile)
    job = await store.claim_account(session_factory, kind, "w", 90, only_users={user_id})
    assert (job is not None) is claimed
    if job is not None:
        assert job.subject_id == account_id


@pytest.mark.asyncio
async def test_a_withdrawn_account_does_not_hide_the_next_one(async_client):
    """The scan looks past a user who withdrew to a due account behind it."""
    first, _ = await _account(async_client, "acct-withdrawn", "status_check", portal_automation={"workday": {"enabled": False}},
                              portal_consent_version="v", portal_consent_at=store.utcnow())
    second, account_id = await _account(async_client, "acct-ok", "status_check", **_consented())
    job = await store.claim_account(session_factory, "status_check", "w", 90, only_users={first, second})
    assert job is not None and job.subject_id == account_id


@pytest.mark.asyncio
async def test_many_withdrawn_accounts_ahead_do_not_starve_an_eligible_one(async_client):
    """Rows of users whose consent lapsed are routine and sort first (their checks are overdue): the
    predicate is in the query, so any number of them leaves the eligible account claimable."""
    lapsed, _ = await _account(async_client, "acct-lapsed", "status_check", **_consented(40))
    async with db_session() as db:
        template = await db.scalar(
            select(HunterPortalAccount).where(HunterPortalAccount.user_id == lapsed)
        )
        for n in range(30):
            db.add(HunterPortalAccount(
                id=uuid.uuid4(), user_id=lapsed, vendor="workday", tenant_id="acme", tenant_host=template.tenant_host,
                site_path="External", portal_key=f"workday:lapsed:{n}", company_name="Acme", login_email="a@example.com",
                login_url=template.login_url, origin="bot_created", state="active", bot_access_enabled=True,
                status_checks_enabled=True, next_status_check_at=store.utcnow() - timedelta(days=5),
            ))
        await db.commit()
    eligible, account_id = await _account(async_client, "acct-eligible", "status_check", **_consented())
    job = await store.claim_account(session_factory, "status_check", "w", 90, only_users={lapsed, eligible})
    assert job is not None and job.subject_id == account_id


@pytest.mark.asyncio
async def test_a_release_cannot_bring_a_forgotten_account_back(async_client):
    user_id, account_id = await _account(async_client, "acct-purged", "account_create", **_consented())
    job = await store.claim_account(session_factory, "account_create", "w", 90, only_users={user_id})
    assert job is not None
    async with db_session() as db:  # the user forgets it while the job runs
        row = await db.get(HunterPortalAccount, account_id)
        row.state = "purged"
        await db.commit()

    assert await store.release_account(session_factory, job, state="needs_attention") is False
    async with db_session() as db:
        assert (await db.get(HunterPortalAccount, account_id, populate_existing=True)).state == "purged"


def test_the_worker_and_the_api_agree_on_how_long_a_consent_lasts():
    assert portal_consent.CONSENT_MAX_AGE == portal_gate.PORTAL_CONSENT_MAX_AGE
