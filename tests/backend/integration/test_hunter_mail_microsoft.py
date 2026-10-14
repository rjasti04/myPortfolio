"""R75, R76: Outlook through Microsoft Graph - connect, sync, and Exchange
Online's own Authentication-Results.

The token endpoint and Graph are both an `httpx.MockTransport`; nothing here
reaches Microsoft. What Graph and Exchange Online send is modelled on their
documentation, not on a live tenant.
"""

import base64
import json
import time
import uuid
from email.message import EmailMessage
from urllib.parse import parse_qs, urlsplit

import httpx
import pytest
from sqlalchemy import select

from server.config import settings
from server.models.hunter import HunterApplication, HunterMailConnection, HunterMailSecret
from server.models.one_time_token import OneTimeToken
from server.models.user import User
from server.services.hunter import mail_connect, mail_rules, mail_sync
from tests.backend.hunter_helpers import db_session, make_account, make_application

CLIENT_ID = "0b1c2d3e-4f50-6172-8394-a5b6c7d8e9f0"
TENANT = "72f988bf-86f1-41af-91ab-2d7cd011db47"
CALLBACK = "/api/hunter/mail/oauth/microsoft/callback"
TOKEN_URL = "https://login.microsoftonline.com/common/oauth2/v2.0/token"
DELTA = "https://graph.microsoft.com/v1.0/me/mailFolders/inbox/messages/delta"
PAGE_2 = DELTA + "?$skiptoken=page-2"
DELTA_LINK = DELTA + "?$deltatoken=round-1"
# Exchange Online's verdict: topmost, and no authserv-id.
EXO_PASS = ("spf=pass (sender IP is 192.0.2.10) smtp.mailfrom=greenhouse.io; dkim=pass (signature was verified) "
            "header.d=greenhouse.io;dmarc=pass action=none header.from=greenhouse.io;compauth=pass reason=100")


def _id_token(claims) -> str:
    encode = lambda part: base64.urlsafe_b64encode(json.dumps(part).encode()).rstrip(b"=").decode()  # noqa: E731
    return f"{encode({'alg': 'RS256'})}.{encode(claims)}.signature"


def message(subject, body, *, results=(EXO_PASS,), sender="no-reply@greenhouse.io", message_id=None) -> bytes:
    msg = EmailMessage()
    for value in results:
        msg["Authentication-Results"] = value
    msg["From"] = f"Recruiting <{sender}>"
    msg["To"] = "ada@example.com"
    msg["Subject"] = subject
    msg["Message-ID"] = message_id or f"<{uuid.uuid4().hex}@mail.example>"
    msg["Date"] = "Fri, 02 Oct 2026 10:00:00 +0000"
    msg.set_content(body)
    return msg.as_bytes()


@pytest.fixture
def microsoft(monkeypatch):
    monkeypatch.setattr(settings, "MICROSOFT_OAUTH_CLIENT_ID", CLIENT_ID)
    monkeypatch.setattr(settings, "MICROSOFT_OAUTH_CLIENT_SECRET", "test-ms-secret")
    monkeypatch.setattr(settings, "HUNTER_MS_REDIRECT_URI", "https://rjasti.com" + CALLBACK)
    monkeypatch.setattr(settings, "HUNTER_MS_AUTHORITY", "common")
    monkeypatch.setattr(settings, "HUNTER_APP_URL", "https://rjasti.com/hunter.html")
    state = {
        "claims": {}, "scope": "openid profile email offline_access https://graph.microsoft.com/Mail.Read",
        "drop": set(), "calls": [], "refresh": "ok", "issued": 0, "unauthorized": set(),
        "pages": {}, "raw": {}, "throttle": set(), "malformed": set(),
    }

    def handler(request: httpx.Request) -> httpx.Response:
        url = str(request.url)
        state["calls"].append((request.method, url, request.headers.get("authorization")))
        state.setdefault("prefer", []).append(request.headers.get("prefer"))
        if url == TOKEN_URL:
            form = parse_qs(request.content.decode())
            state.setdefault("forms", []).append(form)
            if form["grant_type"] == ["refresh_token"]:
                if state["refresh"] == "revoked":
                    return httpx.Response(400, json={"error": "invalid_grant"})
                state["issued"] += 1
                return httpx.Response(200, json={"access_token": f"at-{state['issued']}",
                                                 "refresh_token": f"rt-{state['issued']}"})
            claims = {"iss": f"https://login.microsoftonline.com/{TENANT}/v2.0", "aud": CLIENT_ID, "tid": TENANT,
                      "exp": time.time() + 3600, **state["claims"]}
            tokens = {"access_token": "the-access-token", "refresh_token": "the-refresh-token",
                      "scope": state["scope"], "id_token": _id_token(claims)}
            return httpx.Response(200, json={k: v for k, v in tokens.items() if k not in state["drop"]})
        if request.url.host == "graph.microsoft.com":
            if state["unauthorized"] == "all" or request.headers.get("authorization") in state["unauthorized"]:
                return httpx.Response(401, json={"error": {"code": "InvalidAuthenticationToken"}})
            if request.url.path.endswith("/$value"):
                message_id = request.url.path.split("/")[-2]
                if message_id in state["throttle"]:
                    return httpx.Response(503)
                if message_id in state["malformed"]:
                    return httpx.Response(400)
                raw = state["raw"].get(message_id)
                return httpx.Response(200, content=raw) if raw else httpx.Response(404)
            for link, page in state["pages"].items():
                if url == link or (link == DELTA and request.url.path == urlsplit(DELTA).path and "filter" in url):
                    return httpx.Response(200, json=page)
        return httpx.Response(404)

    monkeypatch.setattr(mail_connect, "http_transport", httpx.MockTransport(handler))
    return state


