"""R1, R2, R3, R5: Queued job skipping and bulk skip endpoint."""

import uuid
import pytest
from sqlalchemy import select, update

from server.models.hunter import HunterApplication, HunterApplicationEvent
from server.services.hunter import applications as applications_service
from server.services.hunter import pipeline
from tests.backend.hunter_helpers import db_session, make_account, make_application


@pytest.mark.asyncio
async def test_queued_allowed_moves_and_actions(async_client):
    account = await make_account(async_client, "queued-allowed")
    app_id = await make_application(account.user_id, status="queued")
    async with db_session() as db:
        app = await db.get(HunterApplication, app_id)
        moves = applications_service.allowed_moves(app)
        actions = applications_service.allowed_actions(app)
        assert "skipped" in moves
        assert "skip" in actions


@pytest.mark.asyncio
async def test_queued_single_skip_and_undo(async_client):
    account = await make_account(async_client, "queued-skip-undo")
    app_id = await make_application(account.user_id, status="queued")

    # Single skip via POST /skip
    res = await async_client.post(
        f"/api/hunter/applications/{app_id}/skip",
        json={"reason": "Not interested"},
        headers=account.headers,
    )
    assert res.status_code == 200, res.text
    data = res.json()
    assert data["application"]["status"] == "skipped"
    assert data["notes"] == "Not interested"

    # Undo
    version = data["application"]["version"]
    res_undo = await async_client.post(
        f"/api/hunter/applications/{app_id}/undo",
        json={"version": version},
        headers=account.headers,
    )
    assert res_undo.status_code == 200, res_undo.text
    undo_data = res_undo.json()
    assert undo_data["application"]["status"] == "queued"


@pytest.mark.asyncio
async def test_queued_move_to_skipped(async_client):
    account = await make_account(async_client, "queued-move")
    app_id = await make_application(account.user_id, status="queued")

    res = await async_client.post(
        f"/api/hunter/applications/{app_id}/move",
        json={"to": "skipped", "version": 1},
        headers=account.headers,
    )
    assert res.status_code == 200, res.text
    assert res.json()["application"]["status"] == "skipped"


@pytest.mark.asyncio
async def test_bulk_skip_success(async_client):
    account = await make_account(async_client, "bulk-skip-ok")
    app_id_1 = await make_application(account.user_id, status="queued", title="Job 1")
    app_id_2 = await make_application(account.user_id, status="discovered", title="Job 2")

    res = await async_client.post(
        "/api/hunter/applications/bulk-skip",
        json={"application_ids": [str(app_id_1), str(app_id_2)], "reason": "Batch skip"},
        headers=account.headers,
    )
    assert res.status_code == 200, res.text
    data = res.json()
    assert data["count"] == 2
    assert set(data["skipped_ids"]) == {str(app_id_1), str(app_id_2)}

    async with db_session() as db:
        app1 = await db.get(HunterApplication, app_id_1)
        app2 = await db.get(HunterApplication, app_id_2)
        assert app1.status == "skipped"
        assert app2.status == "skipped"
        assert app1.notes == "Batch skip"
        assert app2.notes == "Batch skip"

        # Check ledger events
        events = (
            await db.scalars(
                select(HunterApplicationEvent).where(
                    HunterApplicationEvent.application_id.in_([app_id_1, app_id_2]),
                    HunterApplicationEvent.event_type == "transition",
                )
            )
        ).all()
        assert len(events) >= 2
        for ev in events:
            assert ev.to_status == "skipped"
            assert ev.reason_code == "user_skipped"
            assert ev.details.get("via") == "skip"


@pytest.mark.asyncio
async def test_bulk_skip_ignores_non_skippable_and_unowned(async_client):
    account1 = await make_account(async_client, "bulk-skip-owner")
    account2 = await make_account(async_client, "bulk-skip-other")

    skippable_id = await make_application(account1.user_id, status="queued")
    tailoring_id = await make_application(account1.user_id, status="tailoring")
    other_user_id = await make_application(account2.user_id, status="queued")
    non_existent_id = str(uuid.uuid4())

    res = await async_client.post(
        "/api/hunter/applications/bulk-skip",
        json={"application_ids": [str(skippable_id), str(tailoring_id), str(other_user_id), non_existent_id]},
        headers=account1.headers,
    )
    assert res.status_code == 200, res.text
    data = res.json()
    assert data["count"] == 1
    assert data["skipped_ids"] == [str(skippable_id)]

    async with db_session() as db:
        app1 = await db.get(HunterApplication, skippable_id)
        app2 = await db.get(HunterApplication, tailoring_id)
        app3 = await db.get(HunterApplication, other_user_id)
        assert app1.status == "skipped"
        assert app2.status == "tailoring"  # unchanged
        assert app3.status == "queued"     # unchanged


@pytest.mark.asyncio
async def test_bulk_skip_keeps_the_other_rows_when_one_races(async_client, monkeypatch):
    account = await make_account(async_client, "bulk-skip-race")
    first = await make_application(account.user_id, status="queued", title="Job 1")
    raced = await make_application(account.user_id, status="queued", title="Job 2")
    last = await make_application(account.user_id, status="discovered", title="Job 3")
    real_transition = pipeline.transition

    async def racing_transition(db, application, *args, **kwargs):
        if application.id == raced:
            # Another writer bumps the row after bulk_skip read it, so the
            # compare-and-set misses and pipeline.transition raises 409.
            await db.execute(
                update(HunterApplication)
                .where(HunterApplication.id == raced)
                .values(version=HunterApplication.version + 1)
                .execution_options(synchronize_session=False)
            )
            await db.commit()
        return await real_transition(db, application, *args, **kwargs)

    monkeypatch.setattr(pipeline, "transition", racing_transition)
    res = await async_client.post(
        "/api/hunter/applications/bulk-skip",
        json={"application_ids": [str(first), str(raced), str(last)]},
        headers=account.headers,
    )
    assert res.status_code == 200, res.text
    assert set(res.json()["skipped_ids"]) == {str(first), str(last)}
    async with db_session() as db:
        assert (await db.get(HunterApplication, first)).status == "skipped"
        assert (await db.get(HunterApplication, raced)).status == "queued"
        assert (await db.get(HunterApplication, last)).status == "skipped"


@pytest.mark.asyncio
async def test_bulk_skip_validation(async_client):
    account = await make_account(async_client, "bulk-skip-val")

    # Empty application_ids
    res_empty = await async_client.post(
        "/api/hunter/applications/bulk-skip",
        json={"application_ids": []},
        headers=account.headers,
    )
    assert res_empty.status_code == 422

    # More than 100 application_ids
    too_many = [str(uuid.uuid4()) for _ in range(101)]
    res_too_many = await async_client.post(
        "/api/hunter/applications/bulk-skip",
        json={"application_ids": too_many},
        headers=account.headers,
    )
    assert res_too_many.status_code == 422


@pytest.mark.asyncio
async def test_bulk_skip_auth(async_client):
    res_no_auth = await async_client.post(
        "/api/hunter/applications/bulk-skip",
        json={"application_ids": [str(uuid.uuid4())]},
    )
    assert res_no_auth.status_code == 401
