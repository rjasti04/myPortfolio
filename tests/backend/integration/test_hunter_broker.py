"""The secrets broker over a real Unix socket (R51, R52, R53)."""

import asyncio
import json
import os
import stat
import uuid
from datetime import timedelta

import pytest
from sqlalchemy import delete, select, update
from structlog.testing import capture_logs

from server.hunter_worker.broker_client import BrokerClient, BrokerError
from server.models.hunter import (
    HunterAnswer,
    HunterApplication,
    HunterMailCode,
    HunterPortalAccount,
    HunterProfile,
    HunterStatusSuggestion,
)
from server.models.user import User
from server.schemas.hunter import AnswerIn
from server.services.hunter import answers as answers_service
from server.services.hunter import applications as applications_service
from server.services.hunter import autopilot, broker
from server.services.hunter import broker_protocol as protocol
from server.services.hunter.common import utcnow
from server.services.hunter.vault_crypto import build_context, sealer_for
from tests.backend.hunter_automation_helpers import enable_worker, set_profile
from tests.backend.hunter_helpers import db_session, make_application
from tests.backend.hunter_portal_helpers import (
    ORIGIN,
    PORTAL_PASSWORD,
    get_account,
    make_portal_account,
    open_gate,
    open_vendor_gate,
)
from tests.backend.hunter_worker_helpers import session_factory
from tests.backend.hunter_worker_helpers import (
    SECRET_ANSWER,
    add_profile,
    leased_application,
    running_broker,
    staff,
)

GENDER_OPTIONS = ["Male", "Female", "Decline to self-identify"]


async def _setup(async_client, **profile):
    account = await staff(async_client, "broker")
    await add_profile(account.user_id, **profile)
    application_id, token = await leased_application(account.user_id)
    return account, application_id, token


def _subject(application_id, kind="application"):
    return {"kind": kind, "id": str(application_id)}


async def _app(application_id) -> HunterApplication:
    async with db_session() as db:
        return await db.get(HunterApplication, application_id, populate_existing=True)


async def _special(user_id, mode: str, value):
    async with db_session() as db:
        # A fresh row each time: put_answer re-reads `updated_at` after an update.
        await db.execute(delete(HunterAnswer).where(
            HunterAnswer.user_id == user_id, HunterAnswer.question_key == "custom:gender"
        ))
        await db.commit()
        user = await db.get(User, user_id)
        await answers_service.put_answer(db, user, "custom:gender", AnswerIn(
            answer_mode=mode, value=value, question_text="Gender", question_options=GENDER_OPTIONS, special=True,
        ))


# --- transport -----------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_socket_and_directory_modes(async_client):
    async with running_broker() as path:
        assert stat.S_IMODE(os.stat(path).st_mode) == 0o660
        assert stat.S_IMODE(os.stat(os.path.dirname(path)).st_mode) == 0o750


@pytest.mark.asyncio
async def test_a_wrong_uid_is_refused(async_client, monkeypatch):
    monkeypatch.setattr(broker, "peer_uid", lambda sock: 4242)
    async with running_broker(worker_uid=1000) as path:
        client = BrokerClient(path)
        with pytest.raises(BrokerError) as refused:
            await client.ping("w", "1")
        assert refused.value.code == BrokerError.UNAVAILABLE
        await client.close()
    assert broker.worker_status()["worker_id"] != "w" or not broker.worker_status()["online"]


@pytest.mark.asyncio
async def test_an_oversize_frame_closes_the_connection(async_client):
    async with running_broker() as path:
        reader, writer = await asyncio.open_unix_connection(path)
        writer.write(protocol.HEADER.pack(protocol.MAX_FRAME_BYTES + 1))
        await writer.drain()
        assert await asyncio.wait_for(reader.read(), 5) == b""
        writer.close()


@pytest.mark.asyncio
async def test_a_slow_loris_is_timed_out(async_client):
    async with running_broker(read_timeout=0.3) as path:
        reader, writer = await asyncio.open_unix_connection(path)
        writer.write(b"\x00\x00")
        await writer.drain()
        assert await asyncio.wait_for(reader.read(), 5) == b""
        writer.close()


@pytest.mark.asyncio
async def test_unknown_and_portal_ops(async_client):
    async with running_broker() as path:
        client = BrokerClient(path)
        with pytest.raises(BrokerError) as unknown:
            await client.call("steal_everything", {})
        assert unknown.value.code == protocol.UNKNOWN_OP
        with pytest.raises(BrokerError) as portal:
            await client.call("portal_credentials", {})
        assert portal.value.code == protocol.NOT_AVAILABLE
        await client.close()


@pytest.mark.asyncio
async def test_ping_records_liveness(async_client):
    broker.reset_for_tests()
    async with running_broker() as path:
        client = BrokerClient(path)
        await client.ping("worker-1", "2.0.0")
        await client.close()
    status = broker.worker_status()
    assert status["online"] is True and status["worker_id"] == "worker-1" and status["version"] == "2.0.0"


# --- the lease checks (R52) ----------------------------------------------------------------

OPS = {
    "profile_fields": {},
    "resolve_fields": {"fields": []},
    "report_needs_input": {"questions": [{"label": "Q?"}]},
    "pre_click": {},
    "complete_submission": {"proof": {"method": "auto"}},
    "mail_code": {},
}


@pytest.mark.asyncio
async def test_ops_require_a_live_lease(async_client):
    account, application_id, token = await _setup(async_client)
    _other_id, other_token = await leased_application(account.user_id, status="submit_uncertain", token="t-other")
    async with running_broker() as path:
        client = BrokerClient(path)
        for op, extra in OPS.items():
            for lease_token in (None, "stale-token", other_token):
                args = {"subject": _subject(application_id), **extra}
                if lease_token is not None:
                    args["lease_token"] = lease_token
                with pytest.raises(BrokerError) as refused:
                    await client.call(op, args)
                assert refused.value.code == protocol.LEASE_INVALID, (op, lease_token)
        await client.close()
    application = await _app(application_id)
    assert application.status == "submitting" and application.lease_token == token