async def _start(async_client, account):
    response = await async_client.post("/api/hunter/mail/microsoft/start", headers=account.headers)
    assert response.status_code == 200, response.text
    url = urlsplit(response.json()["auth_url"])
    return response, url, parse_qs(url.query)


async def _callback(async_client, cookie, state, code="auth-code", name=mail_connect.MICROSOFT_COOKIE_NAME):
    async_client.cookies.clear()
    if cookie:
        async_client.cookies.set(name, cookie, path=CALLBACK)
    response = await async_client.get(CALLBACK, params={"state": state, "code": code})
    async_client.cookies.clear()
    return response


async def _connect(async_client, microsoft, label):
    account = await make_account(async_client, label)
    microsoft["claims"] = {"email": account.email}
    response, _, query = await _start(async_client, account)
    done = await _callback(async_client, response.cookies[mail_connect.MICROSOFT_COOKIE_NAME], query["state"][0])
    assert done.headers["location"] == "https://rjasti.com/hunter.html?mail=connected", done.headers["location"]
    return account


# --- connect (R75) ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_start_returns_the_authorize_url_with_pkce_and_a_scoped_cookie(async_client, microsoft):
    account = await make_account(async_client, "ms-start")
    response, url, query = await _start(async_client, account)
    assert (url.scheme, url.netloc, url.path) == ("https", "login.microsoftonline.com", "/common/oauth2/v2.0/authorize")
    assert query["scope"] == ["openid email offline_access https://graph.microsoft.com/Mail.Read"]
    assert query["client_id"] == [CLIENT_ID]
    assert query["redirect_uri"] == ["https://rjasti.com" + CALLBACK]
    assert query["code_challenge_method"] == ["S256"] and len(query["code_challenge"][0]) == 43
    assert len(query["state"][0]) >= 40
    assert response.headers["cache-control"] == "no-store"
    cookie = response.headers["set-cookie"]
    assert cookie.startswith("hunter_ms_oauth_txn=")
    for attribute in ("HttpOnly", "Secure", "SameSite=lax", f"Path={CALLBACK}", "Max-Age=600"):
        assert attribute.lower() in cookie.lower(), attribute
    async with db_session() as db:
        token = await db.scalar(select(OneTimeToken).where(
            OneTimeToken.user_id == account.user_id, OneTimeToken.purpose == "hunter_microsoft_oauth"))
        assert token is not None and token.used_at is None
        lifetime = token.expires_at.replace(tzinfo=None) - token.created_at.replace(tzinfo=None)
        assert 540 < lifetime.total_seconds() <= 605


@pytest.mark.asyncio
async def test_the_authority_comes_from_settings(async_client, microsoft, monkeypatch):
    monkeypatch.setattr(settings, "HUNTER_MS_AUTHORITY", "organizations")
    account = await make_account(async_client, "ms-authority")
    _, url, _ = await _start(async_client, account)
    assert url.path == "/organizations/oauth2/v2.0/authorize"


