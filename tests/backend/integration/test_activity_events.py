import pytest

from server.schemas.event import EVENT_TYPES


async def _new_session(async_client):
    response = await async_client.post(
        "/api/sessions",
        json={"user_agent": "pytest-agent", "device_type": "desktop"},
    )
    assert response.status_code == 201
    body = response.json()
    # Creating a session is the only time the token is handed out; every call
    # scoped to that session must present it.
    return body["session_id"], {"X-Session-Token": body["session_token"]}


async def _seed(async_client, session_id, headers):
    """Seeds a known mix: 3 clicks, 2 page_views, 1 theme_change over 2 paths."""
    events = (
        [
            {
                "session_id": session_id,
                "event_type": "click",
                "page_path": "/#about",
                "event_data": {"tag": "A", "tracked": True},
            }
        ]
        * 3
        + [
            {
                "session_id": session_id,
                "event_type": "page_view",
                "page_path": "/#activity",
                "event_data": {"referrer": ""},
            }
        ]
        * 2
        + [
            {
                "session_id": session_id,
                "event_type": "theme_change",
                "page_path": "/#about",
                "event_data": {"theme": "dark"},
            }
        ]
    )
    response = await async_client.post("/api/events/bulk", json={"events": events}, headers=headers)
    assert response.status_code == 201
    assert response.json()["inserted"] == 6


@pytest.mark.asyncio
async def test_event_summary_counts_by_type(async_client):
    """Summary returns per-type totals plus the session-wide span."""
    session_id, headers = await _new_session(async_client)
    await _seed(async_client, session_id, headers)

    response = await async_client.get(f"/api/sessions/{session_id}/events/summary", headers=headers)
    assert response.status_code == 200
    body = response.json()

    assert body["total_events"] == 6
    assert body["distinct_paths"] == 2
    assert body["first_event_at"] is not None
    assert body["last_event_at"] is not None

    counts = {row["event_type"]: row["count"] for row in body["by_type"]}
    assert counts["click"] == 3
    assert counts["page_view"] == 2
    assert counts["theme_change"] == 1


@pytest.mark.asyncio
async def test_event_summary_zero_fills_every_declared_type(async_client):
    """
    Untouched types must still appear with count 0 - the dashboard grid renders
    one tile per row and would reflow if rows appeared only once used.
    """
    session_id, headers = await _new_session(async_client)
    await _seed(async_client, session_id, headers)

    response = await async_client.get(f"/api/sessions/{session_id}/events/summary", headers=headers)
    body = response.json()

    returned = [row["event_type"] for row in body["by_type"]]
    assert returned[: len(EVENT_TYPES)] == list(EVENT_TYPES)

    counts = {row["event_type"]: row["count"] for row in body["by_type"]}
    assert counts["terminal_command"] == 0
    assert counts["copy_email"] == 0
    assert counts["contact_submission"] == 0


@pytest.mark.asyncio
async def test_event_summary_empty_session(async_client):
    """A session with no events reports zeros rather than 404."""
    session_id, headers = await _new_session(async_client)

    response = await async_client.get(f"/api/sessions/{session_id}/events/summary", headers=headers)
    assert response.status_code == 200
    body = response.json()

    assert body["total_events"] == 0
    assert body["distinct_paths"] == 0
    assert body["first_event_at"] is None
    assert body["last_event_at"] is None
    assert all(row["count"] == 0 for row in body["by_type"])


@pytest.mark.asyncio
async def test_list_events_filters_by_type(async_client):
    """The tile drill-down narrows the list endpoint to a single event type."""
    session_id, headers = await _new_session(async_client)
    await _seed(async_client, session_id, headers)

    response = await async_client.get(
        f"/api/sessions/{session_id}/events", params={"event_type": "click", "limit": 50}, headers=headers
    )
    assert response.status_code == 200
    events = response.json()

    assert len(events) == 3
    assert {e["event_type"] for e in events} == {"click"}


@pytest.mark.asyncio
async def test_list_events_rejects_unknown_type(async_client):
    session_id, headers = await _new_session(async_client)

    response = await async_client.get(
        f"/api/sessions/{session_id}/events", params={"event_type": "not_a_type"}, headers=headers
    )
    assert response.status_code == 422