# The portal operations (R70-R72), on an account subject with R69's gate open.
PORTAL_OPS = {
    "portal_credentials": {"purpose": "login", "origin": ORIGIN},
    "portal_account_created": {"details_used": {"consent_text_sha256": None, "fields_used": []}},
    "portal_account_verified": {},
    "portal_login_result": {"ok": False},
    "profile_fields": {},
    "mail_code": {},
}


@pytest.mark.asyncio
async def test_portal_ops_require_a_live_lease(async_client, monkeypatch):
    account = await staff(async_client, "broker-portal")
    await add_profile(account.user_id)
    await open_gate(monkeypatch, account.user_id)
    account_id = await make_portal_account(account.user_id, state="pending_creation", token="t-mine",
                                           secret_status="pending")
    await make_portal_account(account.user_id, state="active", token="t-other", site="other")
    expired_id = await make_portal_account(account.user_id, state="pending_creation", token="t-expired",
                                           site="expired", secret_status="pending")
    async with db_session() as db:
        await db.execute(update(HunterPortalAccount).where(HunterPortalAccount.id == expired_id)
                         .values(lease_expires_at=utcnow() - timedelta(seconds=1)))
        await db.commit()
    async with running_broker() as path:
        client = BrokerClient(path)
        for op, extra in PORTAL_OPS.items():
            for subject_id, lease_token in ((account_id, None), (account_id, "stale"), (account_id, "t-other"),
                                            (expired_id, "t-expired")):
                args = {"subject": _subject(subject_id, "account"), **extra}
                if lease_token is not None:
                    args["lease_token"] = lease_token
                with pytest.raises(BrokerError) as refused:
                    await client.call(op, args)
                assert refused.value.code == protocol.LEASE_INVALID, (op, lease_token)
        await client.close()
    async with db_session() as db:
        row = await db.get(HunterPortalAccount, account_id)
        assert row.state == "pending_creation" and row.consecutive_login_failures == 0


@pytest.mark.asyncio
async def test_an_expired_lease_paused_profile_and_lost_staff_are_refused(async_client):
    account, application_id, token = await _setup(async_client)
    args = {"subject": _subject(application_id), "lease_token": token}
    async with running_broker() as path:
        client = BrokerClient(path)
        async with db_session() as db:
            await db.execute(update(HunterProfile).where(HunterProfile.user_id == account.user_id)
                             .values(paused_at=utcnow(), paused_reason="user"))
            await db.commit()
        with pytest.raises(BrokerError) as paused:
            await client.call("profile_fields", args)
        assert paused.value.code == protocol.PAUSED and paused.value.stop
        async with db_session() as db:
            await db.execute(update(HunterProfile).where(HunterProfile.user_id == account.user_id)
                             .values(paused_at=None, paused_reason=None))
            await db.execute(update(User).where(User.id == account.user_id).values(superuser_granted_at=None, perm_hunter=False))
            await db.commit()
        with pytest.raises(BrokerError) as not_staff:
            await client.call("profile_fields", args)
        assert not_staff.value.code == protocol.NOT_STAFF
        async with db_session() as db:
            await db.execute(update(HunterApplication).where(HunterApplication.id == application_id)
                             .values(lease_expires_at=utcnow() - timedelta(seconds=1)))
            await db.commit()
        with pytest.raises(BrokerError) as expired:
            await client.call("profile_fields", args)
        assert expired.value.code == protocol.LEASE_INVALID
        await client.close()


# --- operations ----------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_profile_fields_uses_the_plus_alias(async_client):
    account, application_id, token = await _setup(async_client, contact_email="ada@example.com", use_plus_alias=True)
    async with running_broker() as path:
        client = BrokerClient(path)
        fields = await client.profile_fields(_subject(application_id), token)
        await client.close()
    assert fields["email"] == "ada+hunter@example.com" and fields["first_name"] == "Ada"


@pytest.mark.asyncio
async def test_resolve_fields_rules(async_client):
    account, application_id, token = await _setup(async_client)
    async with db_session() as db:
        db.add(HunterAnswer(
            id=uuid.uuid4(), user_id=account.user_id, question_key="custom:terms", scope="global",
            answer_mode="saved", sensitivity="normal", value_json={"value": True},
            question_text="I certify the above is true",
            match_hash=answers_service.match_hash("I certify the above is true"), source="user",
        ))
        await db.commit()
    fields = [
        {"ref": "a", "label": "Are you authorized to work in the US?", "type": "radio", "required": True,
         "options": ["Yes", "No"]},
        {"ref": "b", "label": "Why do you want to work here?", "type": "textarea", "required": True},
        {"ref": "c", "label": "Visa details", "type": "text", "required": True},
        {"ref": "d", "label": "Favourite colour", "type": "text", "required": True},
        {"ref": "e", "label": "I agree to the privacy notice", "type": "consent", "required": True},
        {"ref": "f", "label": "I certify the above is true", "type": "attestation", "required": True,
         "options": ["Yes", "No"]},
        {"ref": "g", "key": "work_auth_us", "label": "Work authorization", "required": True},
    ]
    async with running_broker() as path:
        client = BrokerClient(path)
        replies = {item["ref"]: item for item in await client.resolve_fields(_subject(application_id), token, fields)}
        await client.close()
    assert replies["a"] == {"ref": "a", "status": "value", "value": "Yes"}
    assert replies["b"]["value"] == SECRET_ANSWER
    assert replies["c"]["status"] == "missing"
    assert replies["d"]["status"] == "missing"
    assert replies["e"]["status"] == "consent_unseen"
    assert replies["f"] == {"ref": "f", "status": "value", "value": "Yes"}
    assert replies["g"]["value"] == "Yes"


@pytest.mark.asyncio
async def test_resolve_fields_caps_the_field_count(async_client):
    account, application_id, token = await _setup(async_client)
    async with running_broker() as path:
        client = BrokerClient(path)
        with pytest.raises(BrokerError) as refused:
            await client.resolve_fields(_subject(application_id), token, [{"label": "x"}] * 121)
        assert refused.value.code == protocol.BAD_ARGS
        await client.close()


