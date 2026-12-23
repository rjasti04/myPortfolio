"""R6: every /api/hunter route requires the Hunter permission, found by
enumerating the app (ADR-037, superuser-permissions spec R7).

The routes come from the OpenAPI schema, so a route added later is covered
the moment it exists: it fails here unless it answers 401 to an anonymous
caller, 403 to a regular user and to a superuser holding every permission but
Hunter, and never the permission 403 to a superuser holding Hunter alone. The
Gmail and Microsoft OAuth callbacks are the two documented exceptions (R22, R75).
"""

import re

import pytest

from server.auth.dependencies import require_permission
from server.auth.permissions import Permission
from server.main import app
from server.routes import (
    hunter_ai_routes,
    hunter_automation_routes,
    hunter_discovery_routes,
    hunter_export_routes,
    hunter_insights_routes,
    hunter_language_routes,
    hunter_routes,
    hunter_sponsor_routes,
)
from tests.backend.hunter_helpers import make_account, make_application

CALLBACK = "/api/hunter/mail/oauth/google/callback"
CALLBACKS = (CALLBACK, "/api/hunter/mail/oauth/microsoft/callback")
PLACEHOLDER_ID = "00000000-0000-4000-8000-000000000000"
SAFE_GETS = [
    "/api/hunter/profile", "/api/hunter/catalog", "/api/hunter/answers", "/api/hunter/documents",
    "/api/hunter/searches", "/api/hunter/postings", "/api/hunter/applications", "/api/hunter/vault/accounts",
    "/api/hunter/mail", "/api/hunter/mail/messages", "/api/hunter/suggestions", "/api/hunter/metrics",
    "/api/hunter/setup", "/api/hunter/automation/status",
]


def _hunter_operations():
    operations = []
    for path, methods in app.openapi()["paths"].items():
        if not path.startswith("/api/hunter") or path in CALLBACKS:
            continue
        concrete = re.sub(r"\{question_key\}", "work_auth_us", path)
        # A fixed id, not uuid4(): parallel workers must collect identical ids.
        concrete = re.sub(r"\{[^}]+\}", PLACEHOLDER_ID, concrete)
        operations += [(method.upper(), concrete) for method in methods]
    return operations


OPERATIONS = _hunter_operations()


def test_the_enumeration_sees_every_hunter_route():
    assert len(OPERATIONS) >= 40
    assert {path for _, path in OPERATIONS} >= set(SAFE_GETS)


def _depends_on(dependant, target) -> bool:
    return any(d.call is target or _depends_on(d, target) for d in dependant.dependencies)


REQUIRE_HUNTER = require_permission(Permission.HUNTER)
NOT_PERMITTED = {"detail": "Not permitted."}


def test_every_route_but_the_callbacks_carries_the_hunter_permission():
    for router in (
        hunter_ai_routes.router,
        hunter_routes.router,
        hunter_automation_routes.router,
        hunter_discovery_routes.router,
        hunter_export_routes.router,
        # Phase 3 (Revision 4, section 2.1b).
        hunter_insights_routes.router,
        hunter_sponsor_routes.router,
        hunter_language_routes.router,
    ):
        assert any(dep.dependency is REQUIRE_HUNTER for dep in router.dependencies)
        for route in router.routes:
            assert _depends_on(route.dependant, REQUIRE_HUNTER), route.path
    assert len(hunter_routes.callback_router.routes) == len(CALLBACKS)
    for route in hunter_routes.callback_router.routes:
        assert route.path.endswith(("/mail/oauth/google/callback", "/mail/oauth/microsoft/callback"))
        assert not _depends_on(route.dependant, REQUIRE_HUNTER)


@pytest.mark.asyncio
@pytest.mark.parametrize("method, path", OPERATIONS)
async def test_anonymous_is_401(async_client, method, path):
    response = await async_client.request(method, path, json={} if method in ("POST", "PUT", "PATCH") else None)
    assert response.status_code == 401, (method, path, response.text)


@pytest.mark.asyncio
async def test_a_regular_user_is_403_everywhere(async_client):
    account = await make_account(async_client, "access-user", role="user")
    for method, path in OPERATIONS:
        response = await async_client.request(
            method, path, json={} if method in ("POST", "PUT", "PATCH") else None, headers=account.headers
        )
        assert response.status_code == 403, (method, path, response.text)


@pytest.mark.asyncio
async def test_a_superuser_without_hunter_is_403_everywhere(async_client):
    """Holding the four other permissions opens nothing here."""
    others = [p for p in Permission if p is not Permission.HUNTER]
    account = await make_account(async_client, "access-others", permissions=others)
    for method, path in OPERATIONS:
        response = await async_client.request(
            method, path, json={} if method in ("POST", "PUT", "PATCH") else None, headers=account.headers
        )
        assert response.status_code == 403, (method, path, response.text)
        assert response.json() == NOT_PERMITTED, (method, path)


