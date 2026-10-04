"""Tests for Hunter step-up authentication (R20).

Covers:
- POST /api/hunter/step-up with password verification and lockout tally.
- TOTP verification when 2FA is enabled.
- Session age boundary <= HUNTER_STEP_UP_MAX_AGE_SECONDS (300 s).
- Single-use grant consumption per action.
- Rejection of tokens without sid (403 step_up_required).
"""

from contextlib import asynccontextmanager
from datetime import datetime, timedelta, timezone
import pyotp
import pytest
from sqlalchemy import select

from server.auth import dependencies as auth_dependencies
from server.auth.security import create_access_token
from server.db.database import get_db
from server.main import app
from server.models.token import RefreshToken
from server.models.user import User
from tests.backend.helpers import register_verified_account

ADMIN_EMAIL = "admin-hunter-stepup@example.com"
PASSWORD = "Str0ngPassw0rd!"


@pytest.fixture
def admin_configured(monkeypatch):
    monkeypatch.setattr(auth_dependencies, "ADMIN_EMAIL", ADMIN_EMAIL)


@asynccontextmanager
async def _test_db():
    gen = app.dependency_overrides[get_db]()
    db = await anext(gen)
    try:
        yield db
    finally:
        try:
            await anext(gen)
        except StopAsyncIteration:
            pass


async def _get_auth_context(async_client, email=ADMIN_EMAIL, password=PASSWORD):
    """Registers and logs in, returning access token, headers, user, and session row."""
    await register_verified_account(async_client, email, password)
    login_res = await async_client.post(
        "/api/auth/login", json={"email": email, "password": password}
    )
    assert login_res.status_code == 200, login_res.text
    token = login_res.json()["access_token"]
    headers = {"Authorization": f"Bearer {token}"}

    async with _test_db() as db:
        user_res = await db.execute(select(User).where(User.email == email))
        user = user_res.scalars().first()
        user.superuser_granted_at = datetime.now(timezone.utc)
        db.add(user)
        await db.commit()

        sess_res = await db.execute(
            select(RefreshToken).where(
                RefreshToken.user_id == user.id,
                RefreshToken.is_revoked == False,
            )
        )
        session = sess_res.scalars().first()
        user_id = user.id
        session_id = session.id

    return headers, user_id, session_id


@pytest.mark.asyncio
async def test_step_up_success_without_2fa(async_client, admin_configured):
    """Valid password sets step_up_at timestamp on active session."""
    headers, user_id, session_id = await _get_auth_context(
        async_client, "stepup-no2fa@example.com"
    )

    res = await async_client.post(
        "/api/hunter/step-up",
        headers=headers,
        json={"password": PASSWORD},
    )
    assert res.status_code == 200, res.text
    data = res.json()
    assert data["status"] == "ok"
    assert "step_up_at" in data
    assert data["expires_in"] == 300

    # Verify DB state
    async with _test_db() as db:
        sess_res = await db.execute(select(RefreshToken).where(RefreshToken.id == session_id))
        refreshed_sess = sess_res.scalars().first()
        assert refreshed_sess.step_up_at is not None


@pytest.mark.asyncio
async def test_step_up_wrong_password_fails_and_records_failure(async_client, admin_configured):
    """Wrong password returns 400 and increments failed_login_attempts."""
    headers, user_id, session_id = await _get_auth_context(
        async_client, "stepup-wrongpwd@example.com"
    )

    res = await async_client.post(
        "/api/hunter/step-up",
        headers=headers,
        json={"password": "WrongPassword123!"},
    )
    assert res.status_code == 400
    assert "Incorrect current password" in res.text

    # Verify attempt recorded
    async with _test_db() as db:
        user_res = await db.execute(select(User).where(User.id == user_id))
        refreshed_user = user_res.scalars().first()
        assert refreshed_user.failed_login_attempts >= 1