@pytest.mark.asyncio
async def test_list_events_returns_event_id(async_client):
    """The client dedupes streamed events on event_id, so it must be present."""
    session_id, headers = await _new_session(async_client)
    await _seed(async_client, session_id, headers)

    response = await async_client.get(
        f"/api/sessions/{session_id}/events", params={"limit": 50}, headers=headers
    )
    events = response.json()

    assert events
    assert all(e.get("event_id") is not None for e in events)
    # Ordering is newest-first and must be stable even when created_at ties.
    ids = [e["event_id"] for e in events]
    assert ids == sorted(ids, reverse=True)


@pytest.mark.asyncio
async def test_created_event_broadcast_includes_event_id(async_client):
    """
    Regression: the SSE payload used to omit event_id, which made the browser's
    duplicate check a no-op and let live events render twice.
    """
    from server.services import kafka_stream

    session_id, headers = await _new_session(async_client)
    queue = await kafka_stream.register_stream(__import__("uuid").UUID(session_id))

    try:
        response = await async_client.post(
            "/api/events",
            headers=headers,
            json={
                "session_id": session_id,
                "event_type": "theme_change",
                "page_path": "/#about",
                "event_data": {"theme": "light"},
            },
        )
        assert response.status_code == 201
        created_id = response.json()["event_id"]

        broadcast = await queue.get()
        assert broadcast["event_id"] == created_id
    finally:
        kafka_stream.unregister_stream(__import__("uuid").UUID(session_id), queue)


# --- Bulk batch resilience (BUG-01) -----------------------------------------
# The client emits event types the server may not have declared yet. When the
# vocabulary lived in the request schema, FastAPI answered 422 for the whole
# request and analytics.js dropped the batch, so one unknown type destroyed
# every valid event flushed alongside it.


@pytest.mark.asyncio
async def test_contact_prompt_is_an_accepted_event_type():
    """form.js has always emitted this; the schema has to know about it."""
    assert "contact_prompt" in EVENT_TYPES


@pytest.mark.asyncio
async def test_ai_llm_telemetry_is_a_declared_event_type():
    """chat_routes writes this row directly, so the summary must not call it unknown."""
    assert "ai_llm_telemetry" in EVENT_TYPES


@pytest.mark.asyncio
async def test_unknown_event_type_does_not_discard_the_rest_of_the_batch(async_client):
    """The regression that lost contact form conversions.

    `contact_prompt` and `contact_submission` are emitted seconds apart and land
    in the same flush window, so the batch that carried the conversion event was
    exactly the batch most likely to be rejected.
    """
    session_id, headers = await _new_session(async_client)

    response = await async_client.post(
        "/api/events/bulk",
        json={
            "events": [
                {"session_id": session_id, "event_type": "page_view", "page_path": "/#contact"},
                {"session_id": session_id, "event_type": "not_a_real_event_type"},
                {
                    "session_id": session_id,
                    "event_type": "contact_submission",
                    "event_data": {"success": True},
                },
            ]
        },
        headers=headers,
    )

    assert response.status_code == 201
    body = response.json()
    assert body["inserted"] == 2
    assert [r["event_type"] for r in body["rejected"]] == ["not_a_real_event_type"]
    assert body["rejected"][0]["index"] == 1

    stored = await async_client.get(f"/api/sessions/{session_id}/events", headers=headers)
    assert stored.status_code == 200
    stored_types = {e["event_type"] for e in stored.json()}
    assert "contact_submission" in stored_types, "the conversion event must survive"
    assert "page_view" in stored_types
    assert "not_a_real_event_type" not in stored_types


@pytest.mark.asyncio
async def test_batch_of_only_unknown_types_reports_rather_than_failing(async_client):
    session_id, headers = await _new_session(async_client)

    response = await async_client.post(
        "/api/events/bulk",
        json={"events": [{"session_id": session_id, "event_type": "made_up"}]},
        headers=headers,
    )

    assert response.status_code == 201
    assert response.json() == {
        "inserted": 0,
        "rejected": [{"index": 0, "event_type": "made_up", "reason": "unknown event_type"}],
    }


