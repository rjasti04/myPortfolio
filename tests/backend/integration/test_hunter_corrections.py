"""Spec 2026-10-22 (R1-R11): re-tailor from Applying, board corrections,
un-apply, reopen and undo.

Corrections are moves `TRANSITIONS` refuses - one post-submission status to
another, un-applying a user-reported submission, reopening a skipped or failed
job - and only the board's "Move to" and `/undo` may make them.
"""

import copy
import uuid
from datetime import timedelta

import pytest
from sqlalchemy import select, update

from server.models.hunter import HunterApplication, HunterApplicationEvent, HunterDocument
from server.services.hunter.common import as_utc, utcnow
from tests.backend.hunter_automation_helpers import make_package
from tests.backend.hunter_helpers import (
    SAMPLE_RESUME,
    db_session,
    make_account,
    make_application,
    make_master,
    stub_converse,
)


@pytest.fixture
def bedrock(monkeypatch):
    return stub_converse(monkeypatch, lambda messages, documents=None, system=None: copy.deepcopy(SAMPLE_RESUME))


async def _staff_with_master(async_client, label, mode="review_each"):
    account = await make_account(async_client, label)
    await make_master(async_client, account)
    response = await async_client.put("/api/hunter/profile", json={"apply_mode": mode}, headers=account.headers)
    assert response.status_code == 200, response.text
    return account


async def _post(async_client, account, application_id, action, body=None):
    return await async_client.post(
        f"/api/hunter/applications/{application_id}/{action}", json=body or {}, headers=account.headers
    )


async def _move(async_client, account, application_id, to, **body):
    return await _post(async_client, account, application_id, "move", {"to": to, **body})


async def _detail(async_client, account, application_id) -> dict:
    response = await async_client.get(f"/api/hunter/applications/{application_id}", headers=account.headers)
    assert response.status_code == 200, response.text
    return response.json()


async def _row(application_id) -> HunterApplication:
    async with db_session() as db:
        return await db.get(HunterApplication, application_id)


async def _transitions(application_id) -> list[tuple]:
    async with db_session() as db:
        return (
            await db.execute(
                select(
                    HunterApplicationEvent.from_status, HunterApplicationEvent.to_status,
                    HunterApplicationEvent.actor, HunterApplicationEvent.details,
                )
                .where(
                    HunterApplicationEvent.application_id == application_id,
                    HunterApplicationEvent.event_type == "transition",
                )
                .order_by(HunterApplicationEvent.id)
            )
        ).all()


async def _approved(async_client, account) -> uuid.UUID:
    """A real package, tailored at level 0 and approved: `awaiting_submission`
    with its document locked and the approval on the row."""
    application_id = await make_application(account.user_id, status="queued")
    tailored = await _post(async_client, account, application_id, "tailor", {"rewrite_level": 0})
    assert tailored.status_code == 200, tailored.text
    package = tailored.json()["package"]
    approved = await _post(
        async_client, account, application_id, "approve",
        {"package_sha256": package["package_sha256"], "accepted_claims": []},
    )
    assert approved.status_code == 200, approved.text
    assert approved.json()["application"]["status"] == "awaiting_submission"
    return application_id


# --- R3: re-tailor from Applying ------------------------------------------------------------------


@pytest.mark.asyncio
@pytest.mark.parametrize("status", ["awaiting_submission", "awaiting_verification"])
async def test_retailor_from_applying(async_client, bedrock, status):
    account = await _staff_with_master(async_client, "corr-retailor")
    application_id = await _approved(async_client, account)
    previous = (await _row(application_id)).document_id
    if status == "awaiting_verification":
        async with db_session() as db:
            await db.execute(
                update(HunterApplication).where(HunterApplication.id == application_id).values(
                    status=status, block_reason="portal_account_pending", executor="portal_bot",
                    scheduled_at=utcnow(),
                )
            )
            await db.commit()
    assert "tailor" in (await _detail(async_client, account, application_id))["allowed_actions"]

    retailored = await _post(async_client, account, application_id, "tailor", {"rewrite_level": 0})
    assert retailored.status_code == 200, retailored.text
    assert retailored.json()["application"]["status"] == "ready_for_review"
    steps = [to for _, to, _, _ in await _transitions(application_id)]
    assert steps[-4:] == ["ready_for_review", "queued", "tailoring", "ready_for_review"]
    first = (await _transitions(application_id))[-4]
    assert first[0] == status and first[2] == "user"

    row = await _row(application_id)
    assert row.approved_snapshot_sha256 is None and row.approved_at is None and row.approved_by is None
    assert row.scheduled_at is None and row.executor == "user"
    assert row.document_id != previous
    # The approved document was locked, and locked documents are kept.
    async with db_session() as db:
        kept = await db.get(HunterDocument, previous)
        assert kept is not None and kept.locked_at is not None


