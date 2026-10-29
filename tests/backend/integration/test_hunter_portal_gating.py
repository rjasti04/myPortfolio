"""Workday portal automation's gate (R69) and what approval does with it (R70)."""

import hashlib
from datetime import timedelta

import pytest
from sqlalchemy import select

from server.models.hunter import HunterApplication, HunterPortalAccount, HunterProfile
from server.services.hunter import portal_gate, portal_vendors
from server.services.hunter.common import utcnow
from tests.backend.hunter_automation_helpers import enable_worker, make_package, set_profile
from tests.backend.hunter_helpers import PASSWORD, db_session, make_account, step_up
from tests.backend.hunter_portal_helpers import (
    TENANT_HOST,
    WORKDAY_URL,
    get_account,
    make_portal_account,
    open_gate,
    open_secret,
    open_vendor_gate,
    open_switch,
    secrets_of,
)

STATUS = "/api/hunter/automation/status"
PUT = "/api/hunter/portal-automation"


def _profile(**values) -> HunterProfile:
    defaults = {
        "portal_automation": {"workday": {"enabled": True}},
        "portal_consent_version": portal_gate.CURRENT_PORTAL_CONSENT_VERSION,
        "portal_consent_at": utcnow(),
    }
    defaults.update(values)
    return HunterProfile(**defaults)


# --- the gate ------------------------------------------------------------------------------


def test_the_consent_version_follows_the_text():
    digest = hashlib.sha256(portal_gate.PORTAL_CONSENT_TEXT.encode("utf-8")).hexdigest()[:8]
    version = portal_gate.CURRENT_PORTAL_CONSENT_VERSION
    assert version.endswith("." + digest) and len(version) <= 32
    text = portal_gate.PORTAL_CONSENT_TEXT
    for phrase in ("Workday's terms", "in your name", "Vault", "never retries", "responsible"):
        assert phrase in text, phrase


def test_every_condition_is_needed(monkeypatch):
    now = utcnow()
    open_switch(monkeypatch, False)
    assert portal_gate.available(_profile(), now) is False
    open_switch(monkeypatch)
    assert portal_gate.available(_profile(), now) is True
    assert portal_gate.available(None, now) is False
    assert portal_gate.available(_profile(portal_automation=None), now) is False
    assert portal_gate.available(_profile(portal_automation={"workday": {"enabled": False}}), now) is False
    assert portal_gate.available(_profile(portal_automation={"workday": True}), now) is False
    assert portal_gate.available(_profile(portal_consent_version="2026-10-07"), now) is False
    assert portal_gate.available(_profile(portal_consent_at=None), now) is False


def test_consent_lasts_thirty_days(monkeypatch):
    open_switch(monkeypatch)
    now = utcnow()
    fresh = _profile(portal_consent_at=now - timedelta(days=29, hours=23))
    stale = _profile(portal_consent_at=now - timedelta(days=30, seconds=1))
    assert portal_gate.available(fresh, now) is True
    assert portal_gate.available(stale, now) is False
    assert portal_gate.consent_expires_at(fresh) == fresh.portal_consent_at + timedelta(days=30)
    assert portal_gate.consent_expires_at(_profile(portal_consent_version="old")) is None


# --- PUT /portal-automation ----------------------------------------------------------------


@pytest.mark.asyncio
async def test_status_serves_the_consent_copy(async_client):
    account = await make_account(async_client, "portal-status")
    body = (await async_client.get(STATUS, headers=account.headers)).json()
    assert body["portal_consent_text"] == portal_gate.PORTAL_CONSENT_TEXT
    assert body["portal_consent_version"] == portal_gate.CURRENT_PORTAL_CONSENT_VERSION
    assert body["portal_automation_enabled"] is False and body["portal_consent_expires_at"] is None
    assert body["portal_automation_available"] is False


