import ipaddress
import uuid
from datetime import datetime, timedelta, timezone

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError

from server.auth import dependencies as auth_dependencies
from server.auth.permissions import PERMISSION_COLUMNS, Permission
from server.db.database import get_db
from server.main import app
from server.models.audit_event import AuditEvent
from server.models.event import UserActivityEvent
from server.models.ip_location import IpLocation
from server.models.session import UserSession
from server.models.user import User
from server.services import geoip_service
from tests.backend.helpers import register_verified_account

ADMIN_EMAIL = "admin-management@example.com"
PASSWORD = "Str0ngPassw0rd!"

# The only /admin routes a superuser may call, each with the one permission
# that opens it (ADR-037). Every other /admin route is admin-only, so a new
# route is treated as admin-only until it is listed here.
ROUTE_PERMISSIONS = {
    "/api/admin/analytics/overview": Permission.OWNER_ANALYTICS,
    "/api/admin/analytics/funnel": Permission.OWNER_ANALYTICS,
    "/api/admin/analytics/locations": Permission.OWNER_ANALYTICS,
    "/api/admin/analytics/llm": Permission.OWNER_ANALYTICS,
    "/api/admin/analytics/ip-activity": Permission.VISITOR_IPS,
    "/api/admin/analytics/errors": Permission.CLIENT_ERRORS,
}
ALL_PERMISSIONS = [p.value for p in Permission]


@pytest.fixture
def admin_configured(monkeypatch):
    monkeypatch.setattr(auth_dependencies, "ADMIN_EMAIL", ADMIN_EMAIL)


def _unique(label):
    return f"{label}-{uuid.uuid4().hex[:8]}@example.com"


async def _login(async_client, email, register=True):
    if register:
        await register_verified_account(async_client, email, PASSWORD)
    response = await async_client.post(
        "/api/auth/login", json={"email": email, "password": PASSWORD}
    )
    assert response.status_code == 200, response.text
    return {"Authorization": f"Bearer {response.json()['access_token']}"}


async def _db_session():
    generator = app.dependency_overrides[get_db]()
    db = await generator.__anext__()
    return generator, db


async def _update_user(email, **fields):
    generator, db = await _db_session()
    try:
        user = await db.scalar(select(User).where(User.email == email))
        for name, value in fields.items():
            setattr(user, name, value)
        await db.commit()
        return user.id
    finally:
        await generator.aclose()


async def _grant_role(email, *permissions):
    """A superuser grant with `permissions` (Owner analytics by default): the
    CHECK refuses a grant that holds none."""
    held = set(permissions or (Permission.OWNER_ANALYTICS,))
    return await _update_user(
        email,
        superuser_granted_at=datetime.now(timezone.utc),
        **{column: permission in held for permission, column in PERMISSION_COLUMNS.items()},
    )


def _parse(value):
    # Normalises a trailing "Z" (fromisoformat takes it from Python 3.11, the
    # declared floor) so the helper reads the same on any interpreter.
    parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    return parsed if parsed.tzinfo else parsed.replace(tzinfo=timezone.utc)


def _close(value, expected):
    return abs(_parse(value) - expected) < timedelta(seconds=2)


# ---------------------------------------------------------------------------
# Auth matrix, generated from the app's own /admin routes
# ---------------------------------------------------------------------------


def _admin_routes():
    # From the OpenAPI schema, as test_frontend_api_contract does: FastAPI
    # wraps included routers, so `app.routes` no longer lists their routes.
    for path, operations in app.openapi()["paths"].items():
        if path.startswith("/api/admin"):
            for method in operations:
                yield method.upper(), path


