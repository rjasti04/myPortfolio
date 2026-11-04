"""The admin's saved-theme library (R9-R14, spec 2026-11-03): four admin-only
routes under `/api/admin/theme/presets`, none of which touches the published
`site_theme` row that `GET /api/theme` serves."""

import uuid
from datetime import datetime, timedelta, timezone

import pytest
import pytest_asyncio
from sqlalchemy import delete, func, select

from server.models import Base
from server.models.audit_event import AuditEvent
from server.models.site_theme import PRESET_LIMIT, SiteTheme, SiteThemePreset
from server.routes import theme_routes
from tests.backend.hunter_helpers import db_session, make_account

THEME = "/api/theme"
ADMIN_THEME = "/api/admin/theme"
PRESETS = "/api/admin/theme/presets"
BODY = {"name": "  Ocean Night  ", "mode": "dark", "primary": "#1A2B3C", "secondary": "#abcdef", "accent": "#00FF7f"}
PUBLISHED = {"mode": "light", "primary": "#112233", "secondary": "#445566", "accent": "#778899"}


@pytest_asyncio.fixture(autouse=True)
async def no_themes(setup_db):
    """The database lives for the whole session: each case starts with no rows.
    `setup_db` so the tables exist even when the first case run is a sync one."""
    async def clear():
        async with db_session() as db:
            await db.execute(delete(SiteThemePreset))
            await db.execute(delete(SiteTheme))
            await db.commit()

    await clear()
    yield
    await clear()


async def _admin(async_client, monkeypatch, label="preset-admin"):
    return await make_account(async_client, label, role="admin", monkeypatch=monkeypatch)


async def _create(async_client, admin, **overrides):
    response = await async_client.post(PRESETS, json={**BODY, **overrides}, headers=admin.headers)
    assert response.status_code == 201, response.text
    return response.json()


async def _audits(admin, event_type):
    async with db_session() as db:
        return (await db.execute(select(AuditEvent).where(
            AuditEvent.event_type == event_type, AuditEvent.actor_user_id == admin.user_id
        ))).scalars().all()


def _when(stamp: str) -> datetime:
    return datetime.fromisoformat(stamp.replace("Z", "+00:00"))


async def _preset_count():
    async with db_session() as db:
        return await db.scalar(select(func.count()).select_from(SiteThemePreset))


# --- R9: the table ---------------------------------------------------------------------


def test_preset_table_shape():
    table = Base.metadata.tables["site_theme_preset"]
    assert table.schema is None
    assert [column.name for column in table.primary_key.columns] == ["id"]
    assert set(table.c.keys()) == {
        "id", "name", "name_key", "mode", "primary_hex", "secondary_hex", "accent_hex",
        "created_at", "updated_at", "created_by",
    }
    for name in ("name", "name_key"):
        assert table.c[name].nullable is False and table.c[name].type.length == 40, name
    for name in ("primary_hex", "secondary_hex", "accent_hex"):
        assert table.c[name].nullable is False and table.c[name].type.length == 7, name
    assert table.c["mode"].nullable is True and table.c["mode"].type.length == 5
    for name in ("created_at", "updated_at"):
        assert table.c[name].nullable is False and table.c[name].server_default is not None, name
        assert table.c[name].type.timezone is True, name
    (fk,) = table.c["created_by"].foreign_keys
    assert fk.target_fullname == "users.id" and fk.ondelete == "SET NULL" and table.c["created_by"].nullable
    uniques = {
        c.name: [col.name for col in c.columns]
        for c in table.constraints if c.__class__.__name__ == "UniqueConstraint"
    }
    assert uniques == {"uq_site_theme_preset_name_key": ["name_key"]}
    checks = {c.name: str(c.sqltext) for c in table.constraints if c.__class__.__name__ == "CheckConstraint"}
    assert checks == {"ck_site_theme_preset_mode": "mode IS NULL OR mode IN ('light', 'dark')"}


# --- R10-R13: who may call them -----------------------------------------------------------

# A fixed id: parametrized ids must match across xdist workers.
SOME_ID = "00000000-0000-4000-8000-000000000001"
ROUTES = [
    ("get", PRESETS, False),
    ("post", PRESETS, True),
    ("put", f"{PRESETS}/{SOME_ID}", True),
    ("delete", f"{PRESETS}/{SOME_ID}", False),
]


