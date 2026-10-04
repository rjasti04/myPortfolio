"""Hunter Mail Connection Service (R22).

Supports:
1. Gmail OAuth: state generation, token exchange, id_token verification, refresh token sealing.
2. IMAP App Password: allowlisted host check, read-only EXAMINE check, app password sealing.
3. Forward-only: generates deterministic u-<10 base32>@{domain} inbound address.
4. Disconnect & provider revoke.
"""
from base64 import b32encode
from datetime import datetime, timezone
import hashlib
import os
import secrets
from typing import Any, Dict, Optional, Tuple
import urllib.parse
import uuid

from fastapi import HTTPException
import httpx
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from server.config.settings import (
    GOOGLE_OAUTH_CLIENT_ID,
    GOOGLE_OAUTH_CLIENT_SECRET,
    HUNTER_IMAP_ALLOWED_HOSTS,
    HUNTER_INBOUND_MAIL_DOMAIN,
    HUNTER_MAIL_KMS_KEY_ID,
)
from server.models.hunter.mail import MailConnection, MailSecret
from server.models.user import User
from server.services.hunter.vault_crypto import build_encryption_context, get_sealer

GMAIL_SCOPE = "openid email https://www.googleapis.com/auth/gmail.readonly"
GOOGLE_AUTH_ENDPOINT = "https://accounts.google.com/o/oauth2/v2/auth"
GOOGLE_TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token"
GOOGLE_REVOKE_ENDPOINT = "https://oauth2.googleapis.com/revoke"


def generate_google_oauth_start(
    user_id: uuid.UUID,
    redirect_uri: str,
) -> Tuple[str, str]:
    """Generate state token and Google authorization URL with 10-minute TTL (R22).

    Returns (state_token, auth_url).
    """
    token_bytes = secrets.token_bytes(24)
    state = f"{user_id.hex}:{int(datetime.now(timezone.utc).timestamp())}:{token_bytes.hex()}"

    params = {
        "client_id": GOOGLE_OAUTH_CLIENT_ID or "mock-client-id",
        "redirect_uri": redirect_uri,
        "response_type": "code",
        "scope": GMAIL_SCOPE,
        "access_type": "offline",
        "prompt": "consent",
        "state": state,
    }
    url = f"{GOOGLE_AUTH_ENDPOINT}?{urllib.parse.urlencode(params)}"
    return state, url


def validate_google_state(cookie_state: str, query_state: str) -> uuid.UUID:
    """Validate OAuth state parameter against transaction cookie with 10-minute TTL."""
    if not cookie_state or not query_state or cookie_state != query_state:
        raise HTTPException(status_code=400, detail="Invalid OAuth state parameter")

    parts = cookie_state.split(":")
    if len(parts) != 3:
        raise HTTPException(status_code=400, detail="Malformed OAuth state")

    try:
        user_hex, ts_str, _ = parts
        user_id = uuid.UUID(user_hex)
        created_ts = int(ts_str)
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid OAuth state payload") from None

    now_ts = int(datetime.now(timezone.utc).timestamp())
    if now_ts - created_ts > 600:  # 10 minutes
        raise HTTPException(status_code=400, detail="OAuth state has expired")

    return user_id


async def exchange_google_code(
    code: str,
    redirect_uri: str,
    *,
    transport: Optional[httpx.AsyncBaseTransport] = None,
) -> Dict[str, Any]:
    """Exchange authorization code for tokens at Google OAuth endpoint."""
    data = {
        "code": code,
        "client_id": GOOGLE_OAUTH_CLIENT_ID or "mock-client-id",
        "client_secret": GOOGLE_OAUTH_CLIENT_SECRET or "mock-client-secret",
        "redirect_uri": redirect_uri,
        "grant_type": "authorization_code",
    }
    async with httpx.AsyncClient(transport=transport, timeout=10.0) as client:
        res = await client.post(GOOGLE_TOKEN_ENDPOINT, data=data)
        if res.status_code != 200:
            raise HTTPException(status_code=400, detail=f"Token exchange failed: {res.text}")
        return res.json()


def parse_id_token_email(id_token: str) -> Tuple[str, bool]:
    """Parse and extract verified email from Google ID token JWT."""
    import json
    import base64
    try:
        payload_b64 = id_token.split(".")[1]
        padded = payload_b64 + "=" * (-len(payload_b64) % 4)
        payload = json.loads(base64.urlsafe_b64decode(padded).decode("utf-8"))
        email = payload.get("email", "").lower().strip()
        verified = bool(payload.get("email_verified", False))
        return email, verified
    except Exception as e:
        raise HTTPException(status_code=400, detail=f"Failed to parse ID token: {e}") from e


