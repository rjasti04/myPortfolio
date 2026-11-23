"""The durable contact inbox: POST /contact stores before it sends (R13), and
stored messages are purged after CONTACT_RETENTION_DAYS (R15).

The database is session-scoped and test_contact.py posts to the same route, so
every test here finds its own rows by a unique address rather than counting
the table.
"""

import asyncio
import json
import uuid
from contextlib import asynccontextmanager
from datetime import datetime, timedelta, timezone
from unittest.mock import AsyncMock, patch

import aiosmtplib
import pytest
from sqlalchemy import delete, select
from sqlalchemy.exc import OperationalError
from sqlalchemy.ext.asyncio import AsyncSession
from structlog.testing import capture_logs

from server.db.database import get_db
from server.main import app
from server.models.contact_message import ContactMessage
from server.services import contact_service, notification_service

URL = "/api/contact"


def _payload(**overrides) -> dict:
    body = {
        "name": "Ada Lovelace",
        "email": f"inbox-{uuid.uuid4().hex[:10]}@example.com",
        "message": "I would like to talk about a role.",
    }
    body.update(overrides)
    return body


@asynccontextmanager
async def _session():
    gen = app.dependency_overrides[get_db]()
    db = await gen.__anext__()
    try:
        yield db
    finally:
        await gen.aclose()


async def _rows(email):
    async with _session() as db:
        return (await db.execute(select(ContactMessage).where(ContactMessage.email == email))).scalars().all()


def _send(delivered=True):
    return patch("server.routes.contact_routes.send_contact_email", new_callable=AsyncMock, return_value=delivered)


@pytest.mark.asyncio
async def test_a_delivered_message_is_stored_as_sent(async_client):
    body = _payload()
    with _send(True) as send:
        response = await async_client.post(URL, json=body)

    assert response.status_code == 200
    assert response.json() == {"detail": "Message sent successfully."}
    send.assert_awaited_once()
    [row] = await _rows(body["email"])
    assert row.status == "sent"
    assert row.delivered_at is not None
    assert row.archived_at is None
    assert (row.name, row.message) == (body["name"], body["message"])


@pytest.mark.asyncio
async def test_the_row_is_written_as_pending_before_the_send(async_client):
    """A relay that hangs or drops the message must still leave a record.

    Under the shared-connection SQLite of this suite another session would see
    an uncommitted row too, so this pins the order, not the commit; the commit
    is `record_pending`'s own."""
    body = _payload()
    seen = {}

    async def sending(**kwargs):
        seen["rows"] = [(row.status, row.delivered_at) for row in await _rows(kwargs["email"])]
        return True

    with patch("server.routes.contact_routes.send_contact_email", side_effect=sending):
        assert (await async_client.post(URL, json=body)).status_code == 200

    assert seen["rows"] == [("pending", None)]


@pytest.mark.asyncio
async def test_record_pending_commits_before_returning():
    """A rollback after it returns - what a failure later in the request does -
    must not take the row with it."""
    email = _payload()["email"]
    async with _session() as db:
        message_id = await contact_service.record_pending(
            db, name="Ada", email=email, message="m", now=datetime.now(timezone.utc)
        )
        await db.rollback()

    [row] = await _rows(email)
    assert (row.id, row.status) == (message_id, "pending")


@pytest.mark.asyncio
async def test_a_failed_send_is_stored_as_failed_and_still_502(async_client):
    body = _payload()
    with _send(False):
        response = await async_client.post(URL, json=body)

    assert response.status_code == 502
    [row] = await _rows(body["email"])
    assert row.status == "failed"
    assert row.delivered_at is None


@pytest.mark.asyncio
async def test_a_honeypot_submission_stores_nothing(async_client):
    body = _payload(_honey="http://spam.example")
    with _send(True) as send:
        response = await async_client.post(URL, json=body)

    assert response.status_code == 200
    send.assert_not_awaited()
    assert await _rows(body["email"]) == []


@pytest.mark.asyncio
async def test_a_failed_insert_still_sends_and_answers_by_the_send(async_client):
    """Durability must not take away the delivery path that already worked."""
    body = _payload(name="Grace Hopper", message="secret-message-body")
    failing = AsyncMock(side_effect=OperationalError("INSERT ...", {}, Exception("db down")))
    with patch.object(contact_service, "record_pending", failing), _send(True) as send:
        ok = await async_client.post(URL, json=body)
    with patch.object(contact_service, "record_pending", failing), _send(False):
        failed = await async_client.post(URL, json=_payload())

    assert ok.status_code == 200
    send.assert_awaited_once()
    assert failed.status_code == 502
    assert await _rows(body["email"]) == []


