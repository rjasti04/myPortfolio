"""Which portal accounts the worker may drive (Workday, then every registry vendor, R94), and what its release may touch
(review round 2: the opt-in and the consent are checked where the work is
claimed, and a forgotten account stays forgotten)."""

import uuid
from datetime import timedelta, timezone

import pytest
from sqlalchemy import select

from server.hunter_worker import portal_consent, store
from server.models.hunter import HunterPortalAccount
from server.services.hunter import portal_gate, portal_vendors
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


# --- every registry vendor's own opt-in (R94, R97) -------------------------------------------

VENDOR_HOSTS = {
    "icims": ("careers-acme.icims.com", None, None),
    "successfactors": ("career5.successfactors.com", None, "acmecorp"),
    "taleo": ("acme.taleo.net", "ex", None),
    "oracle": ("eeho.fa.us2.oraclecloud.com", "CX_1", "eeho"),
    "mygreenhouse": ("my.greenhouse.io", None, None),
}


def _vendor_consent(vendor, *, days_ago=0, version=None, enabled=True, suffix="+00:00"):
    at = (store.utcnow() - timedelta(days=days_ago)).replace(tzinfo=None).isoformat(timespec="seconds") + suffix
    return {"portal_automation": {vendor: {
        "enabled": enabled, "consent_version": version or portal_vendors.current_version(vendor), "consent_at": at,
    }}}


async def _vendor_account(async_client, vendor, kind, **profile):
    owner = await staff(async_client, f"acct-{vendor}")
    await add_profile(owner.user_id, **profile)
    host, site, tenant = VENDOR_HOSTS[vendor]
    account_id = uuid.uuid4()
    async with db_session() as db:
        db.add(HunterPortalAccount(
            id=account_id, user_id=owner.user_id, vendor=vendor, tenant_id=tenant, tenant_host=host, site_path=site,
            portal_key=f"{vendor}:{host}:{uuid.uuid4().hex[:6]}", company_name="Acme", login_email="ada@example.com",
            origin="bot_created", state=KIND_STATE[kind], bot_access_enabled=True, status_checks_enabled=True,
        ))
        await db.commit()
    return owner.user_id, account_id


def _kind_runs_for(vendor, kind) -> bool:
    entry = portal_vendors.VENDORS[vendor]
    return {"account_create": entry.creates_accounts, "account_verify": entry.verify_by_mail}.get(kind, True)


@pytest.mark.asyncio
@pytest.mark.parametrize("kind", list(KIND_STATE))
@pytest.mark.parametrize("vendor", list(VENDOR_HOSTS))
async def test_each_vendor_is_claimed_on_its_own_consent_and_capabilities(async_client, vendor, kind):
    user_id, account_id = await _vendor_account(async_client, vendor, kind, **_vendor_consent(vendor))
    job = await store.claim_account(session_factory, kind, "w", 90, only_users={user_id})
    assert (job is not None) is _kind_runs_for(vendor, kind)
    if job is not None:
        assert job.subject_id == account_id and job.account["vendor"] == vendor
        assert job.account["tenant_host"] == VENDOR_HOSTS[vendor][0]


@pytest.mark.asyncio
@pytest.mark.parametrize("vendor", ["icims", "oracle", "mygreenhouse"])
@pytest.mark.parametrize(
    "profile, claimed",
    [
        ({}, True),
        ({"suffix": "Z"}, True),
        ({"days_ago": 29}, True),
        ({"days_ago": 31}, False),  # lapsed
        ({"version": "2026-01-01.deadbeef"}, False),  # consent to an older wording
        ({"enabled": False}, False),
    ],
    ids=["fresh", "zulu", "day-29", "lapsed", "stale-version", "off"],
)
async def test_a_vendor_needs_its_own_fresh_consent_to_the_current_text(async_client, vendor, profile, claimed):
    user_id, _ = await _vendor_account(async_client, vendor, "status_check", **_vendor_consent(vendor, **profile))
    job = await store.claim_account(session_factory, "status_check", "w", 90, only_users={user_id})
    assert (job is not None) is claimed


@pytest.mark.asyncio
async def test_a_workday_consent_does_not_open_another_vendor(async_client):
    user_id, _ = await _vendor_account(
        async_client, "icims", "status_check", portal_automation={"workday": {"enabled": True}, "icims": {"enabled": True}},
        portal_consent_version="v", portal_consent_at=store.utcnow(),
    )
    assert await store.claim_account(session_factory, "status_check", "w", 90, only_users={user_id}) is None


@pytest.mark.asyncio
async def test_lapsed_vendor_rows_ahead_do_not_starve_an_eligible_one(async_client):
    lapsed, _ = await _vendor_account(async_client, "taleo", "status_check", **_vendor_consent("taleo", days_ago=40))
    eligible, account_id = await _vendor_account(async_client, "oracle", "status_check", **_vendor_consent("oracle"))
    job = await store.claim_account(session_factory, "status_check", "w", 90, only_users={lapsed, eligible})
    assert job is not None and job.subject_id == account_id


