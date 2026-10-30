"""R17 (and R13's locked document): the Phase-1 apply modes end to end."""

import copy
import hashlib
import uuid
from datetime import timedelta

import pytest
from sqlalchemy import select, update

from server.models.hunter import HunterApplication, HunterApplicationEvent, HunterDocument
from server.models.hunter._base import APPLICATION_STATUSES, OUTCOME_STATUSES
from server.services.hunter import applications, pipeline, states
from server.services.hunter.common import utcnow
from server.services.hunter.render import extract_text
from tests.backend.hunter_automation_helpers import (
    EMPLOYER_URL,
    GREENHOUSE_URL,
    WORKDAY_URL,
    enable_worker,
    get_profile,
    make_package,
    set_profile,
)
from tests.backend.hunter_helpers import (
    SAMPLE_RESUME,
    db_session,
    make_account,
    make_application,
    make_master,
    step_up,
    stub_converse,
)

L3_ANSWER = {
    "summary": [{"text": "Backend engineer focused on payments infrastructure.", "sources": ["s1"]}],
    "experience": [
        {"ref": "e1", "bullets": [
            {"text": "Built a Kafka ingestion pipeline handling 40,000 events per second.", "sources": ["e1b1"]},
            # Kept so the draft covers the job as well as the L1 reorder does,
            # which the tailoring floor requires before a draft is used.
            {"text": "Reduced p99 latency of the ledger API by 35% with PostgreSQL index tuning.", "sources": ["e1b2"]},
            {"text": "Designed a fraud detection platform for global merchants.", "sources": []},
        ]},
    ],
}


@pytest.fixture
def bedrock(monkeypatch):
    def respond(messages, documents=None, system=None):
        if documents:
            return copy.deepcopy(SAMPLE_RESUME)
        return copy.deepcopy(L3_ANSWER)

    return stub_converse(monkeypatch, respond)


async def _staff_with_master(async_client, label, mode):
    account = await make_account(async_client, label)
    await make_master(async_client, account)
    response = await async_client.put("/api/hunter/profile", json={"apply_mode": mode}, headers=account.headers)
    assert response.status_code == 200, response.text
    return account


async def _tailor(async_client, account, application_id, level):
    response = await async_client.post(
        f"/api/hunter/applications/{application_id}/tailor", json={"rewrite_level": level}, headers=account.headers
    )
    assert response.status_code == 200, response.text
    return response.json()


async def _events(application_id):
    async with db_session() as db:
        return (
            await db.execute(
                select(HunterApplicationEvent.event_type, HunterApplicationEvent.to_status)
                .where(HunterApplicationEvent.application_id == application_id)
                .order_by(HunterApplicationEvent.id)
            )
        ).all()


@pytest.mark.asyncio
async def test_copilot_prepares_and_hands_over(async_client, bedrock):
    account = await _staff_with_master(async_client, "modes-copilot", "copilot")
    application_id = await make_application(account.user_id, status="queued")
    detail = await _tailor(async_client, account, application_id, 1)
    assert detail["application"]["status"] == "awaiting_submission"
    assert detail["application"]["block_reason"] == "user_mode_copilot"
    assert ("prepared", None) in await _events(application_id)
    # R3 (spec 2026-10-22): Applying can be re-tailored.
    assert detail["allowed_actions"] == ["tailor", "applied", "skip"]


@pytest.mark.asyncio
async def test_review_each_waits_for_approval_then_for_the_user(async_client, bedrock):
    account = await _staff_with_master(async_client, "modes-review", "review_each")
    application_id = await make_application(account.user_id, status="queued")
    detail = await _tailor(async_client, account, application_id, 1)
    assert detail["application"]["status"] == "ready_for_review"
    assert detail["allowed_outcomes"] == []
    package = detail["package"]
    assert package["rewrite_level"] == 1 and package["unverified_claims"] == []
    assert len(package["diff"]) > 0
    assert any(item.get("section_label") for item in package["diff"])

    approved = await async_client.post(
        f"/api/hunter/applications/{application_id}/approve",
        json={"package_sha256": package["package_sha256"], "accepted_claims": []},
        headers=account.headers,
    )
    assert approved.status_code == 200, approved.text
    body = approved.json()
    assert body["application"]["status"] == "awaiting_submission"
    assert body["allowed_outcomes"] == []
    # Phase 1 has no worker to submit, so the user does.
    assert body["application"]["block_reason"] == "adapter_not_available"


