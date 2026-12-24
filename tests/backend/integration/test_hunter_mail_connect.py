"""R22: connecting a mailbox - Gmail OAuth, IMAP app password, forward-only."""

import base64
import json
import re
import time
import uuid
from datetime import timedelta
from urllib.parse import parse_qs, urlsplit

import httpx
import pytest
from sqlalchemy import select, update

from server.config import settings
from server.models.hunter import HunterMailConnection, HunterMailSecret
from server.models.one_time_token import OneTimeToken
from server.services.hunter import mail_connect
from server.services.hunter.common import utcnow
from tests.backend.hunter_helpers import db_session, make_account

CLIENT_ID = "test-client.apps.googleusercontent.com"
CALLBACK = "/api/hunter/mail/oauth/google/callback"


@pytest.fixture
def google(monkeypatch):
    monkeypatch.setattr(settings, "GOOGLE_OAUTH_CLIENT_ID", CLIENT_ID)
    monkeypatch.setattr(settings, "GOOGLE_OAUTH_CLIENT_SECRET", "test-client-secret")
    monkeypatch.setattr(settings, "HUNTER_GOOGLE_REDIRECT_URI", "https://rjasti.com" + CALLBACK)
    monkeypatch.setattr(settings, "HUNTER_APP_URL", "https://rjasti.com/hunter/")
    state = {"email": None, "scope": f"openid {mail_connect.GMAIL_READONLY} https://www.googleapis.com/auth/userinfo.email",
             "calls": [], "raw": None, "drop": set(), "exp": None}

    def id_token(claims):
        encode = lambda part: base64.urlsafe_b64encode(json.dumps(part).encode()).rstrip(b"=").decode()  # noqa: E731
        return f"{encode({'alg': 'RS256'})}.{encode(claims)}.signature"

    def handler(request: httpx.Request) -> httpx.Response:
        state["calls"].append((str(request.url), parse_qs(request.content.decode())))
        if str(request.url) == mail_connect.GOOGLE_TOKEN_URL:
            if state["raw"] is not None:
                return httpx.Response(200, content=state["raw"])
            claims = {"iss": "https://accounts.google.com", "aud": CLIENT_ID, "email": state["email"],
                      "email_verified": True, "exp": state["exp"] or time.time() + 3600}
            tokens = {
                "access_token": "the-access-token", "refresh_token": "the-refresh-token", "scope": state["scope"],
                "id_token": id_token(claims),
            }
            return httpx.Response(200, json={key: value for key, value in tokens.items() if key not in state["drop"]})
        return httpx.Response(200, json={})

    monkeypatch.setattr(mail_connect, "http_transport", httpx.MockTransport(handler))
    return state


async def _start(async_client, account):
    response = await async_client.post("/api/hunter/mail/google/start", headers=account.headers)
    assert response.status_code == 200, response.text
    query = parse_qs(urlsplit(response.json()["auth_url"]).query)
    return response, query


@pytest.mark.asyncio
async def test_start_sets_a_scoped_transaction_cookie_and_the_exact_scope(async_client, google):
    account = await make_account(async_client, "gmail-start")
    response, query = await _start(async_client, account)
    cookie = response.headers["set-cookie"]
    assert cookie.startswith(f"{mail_connect.COOKIE_NAME}=")
    for attribute in ("HttpOnly", "Secure", "SameSite=lax", f"Path={CALLBACK}", "Max-Age=600"):
        assert attribute.lower() in cookie.lower(), attribute
    assert query["scope"] == ["openid email https://www.googleapis.com/auth/gmail.readonly"]
    assert query["client_id"] == [CLIENT_ID]
    assert query["code_challenge_method"] == ["S256"]
    assert len(query["state"][0]) >= 40
    async with db_session() as db:
        token = await db.scalar(
            select(OneTimeToken).where(
                OneTimeToken.user_id == account.user_id, OneTimeToken.purpose == mail_connect.OAUTH_STATE_PURPOSE
            )
        )
        assert token is not None and token.used_at is None
        lifetime = token.expires_at.replace(tzinfo=None) - token.created_at.replace(tzinfo=None)
        assert timedelta(minutes=9) < lifetime <= timedelta(minutes=10, seconds=5)


@pytest.mark.asyncio
async def test_start_needs_google_configured(async_client, monkeypatch):
    monkeypatch.setattr(settings, "GOOGLE_OAUTH_CLIENT_ID", "")
    account = await make_account(async_client, "gmail-off")
    response = await async_client.post("/api/hunter/mail/google/start", headers=account.headers)
    assert response.status_code == 503


async def _callback(async_client, cookie, state, code="auth-code"):
    async_client.cookies.clear()
    if cookie:
        async_client.cookies.set(mail_connect.COOKIE_NAME, cookie, path=CALLBACK)
    response = await async_client.get(CALLBACK, params={"state": state, "code": code})
    async_client.cookies.clear()
    return response


def test_the_default_return_address_is_the_react_hunter():
    """The callback lands on the React Hunter at `/hunter/`, not the retired `/hunter.html`.

    conftest leaves `HUNTER_APP_URL` unset, so this is the shipped default.
    """
    assert settings.HUNTER_APP_URL == "https://rjasti.com/hunter/"


