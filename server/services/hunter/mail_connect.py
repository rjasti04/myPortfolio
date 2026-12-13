"""Connecting the user's mailbox, read-only (R22).

Three ways in, none of which hands Hunter the user's mailbox password:

- **Gmail OAuth** with exactly `openid email gmail.readonly`. The start route
  (bearer-authenticated) stores a single-use state for 10 minutes and sets an
  HttpOnly, Secure, SameSite=Lax transaction cookie scoped to the callback
  path. The callback carries no bearer token - Google's redirect cannot - so it
  is bound three ways: the cookie must be the one this browser got, the state
  must be unused and unexpired, and the verified email in Google's id_token
  must be the account's own (or the profile's contact address). PKCE (S256)
  binds the code exchange to the same pair. The refresh token is sealed under
  the mail KMS key.
- **Microsoft Graph OAuth** (R75) the same way, with exactly `openid email
  offline_access Mail.Read`: its own state purpose and transaction cookie,
  PKCE, and an id_token whose issuer is its own tenant's, whose audience is
  this app and whose address is the account's. Microsoft has no per-app
  revoke endpoint for a refresh token, so disconnecting deletes the sealed
  token and the status tells the user to remove the app at Microsoft.
- **IMAP with an app password**, only to an allowlisted host on 993, and the
  mailbox is opened with EXAMINE - read-only.
- **Forward-only**: a random alias on the operator's inbound domain.

Disconnecting revokes the Google grant at Google, then deletes the sealed
secret. The account lifecycle does the same (R7).
"""

import asyncio
import base64
import hashlib
import hmac
import imaplib
import json
import re
import secrets
import ssl
import uuid
from datetime import timedelta
from typing import Optional
from urllib.parse import urlencode, urlsplit

import httpx
import structlog
from fastapi import HTTPException, Request, Response, status
from fastapi.responses import RedirectResponse
from sqlalchemy import delete, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from server.auth.dependencies import has_permission
from server.auth.permissions import Permission
from server.config import settings
from server.models.hunter import HunterMailConnection, HunterMailMessage, HunterMailSecret, HunterProfile
from server.models.one_time_token import OneTimeToken
from server.models.user import User
from server.schemas.hunter import ForwardOut, GoogleStartOut, ImapIn, MailStatusOut, MicrosoftStartOut
from server.services.hunter.common import as_utc, unavailable, unprocessable, utcnow, write_audit
from server.services.hunter.vault_crypto import SealedBlob, SealerUnavailable, build_context, sealer_for
from server.utils.logging_config import register_secret

logger = structlog.get_logger(__name__)

PURPOSE = "mail"
GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth"
GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token"
GOOGLE_REVOKE_URL = "https://oauth2.googleapis.com/revoke"
GMAIL_READONLY = "https://www.googleapis.com/auth/gmail.readonly"
GOOGLE_SCOPE = f"openid email {GMAIL_READONLY}"
# What Google may report back for that request: `email` comes back as the
# userinfo.email URL. Anything beyond this set refuses the grant.
GRANTED_SCOPES = frozenset({"openid", "email", "https://www.googleapis.com/auth/userinfo.email", GMAIL_READONLY})
GOOGLE_ISSUERS = frozenset({"accounts.google.com", "https://accounts.google.com"})
OAUTH_STATE_PURPOSE = "hunter_google_oauth"
STATE_TTL = timedelta(minutes=10)
COOKIE_NAME = "hunter_oauth_txn"
MICROSOFT_LOGIN = "https://login.microsoftonline.com"
GRAPH_MAIL_READ = "https://graph.microsoft.com/Mail.Read"
MICROSOFT_SCOPE = f"openid email offline_access {GRAPH_MAIL_READ}"
# What Microsoft may report back, compared lower-cased with the Graph resource
# prefix removed: the request itself, plus `profile`, which the v2 endpoint
# adds to any `openid` request and which grants no data. Anything else - an
# app registration that still carries `User.Read`, say - refuses the grant.
MICROSOFT_GRANTED_SCOPES = frozenset({"openid", "email", "offline_access", "profile", "mail.read"})
MICROSOFT_STATE_PURPOSE = "hunter_microsoft_oauth"
MICROSOFT_COOKIE_NAME = "hunter_ms_oauth_txn"
_TENANT_ID = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")
MICROSOFT_DISCONNECT_NOTICE = (
    "Microsoft gives Hunter no way to revoke its own access. Disconnecting deletes the token Hunter "
    "kept; to end the grant itself, remove Hunter from the apps that can access your Microsoft "
    "account (account.live.com/consent/Manage, or myapplications.microsoft.com for a work account)."
)
IMAP_PORT = 993
IMAP_TIMEOUT_SECONDS = 15

