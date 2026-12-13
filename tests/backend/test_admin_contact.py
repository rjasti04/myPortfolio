"""GET/PATCH/DELETE /admin/contact: the owner's contact inbox (R14).

Admin-only: the rows are third parties' names, addresses and messages, so a
login is not enough and neither is a superuser grant. The table is cleared
before each test (other suites post to /contact and leave rows), which keeps
`total` and the pages exact.
"""

import uuid
from datetime import datetime, timedelta, timezone

import pytest
import pytest_asyncio
from sqlalchemy import delete, select, update

from server.auth import dependencies as auth_dependencies
from server.auth.permissions import PERMISSION_COLUMNS
from server.db.database import get_db
from server.main import app
from server.models.audit_event import AuditEvent
from server.models.contact_message import ContactMessage
from server.models.user import User
from tests.backend.helpers import register_verified_account

URL = "/api/admin/contact"
OWNER_EMAIL = "owner-contact-inbox@example.com"
PASSWORD = "Str0ngPassw0rd!"
_REGISTERED: set[str] = set()
BASE = datetime(2026, 6, 1, 12, 0, tzinfo=timezone.utc)


@pytest.fixture(autouse=True)
def owner_configured(monkeypatch):
    monkeypatch.setattr(auth_dependencies, "ADMIN_EMAIL", OWNER_EMAIL)


async def _db():
    gen = app.dependency_overrides[get_db]()
    return gen, await gen.__anext__()


@pytest_asyncio.fixture(autouse=True)
async def empty_inbox(setup_db):
    gen, db = await _db()
    try:
        await db.execute(delete(ContactMessage))
        await db.commit()
    finally:
        await gen.aclose()


async def _headers(async_client, email, *, superuser=False):
    if email not in _REGISTERED:
        await register_verified_account(async_client, email, PASSWORD)
        _REGISTERED.add(email)
    if superuser:
        gen, db = await _db()
        try:
            await db.execute(
                update(User).where(User.email == email).values(
                    superuser_granted_at=datetime.now(timezone.utc),
                    # Every permission: none of them opens the admin-only inbox (ADR-037).
                    **dict.fromkeys(PERMISSION_COLUMNS.values(), True),
                )
            )
            await db.commit()
        finally:
            await gen.aclose()
    login = await async_client.post("/api/auth/login", json={"email": email, "password": PASSWORD})
    assert login.status_code == 200, login.text
    return {"Authorization": f"Bearer {login.json()['access_token']}"}


async def _admin(async_client):
    return await _headers(async_client, OWNER_EMAIL)


async def _seed(count, *, archived=()):
    """`count` messages, one minute apart, oldest first. Returns their ids."""
    ids = [uuid.uuid4() for _ in range(count)]
    gen, db = await _db()
    try:
        for index, message_id in enumerate(ids):
            db.add(ContactMessage(
                id=message_id,
                name=f"Visitor {index}",
                email=f"visitor{index}@example.com",
                message=f"Message {index}",
                status="sent" if index % 2 == 0 else "failed",
                created_at=BASE + timedelta(minutes=index),
                delivered_at=BASE + timedelta(minutes=index) if index % 2 == 0 else None,
                archived_at=BASE if index in archived else None,
            ))
        await db.commit()
        return ids
    finally:
        await gen.aclose()


async def _row(message_id):
    gen, db = await _db()
    try:
        return await db.scalar(select(ContactMessage).where(ContactMessage.id == message_id))
    finally:
        await gen.aclose()


# --- Access -------------------------------------------------------------------