@pytest.mark.asyncio
async def test_i_applied_records_the_locked_document_and_a_sealed_answer_snapshot(async_client, bedrock):
    account = await _staff_with_master(async_client, "modes-applied", "copilot")
    await async_client.put(
        "/api/hunter/answers/race_ethnicity", json={"answer_mode": "saved", "value": "Prefer to self-describe"},
        headers=account.headers,
    )
    application_id = await make_application(account.user_id, status="queued")
    detail = await _tailor(async_client, account, application_id, 1)
    document_id = detail["package"]["document_id"]

    applied = await async_client.post(
        f"/api/hunter/applications/{application_id}/applied", json={"note": "Applied on the portal"},
        headers=account.headers,
    )
    assert applied.status_code == 200, applied.text
    assert applied.json()["application"]["status"] == "submitted"
    assert applied.json()["submitted_document_id"] == document_id
    assert list(applied.json()["allowed_outcomes"]) == list(pipeline.OUTCOMES)

    async with db_session() as db:
        application = await db.get(HunterApplication, application_id)
        document = await db.get(HunterDocument, uuid.UUID(document_id))
        # R13: the exact rendered bytes, locked, with their sha256.
        assert document.locked_at is not None
        assert application.submitted_document_sha256 == document.sha256 == hashlib.sha256(document.content).hexdigest()
        assert extract_text(document.content)[0] == "Ada Example"
        # The answers sent, special ones included, sealed under the answers key.
        assert application.submitted_answers_ciphertext is not None
        assert b"self-describe" not in application.submitted_answers_ciphertext
        user = await db.get(applications.User, account.user_id)
        snapshot = await applications.open_submitted_answers(db, user, application)
    values = {item["question_key"]: item["value"] for item in snapshot["answers"]}
    assert values["race_ethnicity"] == "Prefer to self-describe"
    # The stored plan itself never holds a special value.
    assert all(item["value"] is None for item in detail["answers_plan"] if item["sensitivity"] == "special")


@pytest.mark.asyncio
@pytest.mark.parametrize("mode", ["auto_strong", "auto_all"])
async def test_auto_modes_are_phase_2(async_client, bedrock, mode):
    account = await make_account(async_client, "modes-auto")
    refused = await async_client.put("/api/hunter/profile", json={"apply_mode": mode}, headers=account.headers)
    assert refused.status_code == 409 and refused.json()["detail"] == "phase_unavailable"
    search = await async_client.post(
        "/api/hunter/searches",
        json={"name": "Backend", "criteria": {"roles": ["Backend Engineer"]}, "apply_mode_override": mode},
        headers=account.headers,
    )
    assert search.status_code == 409 and search.json()["detail"] == "phase_unavailable"


@pytest.mark.asyncio
async def test_approval_must_echo_the_package_it_saw(async_client, bedrock):
    account = await _staff_with_master(async_client, "modes-snapshot", "review_each")
    application_id = await make_application(account.user_id, status="queued")
    await _tailor(async_client, account, application_id, 1)
    stale = await async_client.post(
        f"/api/hunter/applications/{application_id}/approve",
        json={"package_sha256": "f" * 64, "accepted_claims": []},
        headers=account.headers,
    )
    assert stale.status_code == 409
    assert stale.json()["detail"] == "snapshot_mismatch"


@pytest.mark.asyncio
async def test_l3_claims_block_approval_until_ticked(async_client, bedrock):
    account = await _staff_with_master(async_client, "modes-l3", "copilot")
    application_id = await make_application(account.user_id, status="queued")
    detail = await _tailor(async_client, account, application_id, 3)
    # A claim to confirm: even copilot stops for review.
    assert detail["application"]["status"] == "ready_for_review"
    claims = detail["package"]["unverified_claims"]
    assert [claim["text"] for claim in claims] == ["Designed a fraud detection platform for global merchants."]
    sha = detail["package"]["package_sha256"]

    unticked = await async_client.post(
        f"/api/hunter/applications/{application_id}/approve",
        json={"package_sha256": sha, "accepted_claims": []}, headers=account.headers,
    )
    assert unticked.status_code == 409 and unticked.json()["detail"] == "l3_claims_unacknowledged"
    ticked = await async_client.post(
        f"/api/hunter/applications/{application_id}/approve",
        json={"package_sha256": sha, "accepted_claims": [claim["id"] for claim in claims]},
        headers=account.headers,
    )
    assert ticked.status_code == 200, ticked.text
    assert ticked.json()["application"]["status"] == "awaiting_submission"