# --- R5, R6: corrections through the board's "Move to" --------------------------------------------


@pytest.mark.asyncio
@pytest.mark.parametrize("start, to", [("offer", "interviewing"), ("rejected", "submitted"), ("skipped", "queued")])
async def test_corrections_move(async_client, start, to):
    account = await make_account(async_client, "corr-move")
    values = {"submitted_at": utcnow()} if start != "skipped" else {}
    application_id = await make_application(account.user_id, status=start, **values)
    moved = await _move(async_client, account, application_id, to)
    assert moved.status_code == 200, moved.text
    assert moved.json()["application"]["status"] == to
    from_status, to_status, actor, details = (await _transitions(application_id))[-1]
    assert (from_status, to_status, actor) == (start, to, "user")
    assert details["via"] == "board"


@pytest.mark.asyncio
async def test_a_move_outside_allowed_moves_stays_refused(async_client):
    account = await make_account(async_client, "corr-refused")
    application_id = await make_application(account.user_id, status="discovered")
    refused = await _move(async_client, account, application_id, "offer")
    assert refused.status_code == 409 and refused.json()["detail"] == "move_not_allowed"
    ready = await make_application(account.user_id, status="ready_for_review")
    for target in ("scheduled", "submitting", "tailoring", "submitted", "awaiting_submission"):
        refused = await _move(async_client, account, ready, target)
        assert refused.status_code == 409 and refused.json()["detail"] == "move_not_allowed", target


@pytest.mark.asyncio
async def test_every_board_move_records_via_board(async_client):
    account = await make_account(async_client, "corr-via")
    application_id = await make_application(account.user_id, status="submitted", submitted_at=utcnow())
    moved = await _move(async_client, account, application_id, "responded")
    assert moved.status_code == 200, moved.text
    assert (await _transitions(application_id))[-1][3] == {"via": "board", "outcome": "responded"}


@pytest.mark.asyncio
async def test_correction_timestamps(async_client):
    account = await make_account(async_client, "corr-times")
    first = utcnow() - timedelta(days=3)
    application_id = await make_application(
        account.user_id, status="interviewing", submitted_at=first - timedelta(days=5), interviewing_at=first,
    )
    assert (await _move(async_client, account, application_id, "offer")).status_code == 200
    assert (await _row(application_id)).offer_at is not None
    back = await _move(async_client, account, application_id, "interviewing")
    assert back.status_code == 200, back.text
    row = await _row(application_id)
    assert row.offer_at is None
    assert as_utc(row.interviewing_at) == first


@pytest.mark.asyncio
async def test_correction_into_an_outcome_with_no_timestamp_sets_now(async_client):
    account = await make_account(async_client, "corr-times-now")
    application_id = await make_application(
        account.user_id, status="rejected", submitted_at=utcnow(), rejected_at=utcnow(),
    )
    before = utcnow()
    assert (await _move(async_client, account, application_id, "responded")).status_code == 200
    row = await _row(application_id)
    assert row.rejected_at is None
    assert as_utc(row.responded_at) >= before


@pytest.mark.asyncio
async def test_reopening_a_skipped_job_clears_its_approval(async_client):
    account = await make_account(async_client, "corr-reopen")
    application_id = await make_package(
        account.user_id, status="skipped", approved_snapshot_sha256="a" * 64, approved_by="user",
        approved_at=utcnow(),
    )
    detail = await _detail(async_client, account, application_id)
    assert detail["application"]["allowed_moves"] == ["queued"]
    assert "reopen" in detail["allowed_actions"]
    moved = await _move(async_client, account, application_id, "queued")
    assert moved.status_code == 200, moved.text
    row = await _row(application_id)
    assert row.status == "queued" and row.approved_snapshot_sha256 is None and row.approved_at is None


# --- R2: nothing but the board may correct ----------------------------------------------------------


@pytest.mark.asyncio
async def test_outcome_cannot_correct(async_client):
    account = await make_account(async_client, "corr-outcome")
    application_id = await make_application(account.user_id, status="offer", submitted_at=utcnow())
    refused = await _post(async_client, account, application_id, "outcome", {"outcome": "responded"})
    assert refused.status_code == 409
    assert (await _row(application_id)).status == "offer"