@pytest.mark.asyncio
async def test_every_admin_route_enforces_the_access_matrix(async_client, admin_configured):
    """R6: every /admin route x anonymous 401, user 403, admin past the gate, and
    each single-permission superuser 2xx exactly on the routes its permission
    opens, 403 everywhere else."""
    routes = sorted(_admin_routes())
    assert len(routes) >= 7, routes
    assert set(ROUTE_PERMISSIONS) <= {path for _, path in routes}

    user_headers = await _login(async_client, _unique("matrix-user"))
    superusers = {}
    for permission in Permission:
        email = _unique(f"matrix-{permission.value.replace('_', '-')}")
        superusers[permission] = await _login(async_client, email)
        await _grant_role(email, permission)
    admin_headers = await _admin_headers(async_client)

    for method, path in routes:
        url = path.replace("{user_id}", str(uuid.uuid4()))
        body = {"json": {"permissions": []}} if method in {"PATCH", "PUT", "POST"} else {}

        async def call(headers=None, method=method, url=url, body=body):
            return await async_client.request(method, url, headers=headers or {}, **body)

        assert (await call()).status_code == 401, (method, path, "anonymous")
        assert (await call(user_headers)).status_code == 403, (method, path, "user")
        for permission, headers in superusers.items():
            response = await call(headers)
            if ROUTE_PERMISSIONS.get(path) is permission:
                assert 200 <= response.status_code < 300, (method, path, permission, response.text)
            else:
                assert response.status_code == 403, (method, path, permission)
                assert response.json() == {"detail": "Not permitted."}
        # The admin passes the gate; an unknown user id is a 404, not a denial.
        assert (await call(admin_headers)).status_code not in {401, 403}, (method, path, "admin")


def test_the_old_superuser_route_is_gone():
    """R13."""
    paths = app.openapi()["paths"]
    assert not any(path.endswith("/superuser") for path in paths)
    assert "put" in paths["/api/admin/users/{user_id}/permissions"]


async def _exists(email):
    generator, db = await _db_session()
    try:
        return await db.scalar(select(User.id).where(User.email == email)) is not None
    finally:
        await generator.aclose()


async def _admin_headers(async_client):
    return await _login(async_client, ADMIN_EMAIL, register=not await _exists(ADMIN_EMAIL))


@pytest.mark.asyncio
async def test_superuser_can_read_analytics_but_not_accounts(async_client, admin_configured):
    email = _unique("delegated")
    headers = await _login(async_client, email)

    await _grant_role(email, Permission.VISITOR_IPS, Permission.OWNER_ANALYTICS)

    me = await async_client.get("/api/auth/me", headers=headers)
    assert me.json()["role"] == "superuser"
    # R14: canonical order, whatever order they were granted in.
    assert me.json()["permissions"] == ["owner_analytics", "visitor_ips"]
    assert (await async_client.get("/api/admin/analytics/overview", headers=headers)).status_code == 200
    assert (await async_client.get("/api/admin/analytics/ip-activity", headers=headers)).status_code == 200
    assert (await async_client.get("/api/admin/users", headers=headers)).status_code == 403


@pytest.mark.asyncio
async def test_an_empty_admin_email_switches_superusers_off_too(async_client, monkeypatch):
    email = _unique("switched-off")
    headers = await _login(async_client, email)
    await _grant_role(email, Permission.OWNER_ANALYTICS, Permission.VISITOR_IPS)
    # The configured admin's own token, issued while it was the admin.
    monkeypatch.setattr(auth_dependencies, "ADMIN_EMAIL", ADMIN_EMAIL)
    owner = await _admin_headers(async_client)
    assert (await async_client.get("/api/admin/contact", headers=owner)).status_code == 200
    monkeypatch.setattr(auth_dependencies, "ADMIN_EMAIL", "")

    me = (await async_client.get("/api/auth/me", headers=headers)).json()
    assert me["role"] == "user" and me["permissions"] == []
    assert (await async_client.get("/api/auth/me", headers=owner)).json()["permissions"] == []
    assert (await async_client.get("/api/admin/analytics/overview", headers=headers)).status_code == 403
    assert (await async_client.get("/api/admin/analytics/ip-activity", headers=headers)).status_code == 403
    # The contact inbox (third parties' messages) fails closed for both: with
    # no admin configured, not even the former admin's token opens it.
    assert (await async_client.get("/api/admin/contact", headers=headers)).status_code == 403
    assert (await async_client.get("/api/admin/contact", headers=owner)).status_code == 403


