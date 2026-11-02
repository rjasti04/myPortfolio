"""Asserts every endpoint the deployed frontend calls exists on the backend.

The frontend is a static bundle talking to this API over a hardcoded base URL,
so nothing but a running browser ever checked that the two agree. Three routes
had silently drifted apart:

  POST /auth/logout                  - no route at all, and auth.js discards the
                                       failure, so a "logged out" refresh token
                                       stayed valid for its full 30-day life
  POST /auth/sessions/revoke-others  - no route; the service function existed
  POST /auth/delete-account          - the API only served DELETE /auth/account

Path coverage is the assertion that matters here. Method detection from static
JavaScript is heuristic (the nearest `method:` literal to a call site), so it is
reported for context but only enforced where it can be determined unambiguously.
"""

import os
import re
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[3]
FRONTEND_JS = sorted((REPO / "frontend" / "js").glob("*.js")) + sorted(
    (REPO / "frontend" / "js" / "hunter").glob("*.js")
)

# Every /api/hunter path the Hunter page calls (spec R26). Listed rather than
# derived, so a new call has to be added here on purpose, and the set must
# match the frontend exactly: a call nobody listed fails as surely as a
# listed route the backend does not serve.
HUNTER_PATHS = [
    "/hunter/profile",
    # A user's own Bedrock API keys (ADR-030).
    "/hunter/ai-keys",
    "/hunter/ai-keys/active",
    "/hunter/ai-keys/{}",
    "/hunter/ai-keys/{}/test",
    "/hunter/catalog",
    "/hunter/answers",
    "/hunter/answers/{}",
    "/hunter/setup",
    "/hunter/documents",
    "/hunter/documents/{}",
    "/hunter/documents/{}/activate",
    "/hunter/documents/{}/file",
    "/hunter/documents/{}/parse",
    "/hunter/documents/{}/target-title",
    "/hunter/searches",
    "/hunter/searches/{}",
    "/hunter/links",
    "/hunter/applications",
    "/hunter/applications/{}",
    "/hunter/applications/{}/tailor",
    "/hunter/applications/{}/approve",
    "/hunter/applications/{}/applied",
    "/hunter/applications/{}/outcome",
    "/hunter/applications/{}/skip",
    "/hunter/applications/{}/fetch-jd",
    "/hunter/applications/bulk-skip",
    "/hunter/enrich",
    "/hunter/step-up",
    "/hunter/vault/accounts",
    "/hunter/vault/accounts/{}",
    "/hunter/vault/accounts/{}/reveal",
    "/hunter/vault/accounts/{}/rotate",
    "/hunter/vault/export",
    "/hunter/mail",
    "/hunter/mail/google/start",
    "/hunter/mail/imap",
    "/hunter/mail/forward",
    "/hunter/mail/messages",
    "/hunter/suggestions",
    "/hunter/suggestions/{}/approve",
    "/hunter/suggestions/{}/decline",
    "/hunter/metrics",
    # Phase 2 (R88): automation, pipeline moves, follow-ups, export, Microsoft mail.
    "/hunter/automation/status",
    "/hunter/automation/confirm",
    "/hunter/automation/pause",
    "/hunter/automation/resume",
    "/hunter/applications/{}/unschedule",
    "/hunter/applications/{}/resolve-uncertain",
    "/hunter/applications/{}/move",
    "/hunter/applications/{}/undo",
    "/hunter/follow-ups",
    "/hunter/follow-ups/{}/sent",
    "/hunter/follow-ups/{}/dismiss",
    "/hunter/applications/export",
    "/hunter/mail/microsoft/start",
    # Phase 2 discovery (R79, R87).
    "/hunter/discovery/status",
    "/hunter/searches/{}/poll-now",
    # Phase 2 Workday (R69, R72, R74, R87).
    "/hunter/portal-automation",
    "/hunter/vault/accounts/{}/bot-access",
    "/hunter/vault/accounts/{}/status-checks",
    # Phase 3 (R122-R125): contacts, practice and briefs, sponsors, experiments,
    # retargeting, translation and LinkedIn text.
    "/hunter/contacts",
    "/hunter/contacts/import",
    "/hunter/contacts/{}",
    "/hunter/contacts/{}/draft",
    "/hunter/contacts/{}/interactions",
    "/hunter/prep/sessions",
    "/hunter/prep/sessions/{}",
    "/hunter/prep/sessions/{}/answers",
    "/hunter/prep/sessions/{}/complete",
    "/hunter/prep/briefs",
    "/hunter/prep/briefs/{}",
    "/hunter/sponsors/lookup",
    "/hunter/sponsors/status",
    "/hunter/experiments",
    "/hunter/experiments/{}/stop",
    "/hunter/insights/retargeting",
    "/hunter/insights/retargeting/{}/dismiss",
    "/hunter/translations",
    "/hunter/translations/{}/docx",
    "/hunter/linkedin-text",
    # Spec 2026-10-28 (R14, R19, R21): the late job's switch to the employer's
    # site, and Autonomous mode's own portal account opt-in.
    "/hunter/applications/{}/employer-switch",
    "/hunter/portal-automation/autonomous",
    # Spec 2026-10-28 (R29, R30): follow a company by link, and mute one.
    "/hunter/boards",
    "/hunter/boards/{}",
    # Spec 2026-11-01 (Domain Bridge & Outreach): generate tailored outreach drafts
    "/hunter/applications/{}/outreach",
]

