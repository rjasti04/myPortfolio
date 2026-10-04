"""Vault service for Hunter portal credentials (R21).

Handles credential creation, helper-generation, breach checking via HIBP,
secure reveal with single-use step-up and audit logging, CSV export in Bitwarden format
with formula-injection prevention, and account forgetting (tombstoning).
"""

from __future__ import annotations

import csv
from datetime import datetime, timedelta, timezone
import hashlib
import io
import secrets
import string
from typing import Any, Optional
import urllib.parse
import uuid

from fastapi import BackgroundTasks, HTTPException, status
from sqlalchemy import delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession
import structlog

from server.models.audit_event import AuditEvent
from server.models.hunter.portal import PortalAccount, PortalSecret
from server.models.user import User
from server.schemas.hunter import PortalAccountCreateIn, RevealOut
from server.services.hibp_service import check_password_breached
from server.services.hunter.vault_crypto import (
    build_encryption_context,
    seal_secret,
    unseal_secret,
)
from server.services.notification_service import send_security_notification_email

logger = structlog.get_logger(__name__)

SYMBOLS = "!@#$%*-_"
ALLOWED_CHAR_POOL = string.ascii_letters + string.digits + SYMBOLS
CSV_FORMULA_PREFIXES = ("=", "+", "-", "@", "\t", "\r")


def generate_secure_password(length: int = 20) -> str:
    """Generates a secure password meeting R21 criteria.

    - 20 characters total
    - Starts with an ASCII letter
    - Contains at least 1 uppercase, 1 lowercase, 1 digit, and 1 symbol from `!@#$%*-_`
    """
    if length < 5:
        raise ValueError("Password length must be at least 5 to satisfy requirements")

    # 1. First character must be a letter
    first_char = secrets.choice(string.ascii_letters)

    # 2. Required character types for the remaining positions
    required_chars = [
        secrets.choice(string.ascii_uppercase),
        secrets.choice(string.ascii_lowercase),
        secrets.choice(string.digits),
        secrets.choice(SYMBOLS),
    ]

    # 3. Fill the remaining positions from the full character pool
    remaining_length = length - 1 - len(required_chars)
    fill_chars = [secrets.choice(ALLOWED_CHAR_POOL) for _ in range(remaining_length)]

    # 4. Shuffle the tail characters so positions of required types are unpredictable
    tail = required_chars + fill_chars
    secrets.SystemRandom().shuffle(tail)

    return first_char + "".join(tail)


def sanitize_csv_cell(value: Any) -> str:
    """Prevents spreadsheet formula injection on non-password cells (R21).

    Any cell starting with `= + - @ \\t \\r` is prefixed with `'`.
    """
    if value is None:
        return ""
    val_str = str(value)
    if val_str and val_str[0] in CSV_FORMULA_PREFIXES:
        return "'" + val_str
    return val_str


def _derive_tenant_hash(account: PortalAccount) -> str:
    """Derives stable 16-hex tenant hash for encryption context binding."""
    source = account.tenant_id or account.tenant_host or account.portal_key or "default"
    return hashlib.sha256(source.encode("utf-8")).hexdigest()[:16]


def _derive_portal_key(vendor: str, login_url: str) -> str:
    """Derives default portal key when not explicitly supplied."""
    parsed = urllib.parse.urlsplit(login_url)
    host = parsed.netloc.lower() or "unknown"
    return f"{vendor}:{host}"[:512]


