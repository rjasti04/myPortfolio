"""R108: the retargeting report - generated lazily once a period, dismissing a
suggestion, and only ever the caller's own."""

import uuid
from datetime import timedelta

import pytest
from sqlalchemy import func, select, update

from server.config import settings
from server.models.hunter import HunterApplication, HunterPosting, HunterRetargetReport, HunterSearch
from server.services.hunter import retarget
from server.services.hunter.common import utcnow
from tests.backend.hunter_helpers import db_session, make_account, make_application

pytestmark = pytest.mark.asyncio


def _freeze(monkeypatch, moment):
    monkeypatch.setattr(retarget, "utcnow", lambda: moment)


async def _report(async_client, account):
    response = await async_client.get("/api/hunter/insights/retargeting", headers=account.headers)
    assert response.status_code == 200, response.text
    return response.json()


async def _count(user_id) -> int:
    async with db_session() as db:
        return await db.scalar(select(func.count()).where(HunterRetargetReport.user_id == user_id))


async def test_a_report_is_generated_once_a_period(async_client, monkeypatch):
    account = await make_account(async_client, "retarget-due")
    start = utcnow() + timedelta(minutes=1)
    period = timedelta(days=settings.HUNTER_RETARGET_PERIOD_DAYS)
    _freeze(monkeypatch, start)
    first = await _report(async_client, account)
    assert first["period_end"].startswith(start.isoformat()[:19])
    assert first["period_start"].startswith((start - period).isoformat()[:19])
    # Nothing was submitted, so the one rule that fires is low volume.
    assert [item["id"] for item in first["suggestions"]] == ["low_volume:all"]
    assert first["suggestions"][0]["evidence"] == {"submitted": 0}

    _freeze(monkeypatch, start + period - timedelta(seconds=1))
    assert (await _report(async_client, account))["id"] == first["id"]
    assert await _count(account.user_id) == 1

    _freeze(monkeypatch, start + period)
    second = await _report(async_client, account)
    assert second["id"] != first["id"]
    assert await _count(account.user_id) == 2
    _freeze(monkeypatch, start + period + timedelta(days=1))
    assert (await _report(async_client, account))["id"] == second["id"]


async def test_the_report_reads_the_users_own_period(async_client, monkeypatch):
    account = await make_account(async_client, "retarget-rules")
    other = await make_account(async_client, "retarget-rules-other")
    now = utcnow() + timedelta(minutes=1)
    _freeze(monkeypatch, now)
    search_id = uuid.uuid4()
    async with db_session() as db:
        db.add(HunterSearch(id=search_id, user_id=account.user_id, name="Backend", criteria={"hide_ghost": False}))
        await db.commit()
    for index in range(8):
        await make_application(
            account.user_id, status="submitted", search_id=search_id, external_id=str(index), source="board",
            submitted_at=now - timedelta(days=1),
        )
    # Outside the period (and pasted, so not discovered), and someone else's: neither counts.
    await make_application(account.user_id, status="submitted", search_id=search_id,
                           submitted_at=now - timedelta(days=30), responded_at=now)
    for _ in range(3):
        await make_application(other.user_id, status="submitted", submitted_at=now - timedelta(days=1))
    async with db_session() as db:
        await db.execute(update(HunterPosting).where(HunterPosting.user_id == account.user_id).values(ghost_score=90))
        await db.commit()

    body = await _report(async_client, account)
    by_id = {item["id"]: item for item in body["suggestions"]}
    assert list(by_id) == [f"search_no_response:{search_id}", f"ghosting:{search_id}"]
    assert by_id[f"search_no_response:{search_id}"]["evidence"] == {"submitted": 8, "responded": 0}
    assert by_id[f"search_no_response:{search_id}"]["action"] == {
        "kind": "edit_search", "target_id": str(search_id), "value": None,
    }
    assert by_id[f"ghosting:{search_id}"]["evidence"] == {"discovered": 8, "ghost_suspected": 8}
    async with db_session() as db:
        assert await db.scalar(
            select(func.count()).where(HunterApplication.user_id == other.user_id)
        ) == 3


async def test_dismissing_keeps_a_suggestion_out_of_that_report(async_client):
    account = await make_account(async_client, "retarget-dismiss")
    report = await _report(async_client, account)
    url = f"/api/hunter/insights/retargeting/{report['id']}/dismiss"
    response = await async_client.post(url, json={"suggestion_id": "low_volume:all"}, headers=account.headers)
    assert response.status_code == 200, response.text
    assert response.json()["suggestions"] == [] and response.json()["dismissed_count"] == 1
    # Idempotent, and it sticks.
    again = await async_client.post(url, json={"suggestion_id": "low_volume:all"}, headers=account.headers)
    assert again.status_code == 200 and again.json()["dismissed_count"] == 1
    reread = await _report(async_client, account)
    assert reread["id"] == report["id"] and reread["suggestions"] == []
    unknown = await async_client.post(url, json={"suggestion_id": "ghosting:nope"}, headers=account.headers)
    assert unknown.status_code == 404
    assert (await async_client.post(url, json={"suggestion_id": ""}, headers=account.headers)).status_code == 422


async def test_another_users_report_is_404(async_client):
    account = await make_account(async_client, "retarget-owner")
    stranger = await make_account(async_client, "retarget-stranger")
    report = await _report(async_client, account)
    response = await async_client.post(
        f"/api/hunter/insights/retargeting/{report['id']}/dismiss",
        json={"suggestion_id": "low_volume:all"},
        headers=stranger.headers,
    )
    assert response.status_code == 404
    missing = await async_client.post(
        f"/api/hunter/insights/retargeting/{uuid.uuid4()}/dismiss",
        json={"suggestion_id": "low_volume:all"},
        headers=account.headers,
    )
    assert missing.status_code == 404
    # The stranger's own report is a separate row, untouched by the attempt.
    assert (await _report(async_client, stranger))["id"] != report["id"]
    assert (await _report(async_client, account))["dismissed_count"] == 0