@pytest.mark.asyncio
async def test_the_callback_connects_with_cookie_state_and_matching_email(async_client, google):
    account = await make_account(async_client, "gmail-ok")
    google["email"] = account.email
    response, query = await _start(async_client, account)
    cookie = response.cookies[mail_connect.COOKIE_NAME]
    done = await _callback(async_client, cookie, query["state"][0])
    assert done.status_code == 303
    assert done.headers["location"] == "https://rjasti.com/hunter/?mail=connected"
    token_call = next(params for url, params in google["calls"] if url == mail_connect.GOOGLE_TOKEN_URL)
    assert token_call["grant_type"] == ["authorization_code"]
    assert token_call["code_verifier"] and len(token_call["code_verifier"][0]) >= 43
    async with db_session() as db:
        connection = await db.scalar(select(HunterMailConnection).where(HunterMailConnection.user_id == account.user_id))
        assert (connection.provider, connection.state, connection.address) == ("gmail_oauth", "active", account.email)
        secret = await db.scalar(select(HunterMailSecret).where(HunterMailSecret.connection_id == connection.id))
        assert secret.kind == "refresh_token" and b"the-refresh-token" not in secret.ciphertext
        assert secret.enc_context["purpose"] == "mail"
    status = (await async_client.get("/api/hunter/mail", headers=account.headers)).json()
    assert status["connected"] is True and status["provider"] == "gmail_oauth"

    # Single use: the same state cannot connect twice.
    again = await _callback(async_client, cookie, query["state"][0])
    assert "reason=invalid_state" in again.headers["location"]


@pytest.mark.asyncio
async def test_the_callback_needs_the_cookie(async_client, google):
    account = await make_account(async_client, "gmail-nocookie")
    google["email"] = account.email
    _, query = await _start(async_client, account)
    response = await _callback(async_client, None, query["state"][0])
    assert "reason=missing_state" in response.headers["location"]
    other_cookie = await _callback(async_client, "a-cookie-from-another-browser", query["state"][0])
    assert "reason=invalid_state" in other_cookie.headers["location"]


@pytest.mark.asyncio
async def test_an_expired_state_is_refused(async_client, google):
    account = await make_account(async_client, "gmail-expired")
    google["email"] = account.email
    response, query = await _start(async_client, account)
    async with db_session() as db:
        await db.execute(
            update(OneTimeToken)
            .where(OneTimeToken.user_id == account.user_id, OneTimeToken.purpose == mail_connect.OAUTH_STATE_PURPOSE)
            .values(expires_at=utcnow() - timedelta(seconds=1))
        )
        await db.commit()
    done = await _callback(async_client, response.cookies[mail_connect.COOKIE_NAME], query["state"][0])
    assert "reason=invalid_state" in done.headers["location"]


@pytest.mark.asyncio
async def test_a_different_google_account_is_refused_and_revoked(async_client, google):
    account = await make_account(async_client, "gmail-mismatch")
    google["email"] = "someone.else@example.com"
    response, query = await _start(async_client, account)
    done = await _callback(async_client, response.cookies[mail_connect.COOKIE_NAME], query["state"][0])
    assert "reason=email_mismatch" in done.headers["location"]
    assert any(url == mail_connect.GOOGLE_REVOKE_URL for url, _ in google["calls"])
    async with db_session() as db:
        assert await db.scalar(
            select(HunterMailConnection).where(HunterMailConnection.user_id == account.user_id)
        ) is None


@pytest.mark.asyncio
async def test_a_broader_grant_than_requested_is_refused(async_client, google):
    account = await make_account(async_client, "gmail-scope")
    google["email"] = account.email
    google["scope"] = f"openid email {mail_connect.GMAIL_READONLY} https://www.googleapis.com/auth/gmail.send"
    response, query = await _start(async_client, account)
    done = await _callback(async_client, response.cookies[mail_connect.COOKIE_NAME], query["state"][0])
    assert "reason=scope_mismatch" in done.headers["location"]


def _revoked(google):
    return [body.get("token", [None])[0] for url, body in google["calls"] if url == mail_connect.GOOGLE_REVOKE_URL]


@pytest.mark.asyncio
@pytest.mark.parametrize("raw", [b"<html>not json</html>", b"[1, 2]"], ids=["not-json", "not-an-object"])
async def test_a_malformed_token_response_is_refused_not_a_500(async_client, google, raw):
    account = await make_account(async_client, f"gmail-malformed-{uuid.uuid4().hex[:6]}")
    google["email"], google["raw"] = account.email, raw
    response, query = await _start(async_client, account)
    done = await _callback(async_client, response.cookies[mail_connect.COOKIE_NAME], query["state"][0])
    assert done.status_code == 303 and "reason=token_exchange_failed" in done.headers["location"]


