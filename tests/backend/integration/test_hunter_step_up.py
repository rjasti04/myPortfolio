"""R20: step-up re-authentication on the caller's own live session."""

import time
from datetime import timedelta

import pyotp
import pytest
from sqlalchemy import select, update

from server.auth.security import create_access_token
from server.middlewares.rate_limit import AUTH_RATE_LIMITED_PATHS, _normalise_path
from server.models.token import RefreshToken
from server.models.user import User
from server.services import auth_service
from server.services.hunter import vault as vault_service
from server.services.hunter.common import utcnow
from tests.backend.hunter_helpers import PASSWORD, db_session, make_account, step_up


@pytest.fixture(autouse=True)
def quiet_side_effects(monkeypatch):
    async def not_breached(_password):
        return False

    async def no_mail(*_args, **_kwargs):
        return None

    monkeypatch.setattr(vault_service, "check_password_breached", not_breached)
    monkeypatch.setattr(vault_service, "send_security_notification_email", no_mail)


async def _account_with_secret(async_client, account):
    """A vault account with a generated password: generating spends no grant,
    so each test starts with none."""
    response = await async_client.post(
        "/api/hunter/vault/accounts",
        json={
            "mode": "generate",
            "vendor": "workday",
            "login_url": "https://acme.wd5.myworkdayjobs.com/External/login",
            "login_email": account.email,
        },
        headers=account.headers,
    )
    assert response.status_code == 201, response.text
    return response.json()["account"]["id"]


async def _session_row(account):
    async with db_session() as db:
        sid = auth_service.verify_token(account.access_token, "access")["sid"]
        return await db.scalar(select(RefreshToken).where(RefreshToken.token_jti == sid))


def test_step_up_is_on_the_strict_auth_budget():
    assert "/hunter/step-up" in AUTH_RATE_LIMITED_PATHS
    assert _normalise_path("/api/hunter/step-up") in AUTH_RATE_LIMITED_PATHS


@pytest.mark.asyncio
async def test_step_up_marks_the_callers_own_session(async_client):
    account = await make_account(async_client, "stepup-mark")
    response = await step_up(async_client, account)
    assert response.status_code == 200, response.text
    assert response.json()["max_age_seconds"] == 300
    row = await _session_row(account)
    assert row.step_up_at is not None and row.user_id == account.user_id


@pytest.mark.asyncio
async def test_wrong_password_is_refused_and_counted(async_client):
    account = await make_account(async_client, "stepup-wrong")
    response = await step_up(async_client, account, password="not-the-password")
    assert response.status_code == 400
    async with db_session() as db:
        user = await db.scalar(select(User).where(User.id == account.user_id))
        assert user.failed_login_attempts == 1
    assert (await _session_row(account)).step_up_at is None


@pytest.mark.asyncio
async def test_existing_lockout_tallies_apply(async_client):
    account = await make_account(async_client, "stepup-lock")
    for _ in range(5):
        assert (await step_up(async_client, account, password="wrong-wrong")).status_code == 400
    # Locked: even the right password is refused until the lock lapses.
    response = await step_up(async_client, account)
    assert response.status_code == 400
    assert "locked" in response.json()["detail"].lower()


@pytest.mark.asyncio
async def test_reveal_needs_a_fresh_step_up_and_spends_it(async_client):
    account = await make_account(async_client, "stepup-reveal")
    secret_id = await _account_with_secret(async_client, account)
    url = f"/api/hunter/vault/accounts/{secret_id}/reveal"

    refused = await async_client.post(url, headers=account.headers)
    assert refused.status_code == 403
    assert refused.json()["detail"] == "step_up_required"

    assert (await step_up(async_client, account)).status_code == 200
    first = await async_client.post(url, headers=account.headers)
    assert first.status_code == 200, first.text

    # Single use: the grant was spent by the first reveal.
    second = await async_client.post(url, headers=account.headers)
    assert second.status_code == 403
    assert second.json()["detail"] == "step_up_required"


