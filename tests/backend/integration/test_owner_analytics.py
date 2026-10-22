"""Aggregate analytics for the owner.

Every read the Activity dashboard performs is scoped to one session_id, so
months of user_activity_events had no query that could cross sessions. The
ai_llm_telemetry rows in particular are a complete Bedrock cost record that
nothing had ever read.
"""

import uuid
from datetime import datetime, timedelta, timezone

import pytest

from server.auth import dependencies as auth_dependencies
from server.db.database import get_db
from server.main import app
from server.models.event import UserActivityEvent
from server.models.session import UserSession
from server.routes.analytics_routes import clear_app_cache
from tests.backend.helpers import register_verified_account

OWNER_EMAIL = "owner-analytics@example.com"
WINDOW = "?days=30"


@pytest.fixture
def owner_configured(monkeypatch):
    monkeypatch.setattr(auth_dependencies, "ADMIN_EMAIL", OWNER_EMAIL)


@pytest.fixture(autouse=True)
def _fresh_app_cache():
    """The public twins answer from a one-minute cache, and the database here
    outlives each test, so one test's cached report must not answer the next."""
    clear_app_cache()
    yield
    clear_app_cache()


# The database is session-scoped, so the owner account outlives the test that
# created it. Register once, then just log in.
_REGISTERED: set[str] = set()


async def _headers(async_client, email):
    password = "Str0ngPassw0rd!"
    if email not in _REGISTERED:
        await register_verified_account(async_client, email, password)
        _REGISTERED.add(email)
    login = await async_client.post(
        "/api/auth/login", json={"email": email, "password": password}
    )
    assert login.status_code == 200, login.text
    return {"Authorization": f"Bearer {login.json()['access_token']}"}


async def _seed(session_count=2):
    """Two sessions of real-shaped events, written straight through the ORM.

    Returns the model id it used. Unique per call, because the database is
    session-scoped and several tests here seed into it - a fixed id made
    per-model totals accumulate across them.
    """
    gen = app.dependency_overrides[get_db]()
    db = await gen.__anext__()
    now = datetime.now(timezone.utc)
    model_id = f"test-model-{uuid.uuid4().hex[:8]}"
    try:
        for index in range(session_count):
            session_id = uuid.uuid4()
            db.add(
                UserSession(
                    session_id=session_id,
                    ip_address=f"203.0.113.{index}",
                    user_agent="pytest",
                    device_type="mobile" if index else "desktop",
                    started_at=now - timedelta(hours=index + 1),
                    last_active_at=now,
                    is_active=index == 0,
                )
            )
            # Flush the parent before its events. There is no ORM relationship
            # between the two - only a raw ForeignKey column - so the unit of
            # work does not know to order the inserts, and PostgreSQL rejects
            # the child row. SQLite does not enforce foreign keys by default,
            # so this only shows up on the real database.
            await db.flush()
            for offset, path in enumerate(["/", "/#resume", "/#contact"]):
                db.add(
                    UserActivityEvent(
                        session_id=session_id,
                        event_type="page_view",
                        page_path=path,
                        event_data={},
                        created_at=now - timedelta(minutes=30 - offset),
                    )
                )
            db.add(
                UserActivityEvent(
                    session_id=session_id,
                    event_type="terminal_command",
                    page_path="/#about",
                    event_data={"command": "skills", "argc": 0, "ok": True},
                    created_at=now - timedelta(minutes=20),
                )
            )
            db.add(
                UserActivityEvent(
                    session_id=session_id,
                    event_type="ai_llm_telemetry",
                    page_path="/api/chat/stream",
                    event_data={
                        "model_id": model_id,
                        "input_tokens": 100,
                        "output_tokens": 40,
                        "cache_read_tokens": 10,
                        "cache_creation_tokens": 5,
                        "cache_hit": index == 0,
                        "latency_ms": 250.0,
                    },
                    created_at=now - timedelta(minutes=10),
                )
            )
        db.add(
            UserActivityEvent(
                session_id=session_id,
                event_type="terminal_command",
                page_path="/#about",
                event_data={"command": "__unknown__", "argc": 0, "ok": False},
                created_at=now - timedelta(minutes=5),
            )
        )
        await db.commit()
    finally:
        await gen.aclose()
    return model_id