# ---------------------------------------------------------------------------
# User list
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_user_list_search_is_paginated_and_allowlisted(async_client, admin_configured):
    headers = await _admin_headers(async_client)
    target_email = _unique("find-me")
    await _login(async_client, target_email)

    response = await async_client.get(
        f"/api/admin/users?search={target_email.split('@')[0]}&offset=0&limit=1", headers=headers
    )
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["total"] == 1
    item = body["items"][0]
    assert item["email"] == target_email
    assert item["role"] == "user"
    assert item["status"] == "active"
    assert item["is_totp_enabled"] is False
    assert item["locked_until"] is None
    assert item["live_sessions"] == 1
    assert item["superuser_granted_at"] is None
    assert not {
        "hashed_password",
        "totp_secret",
        "totp_last_step",
        "failed_login_attempts",
        "failed_totp_attempts",
    } & item.keys()


@pytest.mark.asyncio
async def test_user_search_treats_wildcards_as_text(async_client, admin_configured):
    headers = await _admin_headers(async_client)
    response = await async_client.get("/api/admin/users?search=%25", headers=headers)
    assert response.status_code == 200
    assert response.json()["total"] == 0


@pytest.mark.asyncio
async def test_user_list_filters_by_status_and_role(async_client, admin_configured):
    headers = await _admin_headers(async_client)
    tag = uuid.uuid4().hex[:8]
    emails = {name: f"filter-{tag}-{name}@example.com" for name in (
        "active", "unverified", "locked", "deleted", "inactive", "superuser"
    )}
    for name, email in emails.items():
        if name == "unverified":
            response = await async_client.post(
                "/api/auth/register", json={"email": email, "password": PASSWORD}
            )
            assert response.status_code == 202
        else:
            await register_verified_account(async_client, email, PASSWORD)
    now = datetime.now(timezone.utc)
    await _update_user(emails["locked"], locked_until=now + timedelta(minutes=10))
    await _update_user(emails["deleted"], deleted_at=now, is_active=False)
    await _update_user(emails["inactive"], is_active=False)
    await _grant_role(emails["superuser"])

    async def matching(query):
        response = await async_client.get(
            f"/api/admin/users?search=filter-{tag}&limit=100&{query}", headers=headers
        )
        assert response.status_code == 200, response.text
        return {item["email"]: item for item in response.json()["items"]}

    everyone = await matching("")
    assert {email: everyone[email]["status"] for email in emails.values()} == {
        emails["active"]: "active",
        emails["unverified"]: "unverified",
        emails["locked"]: "locked",
        emails["deleted"]: "deleted",
        emails["inactive"]: "inactive",
        emails["superuser"]: "active",
    }
    assert _close(everyone[emails["locked"]]["locked_until"], now + timedelta(minutes=10))

    for status in ("active", "unverified", "locked", "deleted", "inactive"):
        assert set(await matching(f"status={status}")) == {
            email for email, item in everyone.items() if item["status"] == status
        }, status
    assert set(await matching("role=superuser")) == {emails["superuser"]}
    assert set(await matching("role=user")) == set(emails.values()) - {emails["superuser"]}
    assert set(await matching("role=admin")) == set()
    # R10: each item's permissions, and the permission filter.
    assert {email: everyone[email]["permissions"] for email in emails.values()} == {
        email: (["owner_analytics"] if name == "superuser" else []) for name, email in emails.items()
    }
    assert set(await matching("permission=owner_analytics")) == {emails["superuser"]}
    assert set(await matching("permission=hunter")) == set()
    assert (await async_client.get("/api/admin/users?permission=bogus", headers=headers)).status_code == 422