@pytest.mark.asyncio
async def test_a_missing_job_description_waits_for_text(async_client, bedrock):
    account = await _staff_with_master(async_client, "modes-nojd", "review_each")
    application_id = await make_application(account.user_id, status="discovered", jd_text=None)
    detail = await _tailor(async_client, account, application_id, 2)
    assert detail["application"]["status"] == "needs_input"
    assert detail["application"]["block_reason"] == "jd_text_required"
    pasted = await async_client.post(
        f"/api/hunter/applications/{application_id}/tailor",
        json={"rewrite_level": 1, "jd_text": "We need a Kafka and PostgreSQL engineer. " * 5},
        headers=account.headers,
    )
    assert pasted.status_code == 200
    assert pasted.json()["application"]["status"] == "ready_for_review"


@pytest.mark.asyncio
async def test_outcomes_follow_submission(async_client, bedrock):
    account = await _staff_with_master(async_client, "modes-outcome", "copilot")
    application_id = await make_application(account.user_id, status="queued")
    await _tailor(async_client, account, application_id, 0)
    await async_client.post(f"/api/hunter/applications/{application_id}/applied", json={}, headers=account.headers)
    for outcome in ("interviewing", "offer"):
        response = await async_client.post(
            f"/api/hunter/applications/{application_id}/outcome", json={"outcome": outcome}, headers=account.headers
        )
        assert response.status_code == 200, response.text
    backwards = await async_client.post(
        f"/api/hunter/applications/{application_id}/outcome", json={"outcome": "responded"}, headers=account.headers
    )
    assert backwards.status_code == 409


# --- R35: allowed outcomes, for every status the table allows ------------------------------


def _status_values(status):
    """Columns a row in `status` needs to pass the table's CHECK constraints."""
    values = {}
    if status in OUTCOME_STATUSES:
        values["submitted_at"] = utcnow()
    if status in ("scheduled", "submitting"):
        values["approved_snapshot_sha256"] = "a" * 64
    if status == "submitting":
        values.update(lease_token=uuid.uuid4().hex, lease_expires_at=utcnow())
    return values


@pytest.mark.asyncio
@pytest.mark.parametrize("status", APPLICATION_STATUSES)
async def test_allowed_outcomes_follow_the_state_machine(async_client, status):
    account = await make_account(async_client, "modes-outcomes")
    application_id = await make_application(account.user_id, status=status, **_status_values(status))
    response = await async_client.get(f"/api/hunter/applications/{application_id}", headers=account.headers)
    assert response.status_code == 200, response.text
    body = response.json()
    expected = [o for o in pipeline.OUTCOMES if o in pipeline.TRANSITIONS.get(status, ())]
    assert body["allowed_outcomes"] == expected
    assert ("outcome" in body["allowed_actions"]) == bool(expected)


# --- R35: section labels are computed when the card is read -------------------------------


@pytest.mark.asyncio
async def test_section_labels_are_computed_at_read_time_for_an_unlabelled_diff(async_client, bedrock):
    account = await _staff_with_master(async_client, "modes-labels", "review_each")
    application_id = await make_application(account.user_id, status="queued")
    detail = await _tailor(async_client, account, application_id, 1)
    document_id = uuid.UUID(detail["package"]["document_id"])

    # A package tailored before labels existed: the stored diff has none.
    async with db_session() as db:
        document = await db.get(HunterDocument, document_id)
        verification = copy.deepcopy(document.verification)
        for item in verification["diff"]:
            item.pop("section_label", None)
        await db.execute(
            update(HunterDocument).where(HunterDocument.id == document_id).values(verification=verification)
        )
        await db.commit()

    response = await async_client.get(f"/api/hunter/applications/{application_id}", headers=account.headers)
    assert response.status_code == 200, response.text
    labels = {item["section"]: item["section_label"] for item in response.json()["package"]["diff"]}
    assert labels == {
        "summary": "Summary",
        "e1": "Senior Software Engineer · Acme Payments",
        "e2": "Software Engineer · Initech",
    }