@pytest.mark.asyncio
async def test_enabling_needs_the_switch_the_consent_and_a_step_up(async_client, monkeypatch):
    account = await make_account(async_client, "portal-put")
    version = portal_gate.CURRENT_PORTAL_CONSENT_VERSION
    body = {"vendor": "workday", "enabled": True, "consent_version": version}

    open_switch(monkeypatch, False)
    refused = await async_client.put(PUT, json=body, headers=account.headers)
    assert refused.status_code == 409 and refused.json()["detail"] == "portal_automation_disabled"

    open_switch(monkeypatch)
    for stale in (None, "2026-10-07", version + "x"):
        refused = await async_client.put(PUT, json={**body, "consent_version": stale}, headers=account.headers)
        assert refused.status_code == 422, refused.text
        if stale is not None and len(stale) <= 32:
            assert refused.json()["detail"] == "portal_consent_required"

    refused = await async_client.put(PUT, json=body, headers=account.headers)
    assert refused.status_code == 403 and refused.json()["detail"] == "step_up_required"

    assert (await step_up(async_client, account)).status_code == 200
    enabled = await async_client.put(PUT, json=body, headers=account.headers)
    assert enabled.status_code == 200, enabled.text
    out = enabled.json()
    assert out["portal_automation_enabled"] is True and out["portal_automation_available"] is True
    assert out["portal_consent_expires_at"] is not None
    async with db_session() as db:
        profile = await db.scalar(select(HunterProfile).where(HunterProfile.user_id == account.user_id))
        assert profile.portal_consent_version == version and profile.portal_consent_at is not None

    # A second enable spends a fresh grant: the first was single-use.
    again = await async_client.put(PUT, json=body, headers=account.headers)
    assert again.status_code == 403

    disabled = await async_client.put(PUT, json={"vendor": "workday", "enabled": False}, headers=account.headers)
    assert disabled.status_code == 200
    assert disabled.json()["portal_automation_enabled"] is False
    assert disabled.json()["portal_automation_available"] is False


@pytest.mark.asyncio
async def test_only_a_registry_vendor_is_a_vendor(async_client):
    # R94 widened Phase 2's Workday-only `vendor`: every applying vendor and MyGreenhouse are accepted now,
    # anything else is `unknown_vendor`.
    account = await make_account(async_client, "portal-vendor")
    for vendor in ("greenhouse", "other", "WORKDAY", "x" * 25):
        refused = await async_client.put(PUT, json={"vendor": vendor, "enabled": False}, headers=account.headers)
        assert refused.status_code == 422, vendor
        if len(vendor) <= 24:
            assert refused.json()["detail"] == "unknown_vendor"
    accepted = await async_client.put(PUT, json={"vendor": "icims", "enabled": False}, headers=account.headers)
    assert accepted.status_code == 200


# --- approval (R70) ------------------------------------------------------------------------


async def _approve(async_client, account, application_id):
    async with db_session() as db:
        application = await db.get(HunterApplication, application_id)
        sha = application.package_sha256
    response = await async_client.post(
        f"/api/hunter/applications/{application_id}/approve", json={"package_sha256": sha}, headers=account.headers
    )
    assert response.status_code == 200, response.text
    async with db_session() as db:
        return await db.get(HunterApplication, application_id, populate_existing=True)


async def _accounts(user_id) -> list[HunterPortalAccount]:
    async with db_session() as db:
        return list((await db.execute(
            select(HunterPortalAccount).where(HunterPortalAccount.user_id == user_id)
        )).scalars())


async def _workday_user(async_client, monkeypatch, label, *, gate=True, worker=True):
    enable_worker(monkeypatch, worker)
    account = await make_account(async_client, label)
    await set_profile(account.user_id, apply_mode="review_each", contact_email="ada.portal@example.com")
    if gate:
        await open_gate(monkeypatch, account.user_id)
    else:
        open_switch(monkeypatch, False)
    application_id = await make_package(account.user_id, target="workday", apply_url=WORKDAY_URL)
    return account, application_id


@pytest.mark.asyncio
@pytest.mark.parametrize("closed", ["switch", "opt_in", "consent_version", "consent_age", "worker"])
async def test_a_closed_gate_keeps_the_phase_1_result(async_client, monkeypatch, closed):
    account, application_id = await _workday_user(async_client, monkeypatch, "portal-closed",
                                                  worker=closed != "worker")
    if closed == "switch":
        open_switch(monkeypatch, False)
    elif closed == "opt_in":
        await set_profile(account.user_id, portal_automation={"workday": {"enabled": False}})
    elif closed == "consent_version":
        await set_profile(account.user_id, portal_consent_version="2026-09-01.00000000")
    elif closed == "consent_age":
        await set_profile(account.user_id, portal_consent_at=utcnow() - timedelta(days=31))
    application = await _approve(async_client, account, application_id)
    assert application.status == "awaiting_submission" and application.block_reason == "adapter_not_available"
    assert application.portal_account_id is None
    assert await _accounts(account.user_id) == []