@pytest.mark.asyncio
@pytest.mark.parametrize("method,path,has_body", ROUTES)
async def test_list_create_replace_delete_anonymous_is_401(async_client, method, path, has_body):
    kwargs = {"json": BODY} if has_body else {}
    response = await getattr(async_client, method)(path, **kwargs)
    assert response.status_code == 401
    assert await _preset_count() == 0


@pytest.mark.asyncio
@pytest.mark.parametrize("role", ["superuser", "user"])
@pytest.mark.parametrize("method,path,has_body", ROUTES)
async def test_list_create_replace_delete_non_admin_is_403(async_client, role, method, path, has_body):
    account = await make_account(async_client, f"preset-{role}", role=role)
    kwargs = {"json": BODY} if has_body else {}
    response = await getattr(async_client, method)(path, headers=account.headers, **kwargs)
    assert response.status_code == 403
    assert await _preset_count() == 0


@pytest.mark.asyncio
@pytest.mark.parametrize("role", ["superuser", "user"])
async def test_delete_by_non_admin_leaves_an_existing_preset(async_client, monkeypatch, role):
    admin = await _admin(async_client, monkeypatch)
    created = await _create(async_client, admin)
    account = await make_account(async_client, f"preset-del-{role}", role=role)
    response = await async_client.delete(f"{PRESETS}/{created['id']}", headers=account.headers)
    assert response.status_code == 403
    assert await _preset_count() == 1


def test_every_preset_route_requires_admin():
    """The guard tier is `require_admin`, on the admin router, for all four."""
    preset_routes = [route for route in theme_routes.admin_router.routes if "/presets" in route.path]
    assert {(route.path, tuple(sorted(route.methods))) for route in preset_routes} == {
        ("/admin/theme/presets", ("GET",)),
        ("/admin/theme/presets", ("POST",)),
        ("/admin/theme/presets/{preset_id}", ("PUT",)),
        ("/admin/theme/presets/{preset_id}", ("DELETE",)),
    }
    for route in preset_routes:
        names = {getattr(dependency.call, "__name__", "") for dependency in route.dependant.dependencies}
        assert "require_admin" in names, route.path


# --- R10: list ----------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_list_empty_carries_the_limit(async_client, monkeypatch):
    admin = await _admin(async_client, monkeypatch)
    response = await async_client.get(PRESETS, headers=admin.headers)
    assert response.status_code == 200
    assert response.json() == {"items": [], "limit": 24}


@pytest.mark.asyncio
async def test_list_is_oldest_first(async_client, monkeypatch):
    admin = await _admin(async_client, monkeypatch)
    names = ["Charlie", "alpha", "Bravo"]
    for name in names:
        await _create(async_client, admin, name=name)
    response = await async_client.get(PRESETS, headers=admin.headers)
    assert response.status_code == 200
    body = response.json()
    assert body["limit"] == PRESET_LIMIT
    assert [item["name"] for item in body["items"]] == names
    stamps = [_when(item["created_at"]) for item in body["items"]]
    assert stamps == sorted(stamps)


@pytest.mark.asyncio
async def test_list_orders_by_created_at_not_by_name_or_insert(async_client, monkeypatch):
    """Rows written with explicit timestamps come back by `created_at`."""
    admin = await _admin(async_client, monkeypatch)
    base = datetime(2026, 1, 1, tzinfo=timezone.utc)
    async with db_session() as db:
        for offset, name in ((2, "late"), (0, "early"), (1, "middle")):
            db.add(SiteThemePreset(
                name=name, name_key=name, primary_hex="#000000", secondary_hex="#111111",
                accent_hex="#222222", created_at=base + timedelta(days=offset), updated_at=base,
            ))
        await db.commit()
    items = (await async_client.get(PRESETS, headers=admin.headers)).json()["items"]
    assert [item["name"] for item in items] == ["early", "middle", "late"]