@pytest.mark.asyncio
async def test_persist_failure_is_logged_without_pii(async_client, capsys, caplog):
    body = _payload(name="Grace Hopper", message="secret-message-body")
    failing = AsyncMock(side_effect=OperationalError("INSERT ...", {}, Exception(body["email"])))
    with patch.object(contact_service, "record_pending", failing), _send(True):
        assert (await async_client.post(URL, json=body)).status_code == 200

    logged = capsys.readouterr()
    text = logged.out + logged.err + caplog.text
    assert "contact_persist_failed" in text
    for pii in (body["email"], "Grace Hopper", "secret-message-body"):
        assert pii not in text


@pytest.mark.asyncio
async def test_a_failed_status_update_still_answers_by_the_send(async_client):
    body = _payload()
    failing = AsyncMock(side_effect=OperationalError("UPDATE ...", {}, Exception("db down")))
    with patch.object(contact_service, "record_outcome", failing), _send(True):
        response = await async_client.post(URL, json=body)

    assert response.status_code == 200
    [row] = await _rows(body["email"])
    # The send happened; only the bookkeeping after it was lost.
    assert row.status == "pending"


# --- The send's own log lines -------------------------------------------------


def _assert_no_pii(text, *pii):
    for value in pii:
        assert value not in text, value


@pytest.mark.asyncio
@pytest.mark.parametrize("outcome", ["sent", "refused"])
async def test_the_real_sender_logs_no_pii(outcome, capsys, caplog):
    """Drives `send_contact_email` itself, with only the SMTP call patched. A
    relay refusal's text names the address it refused, so the failure line
    may carry the exception's type and SMTP code, never its text."""
    email = f"leak-{uuid.uuid4().hex[:8]}@example.com"
    name, message = "Grace Hopper", "secret-message-body"
    if outcome == "sent":
        send = AsyncMock(return_value=({}, "OK"))
    else:
        send = AsyncMock(side_effect=aiosmtplib.SMTPRecipientRefused(
            550, f"5.1.1 <{email}> {name} said {message}", email
        ))

    with patch.object(notification_service.aiosmtplib, "send", send), capture_logs() as logs:
        delivered = await notification_service.send_contact_email(name=name, email=email, message=message)

    assert delivered is (outcome == "sent")
    send.assert_awaited_once()
    [entry] = [e for e in logs if e["event"].startswith("contact_message_")]
    if outcome == "sent":
        assert entry["event"] == "contact_message_sent"
    else:
        assert entry["event"] == "contact_message_send_failed"
        assert entry["error"] == "SMTPRecipientRefused"
        assert entry["smtp_code"] == 550
    captured = capsys.readouterr()
    text = json.dumps(logs, default=str) + captured.out + captured.err + caplog.text
    _assert_no_pii(text, email, name, message)


# --- Bounded write and the daily ceiling ------------------------------------------


@pytest.mark.asyncio
async def test_a_slow_insert_times_out_and_the_message_is_still_sent(async_client, monkeypatch):
    body = _payload(name="Slow Writer", message="slow-message-body")

    async def hanging(*args, **kwargs):
        await asyncio.sleep(5)

    # The cap COUNT is what hangs: the bounded wait is inside record_pending.
    monkeypatch.setattr(contact_service, "CONTACT_PERSIST_TIMEOUT_SECONDS", 0.05)
    with patch.object(AsyncSession, "scalar", hanging), _send(True) as send, capture_logs() as logs:
        response = await async_client.post(URL, json=body)

    assert response.status_code == 200
    assert response.json() == {"detail": "Message sent successfully."}
    send.assert_awaited_once()
    assert await _rows(body["email"]) == []
    [failed] = [e for e in logs if e["event"] == "contact_persist_failed"]
    assert failed["error"] == "TimeoutError"


@pytest.mark.asyncio
async def test_a_slow_commit_that_lands_still_records_the_outcome(async_client, monkeypatch):
    """Weekly audit 20261122-C1: the wait bounds the statements, not the
    COMMIT. A commit that takes longer than the wait but succeeds must not be
    reported as a failure, or the row stays `pending` for good."""
    body = _payload(name="Slow Commit")
    original_commit = AsyncSession.commit

    async def slow_commit(self):
        await asyncio.sleep(0.15)
        await original_commit(self)

    monkeypatch.setattr(contact_service, "CONTACT_PERSIST_TIMEOUT_SECONDS", 0.05)
    with patch.object(AsyncSession, "commit", slow_commit), _send(True), capture_logs() as logs:
        response = await async_client.post(URL, json=body)

    assert response.status_code == 200
    assert not [e for e in logs if e["event"] == "contact_persist_failed"]
    [row] = await _rows(body["email"])
    assert row.status == "sent" and row.delivered_at is not None


def test_the_route_does_not_wrap_the_commit_in_a_timeout():
    import inspect

    from server.routes import contact_routes

    assert "asyncio.timeout" not in inspect.getsource(contact_routes)
    source = inspect.getsource(contact_service.record_pending)
    assert source.index("asyncio.timeout") < source.index("db.flush()") < source.index("db.commit()")