OPERATOR_ACCESS_NOTICE = (
    "Hunter reads your mailbox read-only to find verification codes, application "
    "confirmations and replies. The token or app password is encrypted with AWS KMS; the "
    "operator of this server runs the service and its keys, so they can technically access "
    "it. Hunter never sends mail, and never asks for your mailbox password."
)

# Tests swap this for an httpx.MockTransport; production uses the default.
http_transport: Optional[httpx.AsyncBaseTransport] = None


def _client() -> httpx.AsyncClient:
    return httpx.AsyncClient(timeout=10.0, transport=http_transport)


def cookie_path() -> str:
    return urlsplit(settings.HUNTER_GOOGLE_REDIRECT_URI).path or "/"


def microsoft_cookie_path() -> str:
    return urlsplit(settings.HUNTER_MS_REDIRECT_URI).path or "/"


def microsoft_url(endpoint: str) -> str:
    """`authorize` or `token` under the configured authority (`common`, a
    tenant id or domain, `organizations` or `consumers`)."""
    authority = (settings.HUNTER_MS_AUTHORITY or "common").strip("/")
    return f"{MICROSOFT_LOGIN}/{authority}/oauth2/v2.0/{endpoint}"


def microsoft_configured() -> bool:
    return bool(settings.MICROSOFT_OAUTH_CLIENT_ID and settings.MICROSOFT_OAUTH_CLIENT_SECRET)


def _binding(state: str, txn: str) -> str:
    return hashlib.sha256(f"{state}.{txn}".encode("utf-8")).hexdigest()


def _verifier(state: str, txn: str) -> str:
    digest = hmac.new(settings.JWT_SECRET.encode("utf-8"), f"pkce:{state}:{txn}".encode("utf-8"), hashlib.sha256)
    return base64.urlsafe_b64encode(digest.digest()).rstrip(b"=").decode("ascii")


def _challenge(verifier: str) -> str:
    return base64.urlsafe_b64encode(hashlib.sha256(verifier.encode("ascii")).digest()).rstrip(b"=").decode("ascii")


def _context(connection: HunterMailConnection, secret_id, version: int) -> dict[str, str]:
    return build_context(
        purpose=PURPOSE, user_id=connection.user_id, owner_id=connection.id, secret_id=secret_id,
        version=version, tenant=connection.provider,
    )


def _sealer():
    try:
        return sealer_for(PURPOSE)
    except SealerUnavailable:
        raise unavailable("mail_vault_not_configured") from None


async def _connection(db: AsyncSession, user_id) -> Optional[HunterMailConnection]:
    return (
        await db.execute(select(HunterMailConnection).where(HunterMailConnection.user_id == user_id))
    ).scalar_one_or_none()


async def current_secret(db: AsyncSession, connection: HunterMailConnection) -> Optional[str]:
    secret = (
        await db.execute(
            select(HunterMailSecret).where(
                HunterMailSecret.connection_id == connection.id,
                HunterMailSecret.user_id == connection.user_id,
                HunterMailSecret.status == "current",
            )
        )
    ).scalar_one_or_none()
    if secret is None:
        return None
    plaintext = await _sealer().open(SealedBlob.from_row(secret), _context(connection, secret.id, secret.version))
    value = plaintext.decode("utf-8")
    register_secret(value)
    return value