PATHS = ["/overview", "/funnel", "/commands", "/llm"]


@pytest.mark.parametrize("path", PATHS)
@pytest.mark.asyncio
async def test_analytics_requires_authentication(async_client, path):
    assert (await async_client.get(f"/api/admin/analytics{path}")).status_code == 401


@pytest.mark.parametrize("path", PATHS)
@pytest.mark.asyncio
async def test_a_signed_in_stranger_cannot_read_them(async_client, owner_configured, path):
    """These expose every visitor's browsing. A login is not enough."""
    headers = await _headers(async_client, f"stranger-{uuid.uuid4().hex[:8]}@example.com")
    response = await async_client.get(f"/api/admin/analytics{path}", headers=headers)
    assert response.status_code == 403


@pytest.mark.parametrize("path", PATHS)
@pytest.mark.asyncio
async def test_an_unset_owner_email_denies_everyone(async_client, monkeypatch, path):
    """Fails closed. A misconfigured deploy that silently published every
    visitor's browsing to any registered account is the worse failure."""
    monkeypatch.setattr(auth_dependencies, "ADMIN_EMAIL", "")
    headers = await _headers(async_client, f"nobody-{uuid.uuid4().hex[:8]}@example.com")
    assert (
        await async_client.get(f"/api/admin/analytics{path}", headers=headers)
    ).status_code == 403


# The SPA's App activity tab: the same four reports, accessible without login.


@pytest.mark.parametrize("path", PATHS)
@pytest.mark.asyncio
async def test_app_activity_is_public(async_client, path):
    """A visitor without an account can read the aggregate reports."""
    assert (await async_client.get(f"/api/analytics/app{path}")).status_code == 200


@pytest.mark.parametrize("path", PATHS)
@pytest.mark.asyncio
async def test_app_activity_serves_what_the_admin_sees(async_client, owner_configured, path):
    """One handler behind two routes, so the payloads cannot drift apart."""
    await _seed()
    owner = await _headers(async_client, OWNER_EMAIL)

    shared = await async_client.get(f"/api/analytics/app{path}{WINDOW}")
    staff = await async_client.get(f"/api/admin/analytics{path}{WINDOW}", headers=owner)

    assert shared.status_code == 200, shared.text
    assert shared.json() == staff.json()


@pytest.mark.asyncio
async def test_the_public_report_is_cached_and_the_admin_one_is_not(async_client, owner_configured):
    """Anonymous, and up to a year of events per request: the public twin now
    computes a report at most once a minute per window (20261001-PF1). The
    admin route, the same handler registered without the cache, stays live."""
    owner = await _headers(async_client, OWNER_EMAIL)
    await _seed()
    first = (await async_client.get(f"/api/analytics/app/overview{WINDOW}")).json()

    await _seed()
    again = (await async_client.get(f"/api/analytics/app/overview{WINDOW}")).json()
    live = (await async_client.get(f"/api/admin/analytics/overview{WINDOW}", headers=owner)).json()

    assert again == first, "within the minute the public report is the cached one"
    assert live["sessions"] == first["sessions"] + 2, "the admin route is never cached"
    clear_app_cache()
    assert (await async_client.get(f"/api/analytics/app/overview{WINDOW}")).json() == live


@pytest.mark.asyncio
async def test_ip_activity_has_no_app_activity_twin(async_client):
    """Addresses stay on the admin page: only the four aggregates are shared."""
    response = await async_client.get(f"/api/analytics/app/ip-activity{WINDOW}")
    assert response.status_code == 404


@pytest.mark.asyncio
async def test_the_overview_counts_across_sessions(async_client, owner_configured):
    await _seed()
    headers = await _headers(async_client, OWNER_EMAIL)
    body = (
        await async_client.get(f"/api/admin/analytics/overview{WINDOW}", headers=headers)
    ).json()

    assert body["sessions"] >= 2
    assert body["distinct_ips"] >= 2
    types = {row["type"]: row["count"] for row in body["event_types"]}
    assert types["page_view"] >= 6
    assert types["ai_llm_telemetry"] >= 2
    devices = {row["device"] for row in body["devices"]}
    assert {"desktop", "mobile"} <= devices
    assert body["daily_events"], "the daily series must not be empty"


