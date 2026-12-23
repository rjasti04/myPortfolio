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


# --- Quant (ADR-035, spec 2026-11-28 "PR 3 contract") ---------------------------------------
#
# `quant/src/` calls the API through `quantSend(path, { method, json })` and
# `quantFetchOrThrow(path, { method, json })`, both of which go through `quantUrl(path)` in
# `quant/src/api/client.ts`. This one reads every Quant helper call's first argument and method.
# Listed rather than derived, like HUNTER_PATHS: each (method, path) the page uses, with ids as
# `{}` and the query string dropped. Three calls pass a variable rather than a literal - the
# lifecycle buttons (`/deployments/${id}/${path}`), the limits tab's `save(path)` and the paper
# tab's list of ledgers - so a listed path counts as called when a `send` pattern matches it and
# its variable segment is a string literal in the page, or when the path itself is one.

QUANT_JS = sorted(
    path
    for root in (REPO / "quant" / "src",)
    for path in (*root.rglob("*.ts"), *root.rglob("*.tsx"))
    if "/test/" not in path.as_posix() and "/test." not in path.as_posix()
)
QUANT_CALLS = [
    ("GET", "/catalog"),
    ("GET", "/presets"),
    ("GET", "/overview"),
    ("GET", "/tickers/search"),
    ("POST", "/tickers/validate"),
    ("POST", "/universe/check"),
    ("POST", "/tickers/broker-check"),
    ("POST", "/step-up"),
    ("GET", "/deployments"),
    ("POST", "/deployments"),
    ("POST", "/deployments/preview"),
    ("GET", "/deployments/{}"),
    ("PATCH", "/deployments/{}"),
    ("PUT", "/deployments/{}/preregistration"),
    ("PUT", "/deployments/{}/limits"),
    ("PUT", "/deployments/{}/risk"),
    ("POST", "/deployments/{}/shadow"),
    ("POST", "/deployments/{}/activate"),
    ("POST", "/deployments/{}/pause"),
    ("POST", "/deployments/{}/stop"),
    ("GET", "/limits"),
    ("PUT", "/limits"),
    ("GET", "/portfolio-limits"),
    ("PUT", "/portfolio-limits"),
    ("GET", "/budgets"),
    ("PUT", "/budgets"),
    ("POST", "/kill-switch"),
    ("GET", "/backtests"),
    ("POST", "/backtests"),
    ("GET", "/backtests/{}"),
    ("POST", "/backtests/{}/holdout"),
    ("GET", "/jobs/{}"),
    ("GET", "/nav"),
    ("GET", "/exposure"),
    ("GET", "/risk-events"),
    ("GET", "/orders"),
    ("GET", "/fills"),
    ("GET", "/data/health"),
    ("GET", "/alerts"),
    ("POST", "/alerts/{}/ack"),
]


def _js_string(text: str, start: int) -> tuple[str, int]:
    """The JS string literal opening at `text[start]`, `${...}` as `{}`; returns (value, end)."""
    quote, out, i = text[start], [], start + 1
    while i < len(text):
        char = text[i]
        if char == "\\":
            out.append(text[i + 1])
            i += 2
        elif quote == "`" and text.startswith("${", i):
            depth, i = 1, i + 2
            while depth:
                depth += {"{": 1, "}": -1}.get(text[i], 0)
                i += 1
            out.append("{}")
        elif char == quote:
            return "".join(out), i + 1
        else:
            out.append(char)
            i += 1
    raise ValueError("unterminated string literal")


def _call_tail(text: str, start: int) -> str:
    """The rest of a call, from `start` to its closing parenthesis (strings skipped)."""
    depth, i = 1, start
    while i < len(text) and depth:
        char = text[i]
        if char in "\"'`":
            _, i = _js_string(text, i)
            continue
        depth += {"(": 1, "[": 1, "{": 1, ")": -1, "]": -1, "}": -1}.get(char, 0)
        i += 1
    return text[start:i]


def _sends(files: list[Path], helpers: str) -> dict[tuple[str, str], set[str]]:
    """(method, path) of every call of a helper with a literal path, mapped to its files."""
    found: dict[tuple[str, str], set[str]] = {}
    for js in files:
        text = js.read_text(encoding="utf-8")
        for match in re.finditer(rf"\b(?:{helpers})\s*(?:<[^>]+>)?\s*\(\s*", text):
            if text[match.end()] not in "\"'`":
                continue  # a variable
            path, end = _js_string(text, match.end())
            method = re.search(r"\b(?:method:\s*[\"']([A-Z]+)[\"'])", _call_tail(text, end))
            found.setdefault((method.group(1) if method else "GET", _normalise(path)), set()).add(js.name)
    return found


