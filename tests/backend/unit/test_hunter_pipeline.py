"""Tests for Hunter Application Pipeline State Machine (R16)."""
from contextlib import asynccontextmanager
import uuid
import pytest
from fastapi import HTTPException
from sqlalchemy import select

from server.db.database import get_db
from server.main import app
from server.models.hunter.application import Application, ApplicationEvent
from server.models.hunter.posting import Posting
from server.services.hunter.pipeline import transition_application


@asynccontextmanager
async def _test_db():
    gen = app.dependency_overrides[get_db]()
    session = await anext(gen)
    try:
        yield session
    finally:
        try:
            await anext(gen)
        except StopAsyncIteration:
            pass


@pytest.mark.asyncio
async def test_cas_transition_and_event_ledger(async_client):
    """Test valid CAS transition and immutable event ledger writing (R16)."""
    user_id = uuid.uuid4()
    posting_id = uuid.uuid4()
    app_id = uuid.uuid4()

    async with _test_db() as db:
        # Create posting & application in 'discovered' status, version 1
        posting = Posting(
            id=posting_id,
            user_id=user_id,
            canonical_key=f"url:{uuid.uuid4().hex}",
            source="test",
            title="Software Engineer",
            company="Acme Corp",
        )
        db.add(posting)

        application = Application(
            id=app_id,
            user_id=user_id,
            posting_id=posting_id,
            status="discovered",
            version=1,
        )
        db.add(application)
        await db.commit()

        # 1. Valid transition: discovered -> queued
        updated = await transition_application(
            db,
            application_id=app_id,
            user_id=user_id,
            from_status="discovered",
            to_status="queued",
            expected_version=1,
            actor="user",
            reason_code="user_selected",
            details={"note": "test queue"},
        )
        await db.commit()

        assert updated.status == "queued"
        assert updated.version == 2

        # 2. Check event logged
        stmt = select(ApplicationEvent).where(
            ApplicationEvent.application_id == app_id,
            ApplicationEvent.to_status == "queued",
        )
        ev_res = await db.execute(stmt)
        event = ev_res.scalar_one()
        assert event.from_status == "discovered"
        assert event.actor == "user"
        assert event.reason_code == "user_selected"
        assert event.details == {"note": "test queue"}

        # 3. CAS conflict: passing old version (1) when current is 2 -> 409
        with pytest.raises(HTTPException) as exc_info:
            await transition_application(
                db,
                application_id=app_id,
                user_id=user_id,
                from_status="queued",
                to_status="tailoring",
                expected_version=1,  # Stale!
            )
        assert exc_info.value.status_code == 409
        assert "CAS conflict" in str(exc_info.value.detail)

        # 4. Invalid state transition: queued -> submitted directly -> 409
        with pytest.raises(HTTPException) as exc_info2:
            await transition_application(
                db,
                application_id=app_id,
                user_id=user_id,
                from_status="queued",
                to_status="submitted",
                expected_version=2,
            )
        assert exc_info2.value.status_code == 409
        assert "Invalid transition" in str(exc_info2.value.detail)

        # 5. Phase-2 state rejected -> 409 phase_unavailable
        with pytest.raises(HTTPException) as exc_info3:
            await transition_application(
                db,
                application_id=app_id,
                user_id=user_id,
                from_status="ready_for_review",
                to_status="submitting",
                expected_version=2,
            )
        assert exc_info3.value.status_code == 409
        assert exc_info3.value.detail == "phase_unavailable"