def test_section_label_falls_back_to_the_position():
    structured = {
        "experience": [{"id": "e1", "title": "Engineer", "employer": ""}, {"id": "e2", "title": "", "employer": "X"}],
        "projects": [{"id": "p1", "name": "Ledger"}, {"id": "p2", "name": "  "}],
    }
    assert applications.section_label("summary", None) == "Summary"
    assert applications.section_label("e1", structured) == "Experience 1"
    assert applications.section_label("e2", structured) == "Experience 2"
    assert applications.section_label("e3", structured) == "Experience 3"
    assert applications.section_label("p1", structured) == "Project · Ledger"
    assert applications.section_label("p2", structured) == "Project 2"
    assert applications.section_label("p1", None) == "Project 1"
    assert applications.section_label("ed1", structured) is None


# --- Phase 2, R55: scheduling on approval ---------------------------------------------------------


MATRIX_MODES = ["copilot", "review_each", "review_documents", "auto_strong", "auto_all", "paused"]
MATRIX_TARGETS = {
    "greenhouse_form": ("greenhouse", GREENHOUSE_URL),
    "embedded_form": ("greenhouse", EMPLOYER_URL),
    "workday": ("workday", WORKDAY_URL),
}


@pytest.mark.asyncio
@pytest.mark.parametrize("target", sorted(MATRIX_TARGETS))
@pytest.mark.parametrize("enabled", [True, False])
@pytest.mark.parametrize("mode", MATRIX_MODES)
async def test_approval_schedules_only_what_the_worker_can_submit(async_client, monkeypatch, mode, enabled, target):
    enable_worker(monkeypatch, enabled)
    account = await make_account(async_client, "modes-matrix")
    await set_profile(account.user_id, apply_mode=mode, auto_mode_confirmed_at=utcnow(), warmup_remaining=2)
    vendor, url = MATRIX_TARGETS[target]
    application_id = await make_package(account.user_id, target=vendor, apply_url=url)
    summary = (await async_client.get(f"/api/hunter/applications/{application_id}", headers=account.headers)).json()[
        "application"]
    approved = await async_client.post(
        f"/api/hunter/applications/{application_id}/approve",
        json={"package_sha256": await _package_sha(application_id), "version": summary["version"]},
        headers=account.headers,
    )
    assert approved.status_code == 200, approved.text
    body = approved.json()
    schedules = enabled and mode not in ("copilot", "paused") and target == "greenhouse_form"
    if schedules:
        assert body["application"]["status"] == "scheduled"
        assert body["executor"] == "form_bot" and body["scheduled_at"] is not None
        assert "unschedule" in body["allowed_actions"]
    else:
        assert body["application"]["status"] == "awaiting_submission"
        assert body["application"]["block_reason"] == "adapter_not_available"
        assert body["executor"] == "user"
    async with db_session() as db:
        application = await db.get(HunterApplication, application_id)
        assert application.approved_by == "user"
        assert application.approved_snapshot_sha256 == application.package_sha256
    # Every user approval under an auto mode counts toward the warm-up (R63).
    expected_warmup = 1 if mode in ("auto_strong", "auto_all") else 2
    assert (await get_profile(account.user_id)).warmup_remaining == expected_warmup


async def _package_sha(application_id) -> str:
    async with db_session() as db:
        return (await db.get(HunterApplication, application_id)).package_sha256


@pytest.mark.asyncio
async def test_a_company_cap_on_approval_hands_it_to_the_user(async_client, monkeypatch):
    enable_worker(monkeypatch)
    account = await make_account(async_client, "modes-cap")
    await set_profile(account.user_id, per_company_cap_30d=1)
    await make_package(account.user_id, status="submitted", submitted_at=utcnow(), company="Capped")
    application_id = await make_package(account.user_id, company="Capped")
    approved = await async_client.post(
        f"/api/hunter/applications/{application_id}/approve",
        json={"package_sha256": await _package_sha(application_id)}, headers=account.headers,
    )
    assert approved.json()["application"]["status"] == "awaiting_submission"
    assert approved.json()["application"]["block_reason"] == "company_cap"


