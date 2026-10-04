"""Dynamic access control test enumerating all /api/hunter/* routes (R6).

Enforces:
- Regular user -> 403 Forbidden ("Not permitted.")
- Anonymous user -> 401 Unauthorized
- Superuser and Admin -> allowed past role gate (not 401 or 403 role denial)
- Another user's resource -> 404 Not Found (never 403)
- Documented exception: GET /api/hunter/mail/oauth/google/callback
"""

from contextlib import asynccontextmanager
from datetime import datetime, timezone
import re
import uuid
import pytest
from sqlalchemy import select

from server.auth import dependencies as auth_dependencies
from server.db.database import get_db
from server.main import app
from server.models.user import User
from tests.backend.helpers import register_verified_account

ADMIN_EMAIL = "admin-hunter-access@example.com"
PASSWORD = "Str0ngPassw0rd!"

OAUTH_CALLBACK_EXCEPTION = "/api/hunter/mail/oauth/google/callback"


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


def _get_hunter_routes() -> list[tuple[str, str]]:
    """Dynamically enumerates all unique (method, path) pairs under /api/hunter."""
    endpoints = set()

    # 1. Inspect app.routes handling both Starlette Route and FastAPI _IncludedRouter
    for entry in app.routes:
        if type(entry).__name__ == "_IncludedRouter":
            inc_prefix = getattr(getattr(entry, "include_context", None), "prefix", "")
            router = getattr(entry, "original_router", None)
            if router and hasattr(router, "routes"):
                for subroute in router.routes:
                    path = f"{inc_prefix}{getattr(subroute, 'path', '')}"
                    methods = getattr(subroute, "methods", set())
                    if path.startswith("/api/hunter"):
                        if path == OAUTH_CALLBACK_EXCEPTION:
                            continue
                        for method in methods:
                            if method not in ("HEAD", "OPTIONS"):
                                endpoints.add((method.upper(), path))
        else:
            path = getattr(entry, "path", None)
            methods = getattr(entry, "methods", None)
            if path and methods and path.startswith("/api/hunter"):
                if path == OAUTH_CALLBACK_EXCEPTION:
                    continue
                for method in methods:
                    if method not in ("HEAD", "OPTIONS"):
                        endpoints.add((method.upper(), path))

    # 2. Cross-check with app.openapi() paths
    for path, path_item in app.openapi().get("paths", {}).items():
        if path.startswith("/api/hunter"):
            if path == OAUTH_CALLBACK_EXCEPTION:
                continue
            for method in path_item.keys():
                if method.upper() not in ("HEAD", "OPTIONS"):
                    endpoints.add((method.upper(), path))

    return sorted(endpoints)


def _resolve_templated_path(path: str) -> str:
    """Substitutes path parameters like {id} with sample UUIDs for HTTP dispatch."""
    resolved = re.sub(r"\{[^}]*id[^}]*\}", str(uuid.uuid4()), path)
    resolved = re.sub(r"\{question_key\}", "sample_question", resolved)
    return resolved


async def _create_user(async_client, email: str, is_admin: bool = False, is_superuser: bool = False) -> dict[str, str]:
    await register_verified_account(async_client, email, PASSWORD)
    login_res = await async_client.post(
        "/api/auth/login", json={"email": email, "password": PASSWORD}
    )
    assert login_res.status_code == 200, login_res.text
    token = login_res.json()["access_token"]
    headers = {"Authorization": f"Bearer {token}"}

    if is_superuser:
        async with _test_db() as db:
            user_res = await db.execute(select(User).where(User.email == email))
            user = user_res.scalars().first()
            user.superuser_granted_at = datetime.now(timezone.utc)
            db.add(user)
            await db.commit()

    return headers


@pytest.mark.asyncio
async def test_hunter_routes_enumeration_exists():
    """Ensures at least the initial S2 Hunter routes are enumerated."""
    routes = _get_hunter_routes()
    assert len(routes) >= 5, f"Expected at least 5 Hunter routes in S2, found: {routes}"


@pytest.mark.asyncio
async def test_every_hunter_route_rejects_anonymous(async_client, admin_configured):
    """Anonymous calls to any /api/hunter/* route return 401."""
    routes = _get_hunter_routes()
    for method, path in routes:
        test_path = _resolve_templated_path(path)
        res = await async_client.request(method, test_path)
        assert res.status_code == 401, (
            f"Expected 401 for anonymous {method} {test_path}, got {res.status_code}: {res.text}"
        )