# --- R11: create --------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_create_stores_lower_case_and_a_stripped_name(async_client, monkeypatch):
    admin = await _admin(async_client, monkeypatch)
    out = await _create(async_client, admin)
    assert set(out) == {"id", "name", "mode", "primary", "secondary", "accent", "created_at", "updated_at"}
    assert "created_by" not in out
    assert out["name"] == "Ocean Night"
    assert {k: out[k] for k in ("mode", "primary", "secondary", "accent")} == {
        "mode": "dark", "primary": "#1a2b3c", "secondary": "#abcdef", "accent": "#00ff7f",
    }
    uuid.UUID(out["id"])
    assert out["created_at"].endswith(("+00:00", "Z")) and out["updated_at"].endswith(("+00:00", "Z"))

    async with db_session() as db:
        row = await db.get(SiteThemePreset, uuid.UUID(out["id"]))
        assert row.name_key == "ocean night"
        assert row.created_by == admin.user_id
        assert row.primary_hex == "#1a2b3c"

    (audit,) = await _audits(admin, "admin_theme_preset_created")
    assert audit.details == {"name": "Ocean Night", "preset_id": out["id"]}

    listed = (await async_client.get(PRESETS, headers=admin.headers)).json()["items"]
    assert listed == [out]


@pytest.mark.asyncio
async def test_create_with_no_mode_means_system(async_client, monkeypatch):
    admin = await _admin(async_client, monkeypatch)
    body = {key: value for key, value in BODY.items() if key != "mode"}
    response = await async_client.post(PRESETS, json=body, headers=admin.headers)
    assert response.status_code == 201 and response.json()["mode"] is None


@pytest.mark.asyncio
@pytest.mark.parametrize("field", ["primary", "secondary", "accent"])
@pytest.mark.parametrize("value", ["red", "#12345", "#1234567", "#12345g", "123456", " #123456", None])
async def test_create_bad_hex_is_422(async_client, monkeypatch, field, value):
    admin = await _admin(async_client, monkeypatch, "preset-hex")
    response = await async_client.post(PRESETS, json={**BODY, field: value}, headers=admin.headers)
    assert response.status_code == 422
    assert await _preset_count() == 0


@pytest.mark.asyncio
@pytest.mark.parametrize("name", [
    "", "   ", "\t\n", "x" * 41, "tab\there", "new\nline", "nul\x00", "bell\x07",
    "del\x7f", "zero​width", "bidi‮flip", None, 5,
    # 40 characters whose lower-case form is 41 ("İ" -> "i" + U+0307): the
    # stored name_key is VARCHAR(40), so this must be a 422, not a 500.
    "İ" + "x" * 39,
])
async def test_create_bad_name_is_422(async_client, monkeypatch, name):
    admin = await _admin(async_client, monkeypatch, "preset-name")
    response = await async_client.post(PRESETS, json={**BODY, "name": name}, headers=admin.headers)
    assert response.status_code == 422, name
    assert await _preset_count() == 0


@pytest.mark.asyncio
async def test_create_accepts_forty_chars_after_stripping_and_unicode_letters(async_client, monkeypatch):
    admin = await _admin(async_client, monkeypatch)
    out = await _create(async_client, admin, name=f"  {'y' * 40}  ")
    assert out["name"] == "y" * 40
    out = await _create(async_client, admin, name="Café Ünïcode 夜")
    assert out["name"] == "Café Ünïcode 夜"


@pytest.mark.asyncio
@pytest.mark.parametrize("mode", ["system", "Dark", "", 1])
async def test_create_bad_mode_is_422(async_client, monkeypatch, mode):
    admin = await _admin(async_client, monkeypatch, "preset-mode")
    response = await async_client.post(PRESETS, json={**BODY, "mode": mode}, headers=admin.headers)
    assert response.status_code == 422


@pytest.mark.asyncio
async def test_create_duplicate_name_any_case_is_409_with_its_id(async_client, monkeypatch):
    admin = await _admin(async_client, monkeypatch)
    first = await _create(async_client, admin)
    response = await async_client.post(PRESETS, json={**BODY, "name": "OCEAN night"}, headers=admin.headers)
    assert response.status_code == 409
    assert response.json() == {
        "detail": 'A saved theme named "Ocean Night" already exists.',
        "code": "preset_exists",
        "preset_id": first["id"],
    }
    assert await _preset_count() == 1
    assert len(await _audits(admin, "admin_theme_preset_created")) == 1