@pytest.mark.asyncio
async def test_funnel_totals_count_paths_the_limit_cut(async_client, owner_configured):
    """`total_hits` used to be the sum of the returned steps.

    With more distinct paths than the limit that under-reports by the whole
    tail, and every `share` becomes a fraction of the visible rows - so they
    added to 1.0 however much had been left out.
    """
    gen = app.dependency_overrides[get_db]()
    db = await gen.__anext__()
    now = datetime.now(timezone.utc)
    session_id = uuid.uuid4()
    try:
        db.add(
            UserSession(
                session_id=session_id,
                ip_address="203.0.113.99",
                user_agent="pytest",
                device_type="desktop",
                started_at=now - timedelta(hours=1),
                last_active_at=now,
                is_active=True,
            )
        )
        await db.flush()
        # Twelve distinct paths against a limit of three.
        for index in range(12):
            db.add(
                UserActivityEvent(
                    session_id=session_id,
                    event_type="page_view",
                    page_path=f"/wide-{index}",
                    event_data={},
                    created_at=now - timedelta(minutes=40 - index),
                )
            )
        await db.commit()
    finally:
        await gen.aclose()

    headers = await _headers(async_client, OWNER_EMAIL)
    response = await async_client.get(
        f"/api/admin/analytics/funnel{WINDOW}&limit=3", headers=headers
    )
    assert response.status_code == 200, response.text
    body = response.json()

    assert len(body["steps"]) == 3
    assert body["total_hits"] > sum(step["hits"] for step in body["steps"]), (
        "the total must count the paths the limit cut"
    )
    assert sum(step["share"] for step in body["steps"]) < 1.0, (
        "three of twelve paths cannot be the whole visit"
    )


@pytest.mark.asyncio
async def test_the_funnel_never_invents_a_cross_session_transition(async_client, owner_configured):
    """LEAD is partitioned by session.

    Without the partition the last event of one session pairs with the first of
    the next, producing a transition nobody made. The per-session version needs
    no partition because its WHERE already guarantees one session.
    """
    await _seed()
    headers = await _headers(async_client, OWNER_EMAIL)
    body = (
        await async_client.get(f"/api/admin/analytics/funnel{WINDOW}", headers=headers)
    ).json()

    paths = {step["path"] for step in body["steps"]}
    assert {"/", "/#resume", "/#contact"} <= paths
    for step in body["steps"]:
        assert step["sessions"] >= 1

    edges = {(t["from"], t["to"]) for t in body["transitions"]}
    assert ("/", "/#resume") in edges
    # The seed's last path in a session is /#about; the first of the next is
    # "/". That edge exists only if the partition is missing.
    assert ("/#about", "/") not in edges


@pytest.mark.asyncio
async def test_command_usage_separates_recognised_from_mistyped(async_client, owner_configured):
    await _seed()
    headers = await _headers(async_client, OWNER_EMAIL)
    body = (
        await async_client.get(f"/api/admin/analytics/commands{WINDOW}", headers=headers)
    ).json()

    by_name = {row["command"]: row for row in body["commands"]}
    assert by_name["skills"]["runs"] >= 2
    assert by_name["skills"]["recognised"] == by_name["skills"]["runs"]
    # A command typed but not recognised is a feature request in disguise.
    assert by_name["__unknown__"]["recognised"] == 0


@pytest.mark.asyncio
async def test_llm_usage_totals_the_telemetry_nothing_had_read(async_client, owner_configured):
    model_id = await _seed()
    headers = await _headers(async_client, OWNER_EMAIL)
    body = (
        await async_client.get(f"/api/admin/analytics/llm{WINDOW}", headers=headers)
    ).json()

    assert body["turns"] >= 2
    assert body["input_tokens"] >= 200
    assert body["output_tokens"] >= 80
    assert body["cache_read_tokens"] >= 20
    assert 0.0 <= body["cache_hit_rate"] <= 1.0
    # A mean, not an exact value: the chat suites write ai_llm_telemetry rows of
    # their own into this session-scoped database, so asserting 250.0 here made
    # the test pass alone and fail in a full run.
    assert body["mean_latency_ms"] > 0

    by_model = {row["model_id"]: row for row in body["by_model"]}
    assert by_model[model_id]["turns"] == 2
    assert by_model[model_id]["input_tokens"] == 200
    assert by_model[model_id]["output_tokens"] == 80


