"""Unit tests for Hunter vault credential management and export (R21).

Covers:
- Password generation (20 chars, begins with letter, upper/lower/digit/symbol).
- HIBP breach check on imported credentials -> rotation_recommended.
- Reveal with audit logging, notification email, and 10/hour per-user limit.
- Bitwarden CSV export with formula injection prevention on non-password cells.
- Account forget / tombstoning and secret deletion.
"""

from contextlib import asynccontextmanager
from datetime import datetime, timezone
import string
import uuid
import pytest
from sqlalchemy import func, select

from server.auth import dependencies as auth_dependencies
from server.db.database import get_db
from server.main import app
from server.models.audit_event import AuditEvent
from server.models.hunter.portal import PortalAccount, PortalSecret
from server.models.user import User
from server.services.hunter import vault
from server.services.hunter.vault import (
    CSV_FORMULA_PREFIXES,
    SYMBOLS,
    generate_secure_password,
    sanitize_csv_cell,
)
from tests.backend.helpers import register_verified_account

ADMIN_EMAIL = "admin-hunter-vault@example.com"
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


async def _get_admin_user_and_headers(async_client, email=ADMIN_EMAIL):
    await register_verified_account(async_client, email, PASSWORD)
    login_res = await async_client.post(
        "/api/auth/login", json={"email": email, "password": PASSWORD}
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
        user_id = user.id

    return headers, user_id


def test_generate_secure_password_criteria():
    """Generated password meets all R21 constraints."""
    for _ in range(50):
        pwd = generate_secure_password(20)
        assert len(pwd) == 20
        assert pwd[0] in string.ascii_letters
        assert any(c in string.ascii_uppercase for c in pwd)
        assert any(c in string.ascii_lowercase for c in pwd)
        assert any(c in string.digits for c in pwd)
        assert any(c in SYMBOLS for c in pwd)


def test_sanitize_csv_cell_formula_injection():
    """Formula injection prefixes on non-password cells are escaped with a leading quote."""
    for prefix in CSV_FORMULA_PREFIXES:
        evil = f"{prefix}cmd|' /C calc'!A0"
        sanitized = sanitize_csv_cell(evil)
        assert sanitized == f"'{evil}"

    assert sanitize_csv_cell("Normal Company Inc") == "Normal Company Inc"
    assert sanitize_csv_cell("") == ""
    assert sanitize_csv_cell(None) == ""


@pytest.mark.asyncio
async def test_create_and_import_account_breach_detection(monkeypatch, async_client, admin_configured):
    """Importing breached password sets rotation_recommended=True; helper generation sets False."""
    headers, user_id = await _get_admin_user_and_headers(
        async_client, "vault-create@example.com"
    )

    # 1. Helper-generated account
    create_gen_res = await async_client.post(
        "/api/hunter/vault/accounts",
        headers=headers,
        json={
            "company_name": "Acme Corp",
            "login_url": "https://jobs.acme.com/login",
            "login_email": "candidate@example.com",
            "vendor": "greenhouse",
            "origin": "user_created_with_generated_password",
        },
    )
    assert create_gen_res.status_code == 201, create_gen_res.text
    gen_data = create_gen_res.json()
    assert gen_data["company_name"] == "Acme Corp"
    assert gen_data["rotation_recommended"] is False

    # 2. Mock HIBP to report breach on imported password
    async def _mock_hibp_breached(password: str) -> bool:
        return True

    monkeypatch.setattr(vault, "check_password_breached", _mock_hibp_breached)

    create_imp_res = await async_client.post(
        "/api/hunter/vault/accounts",
        headers=headers,
        json={
            "company_name": "Breached Corp",
            "login_url": "https://jobs.breached.com/login",
            "login_email": "candidate@example.com",
            "vendor": "lever",
            "origin": "user_imported",
            "password": "KnownBreachedPassword123!",
        },
    )
    assert create_imp_res.status_code == 201, create_imp_res.text
    imp_data = create_imp_res.json()
    assert imp_data["rotation_recommended"] is True


@pytest.mark.asyncio
async def test_reveal_secret_flow_and_rate_limit(async_client, admin_configured):
    """Reveal requires step-up, returns no-store, writes audit log, and caps at 10/hour."""
    headers, user_id = await _get_admin_user_and_headers(
        async_client, "vault-reveal@example.com"
    )

    # Create account
    create_res = await async_client.post(
        "/api/hunter/vault/accounts",
        headers=headers,
        json={
            "company_name": "Reveal Corp",
            "login_url": "https://jobs.reveal.com/login",
            "login_email": "candidate@example.com",
            "vendor": "other",
            "origin": "user_imported",
            "password": "MySecretPassword123!",
        },
    )
    assert create_res.status_code == 201
    account_id = create_res.json()["id"]

    # Reveal without step-up -> 403
    reveal_no_stepup = await async_client.post(
        f"/api/hunter/vault/accounts/{account_id}/reveal",
        headers=headers,
    )
    assert reveal_no_stepup.status_code == 403

    # Perform step-up
    await async_client.post(
        "/api/hunter/step-up",
        headers=headers,
        json={"password": PASSWORD},
    )

    # Reveal with step-up -> 200, no-store
    reveal_res = await async_client.post(
        f"/api/hunter/vault/accounts/{account_id}/reveal",
        headers=headers,
    )
    assert reveal_res.status_code == 200, reveal_res.text
    assert reveal_res.headers.get("cache-control") == "no-store"
    assert reveal_res.json()["password"] == "MySecretPassword123!"

    # Verify audit event written
    async with _test_db() as db:
        audit_res = await db.execute(
            select(AuditEvent).where(
                AuditEvent.actor_user_id == user_id,
                AuditEvent.event_type == "hunter.vault.secret_revealed",
            )
        )
        audit_events = audit_res.scalars().all()
        assert len(audit_events) == 1

        # Seed 9 more audit events to simulate hitting the 10/hour ceiling
        now = datetime.now(timezone.utc)
        for _ in range(9):
            db.add(
                AuditEvent(
                    event_type="hunter.vault.secret_revealed",
                    actor_user_id=user_id,
                    subject_user_id=user_id,
                    created_at=now,
                )
            )
        await db.commit()

    # Step up again
    await async_client.post(
        "/api/hunter/step-up",
        headers=headers,
        json={"password": PASSWORD},
    )

    # 11th reveal within the hour -> 429
    reveal_capped = await async_client.post(
        f"/api/hunter/vault/accounts/{account_id}/reveal",
        headers=headers,
    )
    assert reveal_capped.status_code == 429
    assert "Reveal rate limit exceeded" in reveal_capped.text


@pytest.mark.asyncio
async def test_export_bitwarden_csv(async_client, admin_configured):
    """Export produces Bitwarden CSV, escaping formula prefixes in non-password cells."""
    headers, user_id = await _get_admin_user_and_headers(
        async_client, "vault-export@example.com"
    )

    # Create account with formula characters in name and login_url
    dangerous_company = "=SUM(1,2) Corp"
    await async_client.post(
        "/api/hunter/vault/accounts",
        headers=headers,
        json={
            "company_name": dangerous_company,
            "login_url": "https://jobs.export.com/login",
            "login_email": "-evil@example.com",
            "vendor": "other",
            "origin": "user_imported",
            "password": "+UnescapedPasswordSecret123!",
        },
    )

    # Step-up and export
    await async_client.post(
        "/api/hunter/step-up",
        headers=headers,
        json={"password": PASSWORD},
    )
    export_res = await async_client.post("/api/hunter/vault/export", headers=headers)
    assert export_res.status_code == 200
    assert export_res.headers.get("cache-control") == "no-store"
    csv_text = export_res.text

    # Bitwarden header
    assert "folder,favorite,type,name,notes,fields,reprompt,login_uri,login_username,login_password,login_totp" in csv_text
    # Non-password fields prefixed with single quote
    assert "'=SUM(1,2) Corp" in csv_text
    assert "'-evil@example.com" in csv_text
    # Password field NOT prefixed with single quote
    assert "+UnescapedPasswordSecret123!" in csv_text


@pytest.mark.asyncio
async def test_forget_account_tombstones_and_deletes_secrets(async_client, admin_configured):
    """Forget account deletes secrets and tombstones row (R21)."""
    headers, user_id = await _get_admin_user_and_headers(
        async_client, "vault-forget@example.com"
    )

    # Create account
    create_res = await async_client.post(
        "/api/hunter/vault/accounts",
        headers=headers,
        json={
            "company_name": "ForgetMe Corp",
            "login_url": "https://jobs.forgetme.com/login",
            "login_email": "candidate@example.com",
            "vendor": "other",
            "origin": "user_imported",
            "password": "PasswordToDelete123!",
        },
    )
    account_id = create_res.json()["id"]

    # Step up and delete
    await async_client.post(
        "/api/hunter/step-up",
        headers=headers,
        json={"password": PASSWORD},
    )
    del_res = await async_client.delete(
        f"/api/hunter/vault/accounts/{account_id}",
        headers=headers,
    )
    assert del_res.status_code == 204

    # Verify secrets deleted and account state=purged in DB
    async with _test_db() as db:
        sec_count = await db.execute(
            select(func.count(PortalSecret.id)).where(
                PortalSecret.account_id == uuid.UUID(account_id)
            )
        )
        assert sec_count.scalar() == 0

        acc_res = await db.execute(
            select(PortalAccount).where(PortalAccount.id == uuid.UUID(account_id))
        )
        acc = acc_res.scalars().first()
        assert acc.state == "purged"
        assert acc.purged_at is not None

    # Listing accounts does not include purged account
    list_res = await async_client.get("/api/hunter/vault/accounts", headers=headers)
    assert list_res.status_code == 200
    ids = [item["id"] for item in list_res.json()]
    assert account_id not in ids