def _quant_sends() -> dict[tuple[str, str], set[str]]:
    """Every literal Quant helper call. The listed paths below cover the calls with a variable."""
    return _sends(QUANT_JS, "quantSend|quantFetchOrThrow")


def _operations(app) -> dict[str, set[str]]:
    """The methods of every path the app serves, with its parameters as `{}`."""
    return {re.sub(r"\{[^}]+\}", "{}", path): set(methods) for path, methods in app.openapi()["paths"].items()}


def _segments_match(pattern: str, path: str) -> list[str] | None:
    """The values `{}` in `pattern` take to spell `path`, or None when it cannot."""
    regex = "^" + re.escape(pattern).replace(r"\{\}", "([^/]+)") + "$"
    hit = re.match(regex, path)
    return None if hit is None else list(hit.groups())


def test_the_quant_page_builds_every_call_on_the_quant_prefix():
    """Quant helpers must stay on the `/quant` prefix; the scan must find enough calls."""
    api = (REPO / "quant" / "src" / "api" / "client.ts").read_text(encoding="utf-8")
    assert "return `${getApiBaseUrl()}/quant${suffix}`;" in api
    assert "authenticatedFetch(quantUrl(path), init)" in api
    assert len(_quant_sends()) >= 25


def test_every_quant_call_the_frontend_makes_is_listed():
    listed = set(QUANT_CALLS)
    unlisted = {
        call: sorted(files)
        for call, files in _quant_sends().items()
        if not any(m == call[0] and _segments_match(call[1], p) is not None for m, p in listed)
    }
    assert unlisted == {}, f"Quant calls missing from QUANT_CALLS: {unlisted}"

    source = "\n".join(js.read_text(encoding="utf-8") for js in QUANT_JS)
    sends = list(_quant_sends())

    def called(path: str) -> bool:
        if f'"{path}"' in source:
            return True  # passed to `send` through a variable (limits save, paper ledgers)
        for _, pattern in sends:
            values = _segments_match(pattern, path)
            if values is not None and all(v == "{}" or f'"{v}"' in source for v in values):
                return True
        return False

    stale = sorted(f"{m} {p}" for m, p in QUANT_CALLS if not called(p))
    assert stale == [], f"listed in QUANT_CALLS but no longer called by the page: {stale}"


@pytest.mark.parametrize("method,path", QUANT_CALLS, ids=[f"{m} {p}" for m, p in QUANT_CALLS])
def test_every_quant_call_is_served(app, method, path):
    """Each (method, path) the Quant page uses exists on the app, so a drifted path or verb
    fails here rather than in the browser."""
    operations = _operations(app)
    full = f"{API_PREFIX}/quant{path}"
    assert full in operations, f"{full} is not served"
    assert method.lower() in operations[full], f"{full} does not take {method}"


# --- The new Hunter app (ADR-039, spec 2026-12-23) -------------------------------------------
#
# `apps/hunter/src/` calls the API through `request(path, { method, json })` and
# `respond(path)`, which put `/hunter` in front. It replaces the live page call for call, so
# its paths have to be among HUNTER_PATHS.

HUNTER_APP_TS = sorted(
    path for suffix in ("*.ts", "*.tsx") for path in (REPO / "apps" / "hunter" / "src").rglob(suffix)
)


def _hunter_app_sends() -> dict[tuple[str, str], set[str]]:
    return _sends(HUNTER_APP_TS, "request|respond")


def test_the_scan_sees_every_call_of_the_hunter_app():
    client = REPO / "apps" / "hunter" / "src" / "api" / "client.ts"
    assert "authenticatedFetch(`/hunter${path}`" in client.read_text(encoding="utf-8")
    assert len(_hunter_app_sends()) >= 12

    # A path that is no literal, or a request that goes round the client, would not be seen.
    others = {path.name: path.read_text(encoding="utf-8") for path in HUNTER_APP_TS if path != client}
    hidden = re.compile(r"(?<!function )\b(?:request|respond)\s*(?:<[^>]+>)?\s*\(\s*[^\"'`\s]")
    assert [name for name, text in others.items() if hidden.search(text)] == []
    around = {name for name, text in others.items() if re.search(r"authenticatedFetch\s*\(|\bfetch\s*\(", text)}
    assert around == {"session.tsx"}, "only the session gate asks for something outside /hunter"


def test_every_call_of_the_hunter_app_is_served_and_known(app):
    operations = _operations(app)
    for (method, path), files in _hunter_app_sends().items():
        full = f"{API_PREFIX}/hunter{path}"
        assert method.lower() in operations.get(full, set()), f"{method} {full} ({sorted(files)}) is not served"
        assert f"/hunter{path}" in HUNTER_PATHS, f"{path} is not a call of the live page"
