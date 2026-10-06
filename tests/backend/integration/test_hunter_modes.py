"""R17 (and R13's locked document): the Phase-1 apply modes end to end."""

import copy
import hashlib
import uuid

import pytest
from sqlalchemy import select, update

from server.models.hunter import HunterApplication, HunterApplicationEvent, HunterDocument
from server.models.hunter._base import APPLICATION_STATUSES, OUTCOME_STATUSES
from server.services.hunter import applications, pipeline
from server.services.hunter.common import utcnow
from server.services.hunter.render import extract_text
from tests.backend.hunter_helpers import (
    SAMPLE_RESUME,
    db_session,
    make_account,
    make_application,
    make_master,
    stub_converse,
)

L3_ANSWER = {
    "summary": [{"text": "Backend engineer focused on payments infrastructure.", "sources": ["s1"]}],
    "experience": [
        {"ref": "e1", "bullets": [
            {"text": "Built a Kafka ingestion pipeline handling 40,000 events per second.", "sources": ["e1b1"]},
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
    assert detail["allowed_actions"] == ["applied", "skip"]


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