@pytest.mark.asyncio
async def test_approval_without_an_account_creates_one(async_client, monkeypatch):
    account, application_id = await _workday_user(async_client, monkeypatch, "portal-create")
    application = await _approve(async_client, account, application_id)
    assert application.status == "awaiting_verification"
    assert application.block_reason == "portal_account_pending" and application.executor == "portal_bot"
    (created,) = await _accounts(account.user_id)
    assert application.portal_account_id == created.id
    assert created.origin == "bot_created" and created.state == "pending_creation"
    assert created.tenant_host == TENANT_HOST and created.portal_key == f"workday:{TENANT_HOST}:external"
    assert created.login_email == "ada.portal@example.com"
    assert created.bot_access_enabled is True and created.status_checks_enabled is False
    (secret,) = await secrets_of(created.id)
    assert secret.status == "pending" and secret.activated_at is None and secret.created_by == "generator"
    password = await open_secret(created.id, secret)
    assert len(password) == 20 and password != PASSWORD

    # The pending password is not the user's to reveal until the account exists.
    listed = (await async_client.get("/api/hunter/vault/accounts", headers=account.headers)).json()["items"]
    assert listed[0]["has_password"] is False and listed[0]["bot_access_enabled"] is True

    # A second application for the same portal reuses the account.
    second_id = await make_package(account.user_id, target="workday", apply_url=WORKDAY_URL)
    second = await _approve(async_client, account, second_id)
    assert second.status == "awaiting_verification" and second.portal_account_id == created.id
    assert len(await _accounts(account.user_id)) == 1


@pytest.mark.asyncio
async def test_an_active_account_schedules_like_a_form(async_client, monkeypatch):
    account, application_id = await _workday_user(async_client, monkeypatch, "portal-active")
    account_id = await make_portal_account(account.user_id, state="active")
    application = await _approve(async_client, account, application_id)
    assert application.status == "scheduled" and application.executor == "portal_bot"
    assert application.portal_account_id == account_id and application.scheduled_at is not None


@pytest.mark.asyncio
@pytest.mark.parametrize("state,bot_access", [
    ("active", False), ("needs_attention", True), ("user_managed", True), ("deletion_requested", True),
])
async def test_an_unusable_account_keeps_the_phase_1_result(async_client, monkeypatch, state, bot_access):
    account, application_id = await _workday_user(async_client, monkeypatch, "portal-unusable")
    account_id = await make_portal_account(account.user_id, state=state, bot_access_enabled=bot_access)
    application = await _approve(async_client, account, application_id)
    assert application.status == "awaiting_submission" and application.block_reason == "adapter_not_available"
    assert (await get_account(account_id)).state == state
    assert len(await _accounts(account.user_id)) == 1


@pytest.mark.asyncio
async def test_a_forgotten_account_is_brought_back(async_client, monkeypatch):
    account, application_id = await _workday_user(async_client, monkeypatch, "portal-tombstone")
    account_id = await make_portal_account(account.user_id, state="purged", password=None, bot_access_enabled=False)
    application = await _approve(async_client, account, application_id)
    assert application.status == "awaiting_verification" and application.portal_account_id == account_id
    revived = await get_account(account_id)
    assert revived.state == "pending_creation" and revived.bot_access_enabled is True
    assert [secret.status for secret in await secrets_of(account_id)] == ["pending"]


# --- other vendors (R94, R95) ----------------------------------------------------------------

OTHER_VENDORS = ("icims", "successfactors", "taleo", "oracle", "mygreenhouse")
VENDOR_URLS = {
    "workday": WORKDAY_URL,
    "icims": "https://careers-acme.icims.com/jobs/1234/engineer/job",
    "successfactors": "https://career4.successfactors.com/career?company=AcmeP&career_job_req_id=5521",
    "taleo": "https://acme.taleo.net/careersection/2/jobdetail.ftl?job=240012",
    "oracle": "https://eeho.fa.us2.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX_1/job/12345",
}


def _vendor_profile(vendor, **entry) -> HunterProfile:
    values = {"enabled": True, "consent_version": portal_vendors.current_version(vendor),
              "consent_at": utcnow().isoformat(), **entry}
    return HunterProfile(portal_automation={vendor: values})