@pytest.mark.asyncio
async def test_bulk_still_refuses_a_batch_touching_another_session(async_client):
    """Partial acceptance covers vocabulary drift, not the authorisation boundary."""
    session_id, headers = await _new_session(async_client)
    other_session_id, _ = await _new_session(async_client)

    response = await async_client.post(
        "/api/events/bulk",
        json={
            "events": [
                {"session_id": session_id, "event_type": "page_view"},
                {"session_id": other_session_id, "event_type": "page_view"},
            ]
        },
        headers=headers,
    )

    assert response.status_code == 403


@pytest.mark.asyncio
async def test_bulk_still_rejects_structurally_invalid_rows(async_client):
    """A malformed session_id is a client bug, not schema drift: still a 422."""
    session_id, headers = await _new_session(async_client)

    response = await async_client.post(
        "/api/events/bulk",
        json={
            "events": [
                {"session_id": session_id, "event_type": "page_view"},
                {"session_id": "not-a-uuid", "event_type": "page_view"},
            ]
        },
        headers=headers,
    )

    assert response.status_code == 422


# --- Session token delivery (SEC-02) ----------------------------------------


@pytest.mark.asyncio
async def test_session_creation_sets_the_token_as_a_cookie(async_client):
    """EventSource cannot set headers, so the stream endpoint used to take the
    token in the query string - where it lands in the access log, in browser
    history, and in any Referer the page emits."""
    response = await async_client.post(
        "/api/sessions", json={"user_agent": "pytest", "device_type": "desktop"}
    )
    assert response.status_code == 201

    body = response.json()
    # Named per session, so a second tab's session cannot overwrite this one's.
    cookie = response.cookies.get(f"rj_session_token_{body['session_id']}")
    assert cookie, "the session token must be issued as a cookie"
    assert cookie == body["session_token"]

    header = response.headers["set-cookie"]
    assert "HttpOnly" in header, "no script on the page should be able to read it"
    assert "SameSite=strict" in header.replace("samesite", "SameSite")


@pytest.mark.asyncio
async def test_the_cookie_alone_authorises_a_session_scoped_call(async_client):
    """This is what lets the token come out of the URL: the cookie rides along
    on the same-origin EventSource request with no header and no query."""
    created = await async_client.post(
        "/api/sessions", json={"user_agent": "pytest", "device_type": "desktop"}
    )
    session_id = created.json()["session_id"]

    # No X-Session-Token header; async_client carries the cookie jar.
    response = await async_client.get(f"/api/sessions/{session_id}/events")
    assert response.status_code == 200


@pytest.mark.asyncio
async def test_a_call_with_neither_cookie_nor_header_is_still_refused(async_client):
    created = await async_client.post(
        "/api/sessions", json={"user_agent": "pytest", "device_type": "desktop"}
    )
    session_id = created.json()["session_id"]

    # A separate client, so this starts with an empty cookie jar. `async_client`
    # is session-scoped and shared, so clearing its cookies here would silently
    # strip credentials from every test that runs after this one.
    from httpx import ASGITransport, AsyncClient

    from server.main import app

    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as anonymous:
        response = await anonymous.get(f"/api/sessions/{session_id}/events")
    assert response.status_code == 403


@pytest.mark.asyncio
async def test_client_error_is_an_accepted_event_type():
    """Uncaught frontend exceptions had nowhere to go but the browser console."""
    assert "client_error" in EVENT_TYPES


@pytest.mark.asyncio
async def test_a_phone_copy_is_stored_rather_than_rejected(async_client):
    """form.js emitted copy_phone from the day the button shipped, and the
    API dropped every one as an unknown type (20261001-C3)."""
    session_id, headers = await _new_session(async_client)

    response = await async_client.post(
        "/api/events/bulk",
        json={"events": [{
            "session_id": session_id,
            "event_type": "copy_phone",
            "page_path": "/#contact",
            "event_data": {"success": True},
        }]},
        headers=headers,
    )

    assert response.status_code == 201
    assert response.json() == {"inserted": 1, "rejected": []}
    stored = await async_client.get(f"/api/sessions/{session_id}/events", headers=headers)
    assert [e["event_type"] for e in stored.json()] == ["copy_phone"]


