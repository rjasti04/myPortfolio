"""R21: the credential vault - import, generate, reveal, export, forget, rotate."""

import csv
import io
import string
import uuid

import pytest
from sqlalchemy import select

from server.models.audit_event import AuditEvent
from server.models.hunter import HunterPortalAccount, HunterPortalSecret
from server.services.hunter import vault as vault_service
from server.services.hunter.common import utcnow
from tests.backend.hunter_helpers import PASSWORD, db_session, make_account, step_up

LOGIN_URL = "https://acme.wd5.myworkdayjobs.com/en-US/External/login"


@pytest.fixture
def mail(monkeypatch):
    sent = []

    async def record(email, user_id, event="password_changed"):
        sent.append((email, user_id, event))

    monkeypatch.setattr(vault_service, "send_security_notification_email", record)
    return sent


@pytest.fixture
def breached(monkeypatch):
    flagged = set()

    async def check(password):
        return password in flagged

    monkeypatch.setattr(vault_service, "check_password_breached", check)
    return flagged


async def _create(async_client, account, *, stepped=True, **overrides):
    """POST an account. An import spends a step-up, so one is made first
    unless `stepped=False`."""
    body = {
        "mode": "import",
        "vendor": "workday",
        "login_url": LOGIN_URL,
        "login_email": account.email,
        "company_name": "Acme",
        "password": "Portal-Only-Pass-123",
    }
    body.update(overrides)
    body = {key: value for key, value in body.items() if value is not None}
    if stepped and body["mode"] == "import":
        assert (await step_up(async_client, account)).status_code == 200
    return await async_client.post("/api/hunter/vault/accounts", json=body, headers=account.headers)


@pytest.mark.parametrize("_", range(200))
def test_generated_passwords_meet_the_policy(_):
    password = vault_service.generate_password()
    assert len(password) == 20
    assert password[0] in string.ascii_letters
    assert any(c in string.ascii_uppercase for c in password)
    assert any(c in string.ascii_lowercase for c in password)
    assert any(c in string.digits for c in password)
    assert any(c in "!@#$%*-_" for c in password)
    assert set(password) <= set(string.ascii_letters + string.digits + "!@#$%*-_")


@pytest.mark.parametrize("cell", ["=1+1", "+cmd", "-2", "@SUM(A1)", "\tx", "\rx"])
def test_formula_cells_are_neutralised(cell):
    assert vault_service.csv_safe(cell) == "'" + cell


def test_ordinary_cells_are_left_alone():
    assert vault_service.csv_safe("Acme Corp") == "Acme Corp"


@pytest.mark.asyncio
async def test_import_seals_the_password(async_client, breached, mail):
    account = await make_account(async_client, "vault-import")
    response = await _create(async_client, account)
    assert response.status_code == 201, response.text
    assert response.headers["cache-control"] == "no-store"
    body = response.json()
    assert body["generated_password"] is None
    assert body["account"]["origin"] == "user_imported"
    assert body["account"]["rotation_recommended"] is False
    async with db_session() as db:
        secret = await db.scalar(
            select(HunterPortalSecret).where(HunterPortalSecret.user_id == account.user_id)
        )
        assert secret.status == "current" and secret.version == 1
        assert b"Portal-Only-Pass-123" not in secret.ciphertext
        assert secret.enc_context["purpose"] == "portal"
        assert secret.enc_context["user_id"] == str(account.user_id)


@pytest.mark.asyncio
async def test_a_breached_import_recommends_rotation(async_client, breached, mail):
    breached.add("Breached-Pass-123")
    account = await make_account(async_client, "vault-breached")
    response = await _create(async_client, account, password="Breached-Pass-123")
    assert response.status_code == 201
    assert response.json()["account"]["rotation_recommended"] is True


@pytest.mark.asyncio
async def test_generate_returns_the_password_once(async_client, breached, mail):
    account = await make_account(async_client, "vault-generate")
    response = await _create(async_client, account, mode="generate", password=None)
    assert response.status_code == 201, response.text
    generated = response.json()["generated_password"]
    assert len(generated) == 20
    assert response.json()["account"]["origin"] == "user_created_with_generated_password"
    listing = await async_client.get("/api/hunter/vault/accounts", headers=account.headers)
    assert generated not in listing.text
    assert "operator" in listing.json()["operator_access_notice"].lower()