@pytest.mark.asyncio
async def test_a_hunter_only_superuser_is_never_refused_for_permission(async_client):
    """Whatever else a route says to an empty body (422, 404, a step-up 403 with
    its own code), it is never the permission refusal."""
    account = await make_account(async_client, "access-hunter-only", permissions=[Permission.HUNTER])
    for method, path in OPERATIONS:
        response = await async_client.request(
            method, path, json={} if method in ("POST", "PUT", "PATCH") else None, headers=account.headers
        )
        if response.status_code == 403:
            assert response.json() != NOT_PERMITTED, (method, path)


@pytest.mark.asyncio
@pytest.mark.parametrize("role", ["superuser", "admin"])
async def test_staff_get_2xx(async_client, monkeypatch, role):
    account = await make_account(async_client, f"access-{role}", role=role, monkeypatch=monkeypatch)
    for path in SAFE_GETS:
        response = await async_client.get(path, headers=account.headers)
        assert 200 <= response.status_code < 300, (role, path, response.text)


@pytest.mark.asyncio
async def test_another_users_application_is_404_not_403(async_client):
    owner = await make_account(async_client, "access-owner")
    other = await make_account(async_client, "access-other")
    application_id = await make_application(owner.user_id)
    bodies = {"/approve": {"package_sha256": "0" * 64}, "/resolve-uncertain": {"outcome": "submitted"},
              "/move": {"to": "skipped"}}
    for method, suffix in (
        ("GET", ""), ("POST", "/skip"), ("POST", "/approve"), ("POST", "/applied"),
        ("POST", "/unschedule"), ("POST", "/resolve-uncertain"), ("POST", "/move"),
    ):
        body = bodies.get(suffix, {})
        response = await async_client.request(
            method, f"/api/hunter/applications/{application_id}{suffix}", json=body if method == "POST" else None,
            headers=other.headers,
        )
        assert response.status_code == 404, (suffix, response.text)


# Network and Prep were removed (spec 2026-12-23, N1): every path their two
# route modules served, each with every method it took there.
REMOVED_NETWORK_AND_PREP = [
    ("GET", "/hunter/contacts"), ("POST", "/hunter/contacts"), ("POST", "/hunter/contacts/import"),
    ("GET", "/hunter/contacts/{id}"), ("PATCH", "/hunter/contacts/{id}"), ("DELETE", "/hunter/contacts/{id}"),
    ("GET", "/hunter/contacts/{id}/interactions"), ("POST", "/hunter/contacts/{id}/interactions"),
    ("POST", "/hunter/contacts/{id}/draft"),
    ("GET", "/hunter/prep/sessions"), ("POST", "/hunter/prep/sessions"), ("GET", "/hunter/prep/sessions/{id}"),
    ("DELETE", "/hunter/prep/sessions/{id}"), ("POST", "/hunter/prep/sessions/{id}/answers"),
    ("POST", "/hunter/prep/sessions/{id}/complete"),
    ("GET", "/hunter/prep/briefs"), ("POST", "/hunter/prep/briefs"), ("GET", "/hunter/prep/briefs/{id}"),
    ("DELETE", "/hunter/prep/briefs/{id}"),
]


def test_no_route_of_network_or_prep_is_registered():
    """Neither mount (under `/api`, and the root copy kept out of the schema)
    has a route for `/hunter/contacts*` or `/hunter/prep*`."""
    paths = {getattr(route, "path", "") for route in app.routes}
    for prefix in ("/api/hunter", "/hunter"):
        assert not {p for p in paths if p.startswith((f"{prefix}/contacts", f"{prefix}/prep"))}, prefix


@pytest.mark.asyncio
@pytest.mark.parametrize("mount", ["/api", ""])
async def test_every_removed_network_and_prep_path_is_404(async_client, mount):
    """A superuser holding Hunter is let through every Hunter router, so a 404
    here is the path being gone, not a permission refusal in disguise."""
    account = await make_account(async_client, f"access-removed{mount.strip('/')}", permissions=[Permission.HUNTER])
    for method, path in REMOVED_NETWORK_AND_PREP:
        url = mount + path.replace("{id}", PLACEHOLDER_ID)
        response = await async_client.request(
            method, url, json={} if method in ("POST", "PATCH") else None, headers=account.headers
        )
        assert response.status_code == 404, (method, url, response.status_code, response.text)


@pytest.mark.asyncio
@pytest.mark.parametrize("callback", CALLBACKS)
async def test_the_callback_is_reachable_without_a_bearer(async_client, callback):
    response = await async_client.get(callback, params={"state": "x", "code": "y"})
    # No cookie: refused by its own binding, not by a 401.
    assert response.status_code == 303
    assert "mail=error" in response.headers["location"]