@pytest.mark.asyncio
async def test_the_window_is_bounded(async_client, owner_configured):
    """Unindexed aggregates over a growing table; an unbounded range is the
    query that eventually times out."""
    headers = await _headers(async_client, OWNER_EMAIL)
    assert (
        await async_client.get("/api/admin/analytics/overview?days=366", headers=headers)
    ).status_code == 422
    assert (
        await async_client.get("/api/admin/analytics/overview?days=0", headers=headers)
    ).status_code == 422


@pytest.mark.asyncio
async def test_a_narrow_window_excludes_older_events(async_client, owner_configured):
    """Proves the date filter is applied rather than decorative."""
    gen = app.dependency_overrides[get_db]()
    db = await gen.__anext__()
    session_id = uuid.uuid4()
    old = datetime.now(timezone.utc) - timedelta(days=200)
    try:
        db.add(
            UserSession(
                session_id=session_id,
                ip_address="198.51.100.7",
                device_type="desktop",
                started_at=old,
                last_active_at=old,
                is_active=False,
            )
        )
        await db.flush()
        db.add(
            UserActivityEvent(
                session_id=session_id,
                event_type="terminal_command",
                page_path="/#about",
                event_data={"command": "ancient", "argc": 0, "ok": True},
                created_at=old,
            )
        )
        await db.commit()
    finally:
        await gen.aclose()

    headers = await _headers(async_client, OWNER_EMAIL)
    recent = (
        await async_client.get("/api/admin/analytics/commands?days=7", headers=headers)
    ).json()
    assert "ancient" not in {row["command"] for row in recent["commands"]}

    wide = (
        await async_client.get("/api/admin/analytics/commands?days=365", headers=headers)
    ).json()
    assert "ancient" in {row["command"] for row in wide["commands"]}


async def _seed_two_visits(first, second):
    """Two sessions, each walking first -> second -> first. Paths are unique per
    call, because the database is shared and other tests seed the same window."""
    gen = app.dependency_overrides[get_db]()
    db = await gen.__anext__()
    now = datetime.now(timezone.utc)
    try:
        for index in range(2):
            session_id = uuid.uuid4()
            db.add(
                UserSession(
                    session_id=session_id,
                    ip_address=f"198.51.100.{index}",
                    user_agent="pytest",
                    device_type="desktop",
                    started_at=now - timedelta(hours=2),
                    last_active_at=now,
                    is_active=False,
                )
            )
            await db.flush()
            for offset, path in enumerate([first, second, first]):
                db.add(
                    UserActivityEvent(
                        session_id=session_id,
                        event_type="page_view",
                        page_path=path,
                        event_data={},
                        created_at=now - timedelta(minutes=50 - offset - 10 * index),
                    )
                )
        await db.commit()
    finally:
        await gen.aclose()


@pytest.mark.asyncio
async def test_the_funnel_counts_hits_sessions_and_edges_per_path(async_client, owner_configured):
    """Exact figures for two known visits, pinned before the three statements
    behind this route became one."""
    tag = uuid.uuid4().hex[:8]
    first, second = f"/pin-{tag}-a", f"/pin-{tag}-b"
    await _seed_two_visits(first, second)
    headers = await _headers(async_client, OWNER_EMAIL)

    body = (
        await async_client.get(f"/api/admin/analytics/funnel{WINDOW}&limit=25", headers=headers)
    ).json()

    steps = {step["path"]: step for step in body["steps"]}
    assert (steps[first]["hits"], steps[first]["sessions"]) == (4, 2)
    assert (steps[second]["hits"], steps[second]["sessions"]) == (2, 2)
    assert steps[first]["share"] == round(4 / body["total_hits"], 4)

    edges = {(t["from"], t["to"]): t["weight"] for t in body["transitions"]}
    assert edges[(first, second)] == 2
    assert edges[(second, first)] == 2