@pytest.mark.asyncio
async def test_the_admin_holds_every_permission_in_the_list_and_the_filter(async_client, admin_configured):
    """R10: the admin is listed with all five and matched by every permission."""
    headers = await _admin_headers(async_client)
    for permission in ALL_PERMISSIONS:
        response = await async_client.get(
            f"/api/admin/users?search={ADMIN_EMAIL}&permission={permission}", headers=headers
        )
        assert response.status_code == 200, response.text
        [item] = response.json()["items"]
        assert item["email"] == ADMIN_EMAIL and item["role"] == "admin"
        assert item["permissions"] == ALL_PERMISSIONS
    assert (await async_client.get("/api/admin/users?status=bogus", headers=headers)).status_code == 422


@pytest.mark.asyncio
@pytest.mark.parametrize("admin_email", [ADMIN_EMAIL, ""])
async def test_the_role_filter_agrees_with_the_resolver(async_client, monkeypatch, admin_email):
    # The database then holds the admin, a superuser, plain users and every
    # account the other suites left behind; both settings of ADMIN_EMAIL are
    # checked, since the empty one turns every grant back into "user".
    monkeypatch.setattr(auth_dependencies, "ADMIN_EMAIL", ADMIN_EMAIL)
    await _admin_headers(async_client)
    granted = _unique("agree-superuser")
    await register_verified_account(async_client, granted, PASSWORD)
    await _grant_role(granted)
    await register_verified_account(async_client, _unique("agree-user"), PASSWORD)
    monkeypatch.setattr(auth_dependencies, "ADMIN_EMAIL", admin_email)

    generator, db = await _db_session()
    try:
        users = (await db.scalars(select(User))).all()
        for role in ("admin", "superuser", "user"):
            filtered = set(
                (await db.scalars(select(User.id).where(auth_dependencies.role_condition(role)))).all()
            )
            resolved = {user.id for user in users if auth_dependencies.resolve_role(user) == role}
            assert filtered == resolved, role
        for permission in Permission:
            filtered = set(
                (await db.scalars(select(User.id).where(auth_dependencies.permission_condition(permission)))).all()
            )
            held = {user.id for user in users if auth_dependencies.has_permission(user, permission)}
            assert filtered == held, permission
    finally:
        await generator.aclose()


# ---------------------------------------------------------------------------
# Grant and revoke
# ---------------------------------------------------------------------------


async def _events(subject_id):
    generator, db = await _db_session()
    try:
        return (
            await db.scalars(
                select(AuditEvent)
                .where(
                    AuditEvent.subject_user_id == subject_id,
                    AuditEvent.event_type.like("admin_superuser_%"),
                )
                .order_by(AuditEvent.id)
            )
        ).all()
    finally:
        await generator.aclose()


async def _stored(user_id):
    generator, db = await _db_session()
    try:
        user = await db.scalar(select(User).where(User.id == user_id))
        return user.superuser_granted_at, [p.value for p in Permission if getattr(user, PERMISSION_COLUMNS[p])]
    finally:
        await generator.aclose()