@pytest.mark.asyncio
async def test_unschedule(async_client):
    account = await make_account(async_client, "modes-unschedule")
    scheduled = await make_package(account.user_id, status="scheduled", approved_snapshot_sha256="a" * 64,
                                   approved_by="user", executor="form_bot", scheduled_at=utcnow())
    response = await async_client.post(f"/api/hunter/applications/{scheduled}/unschedule", json={},
                                       headers=account.headers)
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["application"]["status"] == "ready_for_review"
    assert body["executor"] == "user" and body["scheduled_at"] is None and "approve" in body["allowed_actions"]
    assert ("unscheduled", None) in await _events(scheduled)

    for status in ("submitting", "ready_for_review", "awaiting_submission"):
        other = await make_package(account.user_id, status=status, **_status_values(status))
        refused = await async_client.post(f"/api/hunter/applications/{other}/unschedule", json={},
                                          headers=account.headers)
        assert refused.status_code == 409 and refused.json()["detail"] == "not_scheduled", status


@pytest.mark.asyncio
async def test_resolve_uncertain(async_client):
    account = await make_account(async_client, "modes-uncertain")
    await set_profile(account.user_id, follow_up_after_days=9)
    clicked = {"approved_snapshot_sha256": "a" * 64, "approved_by": "user", "executor": "form_bot",
               "submit_clicked_at": utcnow()}
    sent = await make_package(account.user_id, status="submit_uncertain", **clicked)
    detail_body = (await async_client.get(f"/api/hunter/applications/{sent}", headers=account.headers)).json()
    assert "resolve_uncertain" in detail_body["allowed_actions"]

    response = await async_client.post(f"/api/hunter/applications/{sent}/resolve-uncertain",
                                       json={"outcome": "submitted"}, headers=account.headers)
    assert response.status_code == 200, response.text
    assert response.json()["application"]["status"] == "submitted"
    async with db_session() as db:
        application = await db.get(HunterApplication, sent)
        assert application.submitted_via == "user" and application.executor == "form_bot"
        assert application.submission_proof["method"] == "user_resolved_uncertain"
        assert application.submitted_answers_ciphertext is not None
        assert application.submitted_document_sha256 is not None
        due = application.follow_up_due_at
        submitted_at = application.submitted_at
        assert due is not None and due - submitted_at == timedelta(days=9)

    unsent = await make_package(account.user_id, status="submit_uncertain", **clicked)
    response = await async_client.post(f"/api/hunter/applications/{unsent}/resolve-uncertain",
                                       json={"outcome": "not_submitted"}, headers=account.headers)
    assert response.status_code == 200 and response.json()["application"]["status"] == "ready_for_review"
    async with db_session() as db:
        application = await db.get(HunterApplication, unsent)
        assert application.submit_clicked_at is None and application.approved_snapshot_sha256 is None

    refused = await async_client.post(f"/api/hunter/applications/{unsent}/resolve-uncertain",
                                      json={"outcome": "submitted"}, headers=account.headers)
    assert refused.status_code == 409 and refused.json()["detail"] == "not_uncertain"


# --- Phase 2, R82: board moves ---------------------------------------------------------------------


# R82 and spec 2026-10-22 R4: what the table allows first, then back to
# review from Applying, then the corrections. `submitted` here is not
# user-reported, so it has no un-apply.
EXPECTED_MOVES = {
    "discovered": ["skipped"],
    "filtered_out": ["queued", "skipped"],
    "queued": ["skipped"],
    "tailoring": [],
    "ready_for_review": ["queued", "skipped"],
    "needs_input": ["queued", "skipped"],
    "awaiting_submission": ["skipped", "ready_for_review"],
    "submitted": ["responded", "interviewing", "offer", "rejected", "withdrawn"],
    "responded": ["interviewing", "offer", "rejected", "withdrawn", "submitted"],
    "interviewing": ["offer", "rejected", "withdrawn", "submitted", "responded"],
    "offer": ["rejected", "withdrawn", "submitted", "responded", "interviewing"],
    "rejected": ["submitted", "responded", "interviewing", "offer", "withdrawn"],
    "withdrawn": ["submitted", "responded", "interviewing", "offer", "rejected"],
    "skipped": ["queued"],
    "failed": ["queued"],
    "scheduled": [],
    "submitting": [],
    "submit_uncertain": ["skipped"],
    "awaiting_verification": ["skipped", "ready_for_review"],
}