@pytest.mark.asyncio
async def test_the_funnel_is_one_statement(async_client, owner_configured):
    """Steps, transitions and the total each re-ran the window-function scan
    over the whole date window. They now read one CTE in a single statement."""
    from sqlalchemy import event
    from sqlalchemy.engine import Engine

    await _seed()
    headers = await _headers(async_client, OWNER_EMAIL)
    statements = []

    def record(_conn, _cursor, statement, *_args):
        if "user_activity_events" in statement:
            statements.append(statement)

    event.listen(Engine, "before_cursor_execute", record)
    try:
        response = await async_client.get(f"/api/admin/analytics/funnel{WINDOW}", headers=headers)
    finally:
        event.remove(Engine, "before_cursor_execute", record)

    assert response.status_code == 200, response.text
    assert len(statements) == 1, f"{len(statements)} statements read user_activity_events"


@pytest.mark.asyncio
async def test_analytics_custom_date_range_queries(async_client, owner_configured):
    """Endpoints accept start_date and end_date and return the computed window_days."""
    await _seed()
    owner = await _headers(async_client, OWNER_EMAIL)
    today = datetime.now(timezone.utc).date()
    start = today - timedelta(days=10)
    end = today

    resp = await async_client.get(
        f"/api/analytics/app/overview?start_date={start.isoformat()}&end_date={end.isoformat()}"
    )
    assert resp.status_code == 200, resp.text
    data = resp.json()
    assert data["window_days"] == 11
    assert data["start_date"] == start.isoformat()
    assert data["end_date"] == end.isoformat()

    staff_resp = await async_client.get(
        f"/api/admin/analytics/overview?start_date={start.isoformat()}&end_date={end.isoformat()}",
        headers=owner,
    )
    assert staff_resp.status_code == 200
    assert staff_resp.json()["window_days"] == 11


@pytest.mark.asyncio
async def test_analytics_custom_date_range_validation(async_client):
    """Validation rejects partial ranges, inverted dates, future dates, and ranges > 365 days."""
    today = datetime.now(timezone.utc).date()
    past = today - timedelta(days=5)
    future = today + timedelta(days=2)
    way_past = today - timedelta(days=400)

    # Missing start_date
    r1 = await async_client.get(f"/api/analytics/app/overview?end_date={today.isoformat()}")
    assert r1.status_code == 422
    assert "Both start_date and end_date must be provided" in r1.json()["detail"]

    # Missing end_date
    r2 = await async_client.get(f"/api/analytics/app/overview?start_date={past.isoformat()}")
    assert r2.status_code == 422
    assert "Both start_date and end_date must be provided" in r2.json()["detail"]

    # start_date > end_date
    r3 = await async_client.get(
        f"/api/analytics/app/overview?start_date={today.isoformat()}&end_date={past.isoformat()}"
    )
    assert r3.status_code == 422
    assert "start_date must be before or equal to end_date" in r3.json()["detail"]

    # end_date in future
    r4 = await async_client.get(
        f"/api/analytics/app/overview?start_date={today.isoformat()}&end_date={future.isoformat()}"
    )
    assert r4.status_code == 422
    assert "end_date cannot be in the future" in r4.json()["detail"]

    # span > 365 days
    r5 = await async_client.get(
        f"/api/analytics/app/overview?start_date={way_past.isoformat()}&end_date={today.isoformat()}"
    )
    assert r5.status_code == 422
    assert "Date range cannot exceed 365 days" in r5.json()["detail"]


async def _add_sessions(rows):
    """Writes `(ip, started_at, last_active_at, is_active)` anonymous sessions,
    each with one page_view at its start. Returns nothing: callers isolate
    their rows by a window or an address no other test uses."""
    gen = app.dependency_overrides[get_db]()
    db = await gen.__anext__()
    try:
        for ip, started, last_active, active in rows:
            session_id = uuid.uuid4()
            db.add(
                UserSession(
                    session_id=session_id,
                    ip_address=ip,
                    user_agent="pytest",
                    device_type="desktop",
                    started_at=started,
                    last_active_at=last_active,
                    is_active=active,
                )
            )
            await db.flush()
            db.add(
                UserActivityEvent(
                    session_id=session_id,
                    event_type="page_view",
                    page_path="/",
                    event_data={},
                    created_at=started,
                )
            )
        await db.commit()
    finally:
        await gen.aclose()


def _day_query(day):
    return f"?start_date={day.isoformat()}&end_date={day.isoformat()}"


