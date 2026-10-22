"""R81: follow-ups are scheduled on every path into `submitted`, cleared by an
outcome, drafted deterministically with no recipient, and Hunter sends nothing."""

import copy
from datetime import timedelta
from urllib.parse import parse_qs, urlsplit

import pytest
from sqlalchemy import select, update

from server.models.hunter import HunterApplication, HunterPosting, HunterProfile
from server.services.hunter import followups, pipeline, suggestions
from server.services.hunter.common import as_utc, utcnow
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


async def _awaiting_submission(async_client, label, after_days=5):
    """A copilot account whose application waits for the user to submit it."""
    account = await make_account(async_client, label)
    await make_master(async_client, account)
    response = await async_client.put("/api/hunter/profile", json={"apply_mode": "copilot"}, headers=account.headers)
    assert response.status_code == 200, response.text
    async with db_session() as db:
        await db.execute(
            update(HunterProfile).where(HunterProfile.user_id == account.user_id).values(follow_up_after_days=after_days)
        )
        await db.commit()
    application_id = await make_application(account.user_id, status="queued")
    tailored = await async_client.post(
        f"/api/hunter/applications/{application_id}/tailor", json={"rewrite_level": 0}, headers=account.headers
    )
    assert tailored.status_code == 200, tailored.text
    assert tailored.json()["application"]["status"] == "awaiting_submission"
    return account, application_id


async def _row(application_id) -> HunterApplication:
    async with db_session() as db:
        return await db.get(HunterApplication, application_id)


async def _make_due(application_id, days_ago=1):
    async with db_session() as db:
        await db.execute(
            update(HunterApplication)
            .where(HunterApplication.id == application_id)
            .values(follow_up_due_at=utcnow() - timedelta(days=days_ago))
        )
        await db.commit()


async def _submitted(user_id, **values):
    """A submitted application with a follow-up already due."""
    now = utcnow()
    return await make_application(
        user_id, status="submitted", submitted_at=now - timedelta(days=8),
        follow_up_due_at=now - timedelta(hours=1), **values,
    )


@pytest.mark.asyncio
async def test_i_applied_schedules_a_follow_up_and_an_outcome_clears_it(async_client, bedrock):
    account, application_id = await _awaiting_submission(async_client, "fu-applied", after_days=5)
    applied = await async_client.post(
        f"/api/hunter/applications/{application_id}/applied", json={}, headers=account.headers
    )
    assert applied.status_code == 200, applied.text
    row = await _row(application_id)
    assert as_utc(row.follow_up_due_at) == as_utc(row.submitted_at) + timedelta(days=5)
    assert row.follow_up_count == 0 and row.follow_up_dismissed_at is None

    listed = await async_client.get("/api/hunter/follow-ups", headers=account.headers)
    assert listed.status_code == 200 and listed.json()["items"] == []
    assert listed.headers["cache-control"] == "no-store"

    await _make_due(application_id)
    listed = (await async_client.get("/api/hunter/follow-ups", headers=account.headers)).json()["items"]
    assert [item["application_id"] for item in listed] == [str(application_id)]
    assert listed[0]["draft"]["mailto"].startswith("mailto:?subject=")

    outcome = await async_client.post(
        f"/api/hunter/applications/{application_id}/outcome", json={"outcome": "responded"}, headers=account.headers
    )
    assert outcome.status_code == 200, outcome.text
    assert (await _row(application_id)).follow_up_due_at is None
    assert (await async_client.get("/api/hunter/follow-ups", headers=account.headers)).json()["items"] == []


@pytest.mark.asyncio
async def test_an_approved_mail_suggestion_schedules_it_too(async_client, bedrock):
    account, application_id = await _awaiting_submission(async_client, "fu-suggest", after_days=9)
    async with db_session() as db:
        application = await db.get(HunterApplication, application_id)
        suggestion = await suggestions.create(
            db, application, source="mail", to_state="submitted", source_ref="msg-1", confidence=0.9,
            rule_id="application_received",
        )
        await db.commit()
        suggestion_id = suggestion.id
    approved = await async_client.post(f"/api/hunter/suggestions/{suggestion_id}/approve", headers=account.headers)
    assert approved.status_code == 200, approved.text
    row = await _row(application_id)
    assert row.status == "submitted"
    assert as_utc(row.follow_up_due_at) == as_utc(row.submitted_at) + timedelta(days=9)


@pytest.mark.asyncio
@pytest.mark.parametrize("to_status", ["responded", "interviewing", "offer", "rejected", "withdrawn"])
async def test_every_outcome_clears_the_due_date_in_the_transition(async_client, to_status):
    account = await make_account(async_client, "fu-clear")
    application_id = await _submitted(account.user_id)
    async with db_session() as db:
        application = await db.get(HunterApplication, application_id)
        await pipeline.transition(db, application, to_status, actor="mail", values={f"{to_status}_at": utcnow()})
        await db.commit()
    assert (await _row(application_id)).follow_up_due_at is None


def test_the_draft_is_plain_text_with_no_recipient():
    application = HunterApplication(submitted_at=utcnow().replace(year=2026, month=10, day=7))
    posting = HunterPosting(title="=HYPERLINK(\"x\")\r\nBcc: someone@example.com", company="Acme & Sons")
    profile = HunterProfile(preferred_name="Ada", legal_first_name="Adaline")
    draft = followups.draft(application, posting, profile)

    assert "\n" not in draft["subject"] and "\r" not in draft["subject"]
    assert draft["subject"] == 'Following up on my application: =HYPERLINK("x") Bcc: someone@example.com at Acme & Sons'
    assert "on October 7, 2026" in draft["body"]
    assert draft["body"].endswith("Best regards,\nAda")
    assert draft == followups.draft(application, posting, profile)

    parts = urlsplit(draft["mailto"])
    assert parts.scheme == "mailto" and parts.path == ""
    query = parse_qs(parts.query, keep_blank_values=True)
    assert set(query) == {"subject", "body"}
    assert query["subject"] == [draft["subject"]]
    assert query["body"] == [draft["body"].replace("\n", "\r\n")]
    assert "&" not in draft["mailto"].split("&body=")[0].split("subject=")[1]
    assert " " not in draft["mailto"] and "\n" not in draft["mailto"]


