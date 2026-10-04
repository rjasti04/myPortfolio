"""Tests for Hunter Lifecycle Hooks (R7)."""
from contextlib import asynccontextmanager
from datetime import datetime, timezone
import uuid
import pytest
from sqlalchemy import select

from server.db.database import get_db
from server.main import app
from server.models.hunter.application import Application, ApplicationEvent
from server.models.hunter.posting import Posting
from server.models.hunter.profile import Profile
from server.services.hunter.lifecycle import handle_user_inactivated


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
async def test_handle_user_inactivated_pauses_profile_and_unschedules(async_client):
    """Deactivation pauses profile and reverts scheduled applications (R7)."""
    user_id = uuid.uuid4()
    post_id = uuid.uuid4()
    app_id = uuid.uuid4()

    async with _test_db() as db:
        # Profile initially active
        profile = Profile(
            id=uuid.uuid4(),
            user_id=user_id,
            contact_email="test@example.com",
            apply_mode="review_each",
        )
        db.add(profile)

        posting = Posting(
            id=post_id,
            user_id=user_id,
            canonical_key=f"url:{uuid.uuid4().hex}",
            source="test",
            title="Software Engineer",
            company="Acme Corp",
        )
        db.add(posting)

        # Scheduled application
        app_obj = Application(
            id=app_id,
            user_id=user_id,
            posting_id=post_id,
            status="scheduled",
            version=1,
            scheduled_at=datetime.now(timezone.utc),
            approved_snapshot_sha256="a" * 64,
        )
        db.add(app_obj)
        await db.commit()

        # Execute inactivation hook
        await handle_user_inactivated(db, user_id, reason="account_deleted")
        await db.commit()

        # 1. Profile paused
        await db.refresh(profile)
        assert profile.paused_at is not None
        assert profile.paused_reason == "account_deleted"

        # 2. Application unscheduled and reverted
        await db.refresh(app_obj)
        assert app_obj.status == "ready_for_review"
        assert app_obj.scheduled_at is None
        assert app_obj.block_reason == "account_deleted"
        assert app_obj.version == 2

        # 3. Event written
        ev_stmt = select(ApplicationEvent).where(
            ApplicationEvent.application_id == app_id,
            ApplicationEvent.event_type == "ready_for_review",
        )
        ev_res = await db.execute(ev_stmt)
        event = ev_res.scalar_one()
        assert event.from_status == "scheduled"
        assert event.actor == "system"
        assert event.reason_code == "account_deleted"