@pytest.mark.asyncio
@pytest.mark.parametrize("missing", ["MICROSOFT_OAUTH_CLIENT_ID", "MICROSOFT_OAUTH_CLIENT_SECRET"])
async def test_start_needs_both_client_settings(async_client, microsoft, monkeypatch, missing):
    monkeypatch.setattr(settings, missing, "")
    account = await make_account(async_client, f"ms-off-{missing[-6:].lower()}")
    response = await async_client.post("/api/hunter/mail/microsoft/start", headers=account.headers)
    assert response.status_code == 503 and response.json()["detail"] == "microsoft_not_configured"
    status = (await async_client.get("/api/hunter/mail", headers=account.headers)).json()
    assert status["providers_available"]["ms_graph_oauth"] is False


@pytest.mark.asyncio
async def test_the_callback_connects_and_seals_the_refresh_token(async_client, microsoft):
    account = await make_account(async_client, "ms-ok")
    microsoft["claims"] = {"email": account.email.upper()}  # compared case-insensitively
    response, _, query = await _start(async_client, account)
    cookie = response.cookies[mail_connect.MICROSOFT_COOKIE_NAME]
    done = await _callback(async_client, cookie, query["state"][0])
    assert done.status_code == 303 and done.headers["location"] == "https://rjasti.com/hunter.html?mail=connected"
    assert done.headers["cache-control"] == "no-store"
    form = microsoft["forms"][0]
    assert form["grant_type"] == ["authorization_code"]
    # PKCE: the verifier sent now hashes to the challenge sent at the start.
    assert mail_connect._challenge(form["code_verifier"][0]) == query["code_challenge"][0]
    async with db_session() as db:
        connection = await db.scalar(select(HunterMailConnection).where(HunterMailConnection.user_id == account.user_id))
        assert (connection.provider, connection.state, connection.address) == (
            "ms_graph_oauth", "active", account.email.lower())
        secret = await db.scalar(select(HunterMailSecret).where(HunterMailSecret.connection_id == connection.id))
        assert secret.kind == "refresh_token" and b"the-refresh-token" not in secret.ciphertext
        assert secret.enc_context["purpose"] == "mail"
    status = (await async_client.get("/api/hunter/mail", headers=account.headers)).json()
    assert status["connected"] is True and status["provider"] == "ms_graph_oauth"
    assert status["providers_available"]["ms_graph_oauth"] is True
    assert status["provider_revoked_on_disconnect"] is False and "Microsoft" in status["disconnect_notice"]

    again = await _callback(async_client, cookie, query["state"][0])
    assert "reason=invalid_state" in again.headers["location"], "the state is single-use"


@pytest.mark.asyncio
async def test_preferred_username_stands_in_for_a_missing_email(async_client, microsoft):
    account = await make_account(async_client, "ms-upn")
    microsoft["claims"] = {"preferred_username": account.email}
    response, _, query = await _start(async_client, account)
    done = await _callback(async_client, response.cookies[mail_connect.MICROSOFT_COOKIE_NAME], query["state"][0])
    assert "mail=connected" in done.headers["location"]


@pytest.mark.asyncio
async def test_the_callback_needs_its_own_cookie_and_state(async_client, microsoft):
    account = await make_account(async_client, "ms-cookie")
    microsoft["claims"] = {"email": account.email}
    response, _, query = await _start(async_client, account)
    state = query["state"][0]
    assert "reason=missing_state" in (await _callback(async_client, None, state)).headers["location"]
    # The Gmail flow's cookie is not this flow's.
    google_cookie = await _callback(async_client, response.cookies[mail_connect.MICROSOFT_COOKIE_NAME], state,
                                    name=mail_connect.COOKIE_NAME)
    assert "reason=missing_state" in google_cookie.headers["location"]
    other = await _callback(async_client, "a-cookie-from-another-browser", state)
    assert "reason=invalid_state" in other.headers["location"]
    forged = await _callback(async_client, response.cookies[mail_connect.MICROSOFT_COOKIE_NAME], "not-the-state")
    assert "reason=invalid_state" in forged.headers["location"]
    assert not any(url == TOKEN_URL for _, url, _ in microsoft["calls"]), "no code is redeemed without the binding"