@pytest.mark.asyncio
async def test_admin_sets_permissions_through_every_branch_with_audit(async_client, admin_configured):
    """R11: none -> some, unchanged, some -> other some, some -> none."""
    headers = await _admin_headers(async_client)
    target_email = _unique("role-target")
    target_headers = await _login(async_client, target_email)
    target_id = await _update_user(target_email)
    path = f"/api/admin/users/{target_id}/permissions"

    # None -> some: granted, in canonical order whatever the request's order.
    granted = await async_client.put(path, json={"permissions": ["quant", "hunter"]}, headers=headers)
    assert granted.status_code == 200, granted.text
    body = granted.json()
    assert body["role"] == "superuser" and body["changed"] is True
    assert body["permissions"] == ["hunter", "quant"] and body["user_id"] == str(target_id)
    granted_at = body["superuser_granted_at"]
    assert granted_at is not None
    # Effective on the target's very next request, with no new sign-in.
    me = (await async_client.get("/api/auth/me", headers=target_headers)).json()
    assert me["role"] == "superuser" and me["permissions"] == ["hunter", "quant"]

    # Unchanged: no write, no audit row.
    repeated = await async_client.put(path, json={"permissions": ["hunter", "quant"]}, headers=headers)
    assert repeated.status_code == 200 and repeated.json()["changed"] is False

    # Some -> other some: still a superuser, and still since the first grant.
    changed = await async_client.put(path, json={"permissions": ["visitor_ips"]}, headers=headers)
    assert changed.status_code == 200
    assert changed.json()["role"] == "superuser" and changed.json()["permissions"] == ["visitor_ips"]
    assert _parse(changed.json()["superuser_granted_at"]) == _parse(granted_at)

    # Some -> none: back to a user.
    revoked = await async_client.put(path, json={"permissions": []}, headers=headers)
    assert revoked.status_code == 200
    assert revoked.json()["role"] == "user" and revoked.json()["permissions"] == []
    assert revoked.json()["superuser_granted_at"] is None
    me = (await async_client.get("/api/auth/me", headers=target_headers)).json()
    assert me["role"] == "user" and me["permissions"] == []
    assert await _stored(target_id) == (None, [])

    events = await _events(target_id)
    # One row per change; the repeated set wrote nothing.
    assert [event.event_type for event in events] == [
        "admin_superuser_granted",
        "admin_superuser_permissions_changed",
        "admin_superuser_revoked",
    ]
    for event in events:
        assert event.actor_user_id is not None
        assert event.ip_address
        assert event.user_agent
    assert [event.details for event in events] == [
        {"previous_role": "user", "new_role": "superuser",
         "previous_permissions": [], "new_permissions": ["hunter", "quant"]},
        {"previous_role": "superuser", "new_role": "superuser",
         "previous_permissions": ["hunter", "quant"], "new_permissions": ["visitor_ips"]},
        {"previous_role": "superuser", "new_role": "user",
         "previous_permissions": ["visitor_ips"], "new_permissions": []},
    ]


@pytest.mark.asyncio
@pytest.mark.parametrize("payload", [
    {"permissions": ["hunter", "hunter"]},
    {"permissions": ["root"]},
    {"permissions": ALL_PERMISSIONS + ["quant"]},
    {"permissions": ["hunter"], "enabled": True},
    {"enabled": True},
])
async def test_an_unknown_duplicate_or_extra_value_is_422(async_client, admin_configured, payload):
    headers = await _admin_headers(async_client)
    email = _unique("bad-payload")
    await register_verified_account(async_client, email, PASSWORD)
    target_id = await _update_user(email)
    response = await async_client.put(f"/api/admin/users/{target_id}/permissions", json=payload, headers=headers)
    assert response.status_code == 422, response.text
    assert await _stored(target_id) == (None, [])


@pytest.mark.asyncio
async def test_grants_are_refused_for_the_admin_and_ineligible_accounts(
    async_client, admin_configured
):
    headers = await _admin_headers(async_client)
    admin_id = await _update_user(ADMIN_EMAIL)
    for permissions in ([], ["hunter"]):
        self_change = await async_client.put(
            f"/api/admin/users/{admin_id}/permissions", json={"permissions": permissions}, headers=headers
        )
        assert self_change.status_code == 409
        assert self_change.json()["detail"] == "The configured admin account cannot be changed."

    now = datetime.now(timezone.utc)
    deleted_email = _unique("ineligible-deleted")
    inactive_email = _unique("ineligible-inactive")
    unverified_email = _unique("ineligible-unverified")
    for email in (deleted_email, inactive_email):
        await register_verified_account(async_client, email, PASSWORD)
    await async_client.post(
        "/api/auth/register", json={"email": unverified_email, "password": PASSWORD}
    )
    deleted_id = await _update_user(deleted_email, deleted_at=now, is_active=False)
    inactive_id = await _update_user(inactive_email, is_active=False)
    unverified_id = await _update_user(unverified_email)

    for target_id, word in ((deleted_id, "Deleted"), (inactive_id, "Inactive"), (unverified_id, "Unverified")):
        path = f"/api/admin/users/{target_id}/permissions"
        refused = await async_client.put(path, json={"permissions": ["hunter"]}, headers=headers)
        assert refused.status_code == 409
        assert refused.json()["detail"] == f"{word} accounts cannot be granted superuser access."
        # Revoking can only narrow access, so it is always allowed.
        assert (await async_client.put(path, json={"permissions": []}, headers=headers)).status_code == 200

    missing = await async_client.put(
        f"/api/admin/users/{uuid.uuid4()}/permissions", json={"permissions": ["hunter"]}, headers=headers
    )
    assert missing.status_code == 404