@pytest.mark.asyncio
async def test_special_answers_are_not_released_unless_saved(async_client):
    account, application_id, token = await _setup(async_client)
    field = [{"ref": "g", "label": "Gender", "type": "eeo", "required": False, "options": GENDER_OPTIONS}]
    async with running_broker() as path:
        client = BrokerClient(path)
        await _special(account.user_id, "ask", "Female")
        with capture_logs() as logs:
            reply = await client.resolve_fields(_subject(application_id), token, field)
        assert reply == [{"ref": "g", "status": "decline", "value": "Decline to self-identify"}]
        assert "Female" not in json.dumps(reply) and "Female" not in repr(logs)
        await _special(account.user_id, "saved", "Female")
        reply = await client.resolve_fields(_subject(application_id), token, field)
        assert reply == [{"ref": "g", "status": "value", "value": "Female"}]
        await client.close()


@pytest.mark.asyncio
async def test_a_special_answer_saved_for_one_company_is_not_released_to_another(async_client):
    """The wording fallback reads only the user's global answers and the ones scoped to this application's
    company: what was saved only for Acme does not reach Beta's form."""
    account, application_id, token = await _setup(async_client)
    application = await _app(application_id)
    other = "acme-elsewhere" if application.company_key != "acme-elsewhere" else "beta-elsewhere"
    field = [{"ref": "g", "label": "Gender", "type": "eeo", "required": False, "options": GENDER_OPTIONS}]
    async with db_session() as db:
        user = await db.get(User, account.user_id)
        await answers_service.put_answer(db, user, "custom:gender", AnswerIn(
            scope=f"company:{other}", answer_mode="saved", value="Female", question_text="Gender",
            question_options=GENDER_OPTIONS, special=True,
        ))
    async with running_broker() as path:
        client = BrokerClient(path)
        reply = await client.resolve_fields(_subject(application_id), token, field)
        assert reply == [{"ref": "g", "status": "decline", "value": "Decline to self-identify"}]
        # Scoped to this application's own company, the same row speaks.
        async with db_session() as db:
            user = await db.get(User, account.user_id)
            await answers_service.put_answer(db, user, "custom:gender", AnswerIn(
                scope=f"company:{application.company_key}", answer_mode="saved", value="Male", question_text="Gender",
                question_options=GENDER_OPTIONS, special=True,
            ))
        reply = await client.resolve_fields(_subject(application_id), token, field)
        assert reply == [{"ref": "g", "status": "value", "value": "Male"}]
        await client.close()


def test_the_wording_index_prefers_this_companys_answer_over_a_global_one():
    from types import SimpleNamespace

    rows = [
        SimpleNamespace(question_key="a", scope="global", match_hash="h"),
        SimpleNamespace(question_key="b", scope="company:acme", match_hash="h"),
        SimpleNamespace(question_key="c", scope="company:beta", match_hash="h"),
        SimpleNamespace(question_key="d", scope="global", match_hash="other"),
        SimpleNamespace(question_key="e", scope="company:beta", match_hash="beta-only"),
    ]
    assert {k: v.question_key for k, v in answers_service.hash_index(rows, "acme").items()} == {"h": "b", "other": "d"}
    assert {k: v.question_key for k, v in answers_service.hash_index(rows, "beta").items()} == {
        "h": "c", "other": "d", "beta-only": "e"}
    assert {k: v.question_key for k, v in answers_service.hash_index(rows, None).items()} == {"h": "a", "other": "d"}


@pytest.mark.asyncio
async def test_report_needs_input_is_refused_once_the_click_is_journaled(async_client):
    """After the click only `submit_uncertain` may follow: a question would route the user through an approval
    and a second click."""
    account, application_id, token = await _setup(async_client)
    async with db_session() as db:
        row = await db.get(HunterApplication, application_id)
        row.submit_clicked_at = row.first_click_at = utcnow()
        await db.commit()
    async with running_broker() as path:
        client = BrokerClient(path)
        with pytest.raises(BrokerError) as refused:
            await client.report_needs_input(_subject(application_id), token, [{"label": "Anything else?"}])
        await client.close()
    assert refused.value.code == protocol.BAD_ARGS
    after = await _app(application_id)
    assert after.status == "submitting" and after.lease_token == token


@pytest.mark.asyncio
async def test_report_needs_input_clears_approval(async_client):
    account, application_id, token = await _setup(async_client)
    before = await _app(application_id)
    async with running_broker() as path:
        client = BrokerClient(path)
        result = await client.report_needs_input(
            _subject(application_id), token, [{"label": "Do you have a security clearance?", "required": True}]
        )
        await client.close()
    assert result["status"] == "needs_input" and result["added"] == 1
    after = await _app(application_id)
    assert after.status == "needs_input" and after.block_reason == "form_question_unanswered"
    assert after.approved_snapshot_sha256 is None and after.lease_token is None
    assert after.package_sha256 != before.package_sha256
    added = [item for item in after.answers_plan if item["question_text"] == "Do you have a security clearance?"]
    assert added and added[0]["answer_mode"] == "ask"
    async with db_session() as db:
        answer = (await db.execute(select(HunterAnswer).where(
            HunterAnswer.user_id == account.user_id, HunterAnswer.question_key == added[0]["question_key"]
        ))).scalar_one()
    assert answer.answer_mode == "ask" and answer.source == "form"


@pytest.mark.asyncio
async def test_pre_click_detects_a_changed_package(async_client):
    account, application_id, token = await _setup(async_client)
    async with running_broker() as path:
        client = BrokerClient(path)
        assert await client.pre_click(_subject(application_id), token) == {"ok": True}
        application = await _app(application_id)
        changed = [dict(item) for item in application.answers_plan]
        changed[0]["value"] = "No"
        async with db_session() as db:
            await db.execute(update(HunterApplication).where(HunterApplication.id == application_id)
                             .values(answers_plan=changed))
            await db.commit()
        assert await client.pre_click(_subject(application_id), token) == {"ok": False, "reason": "package_changed"}
        await client.close()


