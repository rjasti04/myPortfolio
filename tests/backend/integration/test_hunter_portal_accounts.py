"""Workday portal accounts through the real broker (R70-R72): a fake worker
drives the portal operations over a temporary socket, as S22's jobs do."""

import uuid
from datetime import timedelta

import pytest
from sqlalchemy import func, select
from structlog.testing import capture_logs

from server.hunter_worker.broker_client import BrokerClient, BrokerError
from server.models.audit_event import AuditEvent
from server.models.hunter import HunterApplication, HunterMailCode
from server.services.hunter import autopilot, portal_accounts
from server.services.hunter import broker_protocol as protocol
from server.services.hunter.common import utcnow
from server.services.hunter.vault_crypto import build_context, sealer_for
from tests.backend.hunter_automation_helpers import set_profile
from tests.backend.hunter_helpers import db_session, make_application, step_up
from tests.backend.hunter_portal_helpers import (
    ORIGIN,
    PORTAL_PASSWORD,
    TENANT_HOST,
    WORKDAY_URL,
    get_account,
    make_portal_account,
    open_gate,
    open_switch,
    secrets_of,
)
from tests.backend.hunter_worker_helpers import add_profile, leased_application, running_broker, session_factory, staff

DETAILS = {"consent_text_sha256": "a" * 64, "fields_used": ["email", "password", "verifyPassword"]}


def _account(account_id):
    return {"kind": "account", "id": str(account_id)}


def _application(application_id):
    return {"kind": "application", "id": str(application_id)}


async def _user(async_client, monkeypatch, label):
    account = await staff(async_client, label)
    await add_profile(account.user_id)
    await open_gate(monkeypatch, account.user_id)
    return account


async def _audits(user_id, event_type) -> list[AuditEvent]:
    async with db_session() as db:
        return list((await db.execute(
            select(AuditEvent).where(AuditEvent.subject_user_id == user_id, AuditEvent.event_type == event_type)
        )).scalars())


async def _waiting(user_id, account_id, status, **values):
    return await make_application(
        user_id, status=status, target="workday", apply_url=WORKDAY_URL, company=f"Acme {uuid.uuid4().hex[:6]}",
        portal_account_id=account_id, executor="portal_bot", approved_by="user", approved_at=utcnow(),
        package_sha256="b" * 64, approved_snapshot_sha256="b" * 64, **values,
    )


async def _app(application_id) -> HunterApplication:
    async with db_session() as db:
        return await db.get(HunterApplication, application_id, populate_existing=True)


async def _refused(call) -> str:
    with pytest.raises(BrokerError) as refused:
        await call
    return refused.value.code


# --- account creation (R70) ------------------------------------------------------------------


@pytest.mark.asyncio
async def test_creation_releases_the_pending_password_to_the_tenant_only(async_client, monkeypatch):
    user = await _user(async_client, monkeypatch, "portal-create")
    account_id = await make_portal_account(user.user_id, state="pending_creation", token="t-create",
                                           secret_status="pending")
    subject = _account(account_id)
    async with running_broker() as path:
        client = BrokerClient(path)
        with capture_logs() as logs:
            for origin in ("https://evil.example", f"http://{TENANT_HOST}", f"{ORIGIN}:8443", f"{ORIGIN}/",
                           f"https://ada@{TENANT_HOST}", "https://wd5.myworkdayjobs.com", None):
                code = await _refused(client.portal_credentials(subject, "t-create", "create", origin))
                assert code == protocol.ORIGIN_MISMATCH, origin
            released = await client.portal_credentials(subject, "t-create", "create", ORIGIN)
        assert released == {"login_email": "ada@example.com", "username": None, "password": PORTAL_PASSWORD}
        assert PORTAL_PASSWORD not in repr(logs)

        # A login is not a creation, and the account is not active yet.
        assert await _refused(client.portal_credentials(subject, "t-create", "login", ORIGIN)) == protocol.LOGIN_BLOCKED
        assert await _refused(client.portal_credentials(subject, "t-create", "sign_up", ORIGIN)) == protocol.BAD_ARGS
        for bad in ({"consent_text_sha256": "nope"}, {"fields_used": "email"}, {**DETAILS, "password": "x"}):
            assert await _refused(client.portal_account_created(subject, "t-create", bad)) == protocol.BAD_ARGS
        assert (await get_account(account_id)).state == "pending_creation"

        assert await client.portal_account_created(subject, "t-create", DETAILS) == {"state": "awaiting_verification"}
        assert await client.portal_account_created(subject, "t-create", DETAILS) == {"state": "awaiting_verification"}
        created = await get_account(account_id)
        assert created.details_used["consent_text_sha256"] == "a" * 64
        assert created.details_used["fields_used"] == DETAILS["fields_used"]
        assert [secret.status for secret in await secrets_of(account_id)] == ["current"]
        # Creating is over: its credentials are not released twice.
        assert await _refused(client.portal_credentials(subject, "t-create", "create", ORIGIN)) == protocol.LEASE_INVALID

        assert await client.portal_account_verified(subject, "t-create") == {"state": "active"}
        assert await client.portal_account_verified(subject, "t-create") == {"state": "active"}
        await client.close()
    assert (await get_account(account_id)).state == "active"
    audits = await _audits(user.user_id, "hunter.portal.credentials_released")
    assert [audit.details for audit in audits] == [{"account_id": str(account_id), "purpose": "create"}]