@pytest.mark.parametrize("vendor", OTHER_VENDORS)
def test_the_gate_per_vendor(monkeypatch, vendor):
    now = utcnow()
    open_switch(monkeypatch, False)
    assert portal_gate.available(_vendor_profile(vendor), vendor, now) is False
    open_switch(monkeypatch)
    assert portal_gate.available(_vendor_profile(vendor), vendor, now) is True
    assert portal_gate.available(_vendor_profile(vendor, enabled=False), vendor, now) is False
    assert portal_gate.available(_vendor_profile(vendor, consent_version=None), vendor, now) is False
    assert portal_gate.available(_vendor_profile(vendor, consent_at=None), vendor, now) is False
    assert portal_gate.available(_vendor_profile(vendor, consent_at="yesterday"), vendor, now) is False
    stale = portal_gate.CURRENT_PORTAL_CONSENT_VERSION  # Workday's wording is not this vendor's
    assert portal_gate.available(_vendor_profile(vendor, consent_version=stale), vendor, now) is False
    lapsed = _vendor_profile(vendor, consent_at=(now - timedelta(days=31)).isoformat())
    assert portal_gate.available(lapsed, vendor, now) is False
    # A consent to this vendor opens no other vendor, Workday included.
    assert portal_gate.available(_vendor_profile(vendor), "workday", now) is False
    assert portal_gate.available(_profile(), vendor, now) is False
    assert portal_gate.available(_vendor_profile(vendor), "greenhouse", now) is False


@pytest.mark.asyncio
@pytest.mark.parametrize("vendor", OTHER_VENDORS)
async def test_enabling_a_vendor_records_its_own_consent(async_client, monkeypatch, vendor):
    account = await make_account(async_client, f"portal-{vendor}")
    open_switch(monkeypatch)
    status = (await async_client.get(STATUS, headers=account.headers)).json()
    listed = {entry["vendor"]: entry for entry in status["portal_vendors"]}
    assert list(listed) == ["workday", *OTHER_VENDORS]
    entry = listed[vendor]
    assert entry["consent_text"] == portal_vendors.VENDORS[vendor].consent_text
    assert entry["applies"] is (vendor != "mygreenhouse") and entry["experimental"] is True
    assert entry["enabled"] is False and entry["available"] is False and entry["consent_expires_at"] is None

    body = {"vendor": vendor, "enabled": True, "consent_version": portal_gate.CURRENT_PORTAL_CONSENT_VERSION}
    refused = await async_client.put(PUT, json=body, headers=account.headers)
    assert refused.status_code == 422 and refused.json()["detail"] == "portal_consent_required"
    body["consent_version"] = entry["consent_version"]
    assert (await async_client.put(PUT, json=body, headers=account.headers)).status_code == 403
    assert (await step_up(async_client, account)).status_code == 200
    enabled = await async_client.put(PUT, json=body, headers=account.headers)
    assert enabled.status_code == 200, enabled.text
    out = {entry["vendor"]: entry for entry in enabled.json()["portal_vendors"]}
    assert out[vendor]["enabled"] is True and out[vendor]["available"] is True
    assert out[vendor]["consent_expires_at"] is not None
    # Workday's own Phase-2 fields are untouched.
    assert enabled.json()["portal_automation_enabled"] is False and out["workday"]["available"] is False
    async with db_session() as db:
        profile = await db.scalar(select(HunterProfile).where(HunterProfile.user_id == account.user_id))
        stored = profile.portal_automation[vendor]
        assert stored["enabled"] is True and stored["consent_version"] == entry["consent_version"]
        assert profile.portal_consent_version is None

    disabled = await async_client.put(PUT, json={"vendor": vendor, "enabled": False}, headers=account.headers)
    out = {entry["vendor"]: entry for entry in disabled.json()["portal_vendors"]}
    assert out[vendor]["enabled"] is False and out[vendor]["available"] is False


async def _vendor_user(async_client, monkeypatch, label, vendor, *, gate=True):
    enable_worker(monkeypatch)
    account = await make_account(async_client, label)
    await set_profile(account.user_id, apply_mode="review_each", contact_email="ada.portal@example.com")
    if gate:
        await open_vendor_gate(monkeypatch, account.user_id, vendor)
    else:
        open_switch(monkeypatch)
    application_id = await make_package(account.user_id, target=vendor, apply_url=VENDOR_URLS[vendor])
    return account, application_id