@pytest.mark.asyncio
async def test_complete_submission_is_idempotent(async_client):
    account, application_id, token = await _setup(async_client, apply_mode="auto_all")
    await _special(account.user_id, "saved", "Female")
    proof = {"method": "auto", "adapter": "greenhouse", "final_url_host": "boards.greenhouse.io",
             "final_url_path": "/acme/jobs/123/confirmation?token=abc", "confirmation_sha256": "a" * 64,
             "answers_count": 3}
    subject = _subject(application_id)
    async with running_broker() as path:
        client = BrokerClient(path)
        await client.resolve_fields(subject, token, [
            {"ref": "g", "label": "Gender", "type": "eeo", "options": GENDER_OPTIONS},
            {"ref": "b", "label": "Why do you want to work here?", "required": True},
        ])
        with pytest.raises(BrokerError) as refused:
            await client.complete_submission(subject, token, {"html": "<p>"})
        assert refused.value.code == protocol.BAD_ARGS
        first = await client.complete_submission(subject, token, proof)
        second = await client.complete_submission(subject, token, proof)
        await client.close()
    assert first == second == {"status": "submitted"}
    application = await _app(application_id)
    assert application.status == "submitted" and application.submitted_via == "auto"
    assert application.executor == "form_bot" and application.submitted_document_id == application.document_id
    assert application.submission_proof["final_url_path"] == "/acme/jobs/123/confirmation"
    assert application.follow_up_due_at is not None
    async with db_session() as db:
        user = await db.get(User, account.user_id)
        sealed = await applications_service.open_submitted_answers(db, user, application)
        profile = (await db.execute(select(HunterProfile).where(HunterProfile.user_id == account.user_id))).scalar_one()
    by_key = {entry["question_key"]: entry for entry in sealed["answers"]}
    assert by_key["custom:gender"]["value"] == "Female" and by_key["custom:why"]["value"] == SECRET_ANSWER
    # The warm-up is spent at approval, not again when the submission completes.
    assert profile.warmup_remaining == 5


async def _seal_code(user_id, *, owner_id, kind, value, application_id=None, account_id=None):
    code_id = uuid.uuid4()
    context = build_context(purpose="mail", user_id=user_id, owner_id=owner_id, secret_id=code_id, version=1,
                            tenant="myworkday.com")
    blob = await sealer_for("mail").seal(value.encode("utf-8"), context)
    async with db_session() as db:
        db.add(HunterMailCode(
            id=code_id, user_id=user_id, application_id=application_id, portal_account_id=account_id, kind=kind,
            sender_domain="myworkday.com", received_at=utcnow(), expires_at=utcnow() + timedelta(minutes=15),
            **blob.columns(),
        ))
        await db.commit()


@pytest.mark.asyncio
async def test_mail_code_is_consumed_and_host_checked(async_client, monkeypatch):
    account, application_id, token = await _setup(async_client)
    # An account subject is Workday's, so its codes need R69's gate open (S22).
    await open_gate(monkeypatch, account.user_id)
    await _seal_code(account.user_id, owner_id=application_id, kind="otp", value="482913",
                     application_id=application_id)
    account_id, account_token = uuid.uuid4(), "acct-token"
    async with db_session() as db:
        db.add(HunterPortalAccount(
            id=account_id, user_id=account.user_id, vendor="workday", tenant_host="acme.wd5.myworkdayjobs.com",
            portal_key=f"workday:{uuid.uuid4().hex}", login_email="ada@example.com", origin="bot_created",
            state="awaiting_verification", lease_token=account_token, bot_access_enabled=True,
            lease_expires_at=utcnow() + timedelta(seconds=90),
        ))
        await db.commit()
    await _seal_code(account.user_id, owner_id=account_id, kind="verify_link",
                     value="https://evil.example/verify?t=1", account_id=account_id)
    async with running_broker() as path:
        client = BrokerClient(path)
        with capture_logs() as logs:
            found = await client.mail_code(_subject(application_id), token, kind="otp")
            again = await client.mail_code(_subject(application_id), token, kind="otp")
            with pytest.raises(BrokerError) as mismatch:
                await client.mail_code(_subject(account_id, "account"), account_token)
        assert found == {"found": True, "kind": "otp", "value": "482913"} and again == {"found": False}
        assert mismatch.value.code == protocol.CODE_HOST_MISMATCH
        await _seal_code(account.user_id, owner_id=account_id, kind="verify_link",
                         value="https://acme.wd5.myworkdayjobs.com/verify?t=2", account_id=account_id)
        link = await client.mail_code(_subject(account_id, "account"), account_token)
        await client.close()
    assert link["value"].startswith("https://acme.wd5.myworkdayjobs.com/")
    assert "482913" not in repr(logs) and "evil.example" not in repr(logs)
    assert {entry.get("op") for entry in logs if entry.get("event") == "hunter_broker_op"} == {"mail_code"}


# --- review #13/#24: resolved values live as long as the lease, not a fixed age -------------


@pytest.mark.asyncio
async def test_a_long_lease_keeps_its_early_answers_for_the_sealed_record(async_client, monkeypatch):
    from tests.backend.hunter_worker_helpers import session_factory

    account, application_id, token = await _setup(async_client, apply_mode="auto_all")
    await _special(account.user_id, "saved", "Female")
    subject = _subject(application_id)
    start = utcnow()
    ok, _ = await broker.dispatch(session_factory, "resolve_fields", {
        "subject": subject, "lease_token": token,
        "fields": [{"ref": "g", "label": "Gender", "type": "eeo", "options": GENDER_OPTIONS}],
    })
    assert ok
    # The worker heartbeats the lease well past its first expiry ...
    async with db_session() as db:
        await db.execute(update(HunterApplication).where(HunterApplication.id == application_id)
                         .values(lease_expires_at=start + timedelta(minutes=30)))
        await db.commit()
    # ... and asks for more fields ten minutes in, past the old prune window.
    monkeypatch.setattr(broker, "utcnow", lambda: start + timedelta(minutes=10))
    ok, _ = await broker.dispatch(session_factory, "resolve_fields", {
        "subject": subject, "lease_token": token,
        "fields": [{"ref": "b", "label": "Why do you want to work here?", "required": True}],
    })
    assert ok
    proof = {"method": "auto", "adapter": "greenhouse", "final_url_host": "boards.greenhouse.io",
             "final_url_path": "/acme/jobs/123/confirmation", "confirmation_sha256": "a" * 64, "answers_count": 2}
    ok, result = await broker.dispatch(session_factory, "complete_submission",
                                       {"subject": subject, "lease_token": token, "proof": proof})
    assert ok and result == {"status": "submitted"}, result
    async with db_session() as db:
        user = await db.get(User, account.user_id)
        sealed = await applications_service.open_submitted_answers(db, user, await _app(application_id))
    by_key = {entry["question_key"]: entry for entry in sealed["answers"]}
    assert by_key["custom:gender"]["value"] == "Female"
    assert by_key["custom:why"]["value"] == SECRET_ANSWER
    assert token not in broker._resolved