@pytest.mark.asyncio
@pytest.mark.parametrize("claims", [
    {"email": "someone.else@example.com"},
    {"iss": "https://login.microsoftonline.com/11111111-2222-3333-4444-555555555555/v2.0"},
    {"iss": f"https://sts.windows.net/{TENANT}/"},
    {"tid": None},
    {"aud": "another-app"},
    {"exp": time.time() - 10},
], ids=["other-address", "other-tenant-issuer", "v1-issuer", "no-tenant", "other-audience", "expired"])
async def test_an_id_token_that_does_not_hold_is_refused(async_client, microsoft, claims):
    account = await make_account(async_client, f"ms-claims-{uuid.uuid4().hex[:6]}")
    microsoft["claims"] = {"email": account.email, **claims}
    response, _, query = await _start(async_client, account)
    done = await _callback(async_client, response.cookies[mail_connect.MICROSOFT_COOKIE_NAME], query["state"][0])
    assert "reason=email_mismatch" in done.headers["location"]
    async with db_session() as db:
        assert await db.scalar(
            select(HunterMailConnection).where(HunterMailConnection.user_id == account.user_id)) is None


@pytest.mark.asyncio
@pytest.mark.parametrize("scope", [
    "openid email offline_access https://graph.microsoft.com/Mail.Read https://graph.microsoft.com/User.Read",
    "openid email offline_access https://graph.microsoft.com/Mail.ReadWrite",
    "openid email offline_access",
], ids=["extra-scope", "broader-mail-scope", "no-mail-scope"])
async def test_a_grant_outside_the_requested_scopes_is_refused(async_client, microsoft, scope):
    account = await make_account(async_client, f"ms-scope-{uuid.uuid4().hex[:6]}")
    microsoft["claims"], microsoft["scope"] = {"email": account.email}, scope
    response, _, query = await _start(async_client, account)
    done = await _callback(async_client, response.cookies[mail_connect.MICROSOFT_COOKIE_NAME], query["state"][0])
    assert "reason=scope_mismatch" in done.headers["location"]


@pytest.mark.asyncio
async def test_a_grant_without_a_refresh_token_is_refused(async_client, microsoft):
    account = await make_account(async_client, "ms-no-refresh")
    microsoft["claims"], microsoft["drop"] = {"email": account.email}, {"refresh_token"}
    response, _, query = await _start(async_client, account)
    done = await _callback(async_client, response.cookies[mail_connect.MICROSOFT_COOKIE_NAME], query["state"][0])
    assert "reason=no_refresh_token" in done.headers["location"]


@pytest.mark.asyncio
async def test_disconnect_deletes_the_secret_and_calls_nobody(async_client, microsoft):
    account = await _connect(async_client, microsoft, "ms-disconnect")
    calls_before = len(microsoft["calls"])
    assert (await async_client.delete("/api/hunter/mail", headers=account.headers)).status_code == 204
    assert len(microsoft["calls"]) == calls_before, "Microsoft has no per-app revoke to call"
    async with db_session() as db:
        assert await db.scalar(select(HunterMailSecret).where(HunterMailSecret.user_id == account.user_id)) is None
    status = (await async_client.get("/api/hunter/mail", headers=account.headers)).json()
    assert status["connected"] is False and status["disconnect_notice"] is None


# --- sync (R76) -------------------------------------------------------------------------------


async def _sync(account):
    async with db_session() as db:
        user = await db.get(User, account.user_id)
        connection = await db.scalar(select(HunterMailConnection).where(HunterMailConnection.user_id == user.id))
        return await mail_sync.sync_connection(db, connection, user)


async def _connection(account):
    async with db_session() as db:
        return await db.scalar(select(HunterMailConnection).where(HunterMailConnection.user_id == account.user_id))