@pytest.mark.asyncio
@pytest.mark.parametrize("vendor", ["icims", "successfactors", "taleo"])
async def test_approval_creates_an_account_on_a_vendor_that_creates_accounts(async_client, monkeypatch, vendor):
    account, application_id = await _vendor_user(async_client, monkeypatch, f"portal-approve-{vendor}", vendor)
    application = await _approve(async_client, account, application_id)
    assert application.status == "awaiting_verification" and application.block_reason == "portal_account_pending"
    assert application.executor == "portal_bot"
    (created,) = await _accounts(account.user_id)
    assert created.vendor == vendor and created.state == "pending_creation" and created.auth_kind == "password"
    assert application.portal_account_id == created.id
    assert [secret.status for secret in await secrets_of(created.id)] == ["pending"]


@pytest.mark.asyncio
async def test_approval_on_an_email_code_vendor_schedules_with_a_magic_link_account(async_client, monkeypatch):
    account, application_id = await _vendor_user(async_client, monkeypatch, "portal-approve-oracle", "oracle")
    application = await _approve(async_client, account, application_id)
    assert application.executor == "portal_bot" and application.status == "scheduled"
    (created,) = await _accounts(account.user_id)
    assert created.vendor == "oracle" and created.state == "active" and created.auth_kind == "magic_link"
    assert created.bot_access_enabled is True and created.origin == "bot_created"
    assert created.portal_key == "oracle:eeho.fa.us2.oraclecloud.com:cx_1"
    assert application.portal_account_id == created.id
    assert await secrets_of(created.id) == []


@pytest.mark.asyncio
@pytest.mark.parametrize("vendor", ["workday", "icims", "successfactors", "taleo", "oracle"])
async def test_a_closed_vendor_gate_keeps_the_phase_1_result(async_client, monkeypatch, vendor):
    account, application_id = await _vendor_user(async_client, monkeypatch, f"portal-shut-{vendor}", vendor,
                                                 gate=False)
    # Another vendor's consent does not open this one.
    other = "icims" if vendor != "icims" else "taleo"
    await open_vendor_gate(monkeypatch, account.user_id, other)
    application = await _approve(async_client, account, application_id)
    assert application.status == "awaiting_submission" and application.block_reason == "adapter_not_available"
    assert await _accounts(account.user_id) == []


@pytest.mark.asyncio
async def test_an_email_code_account_is_imported_without_a_password(async_client):
    account = await make_account(async_client, "portal-import-mgh")
    body = {"mode": "import", "vendor": "mygreenhouse", "login_url": "https://my.greenhouse.io/users/sign_in",
            "login_email": "ada@example.com"}
    created = await async_client.post("/api/hunter/vault/accounts", json=body, headers=account.headers)
    assert created.status_code == 201, created.text
    out = created.json()["account"]
    assert out["auth_kind"] == "magic_link" and out["state"] == "active" and out["has_password"] is False
    assert out["bot_access_enabled"] is False
    (stored,) = await _accounts(account.user_id)
    assert stored.portal_key == "mygreenhouse:my.greenhouse.io:" and await secrets_of(stored.id) == []
    # A password vendor still needs its password.
    refused = await async_client.post("/api/hunter/vault/accounts", json={
        **body, "vendor": "icims", "login_url": "https://careers-acme.icims.com/jobs"}, headers=account.headers)
    assert refused.status_code == 422


# --- Autonomous mode's own accounts (spec 2026-10-28, R19) ----------------------------------

AUTONOMOUS_PUT = "/api/hunter/portal-automation/autonomous"


def _autonomous_profile(vendor="workday", at=None, version=None, **values) -> HunterProfile:
    at = at or utcnow()
    profile = _profile(**values) if vendor == "workday" else _vendor_profile(vendor)
    entry = dict(profile.portal_automation[vendor])
    entry.update(autonomous_version=version or portal_vendors.autonomous_version(vendor), autonomous_at=at.isoformat())
    profile.portal_automation = {**profile.portal_automation, vendor: entry}
    return profile