@pytest.mark.asyncio
async def test_linkedin_and_indeed_logins_are_refused(async_client, breached, mail):
    account = await make_account(async_client, "vault-refused")
    for url in ("https://www.linkedin.com/login", "https://secure.indeed.com/auth"):
        response = await _create(async_client, account, login_url=url, vendor="other")
        assert response.status_code == 422
        assert response.json()["detail"] == "unsupported_portal"


@pytest.mark.asyncio
async def test_the_users_own_password_is_refused(async_client, breached, mail):
    account = await make_account(async_client, "vault-reuse")
    response = await _create(async_client, account, password=PASSWORD)
    assert response.status_code == 422
    assert response.json()["detail"] == "password_reuse_refused"


@pytest.mark.asyncio
async def test_a_typed_password_needs_a_step_up_so_the_reuse_check_is_no_oracle(async_client, breached, mail):
    """Without a step-up, the account's own password and any other get the
    same 403: a stolen bearer token cannot learn which guess was right."""
    account = await make_account(async_client, "vault-oracle")
    own = await _create(async_client, account, stepped=False, password=PASSWORD)
    other = await _create(async_client, account, stepped=False, password="Not-The-Password-9")
    assert (own.status_code, other.status_code) == (403, 403)
    assert own.json()["detail"] == other.json()["detail"] == "step_up_required"

    created = await _create(async_client, account, mode="generate", password=None)
    assert created.status_code == 201, "generating needs no step-up"
    rotate_url = f"/api/hunter/vault/accounts/{created.json()['account']['id']}/rotate"
    typed = await async_client.post(rotate_url, json={"mode": "import", "password": PASSWORD}, headers=account.headers)
    assert typed.status_code == 403 and typed.json()["detail"] == "step_up_required"

    assert (await step_up(async_client, account)).status_code == 200
    refused = await async_client.post(rotate_url, json={"mode": "import", "password": PASSWORD}, headers=account.headers)
    assert refused.status_code == 422 and refused.json()["detail"] == "password_reuse_refused"
    again = await async_client.post(
        rotate_url, json={"mode": "import", "password": "Fresh-Portal-Pass-7"}, headers=account.headers
    )
    assert again.status_code == 403, "the refused attempt spent the grant"


@pytest.mark.asyncio
async def test_reveal_returns_the_secret_audits_and_notifies(async_client, breached, mail):
    account = await make_account(async_client, "vault-reveal")
    account_id = (await _create(async_client, account)).json()["account"]["id"]
    assert (await step_up(async_client, account)).status_code == 200
    response = await async_client.post(f"/api/hunter/vault/accounts/{account_id}/reveal", headers=account.headers)
    assert response.status_code == 200, response.text
    assert response.headers["cache-control"] == "no-store"
    assert response.json() == {
        "login_url": LOGIN_URL,
        "login_email": account.email,
        "username": None,
        "password": "Portal-Only-Pass-123",
    }
    async with db_session() as db:
        events = (
            await db.execute(
                select(AuditEvent).where(
                    AuditEvent.subject_user_id == account.user_id,
                    AuditEvent.event_type == "hunter.vault.secret_revealed",
                )
            )
        ).scalars().all()
    assert len(events) == 1 and events[0].details["account_id"] == account_id
    assert mail == [(account.email, str(account.user_id), "hunter_vault_revealed")]


@pytest.mark.asyncio
async def test_reveal_is_limited_to_ten_an_hour(async_client, breached, mail):
    account = await make_account(async_client, "vault-limit")
    account_id = (await _create(async_client, account)).json()["account"]["id"]
    async with db_session() as db:
        for _ in range(10):
            db.add(AuditEvent(
                created_at=utcnow(), event_type="hunter.vault.secret_revealed",
                actor_user_id=account.user_id, subject_user_id=account.user_id,
            ))
        await db.commit()
    assert (await step_up(async_client, account)).status_code == 200
    response = await async_client.post(f"/api/hunter/vault/accounts/{account_id}/reveal", headers=account.headers)
    assert response.status_code == 429
    assert response.json()["detail"] == "reveal_rate_limited"


@pytest.mark.asyncio
async def test_another_users_account_is_not_found(async_client, breached, mail):
    owner = await make_account(async_client, "vault-owner")
    intruder = await make_account(async_client, "vault-intruder")
    account_id = (await _create(async_client, owner)).json()["account"]["id"]
    assert (await step_up(async_client, intruder)).status_code == 200
    response = await async_client.post(f"/api/hunter/vault/accounts/{account_id}/reveal", headers=intruder.headers)
    assert response.status_code == 404