@pytest.mark.asyncio
async def test_every_inbox_route_is_admin_only(async_client):
    [message_id] = await _seed(1)
    user = await _headers(async_client, f"inbox-user-{uuid.uuid4().hex[:8]}@example.com")
    superuser = await _headers(async_client, f"inbox-su-{uuid.uuid4().hex[:8]}@example.com", superuser=True)
    calls = [
        ("GET", URL, {}),
        ("PATCH", f"{URL}/{message_id}", {"json": {"archived": True}}),
        ("DELETE", f"{URL}/{message_id}", {}),
    ]
    for method, url, body in calls:
        assert (await async_client.request(method, url, **body)).status_code == 401, (method, "anonymous")
        assert (await async_client.request(method, url, headers=user, **body)).status_code == 403, (method, "user")
        assert (await async_client.request(method, url, headers=superuser, **body)).status_code == 403, (
            method,
            "superuser",
        )
    # Nothing the denied callers sent reached the row.
    row = await _row(message_id)
    assert row is not None and row.archived_at is None

    admin = await _admin(async_client)
    assert (await async_client.get(URL, headers=admin)).status_code == 200
    patched = await async_client.patch(f"{URL}/{message_id}", json={"archived": True}, headers=admin)
    assert patched.status_code == 200
    assert (await async_client.delete(f"{URL}/{message_id}", headers=admin)).status_code == 204


# --- List -----------------------------------------------------------------------


@pytest.mark.asyncio
async def test_the_list_is_newest_first_with_every_field(async_client):
    ids = await _seed(3)
    admin = await _admin(async_client)

    response = await async_client.get(URL, headers=admin)

    assert response.status_code == 200, response.text
    body = response.json()
    assert body["total"] == 3
    assert [item["id"] for item in body["items"]] == [str(i) for i in reversed(ids)]
    newest = body["items"][0]
    assert set(newest) == {
        "id", "name", "email", "message", "status", "created_at", "delivered_at", "archived_at",
    }
    assert (newest["name"], newest["email"], newest["message"], newest["status"]) == (
        "Visitor 2", "visitor2@example.com", "Message 2", "sent",
    )
    created = datetime.fromisoformat(newest["created_at"].replace("Z", "+00:00"))
    assert created == BASE + timedelta(minutes=2)
    assert body["items"][1]["status"] == "failed"
    assert body["items"][1]["delivered_at"] is None


@pytest.mark.asyncio
async def test_pages_and_total(async_client):
    ids = await _seed(5)
    admin = await _admin(async_client)
    newest_first = [str(i) for i in reversed(ids)]

    first = (await async_client.get(f"{URL}?limit=2&offset=0", headers=admin)).json()
    second = (await async_client.get(f"{URL}?limit=2&offset=2", headers=admin)).json()
    last = (await async_client.get(f"{URL}?limit=2&offset=4", headers=admin)).json()
    beyond = (await async_client.get(f"{URL}?limit=2&offset=10", headers=admin)).json()

    assert first["total"] == second["total"] == last["total"] == beyond["total"] == 5
    assert [i["id"] for i in first["items"] + second["items"] + last["items"]] == newest_first
    assert beyond["items"] == []


@pytest.mark.parametrize("query", ["limit=0", "limit=101", "offset=-1", "include_archived=maybe"])
@pytest.mark.asyncio
async def test_bad_paging_is_rejected(async_client, query):
    admin = await _admin(async_client)
    assert (await async_client.get(f"{URL}?{query}", headers=admin)).status_code == 422


# --- Archive ----------------------------------------------------------------------


@pytest.mark.asyncio
async def test_archiving_hides_a_message_until_asked_for(async_client):
    ids = await _seed(3, archived={0})
    admin = await _admin(async_client)

    default = (await async_client.get(URL, headers=admin)).json()
    assert default["total"] == 2
    assert str(ids[0]) not in [i["id"] for i in default["items"]]

    everything = (await async_client.get(f"{URL}?include_archived=true", headers=admin)).json()
    assert everything["total"] == 3
    assert str(ids[0]) in [i["id"] for i in everything["items"]]

    response = await async_client.patch(f"{URL}/{ids[1]}", json={"archived": True}, headers=admin)
    assert response.status_code == 200, response.text
    archived = response.json()
    assert archived["id"] == str(ids[1])
    assert archived["archived_at"] is not None
    assert (await async_client.get(URL, headers=admin)).json()["total"] == 1


@pytest.mark.asyncio
async def test_unarchiving_brings_a_message_back(async_client):
    [message_id] = await _seed(1, archived={0})
    admin = await _admin(async_client)
    assert (await async_client.get(URL, headers=admin)).json()["total"] == 0

    response = await async_client.patch(f"{URL}/{message_id}", json={"archived": False}, headers=admin)

    assert response.status_code == 200
    assert response.json()["archived_at"] is None
    listed = (await async_client.get(URL, headers=admin)).json()
    assert [i["id"] for i in listed["items"]] == [str(message_id)]