def test_autonomous_consent_names_its_vendor_and_follows_the_text():
    versions = set()
    for vendor in portal_vendors.APPLYING:
        text = portal_vendors.autonomous_consent_text(vendor)
        label = portal_vendors.VENDORS[vendor].label
        assert f"employer's {label} site" in text
        for phrase in ("without asking you first", "in your name", "Vault", "a day", "responsible", "30 days"):
            assert phrase in text, (vendor, phrase)
        version = portal_vendors.autonomous_version(vendor)
        digest = hashlib.sha256(text.encode("utf-8")).hexdigest()[:8]
        assert version == f"{portal_vendors.AUTONOMOUS_CONSENT_DATE}.{digest}" and len(version) <= 32
        assert version != portal_vendors.current_version(vendor)
        versions.add(version)
    assert len(versions) == len(portal_vendors.APPLYING)


def test_autonomous_expires_after_30_days(monkeypatch):
    open_switch(monkeypatch)
    now = utcnow()
    fresh = _autonomous_profile(at=now - timedelta(days=29, hours=23))
    assert portal_gate.autonomous_accounts_available(fresh, "workday", now) is True
    assert portal_gate.autonomous_expires_at(fresh, "workday") == portal_gate._parsed(
        fresh.portal_automation["workday"]["autonomous_at"]) + timedelta(days=30)
    stale = _autonomous_profile(at=now - timedelta(days=30, seconds=1))
    assert portal_gate.autonomous_accounts_available(stale, "workday", now) is False
    assert portal_gate.autonomous_enabled(stale, "workday") is True
    reworded = _autonomous_profile(version=portal_vendors.current_version("workday"))
    assert portal_gate.autonomous_accounts_available(reworded, "workday", now) is False
    assert portal_gate.autonomous_expires_at(reworded, "workday") is None
    # The vendor's own consent lapsing closes it too, and so does the operator's switch.
    lapsed_vendor = _autonomous_profile(portal_consent_at=now - timedelta(days=31))
    assert portal_gate.autonomous_accounts_available(lapsed_vendor, "workday", now) is False
    assert portal_gate.autonomous_accounts_available(_autonomous_profile("icims"), "icims", now) is True
    assert portal_gate.autonomous_accounts_available(_autonomous_profile("icims"), "taleo", now) is False
    open_switch(monkeypatch, False)
    assert portal_gate.autonomous_accounts_available(fresh, "workday", now) is False


@pytest.mark.parametrize("vendor", ["workday", "icims"])
def test_autonomous_is_cleared_by_disabling_portal_automation(vendor):
    now = utcnow()
    profile = _autonomous_profile(vendor)
    # Enabling again keeps it.
    portal_gate.record(profile, vendor, True, now)
    assert portal_gate.autonomous_enabled(profile, vendor) is True
    assert portal_gate.autonomous_expires_at(profile, vendor) is not None
    portal_gate.record(profile, vendor, False, now)
    assert portal_gate.autonomous_enabled(profile, vendor) is False
    assert not set(portal_gate.AUTONOMOUS_KEYS) & set(profile.portal_automation[vendor])
    # And it does not come back with the vendor's opt-in.
    portal_gate.record(profile, vendor, True, now)
    assert portal_gate.autonomous_enabled(profile, vendor) is False


@pytest.mark.parametrize("vendor", ["workday", "icims"])
def test_a_lapsed_vendor_consent_does_not_revive_autonomous(vendor):
    """R19: re-enabling a vendor after its consent lapsed is a fresh consent;
    the Autonomous opt-in recorded under the old one stays off."""
    now = utcnow()
    lapsed = now - timedelta(days=31)
    if vendor == "workday":
        profile = _autonomous_profile(vendor, at=now - timedelta(days=1), portal_consent_at=lapsed)
    else:
        profile = _autonomous_profile(vendor, at=now - timedelta(days=1))
        profile.portal_automation = {vendor: {**profile.portal_automation[vendor], "consent_at": lapsed.isoformat()}}
    assert portal_gate.consent_expires_at(profile, vendor) < now
    portal_gate.record(profile, vendor, True, now)
    assert portal_gate.autonomous_enabled(profile, vendor) is False
    assert not set(portal_gate.AUTONOMOUS_KEYS) & set(profile.portal_automation[vendor])
    assert portal_gate.consent_expires_at(profile, vendor) > now


