"""Capability tokens for anonymous analytics sessions.

The activity endpoints identify a visitor only by the `session_id` in the URL,
and nothing ever checked that the caller was the visitor that session belongs
to. Anyone holding or guessing an id could read that visitor's full behavioural
trail and device metadata, and `POST /events` answered 404 for an unknown
session and 201 for a real one, which turns the id space into something you can
probe.

Requiring a login is not an option - these sessions exist precisely so an
anonymous visitor can be tracked - so the session is handed a capability token
when it is created, and must present it afterwards. The token is an HMAC over
the id, so it needs no storage and cannot be derived from the id alone.
"""

import hmac
from hashlib import sha256
from typing import Optional
from uuid import UUID

from fastapi import HTTPException, Query, Request, status

from server.config.settings import JWT_SECRET

# Domain separator, so a value signed here can never be mistaken for one signed
# elsewhere under the same key.
_PREFIX = "analytics-session:"

SESSION_TOKEN_HEADER = "X-Session-Token"
SESSION_ID_HEADER = "X-Session-ID"
SESSION_TOKEN_QUERY = "session_token"
# Set at session creation and sent automatically on same-origin requests,
# including EventSource, which cannot set headers. This is what let the token
# come out of the query string. The cookie is named per session - see
# `session_cookie_name` - and this is the prefix.
SESSION_TOKEN_COOKIE = "rj_session_token"


def session_cookie_name(session_id: UUID | str) -> str:
    """The cookie that carries one session's token.

    Every tab starts its own session, but cookies are shared by the whole
    browser. Under a single name each new tab overwrote the last one's token,
    so the older tab's EventSource sent a token for the wrong session and its
    stream was refused with a 403. One name per session lets them coexist.
    """
    return f"{SESSION_TOKEN_COOKIE}_{session_id}"


# The browser sends every session's cookie on every request to the site. At
# ~120 bytes each, a few dozen push the Cookie header past Apache's 8 KB
# request-header limit, and from then on every request - pages included -
# fails with a 400 until they expire.
MAX_SESSION_COOKIES = 20


def surplus_session_cookies(request: Request) -> list[str]:
    """Session cookies to retire so that, counting the one about to be set, at
    most MAX_SESSION_COOKIES remain.

    Oldest first: browsers list cookies that share a path in creation order
    (RFC 6265 section 5.4), and `request.cookies` keeps the header's order. A
    retired cookie costs its tab only the live stream - every other call sends
    the token as a header.
    """
    prefix = f"{SESSION_TOKEN_COOKIE}_"
    names = [name for name in request.cookies if name.startswith(prefix)]
    return names[: max(0, len(names) - MAX_SESSION_COOKIES + 1)]


def session_cookie_renewable(request: Request, session_id: UUID | str) -> bool:
    """Whether a heartbeat may set this session's cookie again.

    Renewing keeps a live tab's cookie from expiring, but it must not undo the
    cap above: a cookie that `surplus_session_cookies` retired is put back only
    while the browser holds fewer than MAX_SESSION_COOKIES, so a jar that is
    already full never grows past it however many tabs stay open. A cookie the
    request still carries is always renewed - that replaces it, adding none.
    """
    prefix = f"{SESSION_TOKEN_COOKIE}_"
    held = [name for name in request.cookies if name.startswith(prefix)]
    return session_cookie_name(session_id) in held or len(held) < MAX_SESSION_COOKIES


def sign_session(session_id: UUID | str) -> str:
    return hmac.new(
        JWT_SECRET.encode("utf-8"),
        f"{_PREFIX}{session_id}".encode("utf-8"),
        sha256,
    ).hexdigest()


def token_matches(session_id: UUID | str, token: Optional[str]) -> bool:
    if not token:
        return False
    # Constant-time: a plain == leaks the shared prefix length through timing.
    return hmac.compare_digest(sign_session(session_id), token)


def _extract(
    request: Request, session_id: UUID | str, query_token: Optional[str]
) -> Optional[str]:
    """Header first, then cookie, then the query parameter.

    The query parameter existed only because EventSource cannot set headers, so
    the SSE endpoint took the token in the URL - where it lands in the web
    server's access log, in browser history, and in any Referer the page emits.
    A cookie covers EventSource on a same-origin API, so the query parameter is
    now a deprecated fallback: still accepted so a client cached from before
    this deploy keeps working, but nothing issues one any more.

    The unsuffixed cookie is the same kind of fallback, for a session created
    before cookies were named per session. It is still checked against the id,
    so it can only ever unlock the session it was issued for.
    """
    return (
        request.headers.get(SESSION_TOKEN_HEADER)
        or request.cookies.get(session_cookie_name(session_id))
        or request.cookies.get(SESSION_TOKEN_COOKIE)
        or query_token
    )


def assert_session_access(
    session_id: UUID | str, request: Request, query_token: Optional[str] = None
) -> None:
    """Raises 403 unless the caller holds this session's token.

    Deliberately identical whether or not the session exists, so this cannot be
    used to test which ids are real.
    """
    if not token_matches(session_id, _extract(request, session_id, query_token)):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="A valid session token is required for this session.",
        )


def verified_session_id(request: Request) -> Optional[UUID]:
    """The session named by `X-Session-ID`, or None unless the caller holds its token.

    For endpoints where a session is optional context rather than the resource
    being accessed: the chat stream attributes telemetry to one but serves
    visitors without one. It used to trust the header as sent, which let any
    caller write events into another visitor's trail - the hole
    `require_session_access` closes on the activity endpoints. A missing or
    wrong token here degrades to "no session" rather than a 403, because the
    chat itself is anonymous by design.
    """
    raw = request.headers.get(SESSION_ID_HEADER)
    if not raw:
        return None
    try:
        session_id = UUID(raw)
    except ValueError:
        return None
    return session_id if token_matches(session_id, _extract(request, session_id, None)) else None


async def require_session_access(
    session_id: UUID,
    request: Request,
    session_token: Optional[str] = Query(
        default=None,
        deprecated=True,
        description=(
            "Deprecated: the session token now travels as a same-origin cookie, "
            "so it no longer appears in access logs or browser history. Still "
            "accepted for clients cached from before that change. Prefer the "
            "X-Session-Token header for non-EventSource calls."
        ),
    ),
) -> UUID:
    """Path-parameter dependency for endpoints scoped to one session."""
    assert_session_access(session_id, request, session_token)
    return session_id