async def _store_secret(db: AsyncSession, connection: HunterMailConnection, kind: str, value: str) -> None:
    register_secret(value)
    secret_id = uuid.uuid4()
    blob = await _sealer().seal(value.encode("utf-8"), _context(connection, secret_id, 1))
    db.add(HunterMailSecret(
        id=secret_id, user_id=connection.user_id, connection_id=connection.id, kind=kind, version=1,
        status="current", **blob.columns(),
    ))


async def replace_secret(db: AsyncSession, connection: HunterMailConnection, kind: str, value: str) -> None:
    """Retire the current secret and seal its successor (a rotated refresh
    token). The caller commits."""
    await db.execute(
        update(HunterMailSecret)
        .where(
            HunterMailSecret.connection_id == connection.id,
            HunterMailSecret.user_id == connection.user_id,
            HunterMailSecret.status == "current",
        )
        .values(status="retired", retired_at=utcnow())
        .execution_options(synchronize_session=False)
    )
    await _store_secret(db, connection, kind, value)


def status_out(connection: Optional[HunterMailConnection]) -> MailStatusOut:
    microsoft = connection is not None and connection.provider == "ms_graph_oauth"
    return MailStatusOut(
        connected=connection is not None and connection.state == "active",
        provider=connection.provider if connection else None,
        address=connection.address if connection else None,
        state=connection.state if connection else None,
        inbound_address=connection.inbound_address if connection else None,
        scopes_granted=connection.scopes_granted if connection else None,
        last_sync_at=connection.last_sync_at if connection else None,
        last_success_at=connection.last_success_at if connection else None,
        last_error_code=connection.last_error_code if connection else None,
        providers_available={
            "google": bool(settings.GOOGLE_OAUTH_CLIENT_ID and settings.GOOGLE_OAUTH_CLIENT_SECRET),
            "imap": True,
            "forward": bool(settings.HUNTER_INBOUND_MAIL_DOMAIN),
            "ms_graph_oauth": microsoft_configured(),
        },
        imap_allowed_hosts=list(settings.HUNTER_IMAP_ALLOWED_HOSTS),
        operator_access_notice=OPERATOR_ACCESS_NOTICE,
        # Additive (R75): whether disconnecting also ends the grant at the
        # provider. Only Google's can be revoked from here.
        provider_revoked_on_disconnect=(
            connection.provider == "gmail_oauth" if connection is not None and connection.provider.endswith("_oauth")
            else None
        ),
        disconnect_notice=MICROSOFT_DISCONNECT_NOTICE if microsoft else None,
    )


async def get_status(db: AsyncSession, user: User) -> MailStatusOut:
    return status_out(await _connection(db, user.id))


async def _fresh_connection(db: AsyncSession, user_id, provider: str) -> HunterMailConnection:
    """One mailbox per user (v1): connecting another replaces the old one."""
    await disconnect(db, user_id, reason="replaced")
    connection = HunterMailConnection(
        id=uuid.uuid4(), user_id=user_id, provider=provider, state="pending",
        backfill_from=utcnow() - timedelta(days=30),
    )
    db.add(connection)
    await db.flush()
    return connection


# --- Gmail OAuth ------------------------------------------------------------------------


async def google_start(db: AsyncSession, user: User, response: Response) -> GoogleStartOut:
    if not (settings.GOOGLE_OAUTH_CLIENT_ID and settings.GOOGLE_OAUTH_CLIENT_SECRET):
        raise unavailable("gmail_not_configured")
    _sealer()
    state = secrets.token_urlsafe(32)
    txn = secrets.token_urlsafe(32)
    db.add(OneTimeToken(
        user_id=user.id, jti=_binding(state, txn), purpose=OAUTH_STATE_PURPOSE, expires_at=utcnow() + STATE_TTL,
    ))
    await db.commit()
    response.set_cookie(
        COOKIE_NAME, txn, max_age=int(STATE_TTL.total_seconds()), httponly=True, secure=True,
        samesite="lax", path=cookie_path(),
    )
    params = {
        "client_id": settings.GOOGLE_OAUTH_CLIENT_ID,
        "redirect_uri": settings.HUNTER_GOOGLE_REDIRECT_URI,
        "response_type": "code",
        "scope": GOOGLE_SCOPE,
        "state": state,
        "access_type": "offline",
        "prompt": "consent",
        "include_granted_scopes": "false",
        "code_challenge": _challenge(_verifier(state, txn)),
        "code_challenge_method": "S256",
        "login_hint": user.email,
    }
    return GoogleStartOut(auth_url=f"{GOOGLE_AUTH_URL}?{urlencode(params)}")