@pytest.mark.asyncio
async def test_creation_needs_an_account_subject(async_client, monkeypatch):
    user = await _user(async_client, monkeypatch, "portal-create-app")
    account_id = await make_portal_account(user.user_id, state="pending_creation", secret_status="pending")
    application_id, token = await leased_application(user.user_id, apply_url=WORKDAY_URL, portal_account_id=account_id)
    async with running_broker() as path:
        client = BrokerClient(path)
        code = await _refused(client.portal_credentials(_application(application_id), token, "create", ORIGIN))
        assert code == protocol.BAD_ARGS
        code = await _refused(client.portal_account_created(_application(application_id), token, DETAILS))
        assert code == protocol.BAD_ARGS
        await client.close()


# --- login: one attempt, origin-checked (R72) --------------------------------------------------


@pytest.mark.asyncio
async def test_login_spends_one_attempt_before_it_replies(async_client, monkeypatch):
    user = await _user(async_client, monkeypatch, "portal-login")
    account_id = await make_portal_account(user.user_id, state="active", token="t-login")
    subject = _account(account_id)
    async with running_broker() as path:
        client = BrokerClient(path)
        assert await _refused(client.portal_credentials(subject, "t-login", "login", "https://evil.example")) == (
            protocol.ORIGIN_MISMATCH
        )
        assert (await get_account(account_id)).consecutive_login_failures == 0

        released = await client.portal_credentials(subject, "t-login", "login", ORIGIN)
        assert released["password"] == PORTAL_PASSWORD
        spent = await get_account(account_id)
        assert spent.consecutive_login_failures == 1 and spent.last_login_at is not None

        # A second request without a reported result is refused.
        assert await _refused(client.portal_credentials(subject, "t-login", "login", ORIGIN)) == protocol.LOGIN_BLOCKED

        assert await client.portal_login_result(subject, "t-login", True) == {"state": "active"}
        assert (await get_account(account_id)).consecutive_login_failures == 0
        assert (await client.portal_credentials(subject, "t-login", "login", ORIGIN))["password"] == PORTAL_PASSWORD
        await client.close()
    purposes = [audit.details["purpose"] for audit in await _audits(user.user_id, "hunter.portal.credentials_released")]
    assert purposes == ["login", "login"]


@pytest.mark.asyncio
async def test_login_failure_disables_the_bot_and_returns_waiting_applications(async_client, monkeypatch):
    user = await _user(async_client, monkeypatch, "portal-login-fail")
    account_id = await make_portal_account(user.user_id, state="active", token="t-fail")
    waiting = await _waiting(user.user_id, account_id, "awaiting_verification", block_reason="portal_account_pending")
    scheduled = await _waiting(user.user_id, account_id, "scheduled", scheduled_at=utcnow())
    applying, token = await leased_application(user.user_id, apply_url=WORKDAY_URL, portal_account_id=account_id)
    other = await _waiting(user.user_id, None, "scheduled", scheduled_at=utcnow())
    async with running_broker() as path:
        client = BrokerClient(path)
        await client.portal_credentials(_application(applying), token, "login", ORIGIN)
        result = await client.portal_login_result(_application(applying), token, False)
        assert result == {"state": "needs_attention", "applications_returned": 2}
        code = await _refused(client.portal_credentials(_account(account_id), "t-fail", "login", ORIGIN))
        assert code == protocol.BOT_ACCESS_DISABLED
        await client.close()
    account = await get_account(account_id)
    assert account.state == "needs_attention" and account.bot_access_enabled is False
    for application_id in (waiting, scheduled):
        application = await _app(application_id)
        assert application.status == "awaiting_submission" and application.block_reason == "portal_login_failed"
        assert application.scheduled_at is None
    assert (await _app(applying)).status == "submitting"
    assert (await _app(other)).status == "scheduled"


