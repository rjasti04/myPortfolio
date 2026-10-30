"""R16: transitions follow §2.4 only, as compare-and-sets, one event each."""

import pytest
from sqlalchemy import func, select

from server.models.hunter import HunterApplication, HunterApplicationEvent
from server.services.hunter import pipeline
from tests.backend.hunter_helpers import db_session, make_account, make_application

SPEC = {
    "discovered": {"queued", "needs_input", "skipped", "filtered_out"},
    "filtered_out": {"queued", "skipped"},
    "queued": {"tailoring", "skipped"},
    "tailoring": {"ready_for_review", "needs_input", "failed"},
    "ready_for_review": {"awaiting_submission", "needs_input", "queued", "skipped"},
    "needs_input": {"queued", "ready_for_review", "awaiting_submission", "skipped"},
    "awaiting_submission": {"submitted", "ready_for_review", "skipped"},
    "submitted": {"responded", "interviewing", "offer", "rejected", "withdrawn"},
    "responded": {"interviewing", "offer", "rejected", "withdrawn"},
    "interviewing": {"offer", "rejected", "withdrawn"},
    "offer": {"withdrawn", "rejected"},
}
PHASE_2 = {"scheduled", "submitting", "submit_uncertain", "awaiting_verification"}


def test_the_transition_table_is_the_spec():
    assert {state: set(targets) for state, targets in pipeline.TRANSITIONS.items()} == SPEC


def test_no_phase_1_path_enters_a_phase_2_state():
    assert not PHASE_2 & set().union(*pipeline.TRANSITIONS.values())


async def _events(application_id):
    async with db_session() as db:
        return await db.scalar(
            select(func.count()).select_from(HunterApplicationEvent)
            .where(HunterApplicationEvent.application_id == application_id)
        )


@pytest.mark.asyncio
async def test_an_allowed_transition_bumps_the_version_and_writes_one_event(async_client):
    account = await make_account(async_client, "pipeline-ok")
    application_id = await make_application(account.user_id, status="discovered")
    async with db_session() as db:
        application = await db.get(HunterApplication, application_id)
        await pipeline.transition(db, application, "queued", actor="user")
        await db.commit()
    async with db_session() as db:
        row = await db.get(HunterApplication, application_id)
        assert (row.status, row.version) == ("queued", 2)
    assert await _events(application_id) == 1


@pytest.mark.asyncio
@pytest.mark.parametrize("from_status, to_status", [
    ("discovered", "submitted"), ("queued", "ready_for_review"), ("skipped", "queued"),
    ("submitted", "awaiting_submission"), ("rejected", "offer"), ("discovered", "scheduled"),
])
async def test_a_transition_outside_the_table_is_409(async_client, from_status, to_status):
    account = await make_account(async_client, "pipeline-bad")
    extra = {"submitted_at": pipeline.utcnow()} if from_status in ("submitted", "rejected") else {}
    application_id = await make_application(account.user_id, status=from_status, **extra)
    async with db_session() as db:
        application = await db.get(HunterApplication, application_id)
        with pytest.raises(Exception) as refused:
            await pipeline.transition(db, application, to_status, actor="user")
        assert getattr(refused.value, "status_code", None) == 409
        assert refused.value.detail == "invalid_transition"
    assert await _events(application_id) == 0


@pytest.mark.asyncio
async def test_a_stale_version_loses_the_compare_and_set(async_client):
    account = await make_account(async_client, "pipeline-cas")
    application_id = await make_application(account.user_id, status="discovered")
    async with db_session() as first, db_session() as second:
        winner = await first.get(HunterApplication, application_id)
        loser = await second.get(HunterApplication, application_id)
        await pipeline.transition(first, winner, "queued", actor="user")
        await first.commit()
        with pytest.raises(Exception) as conflict:
            await pipeline.transition(second, loser, "skipped", actor="user")
        assert conflict.value.status_code == 409
        assert conflict.value.detail == "version_conflict"
    async with db_session() as db:
        assert (await db.get(HunterApplication, application_id)).status == "queued"
    assert await _events(application_id) == 1


@pytest.mark.asyncio
async def test_a_client_sending_an_old_version_gets_409(async_client):
    account = await make_account(async_client, "pipeline-version")
    application_id = await make_application(account.user_id, status="discovered")
    response = await async_client.post(
        f"/api/hunter/applications/{application_id}/skip", json={"version": 7}, headers=account.headers
    )
    assert response.status_code == 409
    assert response.json()["detail"] == "version_conflict"
    ok = await async_client.post(
        f"/api/hunter/applications/{application_id}/skip", json={"version": 1}, headers=account.headers
    )
    assert ok.status_code == 200 and ok.json()["application"]["status"] == "skipped"


def test_event_details_keep_only_allowlisted_keys():
    cleaned = pipeline._clean({"rewrite_level": 2, "answer_value": "secret", "jd_text": "x" * 100, "via": "paste"})
    assert cleaned == {"rewrite_level": 2, "via": "paste"}