def _back(result: str, reason: Optional[str] = None) -> RedirectResponse:
    """Back to the app. Both providers' transaction cookies are cleared, each
    on its own path: either is single-use, and a browser has one sign-in in
    flight at a time."""
    query = {"mail": result}
    if reason:
        query["reason"] = reason
    response = RedirectResponse(f"{settings.HUNTER_APP_URL}?{urlencode(query)}", status_code=status.HTTP_303_SEE_OTHER)
    response.delete_cookie(COOKIE_NAME, path=cookie_path(), secure=True, httponly=True, samesite="lax")
    response.delete_cookie(
        MICROSOFT_COOKIE_NAME, path=microsoft_cookie_path(), secure=True, httponly=True, samesite="lax"
    )
    response.headers["Cache-Control"] = "no-store"
    return response


async def _burn_state(db: AsyncSession, state: str, txn: str, purpose: str, now) -> Optional[OneTimeToken]:
    """The flow's state row, marked used, or None when it is unknown, used,
    expired, or another request burned it first."""
    token_row = (
        await db.execute(
            select(OneTimeToken).where(OneTimeToken.jti == _binding(state, txn), OneTimeToken.purpose == purpose)
        )
    ).scalar_one_or_none()
    if token_row is None or token_row.used_at is not None or as_utc(token_row.expires_at) <= now:
        return None
    burned = await db.execute(
        update(OneTimeToken)
        .where(OneTimeToken.id == token_row.id, OneTimeToken.used_at.is_(None))
        .values(used_at=now)
        .execution_options(synchronize_session=False)
    )
    await db.commit()
    return token_row if burned.rowcount == 1 else None


def _id_token_claims(id_token: str) -> dict:
    """The id_token's claims. Its signature is not checked: it came straight
    from Google's token endpoint over TLS, which OpenID Connect Core §3.1.3.7
    accepts in place of a signature check for exactly this flow."""
    try:
        payload = id_token.split(".")[1]
        claims = json.loads(base64.urlsafe_b64decode(payload + "=" * (-len(payload) % 4)))
    except (IndexError, ValueError):
        return {}
    return claims if isinstance(claims, dict) else {}


async def _revoke_google(token: str) -> bool:
    try:
        async with _client() as client:
            response = await client.post(GOOGLE_REVOKE_URL, data={"token": token})
        return response.status_code == 200
    except httpx.HTTPError:
        return False