@pytest.mark.asyncio
async def test_the_database_refuses_a_grant_without_permissions_and_a_permission_without_a_grant(
    async_client, admin_configured
):
    """R3: CHECK ck_users_superuser_permissions, both directions."""
    email = _unique("check-constraint")
    await register_verified_account(async_client, email, PASSWORD)
    for fields in (
        {"superuser_granted_at": datetime.now(timezone.utc)},
        {"perm_hunter": True},
    ):
        with pytest.raises(IntegrityError):
            await _update_user(email, **fields)
    assert (await _stored(await _update_user(email)))[1] == []


@pytest.mark.asyncio
async def test_deleting_an_account_clears_its_grant(async_client, admin_configured):
    """R15: the grant and all five columns go in one write, and the audit row
    records what was held."""
    email = _unique("deleted-superuser")
    headers = await _login(async_client, email)
    user_id = await _grant_role(email, Permission.QUANT, Permission.HUNTER)
    assert (await async_client.get("/api/auth/me", headers=headers)).json()["role"] == "superuser"

    deleted = await async_client.request(
        "DELETE",
        "/api/auth/account",
        json={"current_password": PASSWORD, "confirmation_phrase": "DELETE"},
        headers=headers,
    )
    assert deleted.status_code == 200, deleted.text

    # Signing back in within 30 days reactivates the account - as a user.
    headers = await _login(async_client, email, register=False)
    me = (await async_client.get("/api/auth/me", headers=headers)).json()
    assert me["role"] == "user" and me["permissions"] == []
    assert await _stored(user_id) == (None, [])

    revoked = [event for event in await _events(user_id) if event.event_type == "admin_superuser_revoked"]
    assert [event.details for event in revoked] == [{
        "previous_role": "superuser",
        "new_role": "user",
        "reason": "account_deleted",
        "previous_permissions": ["hunter", "quant"],
    }]


# ---------------------------------------------------------------------------
# IP activity
# ---------------------------------------------------------------------------


async def _seed_ip_fixture(now):
    """Three addresses under a prefix no other test uses, across two windows."""
    prefix = f"2001:db8:{uuid.uuid4().hex[:4]}:"
    ip_a, ip_b, ip_c = (f"{prefix}:{n}" for n in (1, 2, 3))
    s1, s2, s3, s4, s5 = (uuid.uuid4() for _ in range(5))
    sessions = [
        # A: seen 60 days ago, and again two days ago.
        (s1, ip_a, now - timedelta(days=2), now - timedelta(days=2) + timedelta(hours=1), False, "desktop"),
        (s2, ip_a, now - timedelta(days=60), now - timedelta(days=60), False, "mobile"),
        # B: first seen ten days ago, live now.
        (s3, ip_b, now - timedelta(days=10), now - timedelta(days=10), False, "mobile"),
        (s4, ip_b, now - timedelta(hours=1), now, True, "desktop"),
        # C: one visit twenty days ago, no events, and sign-ins.
        (s5, ip_c, now - timedelta(days=20), now - timedelta(days=20), False, "tablet"),
    ]
    events = [
        (s1, now - timedelta(days=2)),
        (s1, now - timedelta(days=2)),
        (s1, now - timedelta(days=2)),
        (s2, now - timedelta(days=60)),
        (s3, now - timedelta(days=10)),
        (s4, now - timedelta(minutes=30)),
        (s4, now - timedelta(minutes=10)),
    ]
    generator, db = await _db_session()
    try:
        for session_id, ip, started, last_active, active, device in sessions:
            db.add(
                UserSession(
                    session_id=session_id,
                    ip_address=ip,
                    started_at=started,
                    last_active_at=last_active,
                    is_active=active,
                    device_type=device,
                )
            )
        await db.flush()
        for session_id, created in events:
            db.add(UserActivityEvent(session_id=session_id, event_type="page_view", created_at=created))
        for created in (now - timedelta(days=5), now - timedelta(days=40)):
            db.add(AuditEvent(event_type="sign_in", ip_address=ip_c, created_at=created))
        await db.commit()
    finally:
        await generator.aclose()
    return prefix, ip_a, ip_b, ip_c