@pytest.mark.asyncio
async def test_login_is_blocked_unless_every_condition_holds(async_client, monkeypatch):
    user = await _user(async_client, monkeypatch, "portal-login-blocked")
    cases = {
        "locked": ({"locked_until": utcnow() + timedelta(hours=1)}, protocol.LOGIN_BLOCKED),
        "failed": ({"consecutive_login_failures": 1}, protocol.LOGIN_BLOCKED),
        "attention": ({"state": "needs_attention"}, protocol.LOGIN_BLOCKED),
        "no_bot": ({"bot_access_enabled": False}, protocol.BOT_ACCESS_DISABLED),
    }
    async with running_broker() as path:
        client = BrokerClient(path)
        for name, (values, expected) in cases.items():
            token = f"t-{name}"
            account_id = await make_portal_account(user.user_id, token=token, site=name, **{"state": "active", **values})
            code = await _refused(client.portal_credentials(_account(account_id), token, "login", ORIGIN))
            assert code == expected, name
            assert (await get_account(account_id)).last_login_at is None
        # A past lock no longer blocks.
        past = await make_portal_account(user.user_id, token="t-past", site="past",
                                         locked_until=utcnow() - timedelta(minutes=1))
        assert (await client.portal_credentials(_account(past), "t-past", "login", ORIGIN))["password"]

        # The rest of R69: the profile's opt-in, then the operator's switch.
        account_id = await make_portal_account(user.user_id, token="t-gate", site="gate")
        await set_profile(user.user_id, portal_automation={"workday": {"enabled": False}})
        code = await _refused(client.portal_credentials(_account(account_id), "t-gate", "login", ORIGIN))
        assert code == protocol.NOT_AVAILABLE
        await open_gate(monkeypatch, user.user_id)
        open_switch(monkeypatch, False)
        for op, extra in (("portal_credentials", {"purpose": "login", "origin": ORIGIN}),
                          ("portal_login_result", {"ok": False}), ("portal_account_verified", {})):
            code = await _refused(client.call(op, {"subject": _account(account_id), "lease_token": "t-gate", **extra}))
            assert code == protocol.NOT_AVAILABLE, op
        await client.close()
    assert (await get_account(account_id)).consecutive_login_failures == 0


@pytest.mark.asyncio
async def test_an_application_subject_uses_only_its_own_account(async_client, monkeypatch):
    user = await _user(async_client, monkeypatch, "portal-app-subject")
    account_id = await make_portal_account(user.user_id, state="active")
    unbound, unbound_token = await leased_application(user.user_id, apply_url=WORKDAY_URL)
    async with running_broker() as path:
        client = BrokerClient(path)
        code = await _refused(client.portal_credentials(_application(unbound), unbound_token, "login", ORIGIN))
        assert code == protocol.LEASE_INVALID
        code = await _refused(client.portal_credentials(_application(unbound), "stale", "login", ORIGIN))
        assert code == protocol.LEASE_INVALID
        await client.close()
    assert (await get_account(account_id)).consecutive_login_failures == 0


# --- verification mail (R71) -------------------------------------------------------------------


async def _seal_link(user_id, account_id, value, received_offset=0):
    code_id = uuid.uuid4()
    context = build_context(purpose="mail", user_id=user_id, owner_id=account_id, secret_id=code_id, version=1,
                            tenant="myworkday.com")
    blob = await sealer_for("mail").seal(value.encode("utf-8"), context)
    async with db_session() as db:
        db.add(HunterMailCode(
            id=code_id, user_id=user_id, portal_account_id=account_id, kind="verify_link",
            sender_domain="myworkday.com", received_at=utcnow() + timedelta(seconds=received_offset),
            expires_at=utcnow() + timedelta(minutes=15), **blob.columns(),
        ))
        await db.commit()
    return code_id