# --- bulk insert failure statuses (C8) ---------------------------------------
# analytics.js re-queues a batch on 5xx and 429 and drops it on anything else.
# Every failure used to answer 422 "possibly invalid session_id", so a dropped
# connection or a database restart permanently lost the whole buffered batch.


def _one_click(session_id):
    return {"events": [{"session_id": session_id, "event_type": "click", "page_path": "/#about"}]}


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("error", "expected"),
    [
        ("operational", 503),
        ("interface", 503),
        ("integrity", 422),
    ],
)
async def test_bulk_failure_status_tells_the_client_whether_to_retry(async_client, error, expected):
    from unittest.mock import patch

    from sqlalchemy.exc import IntegrityError, InterfaceError, OperationalError
    from sqlalchemy.ext.asyncio import AsyncSession

    raised = {
        "operational": OperationalError("INSERT", {}, Exception("server closed the connection")),
        "interface": InterfaceError("INSERT", {}, Exception("connection is closed")),
        "integrity": IntegrityError("INSERT", {}, Exception("violates foreign key constraint")),
    }[error]
    session_id, headers = await _new_session(async_client)

    with patch.object(AsyncSession, "commit", side_effect=raised):
        response = await async_client.post("/api/events/bulk", json=_one_click(session_id), headers=headers)

    assert response.status_code == expected, response.text


@pytest.mark.asyncio
async def test_a_failed_broadcast_after_the_commit_is_still_a_success(async_client):
    """The rows are saved by then. Reporting a failure would have the client
    re-send them, or drop a batch that was stored."""
    from unittest.mock import patch

    session_id, headers = await _new_session(async_client)

    payload = {**_one_click(session_id), "flush_reason": "timer"}
    with patch("server.services.kafka_stream.record_flush_reason", side_effect=RuntimeError("metrics broke")):
        response = await async_client.post("/api/events/bulk", json=payload, headers=headers)

    assert response.status_code == 201, response.text
    assert response.json()["inserted"] == 1
    stored = await async_client.get(f"/api/sessions/{session_id}/events", headers=headers)
    assert [e["event_type"] for e in stored.json()] == ["click"]


# --- Replayed batches (20261001-C5) ------------------------------------------
# analytics.js re-sends a batch whose response it never saw. A proxy 502 or a
# dropped connection can follow a commit that succeeded, so the second copy is
# recognised by the key each event carries, and stores nothing new.


def _keyed_clicks(session_id, keys):
    return {
        "events": [
            {"session_id": session_id, "event_type": "click", "page_path": "/#about", "client_event_id": key}
            for key in keys
        ]
    }


async def _stored_count(async_client, session_id, headers):
    response = await async_client.get(f"/api/sessions/{session_id}/events", headers=headers)
    assert response.status_code == 200
    return len(response.json())


@pytest.mark.asyncio
async def test_a_replayed_batch_stores_each_event_once(async_client):
    import uuid

    session_id, headers = await _new_session(async_client)
    batch = _keyed_clicks(session_id, [str(uuid.uuid4()) for _ in range(3)])

    first = await async_client.post("/api/events/bulk", json=batch, headers=headers)
    replay = await async_client.post("/api/events/bulk", json=batch, headers=headers)

    assert first.status_code == replay.status_code == 201
    # Not a failure to the client: its events are stored, by the first attempt.
    assert replay.json() == {"inserted": 3, "rejected": []}
    assert await _stored_count(async_client, session_id, headers) == 3


@pytest.mark.asyncio
async def test_a_partly_replayed_batch_stores_only_its_new_events(async_client):
    import uuid

    session_id, headers = await _new_session(async_client)
    seen, fresh = str(uuid.uuid4()), str(uuid.uuid4())
    await async_client.post("/api/events/bulk", json=_keyed_clicks(session_id, [seen]), headers=headers)

    response = await async_client.post(
        "/api/events/bulk", json=_keyed_clicks(session_id, [seen, fresh]), headers=headers
    )

    assert response.status_code == 201
    assert await _stored_count(async_client, session_id, headers) == 2