@pytest.mark.asyncio
async def test_an_unreadable_expiry_is_refused_and_revoked(async_client, google):
    account = await make_account(async_client, "gmail-bad-exp")
    google["email"], google["exp"] = account.email, "soon"
    response, query = await _start(async_client, account)
    done = await _callback(async_client, response.cookies[mail_connect.COOKIE_NAME], query["state"][0])
    assert done.status_code == 303 and "reason=email_mismatch" in done.headers["location"]
    assert _revoked(google) == ["the-refresh-token"]


@pytest.mark.asyncio
async def test_a_grant_without_a_refresh_token_is_revoked(async_client, google):
    """Google returns no refresh token when the account already granted one;
    Hunter cannot keep the access token, so it ends that grant too."""
    account = await make_account(async_client, "gmail-no-refresh")
    google["email"], google["drop"] = account.email, {"refresh_token"}
    response, query = await _start(async_client, account)
    done = await _callback(async_client, response.cookies[mail_connect.COOKIE_NAME], query["state"][0])
    assert "reason=no_refresh_token" in done.headers["location"]
    assert _revoked(google) == ["the-access-token"]


class FakeIMAP:
    instances = []

    def __init__(self, host, port, ssl_context=None, timeout=None):
        self.host, self.port, self.calls = host, port, []
        FakeIMAP.instances.append(self)

    def login(self, username, password):
        self.calls.append(("login", username))
        if password != "app-password-1234":
            raise mail_connect.imaplib.IMAP4.error("auth failed")

    def select(self, mailbox, readonly=False):
        self.calls.append(("select", mailbox, readonly))
        return "OK", [b"1"]

    def logout(self):
        self.calls.append(("logout",))


@pytest.fixture
def imap(monkeypatch):
    FakeIMAP.instances = []
    monkeypatch.setattr(mail_connect.imaplib, "IMAP4_SSL", FakeIMAP)
    return FakeIMAP


@pytest.mark.asyncio
async def test_imap_opens_the_inbox_read_only(async_client, imap):
    account = await make_account(async_client, "imap-ok")
    response = await async_client.post(
        "/api/hunter/mail/imap",
        json={"host": "imap.gmail.com", "port": 993, "username": account.email, "app_password": "app-password-1234"},
        headers=account.headers,
    )
    assert response.status_code == 200, response.text
    assert response.json()["provider"] == "imap_app_password"
    # select(readonly=True) is imaplib's EXAMINE.
    assert ("select", "INBOX", True) in imap.instances[-1].calls
    async with db_session() as db:
        secret = await db.scalar(select(HunterMailSecret).where(HunterMailSecret.user_id == account.user_id))
        assert secret.kind == "app_password" and b"app-password-1234" not in secret.ciphertext


@pytest.mark.asyncio
async def test_imap_hosts_are_allowlisted(async_client, imap):
    account = await make_account(async_client, "imap-host")
    for host, port in (("imap.attacker.example", 993), ("169.254.169.254", 993), ("imap.gmail.com", 143)):
        response = await async_client.post(
            "/api/hunter/mail/imap",
            json={"host": host, "port": port, "username": "u", "app_password": "app-password-1234"},
            headers=account.headers,
        )
        assert response.status_code == 422, host
    assert imap.instances == []


@pytest.mark.asyncio
async def test_a_bad_app_password_is_400(async_client, imap):
    account = await make_account(async_client, "imap-bad")
    response = await async_client.post(
        "/api/hunter/mail/imap",
        json={"host": "imap.gmail.com", "username": "u", "app_password": "wrong"},
        headers=account.headers,
    )
    assert response.status_code == 400
    assert response.json()["detail"] == "imap_login_failed"


@pytest.mark.asyncio
async def test_forward_only_issues_a_random_alias(async_client, monkeypatch):
    monkeypatch.setattr(settings, "HUNTER_INBOUND_MAIL_DOMAIN", "in.rjasti.com")
    account = await make_account(async_client, "forward")
    response = await async_client.post("/api/hunter/mail/forward", headers=account.headers)
    assert response.status_code == 201, response.text
    assert re.fullmatch(r"u-[a-z2-7]{10}@in\.rjasti\.com", response.json()["inbound_address"])


@pytest.mark.asyncio
async def test_forward_only_needs_a_domain(async_client, monkeypatch):
    monkeypatch.setattr(settings, "HUNTER_INBOUND_MAIL_DOMAIN", "")
    account = await make_account(async_client, "forward-off")
    assert (await async_client.post("/api/hunter/mail/forward", headers=account.headers)).status_code == 503


@pytest.mark.asyncio
async def test_disconnect_forgets_the_connection(async_client, monkeypatch):
    monkeypatch.setattr(settings, "HUNTER_INBOUND_MAIL_DOMAIN", "in.rjasti.com")
    account = await make_account(async_client, "disconnect")
    await async_client.post("/api/hunter/mail/forward", headers=account.headers)
    assert (await async_client.delete("/api/hunter/mail", headers=account.headers)).status_code == 204
    status = (await async_client.get("/api/hunter/mail", headers=account.headers)).json()
    assert status["connected"] is False and status["provider"] is None
    assert "operator" in status["operator_access_notice"].lower()