@pytest.mark.asyncio
async def test_sync_reads_the_delta_pages_and_keeps_the_delta_link(async_client, microsoft):
    account = await _connect(async_client, microsoft, "ms-sync")
    application = await make_application(account.user_id, status="submitted", external_id="4077001",
                                         submitted_at=mail_sync.utcnow())
    microsoft["pages"] = {
        DELTA: {"value": [{"id": "m1", "conversationId": "c1"}], "@odata.nextLink": PAGE_2},
        PAGE_2: {"value": [{"id": "m2"}, {"id": "gone", "@removed": {"reason": "deleted"}}],
                 "@odata.deltaLink": DELTA_LINK},
    }
    microsoft["raw"] = {
        "m1": message("Your application (Job ID 4077001)", "Unfortunately we will not be proceeding."),
        "m2": message("Lunch?", "Tacos on Friday?", sender="friend@example.com"),
    }
    assert await _sync(account) == 2
    first = next(url for method, url, _ in microsoft["calls"] if url.startswith(DELTA))
    assert "receivedDateTime+ge+" in first or "receivedDateTime%20ge%20" in first, "first sync backfills"
    assert not any("gone" in url for _, url, _ in microsoft["calls"]), "a removed item is not fetched"
    connection = await _connection(account)
    assert connection.sync_cursor == {"graph_delta": DELTA_LINK}
    assert connection.last_error_code is None and connection.last_success_at is not None
    async with db_session() as db:
        assert (await db.get(HunterApplication, application)).status == "rejected", \
            "Exchange Online's id-less topmost verdict authenticates the sender"

    # The next pass starts from the stored deltaLink, not a new round.
    microsoft["pages"] = {DELTA_LINK: {"value": [], "@odata.deltaLink": DELTA_LINK + "-2"}}
    microsoft["calls"].clear()
    assert await _sync(account) == 0
    assert any(url == DELTA_LINK for _, url, _ in microsoft["calls"])
    assert (await _connection(account)).sync_cursor == {"graph_delta": DELTA_LINK + "-2"}


@pytest.mark.asyncio
async def test_a_throttled_message_fetch_fails_the_pass_and_the_cursor_stays_put(async_client, microsoft):
    account = await _connect(async_client, microsoft, "ms-throttle")
    application = await make_application(account.user_id, status="submitted", external_id="4077002",
                                         submitted_at=mail_sync.utcnow())
    microsoft["pages"] = {DELTA: {"value": [{"id": "m1"}, {"id": "m2"}], "@odata.deltaLink": DELTA_LINK}}
    microsoft["raw"] = {
        "m1": message("Lunch?", "Tacos on Friday?", sender="friend@example.com"),
        "m2": message("Your application (Job ID 4077002)", "Unfortunately we will not be proceeding."),
    }
    microsoft["throttle"] = {"m2"}
    with pytest.raises(RuntimeError, match="graph_fetch_failed"):
        await _sync(account)
    assert (await _connection(account)).sync_cursor is None, "the cursor did not move past the message"
    async with db_session() as db:
        assert (await db.get(HunterApplication, application)).status == "submitted"

    microsoft["throttle"] = set()
    assert await _sync(account) == 2
    assert (await _connection(account)).sync_cursor == {"graph_delta": DELTA_LINK}
    async with db_session() as db:
        assert (await db.get(HunterApplication, application)).status == "rejected"


@pytest.mark.asyncio
async def test_one_message_that_can_never_be_fetched_does_not_stop_the_mailbox(async_client, microsoft):
    """A 400 will answer the same on every retry: it is skipped and logged (by a hash of its id, never the id), and
    the mail behind it is processed and the cursor moves on. A throttle or a 5xx still fails the pass."""
    from structlog.testing import capture_logs

    account = await _connect(async_client, microsoft, "ms-poison")
    application = await make_application(account.user_id, status="submitted", external_id="4077004",
                                         submitted_at=mail_sync.utcnow())
    microsoft["pages"] = {DELTA: {"value": [{"id": "poison-id"}, {"id": "m2"}], "@odata.deltaLink": DELTA_LINK}}
    microsoft["raw"] = {"m2": message("Your application (Job ID 4077004)", "Unfortunately we will not be proceeding.")}
    microsoft["malformed"] = {"poison-id"}
    with capture_logs() as logs:
        assert await _sync(account) == 1
    skipped = [entry for entry in logs if entry.get("event") == "hunter_mail_message_skipped"]
    assert len(skipped) == 1 and skipped[0]["status"] == 400 and "poison-id" not in repr(skipped)
    assert (await _connection(account)).sync_cursor == {"graph_delta": DELTA_LINK}
    async with db_session() as db:
        assert (await db.get(HunterApplication, application)).status == "rejected"


