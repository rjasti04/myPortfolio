"""Access control for anonymous analytics sessions.

Every activity endpoint identified the visitor by the `session_id` in the URL
and checked nothing else, so holding an id was the same as owning the session:
anyone could read a visitor's full behavioural trail and device metadata, or
write events attributed to them. `POST /events` also answered 404 for an unknown
session and 201 for a real one, which made the id space probeable.

Sessions still need to work without a login, so creation hands out a capability
token that every later call must present.
"""

import uuid

import pytest

from server.auth.session_token import (
    MAX_SESSION_COOKIES,
    SESSION_TOKEN_COOKIE,
    session_cookie_name,
    sign_session,
)


async def _new_session(async_client):
    response = await async_client.post(
        "/api/sessions", json={"user_agent": "pytest", "device_type": "desktop"}
    )
    assert response.status_code == 201
    body = response.json()
    return body["session_id"], {"X-Session-Token": body["session_token"]}


@pytest.mark.asyncio
async def test_creating_a_session_returns_a_token(async_client):
    session_id, headers = await _new_session(async_client)
    assert headers["X-Session-Token"] == sign_session(session_id)


def test_the_token_is_not_derivable_from_the_id_alone():
    session_id = uuid.uuid4()
    assert sign_session(session_id) != str(session_id)
    assert sign_session(session_id) != sign_session(uuid.uuid4())
    # Stable, so it needs no server-side storage.
    assert sign_session(session_id) == sign_session(session_id)



def _drop_credentials(async_client):
    """Removes the session cookie from the shared client.

    `async_client` is session-scoped, so it carries one cookie jar for the whole
    run. Since the API began issuing the session token as a cookie - so
    EventSource stops carrying it in the query string, where it landed in access
    logs - creating a session leaves a *valid credential* on the client. A test
    that means "a caller holding nothing" now has to say so explicitly;
    otherwise it is really testing a caller who is properly authorised.

    Every positive test here passes its token as an explicit header, so clearing
    the jar cannot make one of those pass for the wrong reason.
    """
    async_client.cookies.clear()

@pytest.mark.parametrize(
    "method, suffix",
    [
        ("GET", ""),
        ("GET", "/events"),
        ("GET", "/events/summary"),
        ("GET", "/events/funnel"),
        ("PATCH", "/heartbeat"),
    ],
)
@pytest.mark.asyncio
async def test_scoped_endpoints_refuse_a_caller_without_the_token(async_client, method, suffix):
    session_id, _ = await _new_session(async_client)
    _drop_credentials(async_client)
    response = await async_client.request(method, f"/api/sessions/{session_id}{suffix}", json={})
    assert response.status_code == 403


@pytest.mark.parametrize(
    "method, suffix",
    [("GET", ""), ("GET", "/events"), ("GET", "/events/summary")],
)
@pytest.mark.asyncio
async def test_one_session_token_does_not_unlock_another_session(async_client, method, suffix):
    victim_id, _ = await _new_session(async_client)
    _, attacker_headers = await _new_session(async_client)

    response = await async_client.request(
        method, f"/api/sessions/{victim_id}{suffix}", headers=attacker_headers
    )
    assert response.status_code == 403


@pytest.mark.asyncio
async def test_the_token_holder_still_gets_through(async_client):
    session_id, headers = await _new_session(async_client)
    for suffix in ("", "/events", "/events/summary", "/events/funnel"):
        response = await async_client.get(f"/api/sessions/{session_id}{suffix}", headers=headers)
        assert response.status_code == 200, f"{suffix} -> {response.text}"


@pytest.mark.asyncio
async def test_events_cannot_be_written_into_someone_elses_session(async_client):
    victim_id, _ = await _new_session(async_client)
    _, attacker_headers = await _new_session(async_client)

    single = await async_client.post(
        "/api/events",
        headers=attacker_headers,
        json={"session_id": victim_id, "event_type": "click", "page_path": "/"},
    )
    assert single.status_code == 403

    bulk = await async_client.post(
        "/api/events/bulk",
        headers=attacker_headers,
        json={"events": [{"session_id": victim_id, "event_type": "click", "page_path": "/"}]},
    )
    assert bulk.status_code == 403