@pytest.mark.asyncio
async def test_step_up_with_2fa_enabled(async_client, admin_configured):
    """When 2FA is enabled, valid TOTP code is required."""
    headers, user_id, session_id = await _get_auth_context(
        async_client, "stepup-2fa@example.com"
    )

    totp_secret = pyotp.random_base32()
    async with _test_db() as db:
        user_res = await db.execute(select(User).where(User.id == user_id))
        user = user_res.scalars().first()
        user.totp_secret = totp_secret
        user.is_totp_enabled = True
        db.add(user)
        await db.commit()

    # Missing TOTP code -> 400
    res_missing = await async_client.post(
        "/api/hunter/step-up",
        headers=headers,
        json={"password": PASSWORD},
    )
    assert res_missing.status_code == 400
    assert "2FA code required" in res_missing.text

    # Invalid TOTP code -> 400
    res_bad = await async_client.post(
        "/api/hunter/step-up",
        headers=headers,
        json={"password": PASSWORD, "totp_code": "000000"},
    )
    assert res_bad.status_code == 400
    assert "Invalid 2FA code" in res_bad.text

    # Valid TOTP code -> 200
    valid_code = pyotp.TOTP(totp_secret).now()
    res_good = await async_client.post(
        "/api/hunter/step-up",
        headers=headers,
        json={"password": PASSWORD, "totp_code": valid_code},
    )
    assert res_good.status_code == 200, res_good.text
    assert res_good.json()["status"] == "ok"


@pytest.mark.asyncio
async def test_step_up_missing_sid_fails(async_client, admin_configured):
    """A token without sid returns 403 step_up_required."""
    headers, user_id, session_id = await _get_auth_context(
        async_client, "stepup-nosid@example.com"
    )

    # Mint token without session_jti (no sid claim)
    token_without_sid = create_access_token(user_id, session_jti=None)
    nosid_headers = {"Authorization": f"Bearer {token_without_sid}"}

    res = await async_client.post(
        "/api/hunter/step-up",
        headers=nosid_headers,
        json={"password": PASSWORD},
    )
    assert res.status_code == 403
    assert "step_up_required" in res.text


@pytest.mark.asyncio
async def test_require_step_up_single_use_and_expiration(async_client, admin_configured):
    """Step-up grant is single-use per action and expires after 300 s."""
    headers, user_id, session_id = await _get_auth_context(
        async_client, "stepup-singleuse@example.com"
    )

    # Attempting export without step-up -> 403 step_up_required
    res_no_stepup = await async_client.post("/api/hunter/vault/export", headers=headers)
    assert res_no_stepup.status_code == 403
    assert "step_up_required" in res_no_stepup.text

    # Step up
    stepup_res = await async_client.post(
        "/api/hunter/step-up",
        headers=headers,
        json={"password": PASSWORD},
    )
    assert stepup_res.status_code == 200

    # First call succeeds and consumes the grant
    res_first = await async_client.post("/api/hunter/vault/export", headers=headers)
    assert res_first.status_code == 200

    # Immediate second call fails because grant was single-use
    res_second = await async_client.post("/api/hunter/vault/export", headers=headers)
    assert res_second.status_code == 403
    assert "step_up_required" in res_second.text

    # Step up again, but simulate expired grant (> 300 s)
    await async_client.post(
        "/api/hunter/step-up",
        headers=headers,
        json={"password": PASSWORD},
    )
    expired_time = datetime.now(timezone.utc) - timedelta(seconds=305)
    async with _test_db() as db:
        sess_res = await db.execute(select(RefreshToken).where(RefreshToken.id == session_id))
        sess_row = sess_res.scalars().first()
        sess_row.step_up_at = expired_time
        db.add(sess_row)
        await db.commit()

    # Expired step-up -> 403 step_up_required
    res_expired = await async_client.post("/api/hunter/vault/export", headers=headers)
    assert res_expired.status_code == 403
    assert "step_up_required" in res_expired.text