@pytest.mark.asyncio
async def test_active_sessions_count_only_a_recent_heartbeat(async_client, owner_configured):
    """`is_active` alone stays true for a tab closed without `/end` reaching
    the server. Live also needs a heartbeat inside LIVE_WINDOW_SECONDS."""
    from server.routes.analytics_routes import LIVE_WINDOW_SECONDS

    now = datetime.now(timezone.utc)
    # A one-day window no other test seeds, so the counts are exact.
    day = now.date() - timedelta(days=333)
    started = datetime(day.year, day.month, day.day, 12, tzinfo=timezone.utc)
    await _add_sessions(
        [
            ("192.0.2.10", started, now, True),
            ("192.0.2.11", started, now - timedelta(seconds=LIVE_WINDOW_SECONDS + 60), True),
            ("192.0.2.12", started, now, False),
        ]
    )
    headers = await _headers(async_client, OWNER_EMAIL)
    body = (
        await async_client.get(f"/api/admin/analytics/overview{_day_query(day)}", headers=headers)
    ).json()

    assert body["sessions"] == 3
    assert body["active_sessions"] == 1


@pytest.mark.asyncio
async def test_overview_compare_reports_the_previous_window(async_client, owner_configured):
    """`previous` covers the equal-length window ending where this one starts."""
    now = datetime.now(timezone.utc)
    day = now.date() - timedelta(days=343)
    before = day - timedelta(days=1)

    def noon(d):
        return datetime(d.year, d.month, d.day, 12, tzinfo=timezone.utc)

    await _add_sessions(
        [
            # Previous window: three sessions from two addresses, three events.
            ("192.0.2.20", noon(before), noon(before), False),
            ("192.0.2.20", noon(before) + timedelta(hours=1), noon(before), False),
            ("192.0.2.21", noon(before) + timedelta(hours=2), noon(before), False),
            # Current window: one session.
            ("192.0.2.22", noon(day), noon(day), False),
        ]
    )
    headers = await _headers(async_client, OWNER_EMAIL)

    plain = (
        await async_client.get(f"/api/admin/analytics/overview{_day_query(day)}", headers=headers)
    ).json()
    assert "previous" not in plain

    compared = await async_client.get(
        f"/api/admin/analytics/overview{_day_query(day)}&compare=true", headers=headers
    )
    assert compared.status_code == 200, compared.text
    body = compared.json()
    assert body["sessions"] == 1
    assert body["previous"] == {"sessions": 3, "distinct_ips": 2, "events": 3}

    # The anonymous twin never compares: `compare=true` is ignored there, so a
    # caller cannot double the scan behind a cache miss.
    public_plain = (await async_client.get(f"/api/analytics/app/overview{_day_query(day)}")).json()
    public_compared = (
        await async_client.get(f"/api/analytics/app/overview{_day_query(day)}&compare=true")
    ).json()
    assert "previous" not in public_plain
    assert "previous" not in public_compared


@pytest.mark.asyncio
async def test_ip_activity_live_and_new_are_strict(async_client, owner_configured):
    """`live` needs a recent heartbeat, as `active_sessions` does; `is_new`
    means first seen in the last seven days, not merely inside a long window."""
    from server.routes.analytics_routes import LIVE_WINDOW_SECONDS

    now = datetime.now(timezone.utc)
    prefix = f"2001:db8:{uuid.uuid4().hex[:4]}:"
    stale, fresh, old, recent = (f"{prefix}:{n}" for n in (1, 2, 3, 4))
    await _add_sessions(
        [
            (stale, now - timedelta(hours=1), now - timedelta(seconds=LIVE_WINDOW_SECONDS + 60), True),
            (fresh, now - timedelta(hours=1), now, True),
            (old, now - timedelta(days=26), now - timedelta(days=26), False),
            (recent, now - timedelta(days=2), now - timedelta(days=2), False),
        ]
    )
    headers = await _headers(async_client, OWNER_EMAIL)
    response = await async_client.get(
        f"/api/admin/analytics/ip-activity?days=30&q={prefix}&limit=100", headers=headers
    )
    assert response.status_code == 200, response.text
    rows = {row["ip_address"]: row for row in response.json()["items"]}

    assert rows[stale]["live"] is False
    assert rows[fresh]["live"] is True
    assert rows[old]["is_new"] is False
    assert rows[recent]["is_new"] is True