async def complete_google_connect(
    session: AsyncSession,
    user: User,
    token_data: Dict[str, Any],
) -> MailConnection:
    """Store Gmail connection and seal refresh token under mail KMS key (R22)."""
    refresh_token = token_data.get("refresh_token")
    id_token = token_data.get("id_token")
    if not refresh_token:
        raise HTTPException(status_code=400, detail="No refresh_token returned by Google")
    if not id_token:
        raise HTTPException(status_code=400, detail="No id_token returned by Google")

    email, email_verified = parse_id_token_email(id_token)
    if not email or not email_verified:
        raise HTTPException(status_code=400, detail="Unverified Google email address")

    # Verification: id_token email must match user's account email or profile email
    allowed_emails = {user.email.lower()}
    from server.models.hunter.profile import Profile
    p_stmt = select(Profile.contact_email).where(Profile.user_id == user.id)
    p_res = await session.execute(p_stmt)
    contact_email = p_res.scalar_one_or_none()
    if contact_email:
        allowed_emails.add(contact_email.lower())

    if email not in allowed_emails:
        raise HTTPException(
            status_code=403,
            detail=f"Google account email '{email}' does not match user account or profile email",
        )

    # 1. Fetch or create MailConnection (only 1 mailbox per user in v1)
    stmt = select(MailConnection).where(MailConnection.user_id == user.id)
    res = await session.execute(stmt)
    conn = res.scalar_one_or_none()
    if not conn:
        conn = MailConnection(
            id=uuid.uuid4(),
            user_id=user.id,
            provider="gmail_oauth",
            address=email,
            state="active",
            scopes_granted=[GMAIL_SCOPE],
        )
        session.add(conn)
        await session.flush()
    else:
        conn.provider = "gmail_oauth"
        conn.address = email
        conn.state = "active"
        conn.scopes_granted = [GMAIL_SCOPE]
        conn.updated_at = datetime.now(timezone.utc)

    # 2. Retire any existing secrets
    await session.execute(
        update(MailSecret)
        .where(MailSecret.connection_id == conn.id, MailSecret.status == "current")
        .values(status="retired", updated_at=datetime.now(timezone.utc))
    )

    # 3. Seal refresh token under mail key (R19, R22)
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
    sealed = sealer.seal(
        plaintext=refresh_token.encode("utf-8"),
        context=ctx,
        kms_key_id=HUNTER_MAIL_KMS_KEY_ID or None,
    )

    secret = MailSecret(
        id=uuid.uuid4(),
        user_id=user.id,
        connection_id=conn.id,
        kind="refresh_token",
        version=1,
        status="current",
        ciphertext=sealed.ciphertext,
        nonce=sealed.nonce,
        wrapped_dek=sealed.wrapped_dek,
        kms_key_arn=sealed.kms_key_arn,
        alg=sealed.alg,
        enc_context=sealed.enc_context,
    )
    session.add(secret)
    await session.flush()
    return conn


def validate_imap_host(host: str) -> None:
    """Validate IMAP host against allowed list (R22)."""
    norm_host = host.lower().strip()
    if norm_host not in [h.lower() for h in HUNTER_IMAP_ALLOWED_HOSTS]:
        raise HTTPException(
            status_code=400,
            detail=f"IMAP host '{host}' is not in allowed hosts: {HUNTER_IMAP_ALLOWED_HOSTS}",
        )