@pytest.mark.asyncio
async def test_a_refused_token_releases_what_it_resolved(async_client):
    from tests.backend.hunter_worker_helpers import session_factory

    account, application_id, token = await _setup(async_client, apply_mode="auto_all")
    subject = _subject(application_id)
    ok, _ = await broker.dispatch(session_factory, "resolve_fields", {
        "subject": subject, "lease_token": token,
        "fields": [{"ref": "b", "label": "Why do you want to work here?", "required": True}],
    })
    assert ok and token in broker._resolved
    async with db_session() as db:
        await db.execute(update(HunterApplication).where(HunterApplication.id == application_id)
                         .values(lease_expires_at=utcnow() - timedelta(seconds=1)))
        await db.commit()
    ok, code = await broker.dispatch(session_factory, "resolve_fields",
                                     {"subject": subject, "lease_token": token, "fields": []})
    assert not ok and code == protocol.LEASE_INVALID
    assert token not in broker._resolved


@pytest.mark.asyncio
async def test_another_rows_resolved_answers_are_never_sealed_under_this_one(async_client):
    """A token's entry that belongs to a different application contributes nothing to the sealed record."""
    import uuid

    from tests.backend.hunter_worker_helpers import session_factory

    account, application_id, token = await _setup(async_client, apply_mode="auto_all")
    subject = _subject(application_id)
    broker._resolved[token] = broker._Resolved(uuid.uuid4(), {
        "custom:foreign": {"question_key": "custom:foreign", "value": "someone else's answer"},
    })
    proof = {"method": "auto", "adapter": "greenhouse", "final_url_host": "boards.greenhouse.io",
             "final_url_path": "/acme/jobs/123/confirmation", "confirmation_sha256": "a" * 64, "answers_count": 0}
    ok, result = await broker.dispatch(session_factory, "complete_submission",
                                       {"subject": subject, "lease_token": token, "proof": proof})
    assert ok and result == {"status": "submitted"}, result
    async with db_session() as db:
        user = await db.get(User, account.user_id)
        sealed = await applications_service.open_submitted_answers(db, user, await _app(application_id))
    assert "someone else's answer" not in repr(sealed)


# --- portal vendors (R96) and MyGreenhouse status rows (R99) ----------------------------------

ORACLE_HOST = "eeho.fa.us2.oraclecloud.com"
ORACLE_URL = f"https://{ORACLE_HOST}/hcmUI/CandidateExperience/en/sites/CX_1/job/12345"


async def _op(op, **args):
    return await broker.dispatch(session_factory, op, args)


async def _seal_vendor_code(user_id, value, kind="otp", *, account_id=None, application_id=None, sender="oraclecloud.com",
                            received_at=None):
    code_id, now = uuid.uuid4(), received_at or utcnow()
    context = build_context(purpose="mail", user_id=user_id, owner_id=account_id or application_id,
                            secret_id=code_id, version=1, tenant=sender)
    blob = await sealer_for("mail").seal(value.encode("utf-8"), context)
    async with db_session() as db:
        db.add(HunterMailCode(id=code_id, user_id=user_id, portal_account_id=account_id, application_id=application_id,
                              kind=kind, sender_domain=sender, received_at=now,
                              expires_at=now + timedelta(minutes=15), **blob.columns()))
        await db.commit()


async def _vendor_user(async_client, monkeypatch, vendor, label):
    account = await staff(async_client, label)
    await add_profile(account.user_id)
    await open_vendor_gate(monkeypatch, account.user_id, vendor)
    return account


@pytest.mark.asyncio
async def test_portal_credentials_per_vendor(async_client, monkeypatch):
    user = await _vendor_user(async_client, monkeypatch, "oracle", "broker-oracle-login")
    account_id = await make_portal_account(user.user_id, vendor="oracle", tenant_host=ORACLE_HOST, site="CX_1",
                                           token="t-ora", password=None, auth_kind="magic_link")
    subject = _subject(account_id, "account")
    origin = f"https://{ORACLE_HOST}"
    ok, code = await _op("portal_credentials", subject=subject, lease_token="t-ora", purpose="create", origin=origin)
    assert (ok, code) == (False, protocol.LEASE_INVALID)  # an active account is not being created
    ok, code = await _op("portal_credentials", subject=subject, lease_token="t-ora", purpose="login",
                         origin="https://evil.example")
    assert (ok, code) == (False, protocol.ORIGIN_MISMATCH)
    ok, released = await _op("portal_credentials", subject=subject, lease_token="t-ora", purpose="login", origin=origin)
    assert ok and released == {"login_email": "ada@example.com", "username": None, "password": None}
    spent = await get_account(account_id)
    assert spent.consecutive_login_failures == 1 and spent.last_login_at is not None
    ok, code = await _op("portal_credentials", subject=subject, lease_token="t-ora", purpose="login", origin=origin)
    assert (ok, code) == (False, protocol.LOGIN_BLOCKED)

    # The gate is the account's own vendor's: a Workday consent does not open Oracle.
    await open_gate(monkeypatch, user.user_id)
    async with db_session() as db:
        await db.execute(update(HunterPortalAccount).where(HunterPortalAccount.id == account_id)
                         .values(consecutive_login_failures=0))
        await db.commit()
    ok, code = await _op("portal_credentials", subject=subject, lease_token="t-ora", purpose="login", origin=origin)
    assert (ok, code) == (False, protocol.NOT_AVAILABLE)


@pytest.mark.asyncio
@pytest.mark.parametrize("vendor, host, after", [
    ("icims", "careers-acme.icims.com", "active"),
    ("taleo", "acme.taleo.net", "active"),
    ("successfactors", "career4.successfactors.com", "awaiting_verification"),
])
async def test_portal_account_created_per_vendor(async_client, monkeypatch, vendor, host, after):
    user = await _vendor_user(async_client, monkeypatch, vendor, f"broker-created-{vendor}")
    account_id = await make_portal_account(user.user_id, vendor=vendor, tenant_host=host, site="", token="t-new",
                                           state="pending_creation", secret_status="pending")
    subject = _subject(account_id, "account")
    ok, released = await _op("portal_credentials", subject=subject, lease_token="t-new", purpose="create",
                             origin=f"https://{host}")
    assert ok and released["password"] == PORTAL_PASSWORD
    details = {"consent_text_sha256": None, "fields_used": ["email", "password"]}
    for _ in range(2):  # idempotent
        ok, result = await _op("portal_account_created", subject=subject, lease_token="t-new", details_used=details)
        assert ok and result == {"state": after}
    assert (await get_account(account_id)).state == after


