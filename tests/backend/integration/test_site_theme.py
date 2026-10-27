"""The site default theme (R5-R7, ADR-033): an anonymous, cacheable read and
the admin's writes."""

import pytest
import pytest_asyncio
from sqlalchemy import delete, select

from server.models.audit_event import AuditEvent
from server.models.site_theme import SiteTheme
from tests.backend.hunter_helpers import db_session, make_account

THEME = "/api/theme"
ADMIN_THEME = "/api/admin/theme"
BODY = {"mode": "dark", "primary": "#1A2B3C", "secondary": "#abcdef", "accent": "#00FF7f"}


@pytest_asyncio.fixture(autouse=True)
async def no_theme():
    """The database lives for the whole session: each case starts with no row."""
    async with db_session() as db:
        await db.execute(delete(SiteTheme))
        await db.commit()
    yield
    async with db_session() as db:
        await db.execute(delete(SiteTheme))
        await db.commit()


@pytest.mark.asyncio
async def test_before_a_save_the_anonymous_read_is_null(async_client):
    response = await async_client.get(THEME)
    assert response.status_code == 200
    assert response.json() == {"theme": None}
    assert response.headers["cache-control"] == "public, max-age=300"


@pytest.mark.asyncio
async def test_the_anonymous_read_ignores_a_bad_token(async_client):
    """No auth dependency at all: even an invalid bearer is not looked at."""
    response = await async_client.get(THEME, headers={"Authorization": "Bearer not-a-token"})
    assert response.status_code == 200 and response.json() == {"theme": None}


@pytest.mark.asyncio
async def test_the_admin_saves_and_everyone_reads_it(async_client, monkeypatch):
    admin = await make_account(async_client, "theme-admin", role="admin", monkeypatch=monkeypatch)
    saved = await async_client.put(ADMIN_THEME, json=BODY, headers=admin.headers)
    assert saved.status_code == 200, saved.text
    out = saved.json()
    assert {k: out[k] for k in ("mode", "primary", "secondary", "accent")} == {
        "mode": "dark", "primary": "#1a2b3c", "secondary": "#abcdef", "accent": "#00ff7f",
    }
    assert out["updated_at"]

    read = await async_client.get(THEME)
    assert read.status_code == 200
    assert read.headers["cache-control"] == "public, max-age=300"
    assert read.json() == out
    assert set(read.json()) == {"mode", "primary", "secondary", "accent", "updated_at"}

    async with db_session() as db:
        row = await db.get(SiteTheme, 1)
        assert row.updated_by == admin.user_id
        audit = await db.scalar(select(AuditEvent).where(
            AuditEvent.event_type == "admin_theme_updated", AuditEvent.actor_user_id == admin.user_id
        ))
        assert audit is not None

    # A second save updates row 1 in place; a null mode means "system".
    again = await async_client.put(ADMIN_THEME, json={**BODY, "mode": None}, headers=admin.headers)
    assert again.status_code == 200 and again.json()["mode"] is None
    async with db_session() as db:
        assert len((await db.execute(select(SiteTheme))).scalars().all()) == 1

    removed = await async_client.delete(ADMIN_THEME, headers=admin.headers)
    assert removed.status_code == 204 and removed.content == b""
    assert (await async_client.get(THEME)).json() == {"theme": None}
    # Deleting nothing is still a 204.
    assert (await async_client.delete(ADMIN_THEME, headers=admin.headers)).status_code == 204


@pytest.mark.asyncio
@pytest.mark.parametrize("method", ["put", "delete"])
async def test_an_anonymous_write_is_401(async_client, method):
    kwargs = {"json": BODY} if method == "put" else {}
    response = await getattr(async_client, method)(ADMIN_THEME, **kwargs)
    assert response.status_code == 401


@pytest.mark.asyncio
@pytest.mark.parametrize("role", ["superuser", "user"])
@pytest.mark.parametrize("method", ["put", "delete"])
async def test_anyone_but_the_admin_is_403(async_client, role, method):
    account = await make_account(async_client, f"theme-{role}", role=role)
    kwargs = {"json": BODY} if method == "put" else {}
    response = await getattr(async_client, method)(ADMIN_THEME, headers=account.headers, **kwargs)
    assert response.status_code == 403
    async with db_session() as db:
        assert await db.get(SiteTheme, 1) is None


@pytest.mark.asyncio
@pytest.mark.parametrize("field", ["primary", "secondary", "accent"])
@pytest.mark.parametrize("value", ["red", "#12345", "#1234567", "#12345g", "123456", " #123456", "#123456\n", None])
async def test_a_bad_hex_is_422(async_client, monkeypatch, field, value):
    admin = await make_account(async_client, "theme-hex", role="admin", monkeypatch=monkeypatch)
    response = await async_client.put(ADMIN_THEME, json={**BODY, field: value}, headers=admin.headers)
    assert response.status_code == 422


@pytest.mark.asyncio
@pytest.mark.parametrize("mode", ["system", "Dark", "", 1])
async def test_a_bad_mode_is_422(async_client, monkeypatch, mode):
    admin = await make_account(async_client, "theme-mode", role="admin", monkeypatch=monkeypatch)
    response = await async_client.put(ADMIN_THEME, json={**BODY, "mode": mode}, headers=admin.headers)
    assert response.status_code == 422


@pytest.mark.asyncio
async def test_a_missing_colour_is_422(async_client, monkeypatch):
    admin = await make_account(async_client, "theme-missing", role="admin", monkeypatch=monkeypatch)
    body = {key: value for key, value in BODY.items() if key != "accent"}
    assert (await async_client.put(ADMIN_THEME, json=body, headers=admin.headers)).status_code == 422


def test_the_read_route_takes_no_auth_dependency():
    """R6: deliberately anonymous - no `get_current_user`, not even the optional one."""
    from server.routes import theme_routes

    (route,) = theme_routes.router.routes
    assert route.path == "/theme" and route.methods == {"GET"}
    names = set()
    stack = list(route.dependant.dependencies)
    while stack:
        dependency = stack.pop()
        names.add(getattr(dependency.call, "__name__", ""))
        stack.extend(dependency.dependencies)
    assert names == {"get_db"}