async def google_callback(
    db: AsyncSession, request: Request, code: Optional[str], state: Optional[str], error: Optional[str]
) -> RedirectResponse:
    txn = request.cookies.get(COOKIE_NAME)
    if not txn or not state:
        return _back("error", "missing_state")
    now = utcnow()
    token_row = await _burn_state(db, state, txn, OAUTH_STATE_PURPOSE, now)
    if token_row is None:
        return _back("error", "invalid_state")
    if error or not code:
        return _back("error", "denied")

    user = await db.get(User, token_row.user_id)
    if user is None or not user.is_active or not has_permission(user, Permission.HUNTER):
        return _back("error", "not_permitted")

    try:
        async with _client() as client:
            exchange = await client.post(
                GOOGLE_TOKEN_URL,
                data={
                    "code": code,
                    "client_id": settings.GOOGLE_OAUTH_CLIENT_ID,
                    "client_secret": settings.GOOGLE_OAUTH_CLIENT_SECRET,
                    "redirect_uri": settings.HUNTER_GOOGLE_REDIRECT_URI,
                    "grant_type": "authorization_code",
                    "code_verifier": _verifier(state, txn),
                },
            )
    except httpx.HTTPError:
        return _back("error", "token_exchange_failed")
    if exchange.status_code != 200:
        return _back("error", "token_exchange_failed")
    try:
        tokens = exchange.json()
    except ValueError:
        tokens = None
    if not isinstance(tokens, dict):
        return _back("error", "token_exchange_failed")
    refresh_token = tokens.get("refresh_token") if isinstance(tokens.get("refresh_token"), str) else None
    access_token = tokens.get("access_token") if isinstance(tokens.get("access_token"), str) else None
    for token in (refresh_token, access_token):
        if token:
            register_secret(token)
    # Revoking either token ends the whole grant at Google; every refusal
    # below does, so a grant Hunter will not keep does not outlive the flow.
    grant = refresh_token or access_token

    claims = _id_token_claims(str(tokens.get("id_token") or ""))
    try:
        expires_at = float(claims.get("exp") or 0)
    except (TypeError, ValueError):
        expires_at = 0.0
    profile = (await db.execute(select(HunterProfile).where(HunterProfile.user_id == user.id))).scalar_one_or_none()
    allowed_addresses = {user.email.lower()} | ({profile.contact_email.lower()} if profile else set())
    email = str(claims.get("email") or "").lower()
    if (
        claims.get("iss") not in GOOGLE_ISSUERS
        or claims.get("aud") != settings.GOOGLE_OAUTH_CLIENT_ID
        or claims.get("email_verified") is not True
        or expires_at <= now.timestamp()
        or email not in allowed_addresses
    ):
        if grant:
            await _revoke_google(grant)
        return _back("error", "email_mismatch")
    granted = set(str(tokens.get("scope") or "").split())
    if GMAIL_READONLY not in granted or not granted <= GRANTED_SCOPES:
        if grant:
            await _revoke_google(grant)
        return _back("error", "scope_mismatch")
    if not refresh_token:
        if grant:
            await _revoke_google(grant)
        return _back("error", "no_refresh_token")

    connection = await _fresh_connection(db, user.id, "gmail_oauth")
    connection.address = email
    connection.scopes_granted = " ".join(sorted(granted))
    connection.state = "active"
    await _store_secret(db, connection, "refresh_token", refresh_token)
    write_audit(db, user.id, "hunter.mail.connected", request, {"provider": "gmail_oauth"})
    await db.commit()
    return _back("connected")


# --- Microsoft Graph OAuth (R75) ---------------------------------------------------------


async def microsoft_start(db: AsyncSession, user: User, response: Response) -> MicrosoftStartOut:
    if not microsoft_configured():
        raise unavailable("microsoft_not_configured")
    _sealer()
    state = secrets.token_urlsafe(32)
    txn = secrets.token_urlsafe(32)
    db.add(OneTimeToken(
        user_id=user.id, jti=_binding(state, txn), purpose=MICROSOFT_STATE_PURPOSE, expires_at=utcnow() + STATE_TTL,
    ))
    await db.commit()
    response.set_cookie(
        MICROSOFT_COOKIE_NAME, txn, max_age=int(STATE_TTL.total_seconds()), httponly=True, secure=True,
        samesite="lax", path=microsoft_cookie_path(),
    )
    params = {
        "client_id": settings.MICROSOFT_OAUTH_CLIENT_ID,
        "redirect_uri": settings.HUNTER_MS_REDIRECT_URI,
        "response_type": "code",
        "response_mode": "query",
        "scope": MICROSOFT_SCOPE,
        "state": state,
        "prompt": "select_account",
        "code_challenge": _challenge(_verifier(state, txn)),
        "code_challenge_method": "S256",
        "login_hint": user.email,
    }
    return MicrosoftStartOut(auth_url=f"{microsoft_url('authorize')}?{urlencode(params)}")


def _microsoft_scopes(granted: str) -> set[str]:
    prefix = "https://graph.microsoft.com/"
    return {scope.lower()[len(prefix):] if scope.lower().startswith(prefix) else scope.lower()
            for scope in granted.split()}