# --- R4, R8: un-apply -----------------------------------------------------------------------------


@pytest.mark.asyncio
@pytest.mark.parametrize("via, method, allowed", [
    ("user", "user_reported", True), ("auto", "auto", False), ("user", "user_resolved_uncertain", False),
    # A worker-written proof claiming a user method does not make an automatic submission un-appliable.
    ("auto", "user_reported", False),
])
async def test_unapply_only_when_user_reported(async_client, via, method, allowed):
    account = await make_account(async_client, "corr-unapply-proof")
    application_id = await make_application(
        account.user_id, status="submitted", submitted_at=utcnow(), submitted_via=via,
        submission_proof={"method": method},
    )
    response = await _move(async_client, account, application_id, "awaiting_submission")
    if allowed:
        assert response.status_code == 200, response.text
        assert response.json()["application"]["status"] == "awaiting_submission"
    else:
        assert response.status_code == 409 and response.json()["detail"] == "move_not_allowed"
        assert (await _row(application_id)).status == "submitted"


@pytest.mark.asyncio
async def test_unapply_then_apply_again(async_client, bedrock):
    account = await _staff_with_master(async_client, "corr-unapply")
    application_id = await _approved(async_client, account)
    applied = await _post(async_client, account, application_id, "applied", {"note": "Oops"})
    assert applied.status_code == 200, applied.text
    sealed = await _row(application_id)
    assert sealed.submitted_answers_ciphertext is not None and sealed.follow_up_due_at is not None

    unapplied = await _move(async_client, account, application_id, "awaiting_submission")
    assert unapplied.status_code == 200, unapplied.text
    row = await _row(application_id)
    assert row.status == "awaiting_submission"
    for column in (
        "submitted_at", "submitted_via", "submitted_document_id", "submitted_document_sha256", "submission_proof",
        "confirmation", "submitted_answers_ciphertext", "submitted_answers_nonce", "submitted_answers_wrapped_dek",
        "submitted_answers_kms_key_arn", "submitted_answers_alg", "submitted_answers_enc_context",
        "follow_up_due_at",
    ):
        assert getattr(row, column) is None, column
    assert row.follow_up_count == 0
    # The package, its approval and its lock stay.
    assert row.document_id == sealed.document_id
    assert row.approved_snapshot_sha256 == sealed.approved_snapshot_sha256 is not None
    async with db_session() as db:
        assert (await db.get(HunterDocument, row.document_id)).locked_at is not None
    # An un-apply is never undoable.
    detail = await _detail(async_client, account, application_id)
    assert "undo" not in detail["allowed_actions"] and "applied" in detail["allowed_actions"]

    again = await _post(async_client, account, application_id, "applied", {})
    assert again.status_code == 200, again.text
    resealed = await _row(application_id)
    assert resealed.status == "submitted"
    assert resealed.submitted_answers_ciphertext is not None
    assert resealed.submitted_answers_ciphertext != sealed.submitted_answers_ciphertext
    assert resealed.submitted_document_id == sealed.document_id
    assert as_utc(resealed.submitted_at) >= as_utc(sealed.submitted_at)


# --- R9-R11: undo -----------------------------------------------------------------------------------


async def _with_event(user_id, status, *, minutes_ago=0, **event):
    """An application in `status` whose latest event is `event` (a reversible
    skip from `needs_input` unless overridden)."""
    application_id = await make_application(user_id, status=status)
    values = {
        "event_type": "transition", "from_status": "needs_input", "to_status": status, "actor": "user",
        "details": {"via": "skip"}, **event,
    }
    async with db_session() as db:
        db.add(HunterApplicationEvent(
            application_id=application_id, user_id=user_id, created_at=utcnow() - timedelta(minutes=minutes_ago),
            **values,
        ))
        await db.commit()
    return application_id


@pytest.mark.asyncio
async def test_undo_reverses_a_recent_skip(async_client):
    account = await make_account(async_client, "corr-undo-ok")
    application_id = await _with_event(account.user_id, "skipped", minutes_ago=9)
    assert "undo" in (await _detail(async_client, account, application_id))["allowed_actions"]
    undone = await _post(async_client, account, application_id, "undo", {"version": 1})
    assert undone.status_code == 200, undone.text
    assert undone.json()["application"]["status"] == "needs_input"
    from_status, to_status, actor, details = (await _transitions(application_id))[-1]
    assert (from_status, to_status, actor, details) == ("skipped", "needs_input", "user", {"via": "undo"})


