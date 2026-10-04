"""Unit tests for Hunter Mail Connection Service (R22).

Tests:
1. Google OAuth state generation and validation (10 min TTL).
2. Google ID token email parsing and validation against user/profile.
3. Google OAuth token exchange and refresh token sealing.
4. IMAP host validation and credential sealing.
5. Inbound forward address generation (u-<10 base32>@{domain}).
6. Disconnect and Google OAuth token revocation.
"""
import base64
from datetime import datetime, timedelta, timezone
import json
from contextlib import asynccontextmanager
import uuid
import httpx
import pytest
from sqlalchemy import select

from server.db.database import get_db
from server.main import app
from server.models.hunter.mail import MailSecret
from server.models.hunter.profile import Profile
from server.models.user import User
from server.services.hunter.mail_connect import (
    complete_google_connect,
    connect_forward_only,
    connect_imap,
    disconnect_mail,
    exchange_google_code,
    generate_google_oauth_start,
    parse_id_token_email,
    validate_google_state,
    validate_imap_host,
)
from server.services.hunter.vault_crypto import build_encryption_context, get_sealer
from fastapi import HTTPException


@asynccontextmanager
async def _test_db():
    gen = app.dependency_overrides[get_db]()
    session = await anext(gen)
    try:
        yield session
    finally:
        try:
            await anext(gen)
        except StopAsyncIteration:
            pass


def _make_dummy_id_token(email: str, email_verified: bool = True) -> str:
    header = base64.urlsafe_b64encode(json.dumps({"alg": "RS256"}).encode()).decode().rstrip("=")
    payload = base64.urlsafe_b64encode(
        json.dumps({"email": email, "email_verified": email_verified}).encode()
    ).decode().rstrip("=")
    sig = "fake-sig"
    return f"{header}.{payload}.{sig}"


def test_generate_google_oauth_start():
    user_id = uuid.uuid4()
    redirect_uri = "https://rjasti.com/api/hunter/mail/oauth/google/callback"
    state, auth_url = generate_google_oauth_start(user_id, redirect_uri)

    assert state.startswith(user_id.hex)
    assert "https://accounts.google.com/o/oauth2/v2/auth?" in auth_url
    assert "scope=" in auth_url
    assert "state=" in auth_url
    assert "access_type=offline" in auth_url
    assert "prompt=consent" in auth_url


def test_validate_google_state_success_and_expiry():
    user_id = uuid.uuid4()
    state, _ = generate_google_oauth_start(user_id, "https://rjasti.com/callback")

    # Success
    validated_id = validate_google_state(state, state)
    assert validated_id == user_id

    # Cookie mismatch
    with pytest.raises(HTTPException) as exc_mismatch:
        validate_google_state("cookie_a", "cookie_b")
    assert exc_mismatch.value.status_code == 400

    # Malformed state
    with pytest.raises(HTTPException) as exc_malformed:
        validate_google_state("bad_state", "bad_state")
    assert exc_malformed.value.status_code == 400

    # Expired state (> 600s)
    old_ts = int((datetime.now(timezone.utc) - timedelta(seconds=601)).timestamp())
    expired_state = f"{user_id.hex}:{old_ts}:abcdef"
    with pytest.raises(HTTPException) as exc_expired:
        validate_google_state(expired_state, expired_state)
    assert exc_expired.value.status_code == 400
    assert "expired" in exc_expired.value.detail.lower()


def test_parse_id_token_email():
    token = _make_dummy_id_token("User@Example.COM", True)
    email, verified = parse_id_token_email(token)
    assert email == "user@example.com"
    assert verified is True

    # Bad token
    with pytest.raises(HTTPException) as exc:
        parse_id_token_email("not.a.valid.jwt")
    assert exc.value.status_code == 400


@pytest.mark.asyncio
async def test_exchange_google_code_mocked():
    async def mock_transport(request: httpx.Request) -> httpx.Response:
        assert request.url == "https://oauth2.googleapis.com/token"
        return httpx.Response(
            200,
            json={
                "access_token": "ya29.access-token",
                "refresh_token": "1//refresh-token-val",
                "id_token": _make_dummy_id_token("user@example.com"),
                "expires_in": 3600,
            },
        )

    transport = httpx.MockTransport(mock_transport)
    data = await exchange_google_code(
        code="auth-code-123",
        redirect_uri="https://rjasti.com/callback",
        transport=transport,
    )
    assert data["refresh_token"] == "1//refresh-token-val"


@pytest.mark.asyncio
async def test_complete_google_connect_email_match_and_sealing(async_client):
    async with _test_db() as db_session:
        # Setup test user
        user = User(
            id=uuid.uuid4(),
            email="test-owner@example.com",
            username="testowner",
            hashed_password="fake-hash",
            is_active=True,
        )
        db_session.add(user)
        await db_session.flush()

        token_data = {
            "refresh_token": "mock-refresh-token-12345",
            "id_token": _make_dummy_id_token("test-owner@example.com", True),
        }

        conn = await complete_google_connect(db_session, user, token_data)
        assert conn.provider == "gmail_oauth"
        assert conn.address == "test-owner@example.com"
        assert conn.state == "active"

        # Verify secret is sealed and can be unsealed
        sec_stmt = select(MailSecret).where(
            MailSecret.connection_id == conn.id,
            MailSecret.status == "current",
        )
        sec_res = await db_session.execute(sec_stmt)
        secret = sec_res.scalar_one()
        assert secret.kind == "refresh_token"
        assert secret.ciphertext != b"mock-refresh-token-12345"

        sealer = get_sealer()
        ctx = build_encryption_context(
            app="hunter",
            purpose="mail_credential",
            user_id=str(user.id),
            owner_id=str(conn.id),
            secret_id="gmail_refresh_token",
            version=1,
            tenant_hash="local",
        )
        unsealed = sealer.unseal(
            ciphertext=secret.ciphertext,
            nonce=secret.nonce,
            wrapped_dek=secret.wrapped_dek,
            context=ctx,
            kms_key_arn=secret.kms_key_arn,
        )
        assert unsealed.decode("utf-8") == "mock-refresh-token-12345"