def _microsoft_claims_ok(claims: dict, now, allowed_addresses: set[str]) -> Optional[str]:
    """The id_token's address when issuer, audience, expiry and address all
    hold, else None. The issuer must be the v2 issuer of the token's own
    tenant: with the `common` authority any tenant may answer, so the tenant
    is read from the token and the issuer checked against it."""
    tenant = claims.get("tid")
    try:
        expires_at = float(claims.get("exp") or 0)
    except (TypeError, ValueError):
        expires_at = 0.0
    email = str(claims.get("email") or claims.get("preferred_username") or "").strip().lower()
    if (
        not isinstance(tenant, str)
        or not _TENANT_ID.match(tenant.lower())
        or claims.get("iss") != f"{MICROSOFT_LOGIN}/{tenant}/v2.0"
        or claims.get("aud") != settings.MICROSOFT_OAUTH_CLIENT_ID
        or expires_at <= now.timestamp()
        or email not in allowed_addresses
    ):
        return None
    return email


async def microsoft_callback(
    db: AsyncSession, request: Request, code: Optional[str], state: Optional[str], error: Optional[str]
) -> RedirectResponse:
    """The second Hunter route without a bearer token: bound by the
    transaction cookie, the single-use state, the PKCE verifier and the
    id_token's address, exactly as `google_callback`. Microsoft cannot revoke
    a refused grant's refresh token from here, so a refusal simply keeps
    nothing."""
    txn = request.cookies.get(MICROSOFT_COOKIE_NAME)
    if not txn or not state:
        return _back("error", "missing_state")
    now = utcnow()
    token_row = await _burn_state(db, state, txn, MICROSOFT_STATE_PURPOSE, now)
    if token_row is None:
        return _back("error", "invalid_state")
    if error or not code:
        return _back("error", "denied")

    user = await db.get(User, token_row.user_id)
    if user is None or not user.is_active or not has_permission(user, Permission.HUNTER):
        return _back("error", "not_permitted")
    if not microsoft_configured():
        return _back("error", "token_exchange_failed")

    try:
        async with _client() as client:
            exchange = await client.post(
                microsoft_url("token"),
                data={
                    "code": code,
                    "client_id": settings.MICROSOFT_OAUTH_CLIENT_ID,
                    "client_secret": settings.MICROSOFT_OAUTH_CLIENT_SECRET,
                    "redirect_uri": settings.HUNTER_MS_REDIRECT_URI,
                    "grant_type": "authorization_code",
                    "scope": MICROSOFT_SCOPE,
                    "code_verifier": _verifier(state, txn),
                },
            )
    except httpx.HTTPError:
        return _back("error", "token_exchange_failed")
    if exchange.status_code != 200:
        return _back("error", "token_exchange_failed")
    try:
        tokens = exchange.json()
    except ValueError:
        tokens = None
    if not isinstance(tokens, dict):
        return _back("error", "token_exchange_failed")
    refresh_token = tokens.get("refresh_token") if isinstance(tokens.get("refresh_token"), str) else None
    for token in (refresh_token, tokens.get("access_token")):
        if isinstance(token, str) and token:
            register_secret(token)

    profile = (await db.execute(select(HunterProfile).where(HunterProfile.user_id == user.id))).scalar_one_or_none()
    allowed_addresses = {user.email.lower()} | ({profile.contact_email.lower()} if profile else set())
    email = _microsoft_claims_ok(_id_token_claims(str(tokens.get("id_token") or "")), now, allowed_addresses)
    if email is None:
        return _back("error", "email_mismatch")
    granted = _microsoft_scopes(str(tokens.get("scope") or ""))
    if "mail.read" not in granted or not granted <= MICROSOFT_GRANTED_SCOPES:
        return _back("error", "scope_mismatch")
    if not refresh_token:
        return _back("error", "no_refresh_token")

    connection = await _fresh_connection(db, user.id, "ms_graph_oauth")
    connection.address = email
    connection.scopes_granted = " ".join(sorted(granted))[:500]
    connection.state = "active"
    await _store_secret(db, connection, "refresh_token", refresh_token)
    write_audit(db, user.id, "hunter.mail.connected", request, {"provider": "ms_graph_oauth"})
    await db.commit()
    return _back("connected")


# --- IMAP and forward-only --------------------------------------------------------------


