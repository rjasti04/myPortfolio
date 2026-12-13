"""GET /admin/analytics/errors: client_error events grouped for the owner (R10).

`error-handler.js` has been writing `client_error` rows into
user_activity_events with nothing reading them across sessions. The report
groups them by (name, message, path) over the dashboard's window.

The database is session-scoped, so every test reads a one-day window on a day
no other test seeds (`_own_day`), which keeps the counts exact.
"""

import itertools
import uuid
from datetime import datetime, time as dt_time, timedelta, timezone

import pytest
from sqlalchemy import update

from server.auth import dependencies as auth_dependencies
from server.auth.permissions import PERMISSION_COLUMNS, Permission
from server.db.database import get_db
from server.main import app
from server.models.event import UserActivityEvent
from server.models.session import UserSession
from server.models.user import User
from server.routes.analytics_routes import CLIENT_ERROR_CAPS, CLIENT_ERROR_MAX_GROUPS
from tests.backend.helpers import register_verified_account

URL = "/api/admin/analytics/errors"
OWNER_EMAIL = "owner-errors@example.com"
PASSWORD = "Str0ngPassw0rd!"

_OWN_DAYS = itertools.count(4000, 7)
_REGISTERED: set[str] = set()


@pytest.fixture(autouse=True)
def owner_configured(monkeypatch):
    # Non-empty, or every superuser grant resolves to "user" (the kill switch).
    monkeypatch.setattr(auth_dependencies, "ADMIN_EMAIL", OWNER_EMAIL)


def _own_day():
    """Far behind every other test's seeded days, a week apart from each
    other, so the day before and after one is never another test's day."""
    return (datetime.now(timezone.utc) - timedelta(days=next(_OWN_DAYS))).date()


def _day_query(day):
    return f"?start_date={day.isoformat()}&end_date={day.isoformat()}"


def _at(day, hour, minute=0):
    return datetime.combine(day, dt_time(hour, minute), tzinfo=timezone.utc)


async def _db():
    gen = app.dependency_overrides[get_db]()
    return gen, await gen.__anext__()


async def _headers(async_client, email, *, superuser=False, permissions=(Permission.CLIENT_ERRORS,)):
    if email not in _REGISTERED:
        await register_verified_account(async_client, email, PASSWORD)
        _REGISTERED.add(email)
    if superuser:
        gen, db = await _db()
        try:
            await db.execute(
                update(User)
                .where(User.email == email)
                .values(
                    superuser_granted_at=datetime.now(timezone.utc),
                    **{PERMISSION_COLUMNS[p]: True for p in permissions},
                )
            )
            await db.commit()
        finally:
            await gen.aclose()
    login = await async_client.post("/api/auth/login", json={"email": email, "password": PASSWORD})
    assert login.status_code == 200, login.text
    return {"Authorization": f"Bearer {login.json()['access_token']}"}


async def _superuser(async_client):
    return await _headers(async_client, f"errors-su-{uuid.uuid4().hex[:8]}@example.com", superuser=True)


async def _seed(rows, sessions=1):
    """Writes `sessions` anonymous sessions and, per row
    `(session_index, created_at, event_type, event_data)`, one event.
    Returns the session ids."""
    gen, db = await _db()
    try:
        ids = [uuid.uuid4() for _ in range(sessions)]
        for index, session_id in enumerate(ids):
            db.add(
                UserSession(
                    session_id=session_id,
                    ip_address=f"198.51.100.{index + 1}",
                    user_agent="pytest",
                    device_type="desktop",
                    started_at=rows[0][1],
                    last_active_at=rows[0][1],
                    is_active=False,
                )
            )
        # No ORM relationship orders the inserts; PostgreSQL wants the parent first.
        await db.flush()
        for session_index, created_at, event_type, event_data in rows:
            db.add(
                UserActivityEvent(
                    session_id=ids[session_index],
                    event_type=event_type,
                    page_path="/",
                    event_data=event_data,
                    created_at=created_at,
                )
            )
        await db.commit()
        return ids
    finally:
        await gen.aclose()


def _error(name, message, path, stack="at x (app.js:1:1)"):
    return {"name": name, "message": message, "path": path, "stack_head": stack}