@pytest.mark.asyncio
async def test_a_failure_part_way_through_a_batch_leaves_the_cursor_where_it_was(async_client, microsoft, monkeypatch):
    account = await _connect(async_client, microsoft, "ms-midbatch")
    application = await make_application(account.user_id, status="submitted", external_id="4077003",
                                         submitted_at=mail_sync.utcnow())
    microsoft["pages"] = {DELTA: {"value": [{"id": "m1"}, {"id": "m2"}], "@odata.deltaLink": DELTA_LINK}}
    microsoft["raw"] = {
        "m1": message("Lunch?", "Tacos on Friday?", sender="friend@example.com"),
        "m2": message("Your application (Job ID 4077003)", "Unfortunately we will not be proceeding."),
    }
    real = mail_sync.process_message
    seen = []

    async def failing_second(db, user, connection, facts):
        seen.append(facts.internet_message_id)
        if len(seen) == 2:
            raise RuntimeError("transient")
        return await real(db, user, connection, facts)

    monkeypatch.setattr(mail_sync, "process_message", failing_second)
    with pytest.raises(RuntimeError, match="transient"):
        await _sync(account)
    assert (await _connection(account)).sync_cursor is None

    monkeypatch.setattr(mail_sync, "process_message", real)
    assert await _sync(account) == 2
    assert (await _connection(account)).sync_cursor == {"graph_delta": DELTA_LINK}
    async with db_session() as db:
        assert (await db.get(HunterApplication, application)).status == "rejected"


@pytest.mark.asyncio
@pytest.mark.parametrize("link", [
    "https://evil.example/v1.0/me/messages/delta?$deltatoken=x",
    "http://graph.microsoft.com/v1.0/me/mailFolders/inbox/messages/delta?$deltatoken=x",
    "https://graph.microsoft.com.evil.example/delta",
    "https://user@graph.microsoft.com:8443/delta",
], ids=["other-host", "plain-http", "suffixed-host", "userinfo-and-port"])
async def test_sync_refuses_a_delta_link_off_graph(async_client, microsoft, link):
    account = await _connect(async_client, microsoft, f"ms-offhost-{uuid.uuid4().hex[:6]}")
    microsoft["pages"] = {DELTA: {"value": [{"id": "m1"}], "@odata.deltaLink": link}}
    microsoft["raw"] = {"m1": message("Hello", "Hi")}
    async with db_session() as db:
        await mail_sync.sync_all(db)
    connection = await _connection(account)
    assert connection.last_error_code == "graph_link_refused"
    assert connection.sync_cursor is None, "a refused link is never stored"
    assert not any("evil" in url or url.startswith("http:") for _, url, _ in microsoft["calls"])


@pytest.mark.asyncio
async def test_sync_refuses_a_stored_link_off_graph(async_client, microsoft):
    """A cursor is replayed with the bearer token, so one that was tampered
    with in the database is refused before any request is made."""
    account = await _connect(async_client, microsoft, "ms-offhost-stored")
    async with db_session() as db:
        connection = await db.scalar(select(HunterMailConnection).where(HunterMailConnection.user_id == account.user_id))
        connection.sync_cursor = {"graph_delta": "https://evil.example/delta"}
        await db.commit()
    with pytest.raises(RuntimeError, match="graph_link_refused"):
        await _sync(account)
    assert not any("evil" in url for _, url, _ in microsoft["calls"])


@pytest.mark.asyncio
async def test_sync_refreshes_once_on_a_401_and_reseals_the_rotated_token(async_client, microsoft):
    account = await _connect(async_client, microsoft, "ms-401")
    microsoft["unauthorized"] = {"Bearer at-1"}
    microsoft["pages"] = {DELTA: {"value": [], "@odata.deltaLink": DELTA_LINK}}
    assert await _sync(account) == 0
    refreshes = [form for form in microsoft["forms"] if form["grant_type"] == ["refresh_token"]]
    assert len(refreshes) == 2 and refreshes[0]["refresh_token"] == ["the-refresh-token"]
    assert refreshes[1]["refresh_token"] == ["rt-1"], "the rotated refresh token is the one used next"
    assert (await _connection(account)).sync_cursor == {"graph_delta": DELTA_LINK}
    async with db_session() as db:
        statuses = (await db.execute(select(HunterMailSecret.status).where(
            HunterMailSecret.user_id == account.user_id))).scalars().all()
        assert sorted(statuses) == ["current", "retired", "retired"]


@pytest.mark.asyncio
async def test_a_second_401_marks_the_token_revoked(async_client, microsoft):
    account = await _connect(async_client, microsoft, "ms-401-twice")
    microsoft["unauthorized"] = "all"
    microsoft["pages"] = {DELTA: {"value": [], "@odata.deltaLink": DELTA_LINK}}
    with pytest.raises(RuntimeError, match="token_revoked"):
        await _sync(account)
    assert microsoft["issued"] == 2, "exactly one refresh after the first 401"
    async with db_session() as db:
        await mail_sync.sync_all(db)
    connection = await _connection(account)
    assert (connection.state, connection.last_error_code) == ("error", "token_revoked")