@pytest.mark.asyncio
async def test_complete_google_connect_profile_email_allowed(async_client):
    async with _test_db() as db_session:
        # Setup test user with different account email and profile contact email
        user = User(
            id=uuid.uuid4(),
            email="login-account@example.com",
            username="loginuser",
            hashed_password="fake-hash",
            is_active=True,
        )
        db_session.add(user)
        profile = Profile(
            user_id=user.id,
            contact_email="work-profile@example.com",
        )
        db_session.add(profile)
        await db_session.flush()

        # Connection with profile contact_email should succeed
        token_data = {
            "refresh_token": "mock-refresh-token-profile",
            "id_token": _make_dummy_id_token("work-profile@example.com", True),
        }
        conn = await complete_google_connect(db_session, user, token_data)
        assert conn.address == "work-profile@example.com"

        # Connection with unrelated email should fail 403
        unrelated_token_data = {
            "refresh_token": "mock-refresh-token-unrelated",
            "id_token": _make_dummy_id_token("unrelated-hacker@example.com", True),
        }
        with pytest.raises(HTTPException) as exc:
            await complete_google_connect(db_session, user, unrelated_token_data)
        assert exc.value.status_code == 403
        assert "does not match" in exc.value.detail


def test_validate_imap_host():
    validate_imap_host("imap.gmail.com")
    validate_imap_host("outlook.office365.com")
    validate_imap_host("imap.mail.me.com")
    validate_imap_host("imap.fastmail.com")

    with pytest.raises(HTTPException) as exc:
        validate_imap_host("evil-attacker-imap.com")
    assert exc.value.status_code == 400


@pytest.mark.asyncio
async def test_connect_imap_and_sealing(async_client):
    async with _test_db() as db_session:
        user = User(
            id=uuid.uuid4(),
            email="imap-user@example.com",
            username="imapuser",
            hashed_password="fake-hash",
            is_active=True,
        )
        db_session.add(user)
        await db_session.flush()

        conn = await connect_imap(
            session=db_session,
            user=user,
            address="imap-user@example.com",
            imap_host="imap.gmail.com",
            imap_port=993,
            app_password="abcd-efgh-ijkl-mnop",
            skip_verify_for_testing=True,
        )
        assert conn.provider == "imap_app_password"
        assert conn.imap_host == "imap.gmail.com"
        assert conn.state == "active"

        # Verify secret is sealed
        sec_stmt = select(MailSecret).where(MailSecret.connection_id == conn.id)
        sec_res = await db_session.execute(sec_stmt)
        secret = sec_res.scalar_one()
        assert secret.kind == "app_password"
        assert secret.status == "current"


@pytest.mark.asyncio
async def test_connect_forward_only(async_client):
    async with _test_db() as db_session:
        user = User(
            id=uuid.uuid4(),
            email="forward-user@example.com",
            username="forwarduser",
            hashed_password="fake-hash",
            is_active=True,
        )
        db_session.add(user)
        await db_session.flush()

        conn = await connect_forward_only(db_session, user)
        assert conn.provider == "forward_inbound"
        assert conn.inbound_address is not None
        assert conn.inbound_address.startswith("u-")
        assert "@" in conn.inbound_address


@pytest.mark.asyncio
async def test_disconnect_mail_and_revoke(async_client):
    async with _test_db() as db_session:
        user = User(
            id=uuid.uuid4(),
            email="revoke-user@example.com",
            username="revokeuser",
            hashed_password="fake-hash",
            is_active=True,
        )
        db_session.add(user)
        await db_session.flush()

        token_data = {
            "refresh_token": "token-to-revoke-999",
            "id_token": _make_dummy_id_token("revoke-user@example.com", True),
        }
        conn = await complete_google_connect(db_session, user, token_data)
        assert conn.state == "active"

        revoked_tokens = []

        async def mock_revoke(request: httpx.Request) -> httpx.Response:
            assert request.url.path == "/revoke"
            token = request.url.params.get("token")
            revoked_tokens.append(token)
            return httpx.Response(200, json={})

        transport = httpx.MockTransport(mock_revoke)
        await disconnect_mail(db_session, user.id, transport=transport)

        assert conn.state == "disconnected"
        assert revoked_tokens == ["token-to-revoke-999"]

        # Verify secrets are retired
        sec_stmt = select(MailSecret).where(MailSecret.connection_id == conn.id)
        sec_res = await db_session.execute(sec_stmt)
        secrets = sec_res.scalars().all()
        assert all(s.status == "retired" for s in secrets)