def test_the_draft_falls_back_and_stays_bounded():
    application = HunterApplication(submitted_at=None)
    posting = HunterPosting(title="Engineer " * 100, company=None)
    draft = followups.draft(application, posting, HunterProfile(preferred_name=None, legal_first_name="Grace"))
    assert draft["body"].endswith("Grace")
    assert len(draft["subject"]) <= followups.SUBJECT_MAX_CHARS
    assert len(draft["body"]) <= followups.BODY_MAX_CHARS
    assert " on " not in draft["body"].split("\n")[2].split("role")[1]
    unnamed = followups.draft(application, HunterPosting(title=None, company=None), None)
    assert unnamed["subject"] == "Following up on my application"
    assert unnamed["body"].endswith("Best regards,")


@pytest.mark.asyncio
async def test_sent_twice_then_cleared(async_client):
    account = await make_account(async_client, "fu-sent")
    application_id = await _submitted(account.user_id)
    first = await async_client.post(f"/api/hunter/follow-ups/{application_id}/sent", headers=account.headers)
    assert first.status_code == 200, first.text
    body = first.json()
    assert body["follow_up_count"] == 1
    # The profile default (7 days) on from now.
    due = as_utc((await _row(application_id)).follow_up_due_at)
    assert timedelta(days=6, hours=23) < due - utcnow() <= timedelta(days=7)
    assert (await async_client.get("/api/hunter/follow-ups", headers=account.headers)).json()["items"] == []

    await _make_due(application_id)
    second = await async_client.post(f"/api/hunter/follow-ups/{application_id}/sent", headers=account.headers)
    assert second.status_code == 200
    assert second.json()["follow_up_count"] == 2 and second.json()["follow_up_due_at"] is None
    third = await async_client.post(f"/api/hunter/follow-ups/{application_id}/sent", headers=account.headers)
    assert third.status_code == 409 and third.json()["detail"] == "invalid_transition"


@pytest.mark.asyncio
async def test_dismiss_hides_it(async_client):
    account = await make_account(async_client, "fu-dismiss")
    application_id = await _submitted(account.user_id)
    assert len((await async_client.get("/api/hunter/follow-ups", headers=account.headers)).json()["items"]) == 1
    dismissed = await async_client.post(f"/api/hunter/follow-ups/{application_id}/dismiss", headers=account.headers)
    assert dismissed.status_code == 200
    assert dismissed.json()["follow_up_dismissed_at"] is not None
    assert (await async_client.get("/api/hunter/follow-ups", headers=account.headers)).json()["items"] == []
    again = await async_client.post(f"/api/hunter/follow-ups/{application_id}/sent", headers=account.headers)
    assert again.status_code == 409


@pytest.mark.asyncio
async def test_another_users_follow_up_is_404_and_never_listed(async_client):
    owner = await make_account(async_client, "fu-owner")
    other = await make_account(async_client, "fu-other")
    application_id = await _submitted(owner.user_id)
    for action in ("sent", "dismiss"):
        response = await async_client.post(f"/api/hunter/follow-ups/{application_id}/{action}", headers=other.headers)
        assert response.status_code == 404
        assert response.json()["detail"] == "not_found"
    assert (await async_client.get("/api/hunter/follow-ups", headers=other.headers)).json()["items"] == []
    row = await _row(application_id)
    assert row.follow_up_count == 0 and row.follow_up_dismissed_at is None


# --- spec 2026-10-22, R7: a correction back to `submitted` restores the follow-up -----------------


async def _set_after_days(user_id, days):
    async with db_session() as db:
        profile = await db.scalar(select(HunterProfile).where(HunterProfile.user_id == user_id))
        profile.follow_up_after_days = days
        await db.commit()


@pytest.mark.asyncio
@pytest.mark.parametrize("sent, dismissed, restored", [
    (0, False, True), (1, False, True), (2, False, False), (0, True, False),
])
async def test_correction_to_submitted_restores_follow_up(async_client, sent, dismissed, restored):
    account = await make_account(async_client, "fu-correction")
    profile = await async_client.get("/api/hunter/profile", headers=account.headers)
    assert profile.status_code == 200, profile.text
    await _set_after_days(account.user_id, 4)
    submitted_at = utcnow() - timedelta(days=3)
    application_id = await make_application(
        account.user_id, status="submitted", submitted_at=submitted_at, follow_up_count=sent,
        follow_up_due_at=submitted_at + timedelta(days=4 * (sent + 1)) if sent < 2 else None,
        follow_up_dismissed_at=utcnow() if dismissed else None,
    )
    responded = await async_client.post(
        f"/api/hunter/applications/{application_id}/move", json={"to": "responded"}, headers=account.headers
    )
    assert responded.status_code == 200, responded.text
    assert (await _row(application_id)).follow_up_due_at is None

    back = await async_client.post(
        f"/api/hunter/applications/{application_id}/move", json={"to": "submitted"}, headers=account.headers
    )
    assert back.status_code == 200, back.text
    row = await _row(application_id)
    assert row.status == "submitted" and row.responded_at is None
    if restored:
        assert as_utc(row.follow_up_due_at) == submitted_at + timedelta(days=4 * (sent + 1))
    else:
        assert row.follow_up_due_at is None
    assert row.follow_up_count == sent