@pytest.mark.asyncio
async def test_portal_mail_code_per_vendor(async_client, monkeypatch):
    user = await _vendor_user(async_client, monkeypatch, "oracle", "broker-oracle-code")
    account_id = await make_portal_account(user.user_id, vendor="oracle", tenant_host=ORACLE_HOST, site="CX_1",
                                           token="t-otp", password=None, auth_kind="magic_link")
    subject = _subject(account_id, "account")
    await _seal_vendor_code(user.user_id, "100001", account_id=account_id)
    # No sign-in attempt in progress: an active account has no code to read.
    ok, code = await _op("mail_code", subject=subject, lease_token="t-otp", kind="otp", origin_host=ORACLE_HOST)
    assert (ok, code) == (False, protocol.LEASE_INVALID)
    ok, _ = await _op("portal_credentials", subject=subject, lease_token="t-otp", purpose="login",
                      origin=f"https://{ORACLE_HOST}")
    assert ok
    # The code mailed before this attempt began is never this attempt's, and
    # polling while nothing has arrived stamps nothing.
    ok, found = await _op("mail_code", subject=subject, lease_token="t-otp", kind="otp", origin_host=ORACLE_HOST)
    assert ok and found == {"found": False}
    assert (await get_account(account_id)).sign_in_code_taken_at is None
    await _seal_vendor_code(user.user_id, "518204", account_id=account_id)
    for wrong in ({"kind": "link"}, {"kind": "otp", "origin_host": "evil.example"}):
        ok, code = await _op("mail_code", subject=subject, lease_token="t-otp", **wrong)
        assert not ok and code in (protocol.LEASE_INVALID, protocol.CODE_HOST_MISMATCH), wrong
    ok, found = await _op("mail_code", subject=subject, lease_token="t-otp", kind="otp", origin_host=ORACLE_HOST)
    assert ok and found == {"found": True, "kind": "otp", "value": "518204"}
    # One code per attempt, never a second.
    await _seal_vendor_code(user.user_id, "777001", account_id=account_id)
    ok, code = await _op("mail_code", subject=subject, lease_token="t-otp", kind="otp")
    assert (ok, code) == (False, protocol.LOGIN_BLOCKED)


@pytest.mark.asyncio
async def test_portal_mail_code_per_vendor_under_an_application_lease(async_client, monkeypatch):
    user = await _vendor_user(async_client, monkeypatch, "oracle", "broker-oracle-app-code")
    account_id = await make_portal_account(user.user_id, vendor="oracle", tenant_host=ORACLE_HOST, site="CX_1",
                                           password=None, auth_kind="magic_link")
    application_id, token = await leased_application(user.user_id, apply_url=ORACLE_URL, target="oracle",
                                                     portal_account_id=account_id)
    subject = _subject(application_id)
    ok, _ = await _op("portal_credentials", subject=subject, lease_token=token, purpose="login",
                      origin=f"https://{ORACLE_HOST}")
    assert ok
    await _seal_vendor_code(user.user_id, "602911", account_id=account_id)
    ok, found = await _op("mail_code", subject=subject, lease_token=token, kind="otp", origin_host=ORACLE_HOST)
    assert ok and found["value"] == "602911"


# --- S38/F1: one sign-in code per attempt rests on broker-only stamps ---------------------------


async def _oracle_signing_in(async_client, monkeypatch, label, token="t-att"):
    """An Oracle account whose attempt `portal_credentials('login')` has just started."""
    user = await _vendor_user(async_client, monkeypatch, "oracle", label)
    account_id = await make_portal_account(user.user_id, vendor="oracle", tenant_host=ORACLE_HOST, site="CX_1",
                                           token=token, password=None, auth_kind="magic_link")
    subject = _subject(account_id, "account")
    ok, _ = await _op("portal_credentials", subject=subject, lease_token=token, purpose="login",
                      origin=f"https://{ORACLE_HOST}")
    assert ok
    return user, account_id, subject


async def _unconsumed(account_id) -> set[str]:
    async with db_session() as db:
        rows = (await db.execute(select(HunterMailCode).where(
            HunterMailCode.portal_account_id == account_id, HunterMailCode.consumed_at.is_(None),
        ))).scalars().all()
    return {str(row.id) for row in rows}


async def _write_account(account_id, **values):
    """A direct write, as the worker's own database role could make it."""
    async with db_session() as db:
        await db.execute(update(HunterPortalAccount).where(HunterPortalAccount.id == account_id).values(**values))
        await db.commit()


@pytest.mark.asyncio
@pytest.mark.parametrize("last_login_at", [None, "future"])
async def test_a_worker_written_last_login_at_does_not_release_a_second_code(async_client, monkeypatch, last_login_at):
    user, account_id, subject = await _oracle_signing_in(async_client, monkeypatch, f"f1-last-{last_login_at or 'none'}")
    started = (await get_account(account_id)).sign_in_started_at
    assert started is not None and (await get_account(account_id)).sign_in_code_taken_at is None
    await _seal_vendor_code(user.user_id, "518204", account_id=account_id)
    ok, found = await _op("mail_code", subject=subject, lease_token="t-att", kind="otp", origin_host=ORACLE_HOST)
    assert ok and found["value"] == "518204"
    assert (await get_account(account_id)).sign_in_code_taken_at is not None
    # `last_login_at` is in the worker's UPDATE grant; the attempt's stamps are not.
    await _write_account(account_id, last_login_at=None if last_login_at is None else utcnow() + timedelta(days=1))
    await _seal_vendor_code(user.user_id, "777001", account_id=account_id)
    for _ in range(2):
        ok, code = await _op("mail_code", subject=subject, lease_token="t-att", kind="otp", origin_host=ORACLE_HOST)
        assert (ok, code) == (False, protocol.LOGIN_BLOCKED)
    assert len(await _unconsumed(account_id)) == 1