@pytest.mark.asyncio
async def test_verification_link_is_consumed_once_and_host_checked(async_client, monkeypatch):
    user = await _user(async_client, monkeypatch, "portal-verify")
    account_id = await make_portal_account(user.user_id, state="awaiting_verification", token="t-verify")
    subject = _account(account_id)
    link = f"{ORIGIN}/en-US/External/activate?token=one-time-7731"
    await _seal_link(user.user_id, account_id, link)
    async with running_broker() as path:
        client = BrokerClient(path)
        with capture_logs() as logs:
            code = await _refused(client.mail_code(subject, "t-verify", kind="link", origin_host="evil.example"))
            assert code == protocol.CODE_HOST_MISMATCH
            found = await client.mail_code(subject, "t-verify", kind="link", origin_host=TENANT_HOST)
            again = await client.mail_code(subject, "t-verify", kind="link")
        assert found == {"found": True, "kind": "verify_link", "value": link} and again == {"found": False}
        assert "one-time-7731" not in repr(logs)

        await _seal_link(user.user_id, account_id, "https://acme.wd1.myworkdayjobs.com/activate?t=2")
        assert await _refused(client.mail_code(subject, "t-verify", kind="link")) == protocol.CODE_HOST_MISMATCH
        assert await client.mail_code(subject, "t-verify", kind="link") == {"found": False}

        # Released only while the gate is open.
        await _seal_link(user.user_id, account_id, f"{ORIGIN}/activate?t=3")
        await set_profile(user.user_id, portal_consent_at=utcnow() - timedelta(days=31))
        assert await _refused(client.mail_code(subject, "t-verify", kind="link")) == protocol.NOT_AVAILABLE
        await client.close()
    async with db_session() as db:
        unconsumed = await db.scalar(select(func.count(HunterMailCode.id)).where(
            HunterMailCode.portal_account_id == account_id, HunterMailCode.consumed_at.is_(None)
        ))
    assert unconsumed == 1


@pytest.mark.asyncio
async def test_verification_timeout_hands_applications_back(async_client, monkeypatch):
    user = await _user(async_client, monkeypatch, "portal-timeout")
    stale_at = (utcnow() - timedelta(hours=25)).isoformat()
    fresh_at = (utcnow() - timedelta(hours=2)).isoformat()
    stale = await make_portal_account(user.user_id, state="awaiting_verification", site="stale",
                                      details_used={**DETAILS, "created_at": stale_at})
    fresh = await make_portal_account(user.user_id, state="awaiting_verification", site="fresh",
                                      details_used={**DETAILS, "created_at": fresh_at})
    stale_app = await _waiting(user.user_id, stale, "awaiting_verification", block_reason="portal_account_pending")
    fresh_app = await _waiting(user.user_id, fresh, "awaiting_verification", block_reason="portal_account_pending")

    assert autopilot.verification_timeouts in autopilot.STEPS
    await autopilot.run_pass(session_factory, utcnow())

    assert (await get_account(stale)).state == "needs_attention"
    assert (await get_account(fresh)).state == "awaiting_verification"
    application = await _app(stale_app)
    assert application.status == "awaiting_submission" and application.block_reason == "verification_timeout"
    assert (await _app(fresh_app)).status == "awaiting_verification"
    async with db_session() as db:
        assert await portal_accounts.verification_timeout_sweep(db, utcnow()) == 0


@pytest.mark.asyncio
async def test_a_spent_login_attempt_that_never_reported_fails_closed(async_client, monkeypatch):
    """The broker spends the one attempt before it replies; if the worker's report is
    lost, the account must end where a reported failure ends, not stay `active`."""
    user = await _user(async_client, monkeypatch, "portal-unreported")
    long_ago = utcnow() - timedelta(minutes=30)
    recent = utcnow() - timedelta(minutes=2)
    stuck = await make_portal_account(
        user.user_id, site="stuck", consecutive_login_failures=1, last_login_at=long_ago, sign_in_started_at=long_ago,
    )
    running = await make_portal_account(
        user.user_id, site="running", consecutive_login_failures=1, last_login_at=recent, sign_in_started_at=recent,
    )
    # A compromised worker may write `last_login_at` (it is in its UPDATE grant)
    # but not the broker's stamp: holding the former in the future changes nothing.
    held = await make_portal_account(
        user.user_id, site="held", consecutive_login_failures=1,
        last_login_at=utcnow() + timedelta(days=365), sign_in_started_at=long_ago,
    )
    unstamped = await make_portal_account(
        user.user_id, site="unstamped", consecutive_login_failures=1, last_login_at=recent,
    )
    clean = await make_portal_account(user.user_id, site="clean", consecutive_login_failures=0, last_login_at=long_ago)
    waiting = await _waiting(user.user_id, stuck, "awaiting_verification", block_reason="portal_account_pending")

    assert autopilot.unreported_login_sweep in autopilot.STEPS
    await autopilot.unreported_login_sweep(session_factory, utcnow())

    account = await get_account(stuck)
    assert account.state == "needs_attention" and account.bot_access_enabled is False
    application = await _app(waiting)
    assert (application.status, application.block_reason) == ("awaiting_submission", "portal_login_failed")
    assert (await get_account(running)).state == "active"  # a job could still be reporting
    assert (await get_account(clean)).state == "active"
    assert (await get_account(held)).state == "needs_attention"
    assert (await get_account(unstamped)).state == "needs_attention"  # no broker stamp: fail closed