@pytest.mark.asyncio
async def test_the_archive_body_is_validated(async_client):
    [message_id] = await _seed(1)
    admin = await _admin(async_client)
    for body in ({}, {"archived": "sometimes"}, {"archived": True, "status": "sent"}):
        assert (await async_client.patch(f"{URL}/{message_id}", json=body, headers=admin)).status_code == 422


# --- Delete -------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_delete_removes_the_row(async_client):
    ids = await _seed(2)
    admin = await _admin(async_client)

    response = await async_client.delete(f"{URL}/{ids[0]}", headers=admin)

    assert response.status_code == 204
    assert response.content == b""
    assert await _row(ids[0]) is None
    assert await _row(ids[1]) is not None
    assert (await async_client.get(URL, headers=admin)).json()["total"] == 1


# --- Audit -------------------------------------------------------------------------

CONTACT_AUDIT_EVENTS = ("admin_contact_archived", "admin_contact_unarchived", "admin_contact_deleted")


async def _audits(message_id):
    """Every contact audit row naming `message_id`, oldest first. Filtered in
    Python: the details column is JSON on SQLite and JSONB on Postgres."""
    gen, db = await _db()
    try:
        rows = (await db.execute(
            select(AuditEvent).where(AuditEvent.event_type.in_(CONTACT_AUDIT_EVENTS)).order_by(AuditEvent.id)
        )).scalars().all()
        return [row for row in rows if (row.details or {}).get("contact_id") == str(message_id)]
    finally:
        await gen.aclose()


async def _owner_id():
    gen, db = await _db()
    try:
        return await db.scalar(select(User.id).where(User.email == OWNER_EMAIL))
    finally:
        await gen.aclose()


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("action", "event_type"),
    [("archive", "admin_contact_archived"), ("unarchive", "admin_contact_unarchived"),
     ("delete", "admin_contact_deleted")],
)
async def test_each_inbox_action_writes_one_audit_row_naming_only_the_id(async_client, action, event_type):
    [message_id] = await _seed(1, archived=(0,) if action == "unarchive" else ())
    admin = await _admin(async_client)
    headers = {**admin, "User-Agent": "inbox-audit-test"}

    if action == "delete":
        response = await async_client.delete(f"{URL}/{message_id}", headers=headers)
        assert response.status_code == 204
    else:
        response = await async_client.patch(
            f"{URL}/{message_id}", json={"archived": action == "archive"}, headers=headers
        )
        assert response.status_code == 200

    [audit] = await _audits(message_id)
    assert audit.event_type == event_type
    assert audit.actor_user_id == await _owner_id()
    assert audit.subject_user_id is None
    assert audit.user_agent == "inbox-audit-test"
    assert audit.ip_address
    # The id and nothing else: no name, address or message in the audit log.
    assert audit.details == {"contact_id": str(message_id)}


@pytest.mark.asyncio
async def test_an_unknown_id_writes_no_audit_row(async_client):
    admin = await _admin(async_client)
    unknown = uuid.uuid4()
    await async_client.patch(f"{URL}/{unknown}", json={"archived": True}, headers=admin)
    await async_client.delete(f"{URL}/{unknown}", headers=admin)
    assert await _audits(unknown) == []


# --- Unknown and malformed ids ------------------------------------------------------


@pytest.mark.asyncio
async def test_an_unknown_id_is_404(async_client):
    admin = await _admin(async_client)
    unknown = uuid.uuid4()
    patched = await async_client.patch(f"{URL}/{unknown}", json={"archived": True}, headers=admin)
    deleted = await async_client.delete(f"{URL}/{unknown}", headers=admin)
    assert (patched.status_code, deleted.status_code) == (404, 404)


@pytest.mark.asyncio
async def test_a_malformed_id_is_422_like_the_other_admin_routes(async_client):
    admin = await _admin(async_client)
    patched = await async_client.patch(f"{URL}/not-a-uuid", json={"archived": True}, headers=admin)
    deleted = await async_client.delete(f"{URL}/not-a-uuid", headers=admin)
    assert (patched.status_code, deleted.status_code) == (422, 422)