@pytest.mark.asyncio
async def test_events_without_a_key_are_never_merged(async_client):
    """Queued before the client sent keys, or from another writer: NULLs never
    collide in the unique index, so each one is stored as before."""
    session_id, headers = await _new_session(async_client)

    for _ in range(2):
        response = await async_client.post("/api/events/bulk", json=_one_click(session_id), headers=headers)
        assert response.status_code == 201

    assert await _stored_count(async_client, session_id, headers) == 2


@pytest.mark.asyncio
async def test_a_key_is_scoped_to_its_session(async_client):
    import uuid

    key = str(uuid.uuid4())
    first_id, first_headers = await _new_session(async_client)
    second_id, second_headers = await _new_session(async_client)

    for session_id, headers in ((first_id, first_headers), (second_id, second_headers)):
        response = await async_client.post(
            "/api/events/bulk", json=_keyed_clicks(session_id, [key]), headers=headers
        )
        assert response.status_code == 201

    assert await _stored_count(async_client, first_id, first_headers) == 1
    assert await _stored_count(async_client, second_id, second_headers) == 1


@pytest.mark.asyncio
async def test_a_replay_is_not_broadcast_again(async_client):
    import asyncio
    import uuid

    from server.services import kafka_stream

    session_id, headers = await _new_session(async_client)
    queue = await kafka_stream.register_stream(uuid.UUID(session_id))
    batch = _keyed_clicks(session_id, [str(uuid.uuid4())])

    try:
        await async_client.post("/api/events/bulk", json=batch, headers=headers)
        first = await asyncio.wait_for(queue.get(), timeout=2)
        await async_client.post("/api/events/bulk", json=batch, headers=headers)
        # A spawned broadcast lands within a few loop turns; nothing may arrive.
        await asyncio.sleep(0.05)
        assert first["event_type"] == "click"
        assert queue.empty()
    finally:
        kafka_stream.unregister_stream(uuid.UUID(session_id), queue)


@pytest.mark.asyncio
async def test_a_replayed_single_event_answers_with_the_original(async_client):
    import uuid

    session_id, headers = await _new_session(async_client)
    event = {"session_id": session_id, "event_type": "click", "client_event_id": str(uuid.uuid4())}

    first = await async_client.post("/api/events", json=event, headers=headers)
    replay = await async_client.post("/api/events", json=event, headers=headers)

    assert first.status_code == replay.status_code == 201
    assert replay.json()["event_id"] == first.json()["event_id"]
    assert await _stored_count(async_client, session_id, headers) == 1


def test_the_production_insert_skips_replays_on_postgresql():
    """The suite runs on SQLite and production on PostgreSQL, so the statement
    production sends is held to its compiled SQL."""
    import uuid
    from unittest.mock import MagicMock

    from sqlalchemy.dialects import postgresql

    from server.controllers.event_controller import _insert_new_events

    db = MagicMock()
    db.get_bind.return_value.dialect.name = "postgresql"
    row = {
        "session_id": uuid.uuid4(),
        "event_type": "click",
        "page_path": None,
        "event_data": None,
        "client_event_id": uuid.uuid4(),
    }

    sql = str(_insert_new_events(db, [row]).compile(dialect=postgresql.dialect()))

    assert "ON CONFLICT (session_id, client_event_id) DO NOTHING" in sql
    assert "RETURNING user_activity_events.event_id" in sql


# The order the funnel tests below write, one minute apart. Includes a revisit
# of "/", a self-transition on "/#about", and an event with no path, which the
# funnel must leave out of every figure.
FUNNEL_PATHS = ["/", "/#about", "/#about", None, "/#projects", "/", "/#contact", "/"]