@pytest.mark.asyncio
async def test_a_code_received_before_the_attempt_is_never_released(async_client, monkeypatch):
    user = await _vendor_user(async_client, monkeypatch, "oracle", "f1-early")
    account_id = await make_portal_account(user.user_id, vendor="oracle", tenant_host=ORACLE_HOST, site="CX_1",
                                           password=None, auth_kind="magic_link")
    application_id, token = await leased_application(user.user_id, apply_url=ORACLE_URL, target="oracle",
                                                     portal_account_id=account_id)
    subject = _subject(application_id)
    await _seal_vendor_code(user.user_id, "111111", account_id=account_id, received_at=utcnow() - timedelta(minutes=1))
    ok, _ = await _op("portal_credentials", subject=subject, lease_token=token, purpose="login",
                      origin=f"https://{ORACLE_HOST}")
    assert ok
    for _ in range(2):
        ok, found = await _op("mail_code", subject=subject, lease_token=token, kind="otp", origin_host=ORACLE_HOST)
        assert ok and found == {"found": False}
    account = await get_account(account_id)
    assert account.sign_in_code_taken_at is None and len(await _unconsumed(account_id)) == 1


@pytest.mark.asyncio
async def test_concurrent_mail_code_calls_release_at_most_one_code(async_client, monkeypatch):
    user, account_id, subject = await _oracle_signing_in(async_client, monkeypatch, "f1-race")
    for value in ("200001", "200002"):
        await _seal_vendor_code(user.user_id, value, account_id=account_id)
    results = await asyncio.gather(*(
        _op("mail_code", subject=subject, lease_token="t-att", kind="otp", origin_host=ORACLE_HOST) for _ in range(3)
    ))
    released = [result for ok, result in results if ok and result.get("found")]
    assert len(released) <= 1, results
    for ok, result in results:
        assert (ok and result.get("found")) or result in (protocol.LOGIN_BLOCKED, {"found": False}), results
    # The test database is one shared SQLite connection, so a loser's rollback
    # can undo the winner's uncommitted stamp; what is left after the race on
    # separate connections is `test_hunter_broker_pg.py`'s to prove.


@pytest.mark.asyncio
async def test_a_reported_result_and_a_new_login_open_a_fresh_attempt(async_client, monkeypatch):
    user, account_id, subject = await _oracle_signing_in(async_client, monkeypatch, "f1-fresh")
    await _seal_vendor_code(user.user_id, "300001", account_id=account_id)
    ok, found = await _op("mail_code", subject=subject, lease_token="t-att", kind="otp", origin_host=ORACLE_HOST)
    assert ok and found["value"] == "300001"
    ok, _ = await _op("portal_login_result", subject=subject, lease_token="t-att", ok=True)
    assert ok
    # Reported: no attempt is open, so not even a new code is read.
    await _seal_vendor_code(user.user_id, "300002", account_id=account_id)
    ok, code = await _op("mail_code", subject=subject, lease_token="t-att", kind="otp", origin_host=ORACLE_HOST)
    assert (ok, code) == (False, protocol.LEASE_INVALID)
    ok, _ = await _op("portal_credentials", subject=subject, lease_token="t-att", purpose="login",
                      origin=f"https://{ORACLE_HOST}")
    assert ok
    assert (await get_account(account_id)).sign_in_code_taken_at is None
    # 300002 arrived before this attempt began; the next one is the attempt's.
    ok, found = await _op("mail_code", subject=subject, lease_token="t-att", kind="otp", origin_host=ORACLE_HOST)
    assert ok and found == {"found": False}
    await _seal_vendor_code(user.user_id, "300003", account_id=account_id)
    ok, found = await _op("mail_code", subject=subject, lease_token="t-att", kind="otp", origin_host=ORACLE_HOST)
    assert ok and found["value"] == "300003"
    ok, code = await _op("mail_code", subject=subject, lease_token="t-att", kind="otp", origin_host=ORACLE_HOST)
    assert (ok, code) == (False, protocol.LOGIN_BLOCKED)


@pytest.mark.asyncio
async def test_a_stale_attempt_releases_nothing(async_client, monkeypatch):
    user, account_id, subject = await _oracle_signing_in(async_client, monkeypatch, "f1-stale")
    long_ago = utcnow() - broker.SIGN_IN_WINDOW - timedelta(minutes=1)
    # The broker's own stamp, aged: the worker cannot write it, time can.
    await _write_account(account_id, sign_in_started_at=long_ago)
    await _seal_vendor_code(user.user_id, "400001", account_id=account_id)
    ok, code = await _op("mail_code", subject=subject, lease_token="t-att", kind="otp", origin_host=ORACLE_HOST)
    assert (ok, code) == (False, protocol.LEASE_INVALID)
    assert len(await _unconsumed(account_id)) == 1
    assert (await get_account(account_id)).sign_in_code_taken_at is None


async def _greenhouse_app(user_id, status, *, company, title="Backend Engineer", job_id=None):
    url = f"https://boards.greenhouse.io/{company.lower()}/jobs/{job_id}" if job_id else None
    return await make_application(user_id, status=status, company=company, title=title, target="greenhouse",
                                  apply_url=url, external_id=job_id, submitted_at=utcnow() - timedelta(days=3))


async def _suggestions(user_id) -> list[HunterStatusSuggestion]:
    async with db_session() as db:
        return list((await db.execute(
            select(HunterStatusSuggestion).where(HunterStatusSuggestion.user_id == user_id)
        )).scalars())


async def _mygreenhouse(async_client, monkeypatch, label):
    user = await _vendor_user(async_client, monkeypatch, "mygreenhouse", label)
    account_id = await make_portal_account(user.user_id, vendor="mygreenhouse", tenant_host="my.greenhouse.io",
                                           site="", token="t-mgh", password=None, auth_kind="magic_link",
                                           status_checks_enabled=True)
    return user, _subject(account_id, "account")