@pytest.mark.asyncio
async def test_ip_activity_reports_exact_per_address_figures(async_client, admin_configured):
    headers = await _admin_headers(async_client)
    now = datetime.now(timezone.utc)
    prefix, ip_a, ip_b, ip_c = await _seed_ip_fixture(now)

    response = await async_client.get(
        f"/api/admin/analytics/ip-activity?days=30&q={prefix}&limit=100", headers=headers
    )
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["total_ips"] == 3
    assert body["sort"] == "last_seen"
    rows = {row["ip_address"]: row for row in body["items"]}
    # Newest activity first.
    assert [row["ip_address"] for row in body["items"]] == [ip_b, ip_a, ip_c]

    a, b, c = rows[ip_a], rows[ip_b], rows[ip_c]
    assert a["sessions"] == 1
    assert _close(a["first_seen_at"], now - timedelta(days=60))
    assert a["is_new"] is False
    assert _close(a["last_seen_at"], now - timedelta(days=2) + timedelta(hours=1))
    assert a["live"] is False
    assert a["devices"] == [{"device": "desktop", "count": 1}]
    assert a["events"] == 3

    assert b["sessions"] == 2
    assert _close(b["first_seen_at"], now - timedelta(days=10))
    # First seen 10 days ago: inside the window, but older than the 7-day "new" rule.
    assert b["is_new"] is False
    assert b["live"] is True
    assert sorted(d["device"] for d in b["devices"]) == ["desktop", "mobile"]
    assert b["events"] == 3
    assert b["sign_ins"] == 0 and b["last_sign_in_at"] is None

    assert c["events"] == 0
    assert c["share"] == 0.0
    assert c["sign_ins"] == 1
    assert _close(c["last_sign_in_at"], now - timedelta(days=5))

    for row in (a, b, c):
        assert row["share"] == round(row["events"] / body["total_events"], 4)
        assert row["is_loopback"] is False

    # A narrower window drops C and the older of B's sessions, and B is no
    # longer new: it was first seen before the window opened.
    narrow = (
        await async_client.get(
            f"/api/admin/analytics/ip-activity?days=7&q={prefix}", headers=headers
        )
    ).json()
    assert narrow["total_ips"] == 2
    narrow_rows = {row["ip_address"]: row for row in narrow["items"]}
    assert set(narrow_rows) == {ip_a, ip_b}
    assert narrow_rows[ip_b]["sessions"] == 1
    assert narrow_rows[ip_b]["is_new"] is False
    assert narrow_rows[ip_b]["events"] == 2