@pytest.mark.asyncio
async def test_a_bulk_batch_cannot_smuggle_in_a_foreign_session(async_client):
    """The token is checked per event, not once for the batch."""
    own_id, headers = await _new_session(async_client)
    victim_id, _ = await _new_session(async_client)

    response = await async_client.post(
        "/api/events/bulk",
        headers=headers,
        json={
            "events": [
                {"session_id": own_id, "event_type": "click", "page_path": "/"},
                {"session_id": victim_id, "event_type": "click", "page_path": "/"},
            ]
        },
    )
    assert response.status_code == 403


@pytest.mark.asyncio
async def test_an_unknown_session_is_indistinguishable_from_a_forbidden_one(async_client):
    """The 404-vs-201 split on POST /events told an attacker which ids exist."""
    real_id, _ = await _new_session(async_client)
    fake_id = str(uuid.uuid4())
    # After creating the session, so the cookie it issued does not authorise the
    # "real" probe and hand the two branches different status codes.
    _drop_credentials(async_client)

    real = await async_client.post(
        "/api/events", json={"session_id": real_id, "event_type": "click", "page_path": "/"}
    )
    fake = await async_client.post(
        "/api/events", json={"session_id": fake_id, "event_type": "click", "page_path": "/"}
    )
    assert real.status_code == fake.status_code == 403
    assert real.json() == fake.json(), "the response must not distinguish the two"


@pytest.mark.asyncio
async def test_the_stream_accepts_the_token_as_a_query_parameter(async_client):
    """EventSource cannot set request headers, so this endpoint has to take it
    from the query string."""
    session_id, headers = await _new_session(async_client)
    # Without this the cookie authorises the request, the endpoint returns a
    # 200 streaming response, and the assertion below waits forever for a body
    # that by design never ends.
    _drop_credentials(async_client)

    refused = await async_client.get(f"/api/sessions/{session_id}/stream")
    assert refused.status_code == 403

    wrong = await async_client.get(
        f"/api/sessions/{session_id}/stream", params={"session_token": "not-the-token"}
    )
    assert wrong.status_code == 403


@pytest.mark.parametrize("suffix", ["", "/events", "/events/summary", "/stream"])
@pytest.mark.asyncio
async def test_a_session_cookie_does_not_unlock_another_session(async_client, suffix):
    """The cookie is a new credential channel, so it needs the same proof the
    header has: holding one session's token must not grant another's.

    The cookie is what the SSE endpoint now authenticates with, so a mistake
    here would be a cross-visitor read of somebody else's behavioural trail.
    """
    victim_id, _ = await _new_session(async_client)

    # The attacker is another browser, so their jar never held the victim's
    # cookie - only the one their own session was issued.
    _drop_credentials(async_client)
    _, attacker_headers = await _new_session(async_client)

    own_cookie = await async_client.get(f"/api/sessions/{victim_id}{suffix}")

    # Nor does relabelling their token as the victim's cookie help: the name
    # picks which cookie is read, the HMAC still decides.
    async_client.cookies.set(session_cookie_name(victim_id), attacker_headers["X-Session-Token"])
    relabelled = await async_client.get(f"/api/sessions/{victim_id}{suffix}")
    _drop_credentials(async_client)

    assert own_cookie.status_code == 403
    assert relabelled.status_code == 403


@pytest.mark.asyncio
async def test_a_second_session_in_the_same_browser_leaves_the_first_one_working(async_client):
    """Every tab starts its own session, but a browser has one cookie jar.

    Under a single cookie name the second tab's session overwrote the first
    tab's token, so the first tab's EventSource - which has only the cookie -
    was refused and its Activity pill read "Not live · use Refresh".
    """
    _drop_credentials(async_client)
    first_id, _ = await _new_session(async_client)
    second_id, _ = await _new_session(async_client)

    # Cookie only, as EventSource sends it. /events runs the stream's exact
    # check and, unlike the stream, answers instead of holding the line open.
    first = await async_client.get(f"/api/sessions/{first_id}/events")
    second = await async_client.get(f"/api/sessions/{second_id}/events")
    _drop_credentials(async_client)

    assert first.status_code == 200
    assert second.status_code == 200


@pytest.mark.asyncio
async def test_creating_a_session_retires_the_oldest_cookies_past_the_cap(async_client):
    """One cookie per session means one more per tab, all sent on every request
    to the site. Uncapped, a few dozen tabs in a day push the Cookie header past
    the web server's limit and every request to the site fails."""
    _drop_credentials(async_client)
    ids = [(await _new_session(async_client))[0] for _ in range(MAX_SESSION_COOKIES + 2)]
    held = [name for name in async_client.cookies if name.startswith(f"{SESSION_TOKEN_COOKIE}_")]
    _drop_credentials(async_client)

    assert held == [session_cookie_name(session_id) for session_id in ids[2:]]