@pytest.mark.asyncio
async def test_a_revoked_grant_fails_the_connection(async_client, microsoft):
    account = await _connect(async_client, microsoft, "ms-revoked")
    microsoft["refresh"] = "revoked"
    async with db_session() as db:
        await mail_sync.sync_all(db)
    connection = await _connection(account)
    # `error` is the connection state the CHECK constraint and the UI know for
    # "needs reconnecting"; the spec's word for it is `failed`.
    assert (connection.state, connection.last_error_code) == ("error", "token_revoked")
    assert not any(url.startswith("https://graph.microsoft.com") for _, url, _ in microsoft["calls"])


@pytest.mark.asyncio
async def test_sync_stops_paging_at_the_fetch_limit_and_resumes(async_client, microsoft, monkeypatch):
    monkeypatch.setattr(mail_sync, "FETCH_LIMIT", 1)
    account = await _connect(async_client, microsoft, "ms-limit")
    microsoft["pages"] = {
        DELTA: {"value": [{"id": "m1"}], "@odata.nextLink": PAGE_2},
        PAGE_2: {"value": [{"id": "m2"}], "@odata.deltaLink": DELTA_LINK},
    }
    microsoft["raw"] = {key: message("Hello", "Hi", sender="friend@example.com") for key in ("m1", "m2")}
    assert await _sync(account) == 1
    assert (await _connection(account)).sync_cursor == {"graph_next": PAGE_2}
    assert "odata.maxpagesize=1" in microsoft["prefer"], "pages are asked for FETCH_LIMIT at a time"
    assert await _sync(account) == 1
    assert (await _connection(account)).sync_cursor == {"graph_delta": DELTA_LINK}


# --- Exchange Online's Authentication-Results (R76) ------------------------------------------


def _parse(raw, *, exchange=True, trusted=None):
    return mail_rules.parse(raw, trusted_authserv_id=trusted, authserv_id_optional=exchange)


def test_an_id_less_topmost_verdict_counts_only_for_exchange_online():
    raw = message("Hi", "Hi")
    assert _parse(raw).dkim_aligned
    assert not _parse(raw, exchange=False, trusted="mx.google.com").dkim_aligned, "Gmail's rule is unchanged"


def test_a_spoofed_lower_header_is_never_read():
    """The sender's own 'pass' sits below Exchange Online's 'none'."""
    exo_none = "spf=fail smtp.mailfrom=acme.com; dkim=none (message not signed) header.d=none;dmarc=fail"
    forged = [exo_none, "mx.google.com; dkim=pass header.d=acme.com", "dkim=pass header.d=acme.com"]
    assert not _parse(message("Offer", "Pleased to extend an offer", results=forged, sender="hr@acme.com")).dkim_aligned
    assert not _parse(message("Hi", "Hi", results=())).dkim_aligned, "no header is unauthenticated"


@pytest.mark.parametrize("header, trusted, expected", [
    ("evil.example; dkim=pass header.d=greenhouse.io", None, False),
    ("evil.example; dkim=pass header.d=greenhouse.io", "mx.microsoft.com", False),
    ("mx.microsoft.com; dkim=pass header.d=greenhouse.io", "mx.microsoft.com", True),
    ("dkim=pass header.d=mail.greenhouse.io", None, True),
    ("dkim=pass header.d=attacker.example", None, False),
    ("dkim=fail header.d=greenhouse.io", None, False),
], ids=["unconfigured-id", "wrong-id", "configured-id", "relaxed-alignment", "misaligned", "fail"])
def test_an_authserv_id_when_present_must_be_the_configured_one(header, trusted, expected):
    assert _parse(message("Hi", "Hi", results=(header,)), trusted=trusted).dkim_aligned is expected


def test_outlook_is_its_own_source_in_the_authserv_id_map():
    from server.services.hunter.mail_auth import trusted_authserv_id

    assert trusted_authserv_id("ms_graph_oauth", None, {"outlook": "mx.microsoft.com"}) == "mx.microsoft.com"
    assert trusted_authserv_id("ms_graph_oauth", None, {"gmail": "mx.google.com"}) is None