@pytest.mark.asyncio
async def test_errors_require_authentication(async_client):
    assert (await async_client.get(f"{URL}?days=7")).status_code == 401


@pytest.mark.asyncio
async def test_a_signed_in_user_cannot_read_errors(async_client):
    """Stack traces and paths are the owner's diagnostics. A login is not enough."""
    headers = await _headers(async_client, f"errors-user-{uuid.uuid4().hex[:8]}@example.com")
    assert (await async_client.get(f"{URL}?days=7", headers=headers)).status_code == 403


@pytest.mark.asyncio
async def test_errors_have_no_app_activity_twin(async_client):
    assert (await async_client.get("/api/analytics/app/errors?days=7")).status_code == 404


@pytest.mark.asyncio
async def test_the_window_is_validated(async_client):
    headers = await _superuser(async_client)
    assert (await async_client.get(f"{URL}?days=0", headers=headers)).status_code == 422
    assert (await async_client.get(f"{URL}?days=366", headers=headers)).status_code == 422


@pytest.mark.asyncio
async def test_errors_are_grouped_counted_and_ordered(async_client):
    day = _own_day()
    chat = ("TypeError", "x is undefined", "/#chat")
    boom = ("Error", "boom", "/")
    await _seed(
        [
            # chat: three reports from two sessions; the newest carries the stack.
            (0, _at(day, 12, 0), "client_error", _error(*chat, "oldest")),
            (0, _at(day, 12, 5), "client_error", _error(*chat, "middle")),
            (1, _at(day, 12, 10), "client_error", _error(*chat, "newest")),
            # boom: as many reports, from one session, but seen earlier.
            (2, _at(day, 9, 0), "client_error", _error(*boom)),
            (2, _at(day, 10, 0), "client_error", _error(*boom)),
            (2, _at(day, 11, 0), "client_error", _error(*boom)),
            # The newest error of all, but only once.
            (0, _at(day, 13, 0), "client_error", _error("RangeError", "deep", "/#resume")),
            # chat's name and message on another path: a group of its own.
            (1, _at(day, 8, 0), "client_error", _error(chat[0], chat[1], "/")),
            # Not errors, though one carries an error's fields.
            (0, _at(day, 12, 30), "page_view", _error(*chat)),
            (1, _at(day, 12, 30), "terminal_command", {"command": "help"}),
            # Errors outside the one-day window.
            (0, _at(day - timedelta(days=1), 23, 59), "client_error", _error(*chat)),
            (0, _at(day + timedelta(days=1), 0, 1), "client_error", _error(*chat)),
        ],
        sessions=3,
    )
    headers = await _superuser(async_client)

    response = await async_client.get(f"{URL}{_day_query(day)}", headers=headers)

    assert response.status_code == 200, response.text
    body = response.json()
    assert body["total"] == 8
    groups = body["groups"]
    assert [(g["name"], g["message"], g["path"]) for g in groups] == [
        chat,
        boom,
        ("RangeError", "deep", "/#resume"),
        (chat[0], chat[1], "/"),
    ]
    assert [(g["count"], g["sessions"]) for g in groups] == [(3, 2), (3, 1), (1, 1), (1, 1)]
    first = groups[0]
    assert first["stack_head"] == "newest"
    last_seen = datetime.fromisoformat(first["last_seen"].replace("Z", "+00:00"))
    assert last_seen.tzinfo is not None
    assert last_seen == _at(day, 12, 10)


@pytest.mark.asyncio
async def test_the_grouped_report_reads_the_events_table_once(async_client):
    """Weekly audit 20261122-PF1: `reports` was an inlined subquery that
    `error_groups` and `newest` each scanned. As a CTE it is read once (and
    PostgreSQL materializes a CTE referenced twice). Same groups and totals:
    `test_errors_are_grouped_counted_and_ordered` above."""
    from sqlalchemy import event

    gen, db = await _db()
    engine = db.bind
    await gen.aclose()

    day = _own_day()
    await _seed([(0, _at(day, 12, 0), "client_error", _error("Error", "once", "/"))])
    headers = await _superuser(async_client)
    statements = []

    def capture(conn, cursor, statement, parameters, context, executemany):
        statements.append(statement)

    event.listen(engine.sync_engine, "before_cursor_execute", capture)
    try:
        response = await async_client.get(f"{URL}{_day_query(day)}", headers=headers)
    finally:
        event.remove(engine.sync_engine, "before_cursor_execute", capture)

    assert response.status_code == 200, response.text
    [grouped] = [sql for sql in statements if "error_groups" in sql]
    assert grouped.lstrip().upper().startswith("WITH REPORTS AS")
    assert grouped.count("FROM user_activity_events") == 1