@pytest.mark.asyncio
async def test_create_duplicate_that_races_the_precheck_is_the_same_409(async_client, monkeypatch):
    """The pre-check misses; the unique constraint catches it; the route rolls back
    and answers with the row that won."""
    admin = await _admin(async_client, monkeypatch)
    first = await _create(async_client, admin)

    real_find = theme_routes._find_by_key
    calls = []

    async def miss_once(db, name_key):
        calls.append(name_key)
        if len(calls) == 1:
            return None
        return await real_find(db, name_key)

    monkeypatch.setattr(theme_routes, "_find_by_key", miss_once)
    response = await async_client.post(PRESETS, json={**BODY, "name": "ocean NIGHT"}, headers=admin.headers)
    assert response.status_code == 409
    assert response.json() == {
        "detail": 'A saved theme named "Ocean Night" already exists.',
        "code": "preset_exists",
        "preset_id": first["id"],
    }
    assert len(calls) == 2
    assert await _preset_count() == 1
    assert len(await _audits(admin, "admin_theme_preset_created")) == 1


@pytest.mark.asyncio
async def test_create_past_the_limit_is_409(async_client, monkeypatch):
    admin = await _admin(async_client, monkeypatch)
    async with db_session() as db:
        for index in range(PRESET_LIMIT - 1):
            db.add(SiteThemePreset(
                name=f"Theme {index}", name_key=f"theme {index}",
                primary_hex="#000000", secondary_hex="#111111", accent_hex="#222222",
            ))
        await db.commit()
    # The 24th still fits.
    await _create(async_client, admin, name="Last one")
    assert await _preset_count() == PRESET_LIMIT

    response = await async_client.post(PRESETS, json={**BODY, "name": "One too many"}, headers=admin.headers)
    assert response.status_code == 409
    assert response.json() == {
        "detail": "You can keep up to 24 saved themes. Delete one first.",
        "code": "preset_limit",
    }
    assert await _preset_count() == PRESET_LIMIT

    # Replacing one is still allowed at the limit: only a create is capped.
    items = (await async_client.get(PRESETS, headers=admin.headers)).json()["items"]
    replaced = await async_client.put(f"{PRESETS}/{items[0]['id']}", json=BODY, headers=admin.headers)
    assert replaced.status_code == 200


# --- R12: replace -------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_replace_rewrites_everything_and_bumps_updated_at(async_client, monkeypatch):
    admin = await _admin(async_client, monkeypatch)
    created = await _create(async_client, admin)
    body = {"name": " Forest ", "mode": None, "primary": "#AABBCC", "secondary": "#000000", "accent": "#FFFFFF"}
    response = await async_client.put(f"{PRESETS}/{created['id']}", json=body, headers=admin.headers)
    assert response.status_code == 200, response.text
    out = response.json()
    assert "created_by" not in out
    assert out["id"] == created["id"]
    assert out["created_at"] == created["created_at"]
    assert _when(out["updated_at"]) > _when(created["updated_at"])
    assert {k: out[k] for k in ("name", "mode", "primary", "secondary", "accent")} == {
        "name": "Forest", "mode": None, "primary": "#aabbcc", "secondary": "#000000", "accent": "#ffffff",
    }
    async with db_session() as db:
        row = await db.get(SiteThemePreset, uuid.UUID(created["id"]))
        assert row.name_key == "forest"
        assert row.created_by == admin.user_id

    (audit,) = await _audits(admin, "admin_theme_preset_updated")
    assert audit.details == {"name": "Forest", "preset_id": created["id"]}


@pytest.mark.asyncio
async def test_replace_changing_only_the_case_of_its_own_name_is_200(async_client, monkeypatch):
    admin = await _admin(async_client, monkeypatch)
    created = await _create(async_client, admin)
    response = await async_client.put(
        f"{PRESETS}/{created['id']}", json={**BODY, "name": "OCEAN NIGHT"}, headers=admin.headers
    )
    assert response.status_code == 200, response.text
    assert response.json()["name"] == "OCEAN NIGHT"


@pytest.mark.asyncio
async def test_replace_to_another_presets_name_is_409(async_client, monkeypatch):
    admin = await _admin(async_client, monkeypatch)
    first = await _create(async_client, admin, name="Dawn")
    second = await _create(async_client, admin, name="Dusk")
    response = await async_client.put(
        f"{PRESETS}/{second['id']}", json={**BODY, "name": "dAWN"}, headers=admin.headers
    )
    assert response.status_code == 409
    assert response.json() == {
        "detail": 'A saved theme named "Dawn" already exists.',
        "code": "preset_exists",
        "preset_id": first["id"],
    }
    async with db_session() as db:
        row = await db.get(SiteThemePreset, uuid.UUID(second["id"]))
        assert row.name == "Dusk"
    assert await _audits(admin, "admin_theme_preset_updated") == []