@pytest.mark.asyncio
async def test_a_grant_older_than_the_maximum_age_is_refused(async_client):
    account = await make_account(async_client, "stepup-stale")
    secret_id = await _account_with_secret(async_client, account)
    assert (await step_up(async_client, account)).status_code == 200
    row = await _session_row(account)
    async with db_session() as db:
        await db.execute(
            update(RefreshToken)
            .where(RefreshToken.id == row.id)
            .values(step_up_at=utcnow() - timedelta(seconds=301))
        )
        await db.commit()
    response = await async_client.post(f"/api/hunter/vault/accounts/{secret_id}/reveal", headers=account.headers)
    assert response.status_code == 403
    assert response.json()["detail"] == "step_up_required"


@pytest.mark.asyncio
async def test_a_token_without_sid_is_refused(async_client):
    account = await make_account(async_client, "stepup-nosid")
    bare = {"Authorization": f"Bearer {create_access_token(subject=str(account.user_id))}"}
    assert (await async_client.post("/api/hunter/step-up", json={"password": PASSWORD}, headers=bare)).status_code == 403
    assert (await async_client.post("/api/hunter/vault/export", headers=bare)).status_code == 403


@pytest.mark.asyncio
async def test_a_revoked_session_grants_nothing(async_client):
    account = await make_account(async_client, "stepup-revoked")
    secret_id = await _account_with_secret(async_client, account)
    assert (await step_up(async_client, account)).status_code == 200
    row = await _session_row(account)
    async with db_session() as db:
        await db.execute(update(RefreshToken).where(RefreshToken.id == row.id).values(is_revoked=True))
        await db.commit()
    response = await async_client.post(f"/api/hunter/vault/accounts/{secret_id}/reveal", headers=account.headers)
    assert response.status_code == 403


@pytest.mark.asyncio
async def test_another_users_session_cannot_carry_the_grant(async_client):
    owner = await make_account(async_client, "stepup-owner")
    other = await make_account(async_client, "stepup-other")
    assert (await step_up(async_client, other)).status_code == 200
    other_sid = auth_service.verify_token(other.access_token, "access")["sid"]
    # The owner's identity with the other user's session id.
    forged = {
        "Authorization": f"Bearer {create_access_token(subject=str(owner.user_id), session_jti=other_sid)}"
    }
    response = await async_client.post("/api/hunter/vault/export", headers=forged)
    assert response.status_code == 403
    assert response.json()["detail"] == "step_up_required"


@pytest.mark.asyncio
async def test_step_up_refused_if_totp_not_enabled(async_client):
    account = await make_account(async_client, "stepup-nototp", enable_totp=False)
    response = await async_client.post("/api/hunter/step-up", json={"password": PASSWORD}, headers=account.headers)
    assert response.status_code == 403
    assert response.json()["detail"] == "totp_required_for_step_up"


@pytest.mark.asyncio
async def test_totp_is_required_when_enabled(async_client, monkeypatch):
    account = await make_account(async_client, "stepup-totp")
    secret = pyotp.random_base32()
    async with db_session() as db:
        user = await db.scalar(select(User).where(User.id == account.user_id))
        user.totp_secret = secret
        user.is_totp_enabled = True
        await db.commit()
    account.totp_secret = secret
    now = time.time()
    monkeypatch.setattr(auth_service, "_totp_time", lambda: now)

    missing = await async_client.post("/api/hunter/step-up", json={"password": PASSWORD}, headers=account.headers)
    assert missing.status_code == 400
    assert missing.json()["detail"] == "code_required"

    wrong = await step_up(async_client, account, code="000000" if pyotp.TOTP(secret).at(now) != "000000" else "111111")
    assert wrong.status_code == 400

    good = await step_up(async_client, account, code=pyotp.TOTP(secret).at(now))
    assert good.status_code == 200, good.text
