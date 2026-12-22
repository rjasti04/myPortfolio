"""docs/SECURITY.md "Routes without a login" is the whole list, and stays it.

A reviewer reads that table to tell a public route from a forgotten guard, so a route
missing from it is a false alarm and a row left behind excuses a real one. `/health` and
`/system/pipeline` were missing for as long as the list was kept by hand.
"""

import re
from pathlib import Path

import pytest
from starlette.routing import Mount, Route

from server.auth.dependencies import get_current_user
from server.auth.session_token import require_session_access
from server.main import app

ROOT = Path(__file__).resolve().parents[3]
# `require_admin`, `require_permission` and `require_step_up` all reach `get_current_user`.
GUARDS = {get_current_user, require_session_access}


# FastAPI's own pages: the schema and its two viewers.
FRAMEWORK = {"/openapi.json", "/docs", "/docs/oauth2-redirect", "/redoc"}


def _operations(routes):
    """Every operation, through FastAPI's lazily included routers. A kind of route that
    this cannot look into, such as a mounted app, is an error and not a gap."""
    for route in routes:
        if getattr(route, "dependant", None) is not None:
            yield route
            continue
        inner = getattr(getattr(route, "original_router", route), "routes", None)
        if inner:
            yield from _operations(inner)
        elif getattr(route, "path", None) not in FRAMEWORK:
            raise AssertionError(f"cannot tell whether this route takes a guard: {route!r}")


def _is_guarded(dependant) -> bool:
    return any(d.call in GUARDS or _is_guarded(d) for d in dependant.dependencies)


OPERATIONS = list(_operations(app.routes))


def _unguarded() -> set[str]:
    return {f"{method} {route.path.rstrip('/')}" for route in OPERATIONS
            if not _is_guarded(route.dependant) for method in route.methods}


def _section(path: str, heading: str) -> str:
    text = (ROOT / path).read_text(encoding="utf-8")
    level = heading.split(" ", 1)[0]
    body = text.split(f"\n{heading}\n", 1)[1]
    return re.split(rf"\n{level} ", body, maxsplit=1)[0]


def _documented() -> set[str]:
    rows = [line.split("|")[1] for line in
            _section("docs/SECURITY.md", "## Routes without a login").splitlines()
            if line.startswith("| `")]
    return {name for cell in rows for name in re.findall(r"`([A-Z]+ /[^`]+)`", cell)}


def test_the_walk_sees_the_whole_api():
    """An empty walk would agree with an empty list."""
    paths = {path.removeprefix("/api") for path in app.openapi()["paths"]}
    assert len(paths) >= 150
    assert paths <= {route.path for route in OPERATIONS}


def test_the_walk_does_not_pass_over_a_route_it_cannot_read():
    async def app_of_its_own(scope, receive, send):
        """An ASGI app, as `app.mount()` takes."""

    for route in (Mount("/files", app=app_of_its_own), Route("/raw", lambda request: None)):
        with pytest.raises(AssertionError, match="cannot tell"):
            list(_operations([route]))


def test_every_route_without_a_guard_is_documented():
    missing = _unguarded() - _documented()
    assert not missing, f"no guard, and not in docs/SECURITY.md: {sorted(missing)}"


def test_no_documented_route_has_gained_a_guard_or_gone():
    stale = _documented() - _unguarded()
    assert not stale, f"in docs/SECURITY.md, but guarded or gone: {sorted(stale)}"


def test_the_review_policy_and_the_audit_skill_name_the_same_section():
    for path in ("REVIEW.md", ".claude/skills/security-audit/SKILL.md"):
        text = (ROOT / path).read_text(encoding="utf-8")
        assert "Routes without a login" in text, path
        for route in ("GET /health", "GET /system/pipeline"):
            assert f"`{route}`" in text, f"{path} does not name {route}"