@pytest.mark.asyncio
async def test_export_is_bitwarden_csv_with_formula_guard(async_client, breached, mail):
    account = await make_account(async_client, "vault-export")
    await _create(async_client, account, company_name="=HYPERLINK(\"http://x\")", password="=Starts-With-Equals1")
    assert (await step_up(async_client, account)).status_code == 200
    response = await async_client.post("/api/hunter/vault/export", headers=account.headers)
    assert response.status_code == 200, response.text
    assert response.headers["content-type"].startswith("text/csv")
    assert response.headers["cache-control"] == "no-store"
    rows = list(csv.DictReader(io.StringIO(response.text)))
    assert list(rows[0].keys()) == list(vault_service.BITWARDEN_COLUMNS)
    assert rows[0]["name"] == "'=HYPERLINK(\"http://x\")"
    # The password is exported verbatim: a prefixed one would not log in.
    assert rows[0]["login_password"] == "=Starts-With-Equals1"
    assert rows[0]["login_uri"] == LOGIN_URL
    assert mail[-1][2] == "hunter_vault_exported"


@pytest.mark.asyncio
async def test_export_needs_a_step_up(async_client, breached, mail):
    account = await make_account(async_client, "vault-export-gate")
    response = await async_client.post("/api/hunter/vault/export", headers=account.headers)
    assert response.status_code == 403
    assert response.json()["detail"] == "step_up_required"


@pytest.mark.asyncio
async def test_export_rate_limiting(async_client, breached, mail):
    account = await make_account(async_client, "vault-export-rate")
    await _create(async_client, account)
    for _ in range(5):
        assert (await step_up(async_client, account)).status_code == 200
        res = await async_client.post("/api/hunter/vault/export", headers=account.headers)
        assert res.status_code == 200
    assert (await step_up(async_client, account)).status_code == 200
    res = await async_client.post("/api/hunter/vault/export", headers=account.headers)
    assert res.status_code == 429
    assert res.json()["detail"] == "export_rate_limited"


@pytest.mark.asyncio
async def test_forget_deletes_secrets_and_tombstones_the_account(async_client, breached, mail):
    account = await make_account(async_client, "vault-forget")
    account_id = (await _create(async_client, account)).json()["account"]["id"]
    refused = await async_client.delete(f"/api/hunter/vault/accounts/{account_id}", headers=account.headers)
    assert refused.status_code == 403
    assert (await step_up(async_client, account)).status_code == 200
    response = await async_client.delete(f"/api/hunter/vault/accounts/{account_id}", headers=account.headers)
    assert response.status_code == 204
    async with db_session() as db:
        row = await db.scalar(select(HunterPortalAccount).where(HunterPortalAccount.id == uuid.UUID(account_id)))
        assert row.state == "purged" and row.purged_at is not None
        secrets_left = (
            await db.execute(select(HunterPortalSecret).where(HunterPortalSecret.account_id == row.id))
        ).scalars().all()
        assert secrets_left == []
    listing = await async_client.get("/api/hunter/vault/accounts", headers=account.headers)
    assert listing.json()["items"] == []


@pytest.mark.asyncio
async def test_rotation_retires_the_old_version(async_client, breached, mail):
    account = await make_account(async_client, "vault-rotate")
    account_id = (await _create(async_client, account)).json()["account"]["id"]
    response = await async_client.post(
        f"/api/hunter/vault/accounts/{account_id}/rotate", json={"mode": "generate"}, headers=account.headers
    )
    assert response.status_code == 200, response.text
    assert response.json()["account"]["secret_version"] == 2
    async with db_session() as db:
        rows = (
            await db.execute(
                select(HunterPortalSecret)
                .where(HunterPortalSecret.account_id == uuid.UUID(account_id))
                .order_by(HunterPortalSecret.version)
            )
        ).scalars().all()
    assert [(row.version, row.status) for row in rows] == [(1, "retired"), (2, "current")]
    assert rows[0].purge_after is not None
    assert (await step_up(async_client, account)).status_code == 200
    revealed = await async_client.post(f"/api/hunter/vault/accounts/{account_id}/reveal", headers=account.headers)
    assert revealed.json()["password"] == response.json()["generated_password"]