async def _seed_funnel(session_id):
    """Writes FUNNEL_PATHS through the ORM, because an API-posted event's
    `created_at` is the server's clock, which leaves `first_at` and `last_at`
    nothing to tell apart. Returns each event's timestamp, by index."""
    import uuid
    from datetime import datetime, timedelta, timezone

    from server.db.database import get_db
    from server.main import app
    from server.models.event import UserActivityEvent

    start = datetime.now(timezone.utc).replace(microsecond=0) - timedelta(hours=1)
    stamps = [start + timedelta(minutes=index) for index in range(len(FUNNEL_PATHS))]
    gen = app.dependency_overrides[get_db]()
    db = await gen.__anext__()
    try:
        for path, at in zip(FUNNEL_PATHS, stamps, strict=True):
            db.add(
                UserActivityEvent(
                    session_id=uuid.UUID(session_id),
                    event_type="page_view",
                    page_path=path,
                    event_data={},
                    created_at=at,
                )
            )
        await db.commit()
    finally:
        await gen.aclose()
    return stamps


def _same_instant(reported: str, expected) -> bool:
    # SQLite hands back naive UTC and PostgreSQL aware UTC; the instant is what
    # the funnel promises, so compare that.
    from datetime import datetime

    return datetime.fromisoformat(reported).replace(tzinfo=None) == expected.replace(tzinfo=None)


@pytest.mark.asyncio
async def test_session_funnel_counts_steps_transitions_and_total(async_client):
    """The per-session funnel's figures, pinned before its query was rewritten
    from three statements into one."""
    session_id, headers = await _new_session(async_client)
    stamps = await _seed_funnel(session_id)

    cut = await async_client.get(
        f"/api/sessions/{session_id}/events/funnel?limit=2", headers=headers
    )
    assert cut.status_code == 200, cut.text
    body = cut.json()

    # Seven events with a path; the pathless one counts nowhere. The total
    # includes the two paths the limit cut.
    assert body["total_hits"] == 7
    steps = body["steps"]
    assert [(s["path"], s["hits"], s["share"]) for s in steps] == [
        ("/", 3, round(3 / 7, 4)),
        ("/#about", 2, round(2 / 7, 4)),
    ]
    # ISO 8601 with a "T": a datetime the database handed back as text would
    # serialise with a space instead.
    assert "T" in steps[0]["first_at"]
    assert _same_instant(steps[0]["first_at"], stamps[0])
    assert _same_instant(steps[0]["last_at"], stamps[7])
    assert _same_instant(steps[1]["first_at"], stamps[1])
    assert _same_instant(steps[1]["last_at"], stamps[2])

    full = await async_client.get(f"/api/sessions/{session_id}/events/funnel", headers=headers)
    assert full.status_code == 200, full.text
    body = full.json()
    assert body["total_hits"] == 7
    assert {s["path"]: s["hits"] for s in body["steps"]} == {
        "/": 3, "/#about": 2, "/#projects": 1, "/#contact": 1,
    }
    # The pathless event is skipped, so "/#about" leads straight to
    # "/#projects"; the self-transition on "/#about" is not an edge.
    assert {(t["from"], t["to"], t["weight"]) for t in body["transitions"]} == {
        ("/", "/#about", 1),
        ("/#about", "/#projects", 1),
        ("/#projects", "/", 1),
        ("/", "/#contact", 1),
        ("/#contact", "/", 1),
    }


@pytest.mark.asyncio
async def test_the_session_funnel_is_one_statement(async_client):
    """Steps, transitions and the total each re-ran the same window-function
    scan. They now read one CTE in a single statement."""
    from sqlalchemy import event
    from sqlalchemy.engine import Engine

    session_id, headers = await _new_session(async_client)
    await _seed_funnel(session_id)

    statements = []

    def record(_conn, _cursor, statement, *_args):
        if "user_activity_events" in statement:
            statements.append(statement)

    event.listen(Engine, "before_cursor_execute", record)
    try:
        response = await async_client.get(
            f"/api/sessions/{session_id}/events/funnel", headers=headers
        )
    finally:
        event.remove(Engine, "before_cursor_execute", record)

    assert response.status_code == 200, response.text
    assert len(statements) == 1, f"{len(statements)} statements read user_activity_events"