@pytest.mark.asyncio
async def test_a_heartbeat_sets_the_session_cookie_again(async_client):
    """The cookie was issued once, at creation, for a day, while a tab that
    stays open keeps its session as long as it heartbeats. After that day
    EventSource - cookie only - was refused and the live stream died
    (20261001-C6). The heartbeat, which needs the token, now renews it."""
    _drop_credentials(async_client)
    session_id, headers = await _new_session(async_client)

    response = await async_client.patch(f"/api/sessions/{session_id}/heartbeat", headers=headers)
    renewed = async_client.cookies.get(session_cookie_name(session_id))
    set_cookie = " ".join(response.headers.get_list("set-cookie"))
    _drop_credentials(async_client)

    assert response.status_code == 200
    assert renewed == headers["X-Session-Token"]
    assert "Max-Age=86400" in set_cookie
    assert "HttpOnly" in set_cookie
    assert "SameSite=strict" in set_cookie


@pytest.mark.asyncio
async def test_a_heartbeat_restores_an_expired_cookie_while_the_jar_has_room(async_client):
    """An expired cookie is simply not sent. With room under the cap the
    heartbeat sets it again, so a tab that slept past the day gets its
    live stream back."""
    session_id, headers = await _new_session(async_client)
    _drop_credentials(async_client)

    response = await async_client.patch(f"/api/sessions/{session_id}/heartbeat", headers=headers)
    restored = async_client.cookies.get(session_cookie_name(session_id))
    _drop_credentials(async_client)

    assert response.status_code == 200
    assert restored == headers["X-Session-Token"]


@pytest.mark.asyncio
async def test_a_heartbeat_does_not_bring_back_a_cookie_the_cap_retired(async_client):
    """Creating a session retires the oldest cookies past MAX_SESSION_COOKIES.
    Renewing on every heartbeat must not undo that, or the jar would grow with
    every open tab until the Cookie header broke every request to the site."""
    session_id, headers = await _new_session(async_client)
    _drop_credentials(async_client)
    for _ in range(MAX_SESSION_COOKIES):
        async_client.cookies.set(session_cookie_name(uuid.uuid4()), "held-by-another-tab")

    response = await async_client.patch(f"/api/sessions/{session_id}/heartbeat", headers=headers)
    names = [name for name in async_client.cookies if name.startswith(f"{SESSION_TOKEN_COOKIE}_")]
    _drop_credentials(async_client)

    assert response.status_code == 200
    assert not response.headers.get_list("set-cookie")
    assert len(names) == MAX_SESSION_COOKIES


@pytest.mark.asyncio
async def test_a_heartbeat_without_the_token_sets_no_cookie(async_client):
    session_id, _ = await _new_session(async_client)
    _drop_credentials(async_client)

    response = await async_client.patch(f"/api/sessions/{session_id}/heartbeat")

    assert response.status_code == 403
    assert not response.headers.get_list("set-cookie")


@pytest.mark.asyncio
async def test_the_unsuffixed_cookie_still_unlocks_only_its_own_session(async_client):
    """A session created before cookies were named per session holds its token
    under the bare name, and a tab keeps its session across reloads."""
    own_id, own_headers = await _new_session(async_client)
    other_id, _ = await _new_session(async_client)
    _drop_credentials(async_client)
    async_client.cookies.set(SESSION_TOKEN_COOKIE, own_headers["X-Session-Token"])

    own = await async_client.get(f"/api/sessions/{own_id}/events")
    other = await async_client.get(f"/api/sessions/{other_id}/events")
    _drop_credentials(async_client)

    assert own.status_code == 200
    assert other.status_code == 403


@pytest.mark.asyncio
async def test_a_forged_cookie_is_refused(async_client):
    session_id, _ = await _new_session(async_client)
    _drop_credentials(async_client)
    async_client.cookies.set(session_cookie_name(session_id), "0" * 64)
    async_client.cookies.set(SESSION_TOKEN_COOKIE, "0" * 64)

    response = await async_client.get(f"/api/sessions/{session_id}/events")
    assert response.status_code == 403
    _drop_credentials(async_client)