def test_automation_open_per_vendor():
    now = store.utcnow()
    version = portal_vendors.current_version("taleo")
    entry = {"enabled": True, "consent_version": version, "consent_at": now.isoformat()}
    assert portal_consent.automation_open({"taleo": entry}, None, None, now, vendor="taleo")
    zulu = {**entry, "consent_at": now.replace(tzinfo=None).isoformat() + "Z"}
    assert portal_consent.automation_open({"taleo": zulu}, None, None, now, vendor="taleo")
    assert not portal_consent.automation_open({"taleo": {**entry, "consent_at": "nonsense"}}, None, None, now,
                                              vendor="taleo")
    assert not portal_consent.automation_open({"taleo": entry}, None, None, now, vendor="icims")
    assert not portal_consent.automation_open({"linkedin": entry}, None, None, now, vendor="linkedin")
    # Workday is unchanged: its two columns.
    assert portal_consent.automation_open({"workday": {"enabled": True}}, "v", now, now)
    assert not portal_consent.automation_open({"workday": entry}, None, None, now)


# --- S39/W5: a hand-written consent date is contained, in SQL and in Python -----------------


def _at(value: str) -> dict:
    return {"portal_automation": {"taleo": {
        "enabled": True, "consent_version": portal_vendors.current_version("taleo"), "consent_at": value,
    }}}


def test_a_consent_is_a_short_aware_iso_string_and_never_in_the_future():
    now = store.utcnow()
    version = portal_vendors.current_version("taleo")

    def open_at(value):
        entry = {"enabled": True, "consent_version": version, "consent_at": value}
        return portal_consent.automation_open({"taleo": entry}, None, None, now, vendor="taleo")

    assert open_at((now - timedelta(minutes=1)).isoformat())
    assert open_at((now + timedelta(minutes=4)).isoformat())  # clock skew
    assert not open_at((now + timedelta(days=1)).isoformat())  # a future consent is no consent
    assert not open_at((now - timedelta(days=1)).replace(tzinfo=None).isoformat())  # naive
    assert not open_at((now - timedelta(days=1)).isoformat() + " " * 40)  # over 40 characters
    assert not open_at(now - timedelta(days=1))  # not a string
    assert not open_at("nonsense")
    # Workday's column is held to the same "not in the future".
    assert not portal_consent.automation_open({"workday": {"enabled": True}}, "v", now + timedelta(days=1), now)


@pytest.mark.asyncio
async def test_a_future_consent_is_not_claimed(async_client):
    at = (store.utcnow() + timedelta(days=3)).isoformat(timespec="seconds")
    user_id, _ = await _vendor_account(async_client, "taleo", "status_check", **_at(at))
    assert await store.claim_account(session_factory, "status_check", "w", 90, only_users={user_id}) is None


@pytest.mark.asyncio
async def test_a_consent_with_another_offset_is_refused_in_sql(async_client):
    """An hour ago, written at +14:00: Python reads it as fresh, but its text does not sort as UTC,
    so the query refuses it rather than let SQL and Python disagree about its age."""
    an_hour_ago = store.utcnow() - timedelta(hours=1)
    at = an_hour_ago.astimezone(timezone(timedelta(hours=14))).isoformat(timespec="seconds")
    assert at.endswith("+14:00")
    assert portal_consent.automation_open(_at(at)["portal_automation"], None, None, store.utcnow(), vendor="taleo")
    user_id, _ = await _vendor_account(async_client, "taleo", "status_check", **_at(at))
    assert await store.claim_account(session_factory, "status_check", "w", 90, only_users={user_id}) is None


@pytest.mark.asyncio
async def test_a_junk_consent_does_not_block_another_users_eligible_account(async_client):
    """Text the query accepts and Python refuses is looked past, not returned as "nothing due"."""
    yesterday = (store.utcnow() - timedelta(days=1)).strftime("%Y-%m-%d")
    junk, junk_id = await _vendor_account(async_client, "taleo", "status_check", **_at(f"{yesterday}Tjunk+00:00"))
    eligible, account_id = await _vendor_account(async_client, "oracle", "status_check", **_vendor_consent("oracle"))
    async with db_session() as db:  # the junk row sorts first: never checked, the other one overdue
        (await db.get(HunterPortalAccount, account_id)).next_status_check_at = store.utcnow() - timedelta(days=1)
        await db.commit()
    job = await store.claim_account(session_factory, "status_check", "w", 90, only_users={junk, eligible})
    assert job is not None and job.subject_id == account_id
    async with db_session() as db:
        assert (await db.get(HunterPortalAccount, junk_id)).lease_token is None