async def create_or_import_account(
    db: AsyncSession,
    current_user: User,
    data: PortalAccountCreateIn,
) -> tuple[PortalAccount, str]:
    """Creates a portal account and seals its password (R21).

    If origin is user_created_with_generated_password, generates a compliant password.
    If origin is user_imported, screens the password via HIBP range API.
    """
    now = datetime.now(timezone.utc)
    portal_key = data.portal_key or _derive_portal_key(data.vendor, data.login_url)

    # Check for existing account with the same user_id and portal_key
    existing_res = await db.execute(
        select(PortalAccount).where(
            PortalAccount.user_id == current_user.id,
            PortalAccount.portal_key == portal_key,
        )
    )
    existing_account = existing_res.scalars().first()
    if existing_account and existing_account.state != "purged":
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Portal account already exists for {portal_key}",
        )

    # Determine password and rotation recommendation
    rotation_recommended = False
    if data.origin == "user_created_with_generated_password":
        password = generate_secure_password()
    elif data.origin in ("user_imported", "bot_created"):
        if not data.password:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Password is required for imported credentials",
            )
        password = data.password
        if data.origin == "user_imported":
            try:
                breached = await check_password_breached(password)
                if breached:
                    rotation_recommended = True
            except Exception as exc:
                logger.warning("hibp_check_skipped", error=str(exc))
    else:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Unsupported origin {data.origin}",
        )

    # Reuse purged account row if exists or create new
    account_id = existing_account.id if existing_account else uuid.uuid4()
    account = existing_account or PortalAccount(
        id=account_id,
        user_id=current_user.id,
    )
    account.vendor = data.vendor
    account.company_name = data.company_name
    account.login_url = data.login_url
    account.portal_key = portal_key
    account.auth_kind = data.auth_kind
    account.login_email = data.login_email
    account.username = data.username
    account.origin = data.origin
    account.state = "active"
    account.bot_access_enabled = True
    account.status_checks_enabled = True
    account.purged_at = None
    account.details_used = {"rotation_recommended": rotation_recommended}

    db.add(account)
    await db.flush()

    # Seal the secret
    secret_id = uuid.uuid4()
    tenant_hash = _derive_tenant_hash(account)
    context = build_encryption_context(
        app="hunter",
        purpose="portal_secret",
        user_id=str(current_user.id),
        owner_id=str(account.id),
        secret_id=str(secret_id),
        version=1,
        tenant_hash=tenant_hash,
    )
    sealed_fields = seal_secret(password, context)

    secret = PortalSecret(
        id=secret_id,
        user_id=current_user.id,
        account_id=account.id,
        kind="password",
        label="primary",
        version=1,
        status="current",
        created_by="user",
        activated_at=now,
        **sealed_fields,
    )
    db.add(secret)
    await db.commit()
    await db.refresh(account)

    logger.info("portal_account_created", user_id=str(current_user.id), account_id=str(account.id))
    return account, password


async def list_accounts(db: AsyncSession, current_user: User) -> list[PortalAccount]:
    """Returns all non-purged portal accounts for the user."""
    result = await db.execute(
        select(PortalAccount)
        .where(
            PortalAccount.user_id == current_user.id,
            PortalAccount.state != "purged",
        )
        .order_by(PortalAccount.company_name.asc())
    )
    return list(result.scalars().all())


async def reveal_secret(
    db: AsyncSession,
    current_user: User,
    account_id: uuid.UUID,
    client_ip: Optional[str],
    user_agent: Optional[str],
    background_tasks: BackgroundTasks,
) -> RevealOut:
    """Reveals the decrypted password with rate limiting and audit logging (R21)."""
    now = datetime.now(timezone.utc)
    one_hour_ago = now - timedelta(hours=1)

    # Enforce 10 reveals per hour per user in DB
    reveal_count_res = await db.execute(
        select(func.count(AuditEvent.id)).where(
            AuditEvent.actor_user_id == current_user.id,
            AuditEvent.event_type == "hunter.vault.secret_revealed",
            AuditEvent.created_at >= one_hour_ago,
        )
    )
    recent_reveals = reveal_count_res.scalar() or 0
    if recent_reveals >= 10:
        logger.warning("reveal_rate_limit_exceeded", user_id=str(current_user.id), count=recent_reveals)
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail="Reveal rate limit exceeded (10 per hour)",
        )

    # Fetch account
    acc_res = await db.execute(
        select(PortalAccount).where(
            PortalAccount.id == account_id,
            PortalAccount.user_id == current_user.id,
            PortalAccount.state != "purged",
        )
    )
    account = acc_res.scalars().first()
    if not account:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Portal account not found",
        )

    # Fetch active secret
    sec_res = await db.execute(
        select(PortalSecret).where(
            PortalSecret.account_id == account.id,
            PortalSecret.user_id == current_user.id,
            PortalSecret.kind == "password",
            PortalSecret.status == "current",
        )
    )
    secret = sec_res.scalars().first()
    if not secret:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Secret not found",
        )

    # Reconstruct context
    tenant_hash = _derive_tenant_hash(account)
    context = build_encryption_context(
        app="hunter",
        purpose="portal_secret",
        user_id=str(current_user.id),
        owner_id=str(account.id),
        secret_id=str(secret.id),
        version=secret.version,
        tenant_hash=tenant_hash,
    )

    password = unseal_secret(secret, context)

    # Write audit event
    audit = AuditEvent(
        event_type="hunter.vault.secret_revealed",
        actor_user_id=current_user.id,
        subject_user_id=current_user.id,
        ip_address=client_ip,
        user_agent=user_agent,
        details={"account_id": str(account.id), "portal_key": account.portal_key},
    )
    db.add(audit)
    await db.commit()

    # Send security notification email
    if current_user.email:
        background_tasks.add_task(
            send_security_notification_email, current_user.email, str(current_user.id)
        )

    logger.info("secret_revealed", user_id=str(current_user.id), account_id=str(account.id))
    return RevealOut(
        login_url=account.login_url,
        login_email=account.login_email,
        username=account.username,
        password=password,
    )