def test_the_inbox_schema_accepts_exactly_the_models_statuses():
    """20261122-D1: `ContactStatus` is built from `CONTACT_STATUSES`."""
    from typing import get_args

    from pydantic import ValidationError

    from server.models.contact_message import CONTACT_STATUSES
    from server.schemas.contact import ContactMessageOut, ContactStatus

    assert get_args(ContactStatus) == CONTACT_STATUSES == ("pending", "sent", "failed")
    row = {"id": uuid.uuid4(), "name": "n", "email": "e@example.com", "message": "m",
           "created_at": datetime.now(timezone.utc), "delivered_at": None, "archived_at": None}
    for status in CONTACT_STATUSES:
        assert ContactMessageOut(**row, status=status).status == status
    with pytest.raises(ValidationError):
        ContactMessageOut(**row, status="archived")


def test_the_persist_timeout_and_daily_cap_defaults():
    assert contact_service.CONTACT_PERSIST_TIMEOUT_SECONDS == 2.0
    assert contact_service.CONTACT_STORE_DAILY_CAP == 200


@pytest.mark.asyncio
async def test_past_the_daily_cap_nothing_is_stored_but_the_email_still_goes(async_client, monkeypatch):
    now = datetime.now(timezone.utc)
    async with _session() as db:
        # The table is shared with the other contact tests, so the window's
        # count is only exact once it is cleared.
        await db.execute(delete(ContactMessage))
        for age in (timedelta(hours=1), timedelta(hours=2), timedelta(hours=25)):
            db.add(ContactMessage(
                id=uuid.uuid4(), name="Earlier", email="earlier@example.com", message="m",
                status="sent", created_at=now - age,
            ))
        await db.commit()
    monkeypatch.setattr(contact_service, "CONTACT_STORE_DAILY_CAP", 2)

    body = _payload(name="Capped Sender", message="capped-message-body")
    with _send(True) as send, capture_logs() as logs:
        response = await async_client.post(URL, json=body)

    assert response.status_code == 200
    assert response.json() == {"detail": "Message sent successfully."}
    send.assert_awaited_once()
    assert await _rows(body["email"]) == []
    assert [e["event"] for e in logs if e["event"].startswith("contact_store")] == ["contact_store_capped"]
    _assert_no_pii(json.dumps(logs, default=str), body["email"], body["name"], body["message"])

    # The row 25 hours old is outside the window: one below the cap stores.
    monkeypatch.setattr(contact_service, "CONTACT_STORE_DAILY_CAP", 3)
    under = _payload()
    with _send(True):
        assert (await async_client.post(URL, json=under)).status_code == 200
    [row] = await _rows(under["email"])
    assert row.status == "sent"


# --- Retention (R15) ---------------------------------------------------------


@pytest.mark.asyncio
async def test_the_purge_deletes_past_365_days_and_keeps_the_rest():
    assert contact_service.CONTACT_RETENTION_DAYS == 365
    now = datetime(2026, 11, 19, 12, 0, tzinfo=timezone.utc)
    old_id, kept_id = uuid.uuid4(), uuid.uuid4()
    async with _session() as db:
        # Rows other tests left behind are newer than either seeded one, but
        # clear the table so the returned count is exact.
        await db.execute(delete(ContactMessage))
        for row_id, age in ((old_id, 366), (kept_id, 364)):
            db.add(ContactMessage(
                id=row_id, name="Old", email="old@example.com", message="m",
                status="sent", created_at=now - timedelta(days=age),
            ))
        await db.commit()

    async with _session() as db:
        deleted = await contact_service.purge_old_contact_messages(db, now)

    assert deleted == 1
    async with _session() as db:
        remaining = set((await db.execute(select(ContactMessage.id))).scalars().all())
    assert old_id not in remaining
    assert kept_id in remaining


@pytest.mark.asyncio
async def test_the_retention_loop_survives_a_failed_run_and_honours_cancel(monkeypatch):
    calls = []

    @asynccontextmanager
    async def factory():
        calls.append(len(calls))
        if len(calls) == 1:
            raise RuntimeError("database unavailable")
        async with _session() as db:
            yield db

    sleeps = []

    async def fake_sleep(seconds):
        sleeps.append(seconds)
        if len(sleeps) == 2:
            raise asyncio.CancelledError

    monkeypatch.setattr(contact_service.asyncio, "sleep", fake_sleep)
    with pytest.raises(asyncio.CancelledError):
        await contact_service.run_contact_retention(session_factory=factory)

    # A failed first run, then a good one, each followed by the daily wait.
    assert len(calls) == 2
    assert sleeps == [contact_service.CONTACT_RETENTION_INTERVAL_SECONDS] * 2
    assert contact_service.CONTACT_RETENTION_INTERVAL_SECONDS == 24 * 60 * 60