def _imap_probe(host: str, port: int, username: str, password: str) -> None:
    """Log in and open INBOX read-only - `select(readonly=True)` sends EXAMINE,
    so even a buggy later step cannot flag, move or delete anything."""
    connection = imaplib.IMAP4_SSL(host, port, ssl_context=ssl.create_default_context(), timeout=IMAP_TIMEOUT_SECONDS)
    try:
        connection.login(username, password)
        kind, _ = connection.select("INBOX", readonly=True)
        if kind != "OK":
            raise imaplib.IMAP4.error("INBOX could not be opened")
    finally:
        try:
            connection.logout()
        except Exception:  # noqa: BLE001 - logout after a failure may itself fail
            pass


async def connect_imap(db: AsyncSession, user: User, data: ImapIn, request: Optional[Request] = None) -> MailStatusOut:
    host = data.host.strip().lower().rstrip(".")
    if host not in settings.HUNTER_IMAP_ALLOWED_HOSTS:
        raise unprocessable("imap_host_not_allowed")
    if data.port != IMAP_PORT:
        raise unprocessable("imap_port_not_allowed")
    _sealer()
    register_secret(data.app_password)
    try:
        await asyncio.to_thread(_imap_probe, host, data.port, data.username, data.app_password)
    except (imaplib.IMAP4.error, OSError, ssl.SSLError) as exc:
        logger.info("hunter_imap_connect_failed", host=host, error=type(exc).__name__)
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="imap_login_failed") from None
    connection = await _fresh_connection(db, user.id, "imap_app_password")
    connection.address = data.username
    connection.imap_host = host
    connection.imap_port = data.port
    connection.state = "active"
    await _store_secret(db, connection, "app_password", data.app_password)
    write_audit(db, user.id, "hunter.mail.connected", request, {"provider": "imap_app_password", "host": host})
    await db.commit()
    return status_out(connection)


def _alias() -> str:
    return "u-" + base64.b32encode(secrets.token_bytes(10)).decode("ascii").lower()[:10]


async def issue_forward(db: AsyncSession, user: User, request: Optional[Request] = None) -> ForwardOut:
    domain = settings.HUNTER_INBOUND_MAIL_DOMAIN
    if not domain:
        raise unavailable("forwarding_not_configured")
    connection = await _fresh_connection(db, user.id, "forward_inbound")
    connection.inbound_address = f"{_alias()}@{domain}"
    connection.state = "active"
    write_audit(db, user.id, "hunter.mail.connected", request, {"provider": "forward_inbound"})
    await db.commit()
    return ForwardOut(inbound_address=connection.inbound_address)


# --- disconnect ---------------------------------------------------------------------------


async def disconnect(db: AsyncSession, user_id, *, reason: str = "user", request: Optional[Request] = None) -> bool:
    """Revoke at the provider where possible, then forget the connection.

    The caller commits. Messages already matched to applications stay, with
    their connection reference cleared (the composite FK is NO ACTION).
    """
    connection = await _connection(db, user_id)
    if connection is None:
        return False
    if connection.provider == "gmail_oauth":
        try:
            token = await current_secret(db, connection)
        except Exception as exc:  # noqa: BLE001 - an unreadable secret must not block a disconnect
            logger.warning("hunter_mail_secret_unreadable", user_id=str(user_id), error=type(exc).__name__)
            token = None
        if token and not await _revoke_google(token):
            logger.warning("hunter_gmail_revoke_failed", user_id=str(user_id))
    await db.execute(
        update(HunterMailMessage)
        .where(HunterMailMessage.user_id == user_id, HunterMailMessage.connection_id == connection.id)
        .values(connection_id=None)
        .execution_options(synchronize_session=False)
    )
    await db.execute(
        delete(HunterMailSecret)
        .where(HunterMailSecret.user_id == user_id, HunterMailSecret.connection_id == connection.id)
        .execution_options(synchronize_session=False)
    )
    await db.delete(connection)
    await db.flush()
    details = {"provider": connection.provider, "reason": reason}
    if connection.provider == "ms_graph_oauth":
        # No per-app revoke at Microsoft; the status's notice tells the user.
        details["provider_revoked"] = False
    write_audit(db, user_id, "hunter.mail.disconnected", request, details)
    return True
