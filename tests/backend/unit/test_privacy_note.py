"""The privacy note must name every event type the API accepts.

frontend/privacy.html lists what a visit records. A new event type added to
the schema without a line on that page would make the note quietly untrue,
which is the drift this guards against (see docs/SECURITY.md, pre-merge
checklist).
"""

from pathlib import Path

from server.schemas.event import EVENT_TYPES

PRIVACY_PAGE = Path(__file__).resolve().parents[3] / "frontend" / "privacy.html"


def test_every_event_type_is_disclosed():
    page = PRIVACY_PAGE.read_text(encoding="utf-8")
    missing = [name for name in EVENT_TYPES if f"<code>{name}</code>" not in page]
    assert not missing, f"privacy.html does not describe: {', '.join(missing)}"


def test_the_session_cookie_is_disclosed_by_name():
    from server.auth.session_token import session_cookie_name

    disclosed = f"<code>{session_cookie_name('&lt;session id&gt;')}</code>"
    assert disclosed in PRIVACY_PAGE.read_text(encoding="utf-8")