@pytest.mark.asyncio
@pytest.mark.parametrize("status", APPLICATION_STATUSES)
async def test_allowed_moves_follow_the_state_machine(async_client, status):
    account = await make_account(async_client, "modes-moves")
    application_id = await make_application(account.user_id, status=status, **_status_values(status))
    items = (await async_client.get("/api/hunter/applications", headers=account.headers)).json()["items"]
    moves = next(item for item in items if item["id"] == str(application_id))["allowed_moves"]
    assert moves == EXPECTED_MOVES[status]
    # Everything the table lets the user move to on the board is still there.
    forward = [o for o in pipeline.OUTCOMES if o in pipeline.TRANSITIONS.get(status, ())]
    assert set(forward) <= set(moves)
    if "skipped" in states.allowed_moves("user").get(status, ()):
        assert "skipped" in moves
    # Never a move that schedules, submits or tailors.
    assert not {"scheduled", "submitting", "tailoring"} & set(moves)
    # `submitted` only as a correction among the post-submission statuses, and
    # `awaiting_submission` only as the un-apply of a user-reported submission.
    if "submitted" in moves:
        assert status in states.POST_SUBMISSION
    assert "awaiting_submission" not in moves


@pytest.mark.asyncio
@pytest.mark.parametrize("method, offered", [
    ("user_reported", True), ("auto", False), ("user_resolved_uncertain", False),
])
async def test_unapply_is_offered_only_for_a_user_reported_submission(async_client, method, offered):
    account = await make_account(async_client, "modes-unapply")
    application_id = await make_application(
        account.user_id, status="submitted", submitted_at=utcnow(), submitted_via="user",
        submission_proof={"method": method},
    )
    items = (await async_client.get("/api/hunter/applications", headers=account.headers)).json()["items"]
    moves = next(item for item in items if item["id"] == str(application_id))["allowed_moves"]
    assert ("awaiting_submission" in moves) is offered
    assert moves[:5] == EXPECTED_MOVES["submitted"]


@pytest.mark.asyncio
async def test_moves(async_client):
    account = await make_account(async_client, "modes-move")
    submitted = await make_application(account.user_id, status="submitted", submitted_at=utcnow())
    moved = await async_client.post(f"/api/hunter/applications/{submitted}/move", json={"to": "interviewing"},
                                    headers=account.headers)
    assert moved.status_code == 200, moved.text
    assert moved.json()["application"]["status"] == "interviewing"

    ready = await make_application(account.user_id, status="ready_for_review")
    for target in ("scheduled", "awaiting_submission", "submitted", "nonsense"):
        refused = await async_client.post(f"/api/hunter/applications/{ready}/move", json={"to": target},
                                          headers=account.headers)
        assert refused.status_code == 409 and refused.json()["detail"] == "move_not_allowed", target
    requeued = await async_client.post(f"/api/hunter/applications/{ready}/move", json={"to": "queued"},
                                       headers=account.headers)
    assert requeued.json()["application"]["status"] == "queued"

    stale = await make_application(account.user_id, status="needs_input")
    conflict = await async_client.post(f"/api/hunter/applications/{stale}/move", json={"to": "skipped", "version": 9},
                                       headers=account.headers)
    assert conflict.status_code == 409 and conflict.json()["detail"] == "version_conflict"
    skipped = await async_client.post(f"/api/hunter/applications/{stale}/move", json={"to": "skipped"},
                                      headers=account.headers)
    assert skipped.json()["application"]["status"] == "skipped"


# --- Phase 2: an automatic search override needs the worker and live consent -----------------