@pytest.mark.asyncio
async def test_fields_are_truncated_and_missing_ones_are_empty(async_client):
    day = _own_day()
    long_message = "m" * 400
    await _seed(
        [
            (
                0,
                _at(day, 12, 0),
                "client_error",
                _error("N" * 150, long_message + "a", "/" + "p" * 300, "s" * 2000),
            ),
            # Differs only past the message cap, so it is the same group.
            (
                0,
                _at(day, 12, 1),
                "client_error",
                _error("N" * 150, long_message + "b", "/" + "p" * 300, "s" * 2000),
            ),
            (0, _at(day, 11, 0), "client_error", {}),
            (0, _at(day, 10, 0), "client_error", None),
        ]
    )
    headers = await _superuser(async_client)

    body = (await async_client.get(f"{URL}{_day_query(day)}", headers=headers)).json()

    assert body["total"] == 4
    long_group, empty_group = body["groups"]
    assert len(long_group["name"]) == CLIENT_ERROR_CAPS["name"]
    assert len(long_group["message"]) == CLIENT_ERROR_CAPS["message"]
    assert len(long_group["path"]) == CLIENT_ERROR_CAPS["path"]
    assert len(long_group["stack_head"]) == CLIENT_ERROR_CAPS["stack_head"]
    assert long_group["count"] == 2
    assert {k: empty_group[k] for k in ("name", "message", "path", "stack_head")} == {
        "name": "",
        "message": "",
        "path": "",
        "stack_head": "",
    }
    assert empty_group["count"] == 2


@pytest.mark.asyncio
async def test_groups_are_capped_but_the_total_is_not(async_client):
    day = _own_day()
    extra = 3
    await _seed(
        [
            (0, _at(day, 12, 0) + timedelta(seconds=n), "client_error", _error("Error", f"e{n}", "/"))
            for n in range(CLIENT_ERROR_MAX_GROUPS + extra)
        ]
    )
    headers = await _superuser(async_client)

    body = (await async_client.get(f"{URL}{_day_query(day)}", headers=headers)).json()

    assert body["total"] == CLIENT_ERROR_MAX_GROUPS + extra
    assert len(body["groups"]) == CLIENT_ERROR_MAX_GROUPS
    # Equal counts: the most recently seen first, so the earliest few drop out.
    assert body["groups"][0]["message"] == f"e{CLIENT_ERROR_MAX_GROUPS + extra - 1}"
    assert {g["message"] for g in body["groups"]}.isdisjoint({f"e{n}" for n in range(extra)})


@pytest.mark.asyncio
async def test_an_empty_window_reports_nothing(async_client):
    headers = await _superuser(async_client)

    response = await async_client.get(f"{URL}{_day_query(_own_day())}", headers=headers)

    assert response.status_code == 200, response.text
    assert response.json() == {"total": 0, "groups": []}


@pytest.mark.asyncio
async def test_the_report_takes_client_errors_and_nothing_else_opens_it(async_client):
    """R6: the error report is its own permission (ADR-037). A superuser holding
    every other one - owner analytics and visitor IPs included - is refused."""
    others = tuple(p for p in Permission if p is not Permission.CLIENT_ERRORS)
    headers = await _headers(
        async_client, f"errors-other-{uuid.uuid4().hex[:8]}@example.com", superuser=True, permissions=others
    )

    response = await async_client.get(f"{URL}{_day_query(_own_day())}", headers=headers)

    assert response.status_code == 403
    assert response.json() == {"detail": "Not permitted."}
