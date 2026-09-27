import uuid
from datetime import datetime, timedelta, timezone

import pytest
from sqlalchemy import select

from server.auth import dependencies as auth_dependencies
from server.db.database import get_db
from server.main import app
from server.models.audit_event import AuditEvent
from server.models.event import UserActivityEvent
from server.models.session import UserSession
from server.models.user import User
from tests.backend.helpers import register_verified_account

ADMIN_EMAIL = "admin-management@example.com"


@pytest.fixture
def admin_configured(monkeypatch):
    monkeypatch.setattr(auth_dependencies, "ADMIN_EMAIL", ADMIN_EMAIL)


async def _login(async_client, email):
    password = "Str0ngPassw0rd!"
    await register_verified_account(async_client, email, password)
    response = await async_client.post(
        "/api/auth/login", json={"email": email, "password": password}
    )
    assert response.status_code == 200, response.text
    return {"Authorization": f"Bearer {response.json()['access_token']}"}


async def _db_session():
    generator = app.dependency_overrides[get_db]()
    db = await generator.__anext__()
    return generator, db


async def _grant_role(email):
    generator, db = await _db_session()
    try:
        user = await db.scalar(select(User).where(User.email == email))
        user.superuser_granted_at = datetime.now(timezone.utc)
        await db.commit()
    finally:
        await generator.aclose()


@pytest.mark.asyncio
async def test_superuser_can_read_aggregates_but_not_admin_data(async_client, admin_configured):
    email = f"delegated-{uuid.uuid4().hex[:8]}@example.com"
    headers = await _login(async_client, email)
    await _grant_role(email)

    me = await async_client.get("/api/auth/me", headers=headers)
    assert me.json()["role"] == "superuser"
    assert (await async_client.get("/api/admin/analytics/overview", headers=headers)).status_code == 200
    assert (await async_client.get("/api/admin/users", headers=headers)).status_code == 403
    assert (await async_client.get("/api/admin/analytics/ip-activity", headers=headers)).status_code == 403


@pytest.mark.asyncio
async def test_user_list_search_is_paginated_and_allowlisted(async_client, admin_configured):
    headers = await _login(async_client, ADMIN_EMAIL)
    target_email = f"find-me-{uuid.uuid4().hex[:8]}@example.com"
    await _login(async_client, target_email)

    response = await async_client.get(
        "/api/admin/users?search=find-me&offset=0&limit=1", headers=headers
    )
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["total"] == 1
    assert len(body["items"]) == 1
    assert body["items"][0]["email"] == target_email
    assert body["items"][0]["role"] == "user"
    assert not {"hashed_password", "totp_secret", "locked_until"} & body["items"][0].keys()


@pytest.mark.asyncio
async def test_admin_can_grant_and_revoke_superuser_with_audit(async_client, admin_configured):
    headers = await _login(async_client, ADMIN_EMAIL)
    target_email = f"role-target-{uuid.uuid4().hex[:8]}@example.com"
    await _login(async_client, target_email)
    generator, db = await _db_session()
    try:
        target = await db.scalar(select(User).where(User.email == target_email))
        target_id = target.id
    finally:
        await generator.aclose()

    grant_path = f"/api/admin/users/{target_id}/superuser"
    granted = await async_client.patch(grant_path, json={"enabled": True}, headers=headers)
    assert granted.status_code == 200, granted.text
    assert granted.json()["role"] == "superuser"
    assert granted.json()["changed"] is True

    repeated = await async_client.patch(grant_path, json={"enabled": True}, headers=headers)
    assert repeated.status_code == 200
    assert repeated.json()["changed"] is False

    revoked = await async_client.patch(grant_path, json={"enabled": False}, headers=headers)
    assert revoked.status_code == 200
    assert revoked.json()["role"] == "user"

    generator, db = await _db_session()
    try:
        events = (
            await db.scalars(
                select(AuditEvent).where(
                    AuditEvent.subject_user_id == target_id,
                    AuditEvent.event_type.in_(
                        ["admin_superuser_granted", "admin_superuser_revoked"]
                    ),
                )
            )
        ).all()
        assert {event.event_type for event in events} == {
            "admin_superuser_granted",
            "admin_superuser_revoked",
        }
        assert all(event.actor_user_id is not None for event in events)
    finally:
        await generator.aclose()


@pytest.mark.asyncio
async def test_admin_cannot_change_self_and_deleted_accounts_cannot_be_granted(
    async_client, admin_configured
):
    headers = await _login(async_client, ADMIN_EMAIL)
    generator, db = await _db_session()
    try:
        admin = await db.scalar(select(User).where(User.email == ADMIN_EMAIL))
        admin_id = admin.id
    finally:
        await generator.aclose()

    self_change = await async_client.patch(
        f"/api/admin/users/{admin_id}/superuser",
        json={"enabled": False},
        headers=headers,
    )
    assert self_change.status_code == 409

    deleted_email = f"deleted-{uuid.uuid4().hex[:8]}@example.com"
    await _login(async_client, deleted_email)
    generator, db = await _db_session()
    try:
        deleted = await db.scalar(select(User).where(User.email == deleted_email))
        deleted_id = deleted.id
        deleted.deleted_at = datetime.now(timezone.utc)
        deleted.is_active = False
        await db.commit()
    finally:
        await generator.aclose()

    grant = await async_client.patch(
        f"/api/admin/users/{deleted_id}/superuser",
        json={"enabled": True},
        headers=headers,
    )
    assert grant.status_code == 409


@pytest.mark.asyncio
async def test_ip_activity_uses_anonymous_event_counts_and_total_share(
    async_client, admin_configured
):
    headers = await _login(async_client, ADMIN_EMAIL)
    generator, db = await _db_session()
    now = datetime.now(timezone.utc)
    anonymous_id = uuid.uuid4()
    ip_address = f"192.0.2.{uuid.uuid4().int % 200 + 20}"
    try:
        db.add(
            UserSession(
                session_id=anonymous_id,
                ip_address=ip_address,
                started_at=now - timedelta(hours=1),
                last_active_at=now,
            )
        )
        await db.flush()
        db.add_all(
            [
                UserActivityEvent(
                    session_id=anonymous_id,
                    event_type="page_view",
                    created_at=now - timedelta(minutes=10),
                ),
                UserActivityEvent(
                    session_id=anonymous_id,
                    event_type="click",
                    created_at=now - timedelta(minutes=2),
                ),
            ]
        )
        await db.commit()
    finally:
        await generator.aclose()

    response = await async_client.get(
        "/api/admin/analytics/ip-activity?days=30&limit=100", headers=headers
    )
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["total_events"] >= 2
    assert body["total_ips"] >= 1
    row = next(item for item in body["items"] if item["ip_address"] == ip_address)
    assert row["activity_count"] == 2
    assert row["share"] == round(2 / body["total_events"], 4)
    assert row["last_activity_at"].startswith(now.date().isoformat())


@pytest.mark.asyncio
async def test_ip_activity_denies_regular_users(async_client, admin_configured):
    headers = await _login(
        async_client, f"regular-{uuid.uuid4().hex[:8]}@example.com"
    )
    assert (await async_client.get("/api/admin/users", headers=headers)).status_code == 403
    assert (
        await async_client.get("/api/admin/analytics/ip-activity", headers=headers)
    ).status_code == 403