@pytest.mark.asyncio
async def test_forgetting_an_account_hands_its_applications_back_and_drops_its_lease(async_client, monkeypatch):
    user = await _user(async_client, monkeypatch, "portal-forget")
    account_id = await make_portal_account(user.user_id, state="awaiting_verification", token="held-lease")
    waiting = await _waiting(user.user_id, account_id, "awaiting_verification", block_reason="portal_account_pending")
    assert (await step_up(async_client, user)).status_code == 200

    response = await async_client.delete(f"/api/hunter/vault/accounts/{account_id}", headers=user.headers)
    assert response.status_code == 204

    account = await get_account(account_id)
    assert account.state == "purged" and account.lease_token is None and account.lease_expires_at is None
    application = await _app(waiting)
    assert (application.status, application.block_reason) == ("awaiting_submission", "adapter_not_available")


# --- the vault switches (R72, R74) ---------------------------------------------------------------


@pytest.mark.asyncio
async def test_bot_access_needs_a_step_up_to_turn_on(async_client, monkeypatch):
    user = await _user(async_client, monkeypatch, "portal-bot-access")
    failed = await make_portal_account(user.user_id, state="needs_attention", bot_access_enabled=False,
                                       consecutive_login_failures=1)
    timed_out = await make_portal_account(user.user_id, state="needs_attention", bot_access_enabled=False, site="t")
    url = "/api/hunter/vault/accounts/{}/bot-access"

    refused = await async_client.post(url.format(failed), json={"enabled": True}, headers=user.headers)
    assert refused.status_code == 403 and refused.json()["detail"] == "step_up_required"
    await step_up(async_client, user)
    enabled = await async_client.post(url.format(failed), json={"enabled": True}, headers=user.headers)
    assert enabled.status_code == 200, enabled.text
    assert enabled.json()["bot_access_enabled"] is True and enabled.json()["state"] == "active"
    account = await get_account(failed)
    assert account.consecutive_login_failures == 0 and account.state == "active"

    await step_up(async_client, user)
    kept = await async_client.post(url.format(timed_out), json={"enabled": True}, headers=user.headers)
    assert kept.status_code == 200 and kept.json()["state"] == "needs_attention"

    disabled = await async_client.post(url.format(failed), json={"enabled": False}, headers=user.headers)
    assert disabled.status_code == 200 and disabled.json()["bot_access_enabled"] is False

    closing = await make_portal_account(user.user_id, state="deletion_requested", site="closing")
    refused = await async_client.post(url.format(closing), json={"enabled": False}, headers=user.headers)
    assert refused.status_code == 409 and refused.json()["detail"] == "invalid_transition"
    other = await staff(async_client, "portal-bot-other")
    refused = await async_client.post(url.format(failed), json={"enabled": False}, headers=other.headers)
    assert refused.status_code == 404
    audits = await _audits(user.user_id, "hunter.vault.bot_access_changed")
    assert [audit.details["enabled"] for audit in audits] == [True, True, False]


@pytest.mark.asyncio
async def test_status_checks_switch(async_client, monkeypatch):
    user = await _user(async_client, monkeypatch, "portal-status-checks")
    active = await make_portal_account(user.user_id, state="active")
    pending = await make_portal_account(user.user_id, state="awaiting_verification", site="pending")
    url = "/api/hunter/vault/accounts/{}/status-checks"

    on = await async_client.patch(url.format(active), json={"enabled": True}, headers=user.headers)
    assert on.status_code == 200, on.text
    assert on.json()["status_checks_enabled"] is True and on.json()["next_status_check_at"] is not None
    on_pending = await async_client.patch(url.format(pending), json={"enabled": True}, headers=user.headers)
    assert on_pending.json()["status_checks_enabled"] is True and on_pending.json()["next_status_check_at"] is None
    off = await async_client.patch(url.format(active), json={"enabled": False}, headers=user.headers)
    assert off.json()["status_checks_enabled"] is False and off.json()["next_status_check_at"] is None
    listed = (await async_client.get("/api/hunter/vault/accounts", headers=user.headers)).json()["items"]
    assert {"bot_access_enabled", "status_checks_enabled", "last_status_check_at", "next_status_check_at"} <= set(
        listed[0]
    )