@pytest.mark.asyncio
async def test_ip_activity_sorts_and_pages(async_client, admin_configured):
    headers = await _admin_headers(async_client)
    prefix, ip_a, ip_b, ip_c = await _seed_ip_fixture(datetime.now(timezone.utc))

    async def order(sort, **extra):
        query = "&".join(f"{k}={v}" for k, v in extra.items())
        response = await async_client.get(
            f"/api/admin/analytics/ip-activity?days=30&q={prefix}&sort={sort}&{query}",
            headers=headers,
        )
        assert response.status_code == 200, response.text
        return [row["ip_address"] for row in response.json()["items"]]

    assert await order("sessions") == [ip_b, ip_a, ip_c]
    assert await order("events") == [ip_a, ip_b, ip_c]
    assert await order("first_seen") == [ip_b, ip_c, ip_a]
    assert await order("last_seen", limit=1, offset=1) == [ip_a]


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "query",
    ["days=0", "days=366", "limit=0", "limit=101", "offset=-1", "sort=bogus", "q=1%27%20OR"],
)
async def test_ip_activity_bounds_are_enforced(async_client, admin_configured, query):
    headers = await _admin_headers(async_client)
    response = await async_client.get(f"/api/admin/analytics/ip-activity?{query}", headers=headers)
    assert response.status_code == 422


@pytest.mark.asyncio
async def test_ip_activity_with_no_match_is_empty_not_an_error(async_client, admin_configured):
    headers = await _admin_headers(async_client)
    response = await async_client.get(
        "/api/admin/analytics/ip-activity?q=2001:db8:ffff:ffff:", headers=headers
    )
    assert response.status_code == 200
    body = response.json()
    assert body["total_ips"] == 0
    assert body["items"] == []


@pytest.mark.asyncio
async def test_ip_activity_includes_stored_location(async_client, admin_configured, monkeypatch):
    """R2: a stored `ip_locations` row reaches the item; an address without
    one, or a private one, has `location: null`. Lookups are off in the suite
    (conftest), so the page is served from stored rows alone."""
    requests = []

    def record(request):
        requests.append(request)
        return httpx.Response(500)

    monkeypatch.setattr(geoip_service, "transport", httpx.MockTransport(record))
    headers = await _admin_headers(async_client)
    now = datetime.now(timezone.utc)
    # Global (2a00:1450::/32), unlike the documentation-space fixture above.
    # 32 random bits in groups 3-4: rows persist across the tests on one xdist worker.
    block = (0x2A001450 << 96) | (uuid.uuid4().int >> 96 << 64)
    located, unlocated = (str(ipaddress.IPv6Address(block | n)) for n in (1, 2))
    prefix = located[:-1]  # the two differ only in their last digit
    generator, db = await _db_session()
    try:
        for ip in (located, unlocated):
            db.add(UserSession(session_id=uuid.uuid4(), ip_address=ip, started_at=now, last_active_at=now))
        db.add(
            IpLocation(
                ip_address=located,
                city="Milton Keynes",
                region="England",
                country="United Kingdom",
                country_code="GB",
            )
        )
        await db.commit()
    finally:
        await generator.aclose()

    response = await async_client.get(
        f"/api/admin/analytics/ip-activity?days=7&q={prefix}", headers=headers
    )
    assert response.status_code == 200, response.text
    rows = {row["ip_address"]: row for row in response.json()["items"]}
    assert rows[located]["location"] == {
        "city": "Milton Keynes",
        "region": "England",
        "country": "United Kingdom",
        "country_code": "GB",
    }
    assert rows[unlocated]["location"] is None
    assert requests == []

    # 2001:db8::/32 is documentation space: never located.
    doc_prefix, _, _, _ = await _seed_ip_fixture(now)
    body = (
        await async_client.get(
            f"/api/admin/analytics/ip-activity?days=30&q={doc_prefix}", headers=headers
        )
    ).json()
    assert body["items"] and all(row["location"] is None for row in body["items"])


@pytest.mark.asyncio
async def test_ip_activity_denies_regular_users(async_client, admin_configured):
    headers = await _login(async_client, _unique("regular"))
    assert (await async_client.get("/api/admin/users", headers=headers)).status_code == 403
    assert (
        await async_client.get("/api/admin/analytics/ip-activity", headers=headers)
    ).status_code == 403