@pytest.mark.asyncio
@pytest.mark.parametrize("status, minutes_ago, event", [
    pytest.param("skipped", 0, {"event_type": "unscheduled"}, id="not-a-transition"),
    pytest.param("skipped", 0, {"actor": "system"}, id="not-the-user"),
    pytest.param("skipped", 0, {"details": None}, id="no-via"),
    pytest.param("skipped", 0, {"details": {"via": "undo"}}, id="an-undo"),
    pytest.param("skipped", 11, {}, id="eleven-minutes-old"),
    pytest.param("skipped", 0, {"to_status": "queued"}, id="not-the-current-status"),
    pytest.param("ready_for_review", 0, {"from_status": "awaiting_submission", "details": {"via": "board"}},
                 id="back-to-review-from-applying"),
    pytest.param("awaiting_submission", 0, {"from_status": "submitted", "details": {"via": "board"}},
                 id="un-apply"),
])
async def test_undo_not_available(async_client, status, minutes_ago, event):
    account = await make_account(async_client, "corr-undo-no")
    application_id = await _with_event(account.user_id, status, minutes_ago=minutes_ago, **event)
    assert "undo" not in (await _detail(async_client, account, application_id))["allowed_actions"]
    refused = await _post(async_client, account, application_id, "undo", {})
    assert refused.status_code == 409 and refused.json()["detail"] == "undo_not_available"
    assert (await _row(application_id)).status == status


@pytest.mark.asyncio
async def test_undo_version_conflict(async_client):
    account = await make_account(async_client, "corr-undo-version")
    application_id = await _with_event(account.user_id, "skipped")
    stale = await _post(async_client, account, application_id, "undo", {"version": 9})
    assert stale.status_code == 409 and stale.json()["detail"] == "version_conflict"
    assert (await _row(application_id)).status == "skipped"


@pytest.mark.asyncio
async def test_undo_another_users_application_is_404(async_client):
    owner = await make_account(async_client, "corr-undo-owner")
    other = await make_account(async_client, "corr-undo-other")
    application_id = await _with_event(owner.user_id, "skipped")
    response = await _post(async_client, other, application_id, "undo", {})
    assert response.status_code == 404
    assert (await _row(application_id)).status == "skipped"


@pytest.mark.asyncio
async def test_undo_back_to_review_from_applying_is_refused(async_client):
    account = await make_account(async_client, "corr-undo-review")
    application_id = await make_package(
        account.user_id, status="awaiting_submission", approved_snapshot_sha256="a" * 64, approved_by="user",
        approved_at=utcnow(),
    )
    moved = await _move(async_client, account, application_id, "ready_for_review")
    assert moved.status_code == 200, moved.text
    assert "undo" not in moved.json()["allowed_actions"]
    assert (await _row(application_id)).approved_snapshot_sha256 is None
    refused = await _post(async_client, account, application_id, "undo", {})
    assert refused.status_code == 409 and refused.json()["detail"] == "undo_not_available"


@pytest.mark.asyncio
async def test_undo_restores_the_block_reason(async_client, bedrock):
    """R10: `needs_input (jd_text_required) -> skipped -> undo` is
    `needs_input (jd_text_required)` again, and the undo is not undoable."""
    account = await _staff_with_master(async_client, "corr-undo-block")
    application_id = await make_application(account.user_id, status="discovered", jd_text=None)
    blocked = await _post(async_client, account, application_id, "tailor", {"rewrite_level": 2})
    assert blocked.json()["application"]["block_reason"] == "jd_text_required"

    skipped = await _post(async_client, account, application_id, "skip", {})
    assert skipped.status_code == 200, skipped.text
    assert (await _transitions(application_id))[-1][3] == {"via": "skip", "prior_block_reason": "jd_text_required"}
    assert "undo" in skipped.json()["allowed_actions"]
    assert "reopen" in skipped.json()["allowed_actions"]

    undone = await _post(async_client, account, application_id, "undo", {"version": skipped.json()["application"]["version"]})
    assert undone.status_code == 200, undone.text
    body = undone.json()
    assert body["application"]["status"] == "needs_input"
    assert body["application"]["block_reason"] == "jd_text_required"
    assert "undo" not in body["allowed_actions"]
    again = await _post(async_client, account, application_id, "undo", {})
    assert again.status_code == 409 and again.json()["detail"] == "undo_not_available"