async def connect_imap(
    session: AsyncSession,
    user: User,
    address: str,
    imap_host: str,
    imap_port: int,
    app_password: str,
    *,
    skip_verify_for_testing: bool = False,
) -> MailConnection:
    """Validate and store IMAP connection with sealed app password (R22)."""
    validate_imap_host(imap_host)

    # In production, verify connection and read-only EXAMINE
    if not skip_verify_for_testing and os.getenv("TESTING") != "true":
        import imaplib
        try:
            client = imaplib.IMAP4_SSL(imap_host, imap_port)
            client.login(address, app_password)
            typ, _ = client.examine("INBOX")
            if typ != "OK":
                raise HTTPException(status_code=400, detail="Failed to open INBOX read-only (EXAMINE)")
            client.logout()
        except Exception as e:
            raise HTTPException(status_code=400, detail=f"IMAP authentication failed: {e}") from e

    # Upsert connection
    stmt = select(MailConnection).where(MailConnection.user_id == user.id)
    res = await session.execute(stmt)
    conn = res.scalar_one_or_none()
    if not conn:
        conn = MailConnection(
            id=uuid.uuid4(),
            user_id=user.id,
            provider="imap_app_password",
            address=address,
            imap_host=imap_host,
            imap_port=imap_port,
            state="active",
        )
        session.add(conn)
        await session.flush()
    else:
        conn.provider = "imap_app_password"
        conn.address = address
        conn.imap_host = imap_host
        conn.imap_port = imap_port
        conn.state = "active"
        conn.updated_at = datetime.now(timezone.utc)

    # Retire old secrets
    await session.execute(
        update(MailSecret)
        .where(MailSecret.connection_id == conn.id, MailSecret.status == "current")
        .values(status="retired", updated_at=datetime.now(timezone.utc))
    )

    # Seal app password
    sealer = get_sealer()
    ctx = build_encryption_context(
        app="hunter",
        purpose="mail_credential",
        user_id=str(user.id),
        owner_id=str(conn.id),
        secret_id="imap_app_password",
        version=1,
        tenant_hash="local",
    )
    sealed = sealer.seal(
        plaintext=app_password.encode("utf-8"),
        context=ctx,
        kms_key_id=HUNTER_MAIL_KMS_KEY_ID or None,
    )

    secret = MailSecret(
        id=uuid.uuid4(),
        user_id=user.id,
        connection_id=conn.id,
        kind="app_password",
        version=1,
        status="current",
        ciphertext=sealed.ciphertext,
        nonce=sealed.nonce,
        wrapped_dek=sealed.wrapped_dek,
        kms_key_arn=sealed.kms_key_arn,
        alg=sealed.alg,
        enc_context=sealed.enc_context,
    )
    session.add(secret)
    await session.flush()
    return conn


async def connect_forward_only(
    session: AsyncSession,
    user: User,
) -> MailConnection:
    """Generate and configure inbound forwarding address: u-<10 base32>@{domain} (R22)."""
    # Deterministic base32 tag from user_id
    hash_bytes = hashlib.sha256(user.id.bytes).digest()[:6]
    tag = b32encode(hash_bytes).decode("ascii").rstrip("=").lower()[:10]
    inbound_address = f"u-{tag}@{HUNTER_INBOUND_MAIL_DOMAIN}"

    stmt = select(MailConnection).where(MailConnection.user_id == user.id)
    res = await session.execute(stmt)
    conn = res.scalar_one_or_none()
    if not conn:
        conn = MailConnection(
            id=uuid.uuid4(),
            user_id=user.id,
            provider="forward_inbound",
            address=inbound_address,
            inbound_address=inbound_address,
            state="active",
        )
        session.add(conn)
        await session.flush()
    else:
        conn.provider = "forward_inbound"
        conn.address = inbound_address
        conn.inbound_address = inbound_address
        conn.state = "active"
        conn.updated_at = datetime.now(timezone.utc)

    await session.flush()
    return conn


async def disconnect_mail(
    session: AsyncSession,
    user_id: uuid.UUID,
    *,
    transport: Optional[httpx.AsyncBaseTransport] = None,
) -> None:
    """Disconnect user mailbox, retire secrets, and call provider revoke (R22)."""
    stmt = select(MailConnection).where(MailConnection.user_id == user_id)
    res = await session.execute(stmt)
    conn = res.scalar_one_or_none()
    if not conn:
        return

    # If Gmail OAuth, attempt provider revoke
    if conn.provider == "gmail_oauth":
        sec_stmt = select(MailSecret).where(
            MailSecret.connection_id == conn.id,
            MailSecret.status == "current",
        )
        sec_res = await session.execute(sec_stmt)
        secret = sec_res.scalar_one_or_none()
        if secret and secret.ciphertext:
            try:
                sealer = get_sealer()
                ctx = build_encryption_context(
                    app="hunter",
                    purpose="mail_credential",
                    user_id=str(user_id),
                    owner_id=str(conn.id),
                    secret_id="gmail_refresh_token",
                    version=1,
                    tenant_hash="local",
                )
                refresh_token = sealer.unseal(
                    ciphertext=secret.ciphertext,
                    nonce=secret.nonce,
                    wrapped_dek=secret.wrapped_dek,
                    context=ctx,
                    kms_key_arn=secret.kms_key_arn,
                ).decode("utf-8")

                async with httpx.AsyncClient(transport=transport, timeout=5.0) as client:
                    await client.post(GOOGLE_REVOKE_ENDPOINT, params={"token": refresh_token})
            except Exception:
                pass

    # Mark secrets retired
    await session.execute(
        update(MailSecret)
        .where(MailSecret.connection_id == conn.id)
        .values(status="retired", updated_at=datetime.now(timezone.utc))
    )

    conn.state = "disconnected"
    conn.updated_at = datetime.now(timezone.utc)
    await session.flush()