@pytest.mark.asyncio
async def test_portal_status_rows_match_exactly_then_by_company_and_title(async_client, monkeypatch):
    user, subject = await _mygreenhouse(async_client, monkeypatch, "broker-mgh-match")
    exact = await _greenhouse_app(user.user_id, "submitted", company="Acme", job_id="4012345")
    fuzzy = await _greenhouse_app(user.user_id, "submitted", company="Initech, Inc.", title="Data Engineer")
    closed = await _greenhouse_app(user.user_id, "rejected", company="Globex", job_id="4099999")
    rows = [
        {"company": "Someone Else", "title": "Other", "status": "Interview",
         "url": "https://my.greenhouse.io/jobs/4012345"},
        {"company": "Initech", "title": "Data  engineer", "status": "Not Selected"},
        {"company": "Globex", "title": "Backend Engineer", "status": "Interview",
         "url": "https://boards.greenhouse.io/globex/jobs/4099999"},
        {"company": "Acme", "title": "Backend Engineer", "status": "Submitted"},
        {"company": "Nobody", "title": "Nothing", "status": "Offer"},
    ]
    with capture_logs() as logs:
        ok, result = await _op("portal_status_rows", subject=subject, lease_token="t-mgh", rows=rows)
    assert ok and result == {"rows": 5, "matched": 4, "suggested": 2}
    assert "Initech" not in repr(logs)
    by_app = {suggestion.application_id: suggestion for suggestion in await _suggestions(user.user_id)}
    assert set(by_app) == {exact, fuzzy}
    assert (by_app[exact].to_state, str(by_app[exact].confidence)) == ("interviewing", "1.00")
    assert (by_app[fuzzy].to_state, str(by_app[fuzzy].confidence)) == ("rejected", "0.60")
    for suggestion in by_app.values():
        assert suggestion.source == "portal" and suggestion.rule_id == "mygreenhouse"
        assert suggestion.status == "pending" and suggestion.from_state == "submitted"
    assert closed not in by_app

    # Reported again: nothing is written twice.
    ok, result = await _op("portal_status_rows", subject=subject, lease_token="t-mgh", rows=rows)
    assert ok and result["suggested"] == 0
    assert len(await _suggestions(user.user_id)) == 2


@pytest.mark.asyncio
async def test_portal_status_rows_need_a_mygreenhouse_lease_and_good_rows(async_client, monkeypatch):
    user, subject = await _mygreenhouse(async_client, monkeypatch, "broker-mgh-refuse")
    row = {"company": "Acme", "title": "Engineer", "status": "Interview"}
    for args, code in (
        ({"lease_token": "wrong", "rows": [row]}, protocol.LEASE_INVALID),
        ({"lease_token": "t-mgh", "rows": [row] * 101}, protocol.BAD_ARGS),
        ({"lease_token": "t-mgh", "rows": [{**row, "to_state": "offer"}]}, protocol.BAD_ARGS),
        ({"lease_token": "t-mgh", "rows": [{**row, "status": None}]}, protocol.BAD_ARGS),
        ({"lease_token": "t-mgh", "rows": [{**row, "title": "x" * 301}]}, protocol.BAD_ARGS),
        ({"lease_token": "t-mgh", "rows": "Acme"}, protocol.BAD_ARGS),
    ):
        ok, refused = await _op("portal_status_rows", subject=subject, **args)
        assert (ok, refused) == (False, code), args
    workday = await make_portal_account(user.user_id, token="t-wd")
    ok, refused = await _op("portal_status_rows", subject=_subject(workday, "account"), lease_token="t-wd", rows=[])
    assert (ok, refused) == (False, protocol.NOT_AVAILABLE)
    application_id, token = await leased_application(user.user_id)
    ok, refused = await _op("portal_status_rows", subject=_subject(application_id), lease_token=token, rows=[])
    assert (ok, refused) == (False, protocol.BAD_ARGS)
    monkeypatch.setattr(broker.settings, "HUNTER_PORTAL_AUTOMATION_ENABLED", False)
    ok, refused = await _op("portal_status_rows", subject=subject, lease_token="t-mgh", rows=[])
    assert (ok, refused) == (False, protocol.NOT_AVAILABLE)


@pytest.mark.asyncio
@pytest.mark.parametrize("withdrawn, code", [
    ("consent", protocol.NOT_AVAILABLE),
    ("opt_in", protocol.NOT_AVAILABLE),
    ("bot_access", protocol.BOT_ACCESS_DISABLED),
])
async def test_portal_status_rows_pass_the_vendor_gate_first(async_client, monkeypatch, withdrawn, code):
    user, subject = await _mygreenhouse(async_client, monkeypatch, f"broker-mgh-gate-{withdrawn}")
    await _greenhouse_app(user.user_id, "submitted", company="Acme", job_id="4012345")
    rows = [{"company": "Acme", "title": "Backend Engineer", "status": "Offer",
             "url": "https://boards.greenhouse.io/acme/jobs/4012345"}]
    if withdrawn == "consent":
        await open_vendor_gate(monkeypatch, user.user_id, "mygreenhouse", version="2026-01-01.00000000")
    elif withdrawn == "opt_in":
        await set_profile(user.user_id, portal_automation={"mygreenhouse": {"enabled": False}})
    else:
        await _write_account(uuid.UUID(subject["id"]), bot_access_enabled=False)
    ok, refused = await _op("portal_status_rows", subject=subject, lease_token="t-mgh", rows=rows)
    assert (ok, refused) == (False, code)
    assert await _suggestions(user.user_id) == []


@pytest.mark.asyncio
async def test_mygreenhouse_suggestions_stay_pending(async_client, monkeypatch):
    enable_worker(monkeypatch)
    user, subject = await _mygreenhouse(async_client, monkeypatch, "broker-mgh-pending")
    exact = await _greenhouse_app(user.user_id, "submitted", company="Acme", job_id="4012345")
    rows = [{"company": "Acme", "title": "Backend Engineer", "status": "Offer",
             "url": "https://boards.greenhouse.io/acme/jobs/4012345"}]
    ok, result = await _op("portal_status_rows", subject=subject, lease_token="t-mgh", rows=rows)
    assert ok and result["suggested"] == 1
    await autopilot.apply_portal_suggestions(db_session, utcnow())
    (suggestion,) = await _suggestions(user.user_id)
    assert suggestion.status == "pending" and str(suggestion.confidence) == "1.00"
    assert (await _app(exact)).status == "submitted"