async def export_vault_csv(db: AsyncSession, current_user: User) -> str:
    """Exports credentials in standard Bitwarden CSV format with formula injection protection (R21)."""
    accounts = await list_accounts(db, current_user)

    output = io.StringIO()
    writer = csv.writer(output, lineterminator="\n")

    # Bitwarden standard CSV header
    headers = [
        "folder",
        "favorite",
        "type",
        "name",
        "notes",
        "fields",
        "reprompt",
        "login_uri",
        "login_username",
        "login_password",
        "login_totp",
    ]
    writer.writerow(headers)

    for account in accounts:
        # Fetch current secret
        sec_res = await db.execute(
            select(PortalSecret).where(
                PortalSecret.account_id == account.id,
                PortalSecret.user_id == current_user.id,
                PortalSecret.kind == "password",
                PortalSecret.status == "current",
            )
        )
        secret = sec_res.scalars().first()
        if not secret:
            continue

        tenant_hash = _derive_tenant_hash(account)
        context = build_encryption_context(
            app="hunter",
            purpose="portal_secret",
            user_id=str(current_user.id),
            owner_id=str(account.id),
            secret_id=str(secret.id),
            version=secret.version,
            tenant_hash=tenant_hash,
        )
        try:
            password = unseal_secret(secret, context)
        except Exception as exc:
            logger.error("export_unseal_failed", account_id=str(account.id), error=str(exc))
            continue

        # Sanitize all non-password cells
        row = [
            sanitize_csv_cell(""),  # folder
            sanitize_csv_cell(""),  # favorite
            sanitize_csv_cell("login"),  # type
            sanitize_csv_cell(account.company_name or account.portal_key),  # name
            sanitize_csv_cell(""),  # notes
            sanitize_csv_cell(""),  # fields
            sanitize_csv_cell("0"),  # reprompt
            sanitize_csv_cell(account.login_url),  # login_uri
            sanitize_csv_cell(account.username or account.login_email),  # login_username
            password,  # login_password: NOT sanitized/prefixed (R21)
            sanitize_csv_cell(""),  # login_totp
        ]
        writer.writerow(row)

    return output.getvalue()


async def forget_account(
    db: AsyncSession,
    current_user: User,
    account_id: uuid.UUID,
) -> None:
    """Tombstones account and deletes all associated secrets (R21)."""
    acc_res = await db.execute(
        select(PortalAccount).where(
            PortalAccount.id == account_id,
            PortalAccount.user_id == current_user.id,
        )
    )
    account = acc_res.scalars().first()
    if not account or account.state == "purged":
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Portal account not found",
        )

    # Delete all secrets
    await db.execute(
        delete(PortalSecret).where(
            PortalSecret.account_id == account.id,
            PortalSecret.user_id == current_user.id,
        )
    )

    # Tombstone the account
    now = datetime.now(timezone.utc)
    account.state = "purged"
    account.purged_at = now
    account.bot_access_enabled = False
    account.status_checks_enabled = False
    account.login_email = ""
    account.username = None
    account.details_used = None

    await db.commit()
    logger.info("portal_account_forgotten", user_id=str(current_user.id), account_id=str(account_id))