@pytest.mark.asyncio
@pytest.mark.parametrize("mode", ["auto_strong", "auto_all"])
async def test_an_auto_search_override_needs_consent(async_client, monkeypatch, mode):
    enable_worker(monkeypatch)
    account = await make_account(async_client, "modes-search-auto")
    body = {"name": f"Backend {mode}", "criteria": {"roles": ["Backend Engineer"]}, "apply_mode_override": mode}
    refused = await async_client.post("/api/hunter/searches", json=body, headers=account.headers)
    assert refused.status_code == 422 and refused.json()["detail"] == "terms_not_acknowledged"

    plain = await async_client.post(
        "/api/hunter/searches", json={**body, "name": "Plain", "apply_mode_override": "review_each"},
        headers=account.headers,
    )
    assert plain.status_code in (200, 201), plain.text
    patch_url = f"/api/hunter/searches/{plain.json()['id']}"
    refused = await async_client.patch(patch_url, json={"apply_mode_override": mode}, headers=account.headers)
    assert refused.status_code == 422 and refused.json()["detail"] == "terms_not_acknowledged"

    # Lapsed consent is no consent.
    await set_profile(account.user_id, auto_mode_confirmed_at=utcnow() - timedelta(days=31))
    refused = await async_client.post("/api/hunter/searches", json=body, headers=account.headers)
    assert refused.status_code == 422

    await set_profile(account.user_id, auto_mode_confirmed_at=utcnow())
    # Consent alone is not enough: turning automation on spends a step-up
    # (review #4), one per change.
    refused = await async_client.post("/api/hunter/searches", json=body, headers=account.headers)
    assert refused.status_code == 403 and refused.json()["detail"] == "step_up_required"
    await step_up(async_client, account)
    created = await async_client.post("/api/hunter/searches", json=body, headers=account.headers)
    assert created.status_code in (200, 201), created.text
    assert created.json()["apply_mode_override"] == mode
    refused = await async_client.patch(patch_url, json={"apply_mode_override": mode}, headers=account.headers)
    assert refused.status_code == 403 and refused.json()["detail"] == "step_up_required"
    await step_up(async_client, account)
    patched = await async_client.patch(patch_url, json={"apply_mode_override": mode}, headers=account.headers)
    assert patched.status_code == 200, patched.text
    # Between the auto modes, lowering and clearing: no step-up.
    other = "auto_all" if mode == "auto_strong" else "auto_strong"
    for override in (other, "review_each", None):
        changed = await async_client.patch(patch_url, json={"apply_mode_override": override}, headers=account.headers)
        assert changed.status_code == 200, (override, changed.text)

    # Without the worker the override is Phase 2, consent or not.
    enable_worker(monkeypatch, False)
    refused = await async_client.patch(patch_url, json={"apply_mode_override": mode}, headers=account.headers)
    assert refused.status_code == 409 and refused.json()["detail"] == "phase_unavailable"


# --- review #19: a fresh approval gets its retries back ---------------------------------------


@pytest.mark.asyncio
async def test_approval_and_not_submitted_reset_the_attempts(async_client, monkeypatch):
    enable_worker(monkeypatch)
    account = await make_account(async_client, "modes-attempts")
    await set_profile(account.user_id)
    handed_back = await make_package(account.user_id, attempt_count=3)
    approved = await async_client.post(
        f"/api/hunter/applications/{handed_back}/approve",
        json={"package_sha256": await _package_sha(handed_back)}, headers=account.headers,
    )
    assert approved.json()["application"]["status"] == "scheduled", approved.text
    uncertain = await make_package(account.user_id, status="submit_uncertain", approved_snapshot_sha256="a" * 64,
                                   submit_clicked_at=utcnow(), attempt_count=2)
    resolved = await async_client.post(f"/api/hunter/applications/{uncertain}/resolve-uncertain",
                                       json={"outcome": "not_submitted"}, headers=account.headers)
    assert resolved.status_code == 200, resolved.text
    async with db_session() as db:
        assert (await db.get(HunterApplication, handed_back)).attempt_count == 0
        assert (await db.get(HunterApplication, uncertain)).attempt_count == 0


@pytest.mark.asyncio
async def test_a_search_moving_onto_autonomous_spends_a_step_up(async_client, monkeypatch):
    """ADR-032: even from another auto mode."""
    enable_worker(monkeypatch)
    account = await make_account(async_client, "modes-search-autonomous")
    await set_profile(account.user_id, auto_mode_confirmed_at=utcnow())
    body = {"name": "Backend", "criteria": {"roles": ["Backend Engineer"]}, "apply_mode_override": "auto_all"}
    await step_up(async_client, account)
    created = await async_client.post("/api/hunter/searches", json=body, headers=account.headers)
    assert created.status_code in (200, 201), created.text
    url = f"/api/hunter/searches/{created.json()['id']}"

    refused = await async_client.patch(url, json={"apply_mode_override": "autonomous"}, headers=account.headers)
    assert refused.status_code == 403 and refused.json()["detail"] == "step_up_required"
    await step_up(async_client, account)
    patched = await async_client.patch(url, json={"apply_mode_override": "autonomous"}, headers=account.headers)
    assert patched.status_code == 200, patched.text
    back = await async_client.patch(url, json={"apply_mode_override": "auto_all"}, headers=account.headers)
    assert back.status_code == 200, back.text