# The frontend pins this prefix in analytics.js; every call is built from it.
API_PREFIX = "/api"


def _normalise(path: str) -> str:
    """`/sessions/${id}/events` -> `/sessions/{}/events`, query string dropped."""
    path = path.split("?")[0]
    path = re.sub(r"\$\{[^}]+\}", "{}", path)
    return path.rstrip("/") or "/"


def _frontend_endpoints() -> dict[str, set[str]]:
    """Every `${API_BASE}/...` template literal, mapped to the files using it."""
    found: dict[str, set[str]] = {}
    for js in FRONTEND_JS:
        for match in re.finditer(r"`\$\{API_BASE\}(/[^`]*)`", js.read_text(encoding="utf-8")):
            found.setdefault(_normalise(match.group(1)), set()).add(js.name)
    return found


def _backend_paths(app) -> set[str]:
    return {re.sub(r"\{[^}]+\}", "{}", path) for path in app.openapi()["paths"]}


@pytest.fixture(scope="module")
def app():
    os.environ.setdefault("JWT_SECRET", "test-only-jwt-secret-not-for-any-real-deployment")
    from server.main import app as fastapi_app

    return fastapi_app


def test_the_frontend_actually_calls_the_api():
    """Guards the extraction itself: a refactor that renames API_BASE would
    otherwise turn every assertion below into a vacuous pass."""
    endpoints = _frontend_endpoints()
    assert len(endpoints) >= 20, (
        f"only found {len(endpoints)} frontend endpoints; the API_BASE template "
        "pattern probably changed and this contract test has gone blind"
    )


def test_every_frontend_endpoint_exists_on_the_backend(app):
    backend = _backend_paths(app)
    missing = {
        path: sorted(files)
        for path, files in _frontend_endpoints().items()
        if API_PREFIX + path not in backend
    }
    assert missing == {}, (
        "the frontend calls endpoints the API does not serve: "
        + "; ".join(f"{p} (from {', '.join(f)})" for p, f in sorted(missing.items()))
    )


@pytest.mark.parametrize(
    "path",
    [
        "/auth/logout",
        "/auth/sessions/revoke-others",
        "/auth/delete-account",
        # Newer routes, listed for the same reason: a regression should name the
        # route rather than appear as one entry in a set difference.
        "/auth/verify-email",
        "/auth/resend-verification",
        "/contact",
        "/chat/history",
    ],
)
def test_previously_missing_routes_are_served(app, path):
    """Explicit cases, so a regression names the exact route rather than
    appearing as one entry in a set difference."""
    assert API_PREFIX + path in _backend_paths(app)


def test_logout_revokes_tokens_rather_than_only_clearing_the_client(app):
    """auth.js wraps its logout call in `catch(e){}`, so a missing or broken
    route is invisible from the UI - the user appears logged out while their
    refresh token stays valid. Assert the route reaches the revoking service."""
    import inspect

    from server.routes import auth_routes

    source = inspect.getsource(auth_routes)
    logout = source.split("/logout")[1].split("@router")[0]
    assert "logout_user" in logout, "the logout route must delegate to auth_service.logout_user"

    from server.services import auth_service

    # One device's refresh token, not the whole set: the behaviour is covered
    # end to end in test_auth.py; this only pins that the service still writes.
    service = inspect.getsource(auth_service.logout_user)
    assert "update(RefreshToken)" in service and "is_revoked=True" in service


def test_every_hunter_path_the_frontend_calls_is_listed():
    called = {path for path in _frontend_endpoints() if path.startswith("/hunter")}
    assert called == set(HUNTER_PATHS), (
        f"unlisted: {sorted(called - set(HUNTER_PATHS))}; listed but not called: "
        f"{sorted(set(HUNTER_PATHS) - called)}"
    )


@pytest.mark.parametrize("path", HUNTER_PATHS)
def test_every_hunter_path_is_served(app, path):
    assert API_PREFIX + path in _backend_paths(app)