@pytest.mark.asyncio
async def test_replace_unknown_id_is_404(async_client, monkeypatch):
    admin = await _admin(async_client, monkeypatch)
    response = await async_client.put(f"{PRESETS}/{uuid.uuid4()}", json=BODY, headers=admin.headers)
    assert response.status_code == 404
    assert await _preset_count() == 0


@pytest.mark.asyncio
async def test_replace_bad_body_or_id_is_422(async_client, monkeypatch):
    admin = await _admin(async_client, monkeypatch)
    created = await _create(async_client, admin)
    bad_hex = await async_client.put(
        f"{PRESETS}/{created['id']}", json={**BODY, "accent": "#zzzzzz"}, headers=admin.headers
    )
    assert bad_hex.status_code == 422
    bad_name = await async_client.put(f"{PRESETS}/{created['id']}", json={**BODY, "name": " "}, headers=admin.headers)
    assert bad_name.status_code == 422
    bad_id = await async_client.put(f"{PRESETS}/not-a-uuid", json=BODY, headers=admin.headers)
    assert bad_id.status_code == 422


# --- R13: delete --------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_delete_is_204_and_audited_once(async_client, monkeypatch):
    admin = await _admin(async_client, monkeypatch)
    created = await _create(async_client, admin)
    removed = await async_client.delete(f"{PRESETS}/{created['id']}", headers=admin.headers)
    assert removed.status_code == 204 and removed.content == b""
    assert await _preset_count() == 0
    (audit,) = await _audits(admin, "admin_theme_preset_deleted")
    assert audit.details == {"name": "Ocean Night", "preset_id": created["id"]}

    # Deleting it again, or an id that never existed, is still a 204 - and not audited.
    again = await async_client.delete(f"{PRESETS}/{created['id']}", headers=admin.headers)
    assert again.status_code == 204
    never = await async_client.delete(f"{PRESETS}/{uuid.uuid4()}", headers=admin.headers)
    assert never.status_code == 204
    assert len(await _audits(admin, "admin_theme_preset_deleted")) == 1


@pytest.mark.asyncio
async def test_delete_bad_uuid_is_422(async_client, monkeypatch):
    admin = await _admin(async_client, monkeypatch)
    response = await async_client.delete(f"{PRESETS}/not-a-uuid", headers=admin.headers)
    assert response.status_code == 422


# --- R14: the published default is untouched -------------------------------------------


@pytest.mark.asyncio
async def test_presets_do_not_touch_the_published_theme(async_client, monkeypatch):
    admin = await _admin(async_client, monkeypatch)

    # With nothing published, presets do not publish anything.
    before_empty = await async_client.get(THEME)
    created = await _create(async_client, admin)
    after_empty = await async_client.get(THEME)
    assert after_empty.status_code == 200 and after_empty.json() == before_empty.json() == {"theme": None}
    assert after_empty.headers["cache-control"] == before_empty.headers["cache-control"] == "public, max-age=300"
    async with db_session() as db:
        assert (await db.execute(select(SiteTheme))).scalars().all() == []

    # With a default published, create, replace and delete leave it alone.
    published = await async_client.put(ADMIN_THEME, json=PUBLISHED, headers=admin.headers)
    assert published.status_code == 200
    before = await async_client.get(THEME)
    async with db_session() as db:
        row = await db.get(SiteTheme, 1)
        snapshot = (row.mode, row.primary_hex, row.secondary_hex, row.accent_hex, row.updated_at, row.updated_by)

    second = await _create(async_client, admin, name="Second")
    assert (await async_client.put(
        f"{PRESETS}/{created['id']}", json={**BODY, "name": "Renamed"}, headers=admin.headers
    )).status_code == 200
    assert (await async_client.delete(f"{PRESETS}/{second['id']}", headers=admin.headers)).status_code == 204

    after = await async_client.get(THEME)
    assert after.status_code == 200
    assert after.json() == before.json() == published.json()
    assert after.headers["cache-control"] == before.headers["cache-control"]
    async with db_session() as db:
        rows = (await db.execute(select(SiteTheme))).scalars().all()
        assert len(rows) == 1
        row = rows[0]
        assert (row.mode, row.primary_hex, row.secondary_hex, row.accent_hex, row.updated_at, row.updated_by) == snapshot

    # And resetting the published default leaves the library alone.
    assert (await async_client.delete(ADMIN_THEME, headers=admin.headers)).status_code == 204
    assert await _preset_count() == 1