@pytest.mark.asyncio
async def test_autonomous_opt_in_needs_the_switch_the_vendor_the_wording_and_a_step_up(async_client, monkeypatch):
    from server.models.audit_event import AuditEvent

    account = await make_account(async_client, "portal-autonomous")
    version = portal_vendors.autonomous_version("workday")
    body = {"vendor": "workday", "enabled": True, "consent_version": version}

    open_switch(monkeypatch, False)
    refused = await async_client.put(AUTONOMOUS_PUT, json=body, headers=account.headers)
    assert refused.status_code == 409 and refused.json()["detail"] == "portal_automation_disabled"

    open_switch(monkeypatch)
    refused = await async_client.put(AUTONOMOUS_PUT, json=body, headers=account.headers)
    assert refused.status_code == 409 and refused.json()["detail"] == "portal_automation_off"

    await open_gate(monkeypatch, account.user_id)
    for stale in (None, portal_vendors.current_version("workday"), "2026-10-01.00000000"):
        refused = await async_client.put(AUTONOMOUS_PUT, json={**body, "consent_version": stale},
                                         headers=account.headers)
        assert refused.status_code == 422 and refused.json()["detail"] == "portal_consent_required", stale

    refused = await async_client.put(AUTONOMOUS_PUT, json=body, headers=account.headers)
    assert refused.status_code == 403 and refused.json()["detail"] == "step_up_required"

    for vendor in ("mygreenhouse", "greenhouse", "WORKDAY"):
        refused = await async_client.put(AUTONOMOUS_PUT, json={**body, "vendor": vendor}, headers=account.headers)
        assert refused.status_code == 422 and refused.json()["detail"] == "unknown_vendor", vendor

    assert (await step_up(async_client, account)).status_code == 200
    enabled = await async_client.put(AUTONOMOUS_PUT, json=body, headers=account.headers)
    assert enabled.status_code == 200, enabled.text
    listed = {entry["vendor"]: entry for entry in enabled.json()["portal_vendors"]}
    workday = listed["workday"]
    assert workday["autonomous_enabled"] is True and workday["autonomous_expires_at"] is not None
    assert workday["autonomous_consent_version"] == version
    assert workday["autonomous_consent_text"] == portal_vendors.autonomous_consent_text("workday")
    assert listed["icims"]["autonomous_enabled"] is False and listed["icims"]["autonomous_expires_at"] is None
    assert listed["mygreenhouse"]["autonomous_consent_text"] == ""
    assert listed["mygreenhouse"]["autonomous_consent_version"] is None
    async with db_session() as db:
        profile = await db.scalar(select(HunterProfile).where(HunterProfile.user_id == account.user_id))
        assert portal_gate.autonomous_accounts_available(profile, "workday", utcnow()) is True
        # The vendor's own opt-in is untouched.
        assert profile.portal_automation["workday"]["enabled"] is True

    # The grant was single-use.
    assert (await async_client.put(AUTONOMOUS_PUT, json=body, headers=account.headers)).status_code == 403

    # Disabling is free, and so is it after the operator turns automation off.
    open_switch(monkeypatch, False)
    disabled = await async_client.put(AUTONOMOUS_PUT, json={"vendor": "workday", "enabled": False},
                                      headers=account.headers)
    assert disabled.status_code == 200, disabled.text
    assert {e["vendor"]: e for e in disabled.json()["portal_vendors"]}["workday"]["autonomous_enabled"] is False

    async with db_session() as db:
        audits = list((await db.execute(select(AuditEvent).where(
            AuditEvent.subject_user_id == account.user_id,
            AuditEvent.event_type == "hunter.portal.autonomous_changed",
        ).order_by(AuditEvent.created_at))).scalars())
    assert [(a.details["vendor"], a.details["enabled"], a.details["consent_version"]) for a in audits] == [
        ("workday", True, version), ("workday", False, None),
    ]


@pytest.mark.asyncio
async def test_autonomous_is_cleared_when_portal_automation_is_turned_off(async_client, monkeypatch):
    account = await make_account(async_client, "portal-autonomous-off")
    await open_gate(monkeypatch, account.user_id)
    await set_profile(account.user_id, portal_automation={"workday": {
        "enabled": True, "autonomous_version": portal_vendors.autonomous_version("workday"),
        "autonomous_at": utcnow().isoformat(),
    }})
    disabled = await async_client.put(PUT, json={"vendor": "workday", "enabled": False}, headers=account.headers)
    assert disabled.status_code == 200
    assert {e["vendor"]: e for e in disabled.json()["portal_vendors"]}["workday"]["autonomous_enabled"] is False
    async with db_session() as db:
        profile = await db.scalar(select(HunterProfile).where(HunterProfile.user_id == account.user_id))
        assert profile.portal_automation["workday"] == {"enabled": False}