@pytest.mark.asyncio
async def test_every_hunter_route_rejects_regular_user(async_client, admin_configured):
    """Regular user (authenticated, but neither admin nor superuser) gets 403 Forbidden."""
    user_headers = await _create_user(
        async_client, "regular-hunter-user@example.com", is_admin=False, is_superuser=False
    )
    routes = _get_hunter_routes()
    for method, path in routes:
        test_path = _resolve_templated_path(path)
        res = await async_client.request(method, test_path, headers=user_headers)
        assert res.status_code == 403, (
            f"Expected 403 for regular user {method} {test_path}, got {res.status_code}: {res.text}"
        )
        assert res.json().get("detail") == "Not permitted.", (
            f"Expected 'Not permitted.' detail on {method} {test_path}, got {res.text}"
        )


@pytest.mark.asyncio
async def test_hunter_routes_allow_superuser_past_role_gate(async_client, admin_configured):
    """Superuser passes role gate (does not receive 401 or 403 'Not permitted.')."""
    superuser_headers = await _create_user(
        async_client, "superuser-hunter@example.com", is_admin=False, is_superuser=True
    )
    routes = _get_hunter_routes()
    for method, path in routes:
        test_path = _resolve_templated_path(path)
        res = await async_client.request(method, test_path, headers=superuser_headers)
        # May be 2xx, 400, 404, 422, or 403 'step_up_required', but NOT 401 or 403 'Not permitted.'
        assert res.status_code != 401, f"Unexpected 401 for superuser on {method} {test_path}"
        if res.status_code == 403:
            assert res.json().get("detail") == "step_up_required", (
                f"Superuser blocked by role gate on {method} {test_path}: {res.text}"
            )


@pytest.mark.asyncio
async def test_hunter_routes_allow_admin_past_role_gate(async_client, admin_configured):
    """Admin passes role gate (does not receive 401 or 403 'Not permitted.')."""
    admin_headers = await _create_user(
        async_client, ADMIN_EMAIL, is_admin=True, is_superuser=False
    )
    routes = _get_hunter_routes()
    for method, path in routes:
        test_path = _resolve_templated_path(path)
        res = await async_client.request(method, test_path, headers=admin_headers)
        assert res.status_code != 401, f"Unexpected 401 for admin on {method} {test_path}"
        if res.status_code == 403:
            assert res.json().get("detail") == "step_up_required", (
                f"Admin blocked by role gate on {method} {test_path}: {res.text}"
            )


@pytest.mark.asyncio
async def test_another_users_resource_returns_404_never_403(async_client, admin_configured):
    """Accessing another user's account returns 404, never 403 (R6)."""
    # Create an account under User A
    user_a_headers = await _create_user(
        async_client, "user-a-hunter@example.com", is_admin=False, is_superuser=True
    )
    create_res = await async_client.post(
        "/api/hunter/vault/accounts",
        headers=user_a_headers,
        json={
            "company_name": "User A Corp",
            "login_url": "https://jobs.usera.com/login",
            "login_email": "usera@example.com",
            "vendor": "other",
            "origin": "user_imported",
            "password": "PasswordForUserA123!",
        },
    )
    assert create_res.status_code == 201
    account_a_id = create_res.json()["id"]

    # Now User B (also superuser) steps up and attempts to reveal or delete User A's account
    user_b_headers = await _create_user(
        async_client, "user-b-hunter@example.com", is_admin=False, is_superuser=True
    )
    stepup_b = await async_client.post(
        "/api/hunter/step-up",
        headers=user_b_headers,
        json={"password": PASSWORD},
    )
    assert stepup_b.status_code == 200

    # Reveal User A's account as User B -> 404 Not Found (NEVER 403)
    reveal_res = await async_client.post(
        f"/api/hunter/vault/accounts/{account_a_id}/reveal",
        headers=user_b_headers,
    )
    assert reveal_res.status_code == 404, (
        f"Expected 404 for another user's resource, got {reveal_res.status_code}: {reveal_res.text}"
    )

    # Step up User B again
    await async_client.post(
        "/api/hunter/step-up",
        headers=user_b_headers,
        json={"password": PASSWORD},
    )

    # Delete User A's account as User B -> 404 Not Found (NEVER 403)
    del_res = await async_client.delete(
        f"/api/hunter/vault/accounts/{account_a_id}",
        headers=user_b_headers,
    )
    assert del_res.status_code == 404, (
        f"Expected 404 for another user's resource, got {del_res.status_code}: {del_res.text}"
    )