@pytest.mark.asyncio
@pytest.mark.parametrize("action", ["skip", "requeue"])
async def test_undo_restores_a_block_the_ledger_entry_does_not_name(async_client, action):
    """R10: the autopilot's `ready_for_review (consent_expired)` survives a skip
    or a requeue and its undo - the block the move cleared, not a reason code."""
    account = await make_account(async_client, "corr-undo-consent")
    application_id = await make_application(account.user_id, status="ready_for_review", block_reason="consent_expired")
    if action == "skip":
        moved = await _post(async_client, account, application_id, "skip", {})
    else:
        moved = await _move(async_client, account, application_id, "queued")
    assert moved.status_code == 200, moved.text
    assert moved.json()["application"]["block_reason"] is None

    undone = await _post(async_client, account, application_id, "undo", {})
    assert undone.status_code == 200, undone.text
    assert undone.json()["application"]["status"] == "ready_for_review"
    assert undone.json()["application"]["block_reason"] == "consent_expired"


@pytest.mark.asyncio
async def test_undo_of_a_skip_from_applying_keeps_the_approval(async_client):
    account = await make_account(async_client, "corr-undo-applying")
    application_id = await make_package(
        account.user_id, status="awaiting_submission", block_reason="adapter_not_available",
        approved_snapshot_sha256="a" * 64, approved_by="user", approved_at=utcnow(),
    )
    async with db_session() as db:
        db.add(HunterApplicationEvent(
            application_id=application_id, user_id=account.user_id, event_type="transition",
            from_status="ready_for_review", to_status="awaiting_submission", actor="user",
            reason_code="adapter_not_available", created_at=utcnow() - timedelta(minutes=1),
        ))
        await db.commit()
    skipped = await _post(async_client, account, application_id, "skip", {})
    assert skipped.status_code == 200, skipped.text
    undone = await _post(async_client, account, application_id, "undo", {})
    assert undone.status_code == 200, undone.text
    row = await _row(application_id)
    assert row.status == "awaiting_submission" and row.block_reason == "adapter_not_available"
    assert row.approved_snapshot_sha256 == "a" * 64


@pytest.mark.asyncio
async def test_undo_a_correction_applies_the_correction_rules(async_client):
    account = await make_account(async_client, "corr-undo-post")
    first = utcnow() - timedelta(days=2)
    application_id = await make_application(
        account.user_id, status="offer", submitted_at=first - timedelta(days=9), interviewing_at=first,
        offer_at=first + timedelta(days=1),
    )
    moved = await _move(async_client, account, application_id, "interviewing")
    assert moved.status_code == 200, moved.text
    assert "undo" in moved.json()["allowed_actions"]
    assert (await _row(application_id)).offer_at is None

    before = utcnow()
    undone = await _post(async_client, account, application_id, "undo", {"version": moved.json()["application"]["version"]})
    assert undone.status_code == 200, undone.text
    row = await _row(application_id)
    assert row.status == "offer"
    assert as_utc(row.offer_at) >= before
    assert as_utc(row.interviewing_at) == first


@pytest.mark.asyncio
async def test_undo_and_reopen_in_allowed_actions(async_client):
    """R11: `undo` after a move, gone after eleven minutes; `reopen` on a
    closed job with somewhere to go."""
    account = await make_account(async_client, "corr-actions")
    application_id = await make_application(account.user_id, status="submitted", submitted_at=utcnow())
    moved = await _move(async_client, account, application_id, "rejected")
    assert moved.status_code == 200, moved.text
    actions = moved.json()["allowed_actions"]
    assert "undo" in actions and "reopen" in actions

    async with db_session() as db:
        await db.execute(
            update(HunterApplicationEvent)
            .where(HunterApplicationEvent.application_id == application_id)
            .values(created_at=utcnow() - timedelta(minutes=11))
        )
        await db.commit()
    actions = (await _detail(async_client, account, application_id))["allowed_actions"]
    assert "undo" not in actions and "reopen" in actions
    refused = await _post(async_client, account, application_id, "undo", {})
    assert refused.status_code == 409 and refused.json()["detail"] == "undo_not_available"

    open_job = await make_application(account.user_id, status="ready_for_review")
    assert "reopen" not in (await _detail(async_client, account, open_job))["allowed_actions"]
