"""Tests for Hunter Metrics and Funnel Analytics (R25)."""
from contextlib import asynccontextmanager
from datetime import datetime, timedelta, timezone
import uuid
import pytest

from server.db.database import get_db
from server.main import app
from server.models.hunter.application import Application, ApplicationEvent
from server.models.hunter.posting import Posting
from server.models.hunter.profile import Profile
from server.services.hunter.metrics import get_user_metrics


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
async def test_get_user_metrics_funnel_and_breakdowns(async_client):
    """Verify funnel aggregation, ghosted derivation, and breakdowns (R25)."""
    user_id = uuid.uuid4()
    now = datetime.now(timezone.utc)

    async with _test_db() as db:
        # Profile with ghost_after_days=30
        profile = Profile(
            id=uuid.uuid4(),
            user_id=user_id,
            contact_email="metrics@example.com",
            ghost_after_days=30,
        )
        db.add(profile)

        # 1. App 1: Submitted -> Responded -> Interviewing
        post1 = Posting(
            id=uuid.uuid4(),
            user_id=user_id,
            canonical_key=f"url:{uuid.uuid4().hex}",
            source="link_intake",
            title="Senior Engineer",
            company="Company A",
        )
        db.add(post1)
        app1 = Application(
            id=uuid.uuid4(),
            user_id=user_id,
            posting_id=post1.id,
            status="interviewing",
            apply_mode_at_decision="copilot",
            rewrite_level=2,
            submitted_at=now - timedelta(days=10),
            responded_at=now - timedelta(days=5),
            interviewing_at=now - timedelta(days=2),
        )
        db.add(app1)

        db.add(ApplicationEvent(
            application_id=app1.id,
            user_id=user_id,
            event_type="ready_for_review",
            to_status="ready_for_review",
            actor="user",
            created_at=now - timedelta(days=11),
        ))
        db.add(ApplicationEvent(
            application_id=app1.id,
            user_id=user_id,
            event_type="submitted",
            to_status="submitted",
            actor="user",
            created_at=now - timedelta(days=10),
        ))
        db.add(ApplicationEvent(
            application_id=app1.id,
            user_id=user_id,
            event_type="responded",
            to_status="responded",
            actor="user",
            created_at=now - timedelta(days=5),
        ))
        db.add(ApplicationEvent(
            application_id=app1.id,
            user_id=user_id,
            event_type="interviewing",
            to_status="interviewing",
            actor="user",
            created_at=now - timedelta(days=2),
        ))

        # 2. App 2: Submitted -> Rejected
        post2 = Posting(
            id=uuid.uuid4(),
            user_id=user_id,
            canonical_key=f"url:{uuid.uuid4().hex}",
            source="board_search",
            title="Backend Lead",
            company="Company B",
        )
        db.add(post2)
        app2 = Application(
            id=uuid.uuid4(),
            user_id=user_id,
            posting_id=post2.id,
            status="rejected",
            apply_mode_at_decision="review_each",
            rewrite_level=1,
            submitted_at=now - timedelta(days=8),
            rejected_at=now - timedelta(days=3),
        )
        db.add(app2)

        db.add(ApplicationEvent(
            application_id=app2.id,
            user_id=user_id,
            event_type="ready_for_review",
            to_status="ready_for_review",
            actor="user",
            created_at=now - timedelta(days=9),
        ))
        db.add(ApplicationEvent(
            application_id=app2.id,
            user_id=user_id,
            event_type="submitted",
            to_status="submitted",
            actor="user",
            created_at=now - timedelta(days=8),
        ))
        db.add(ApplicationEvent(
            application_id=app2.id,
            user_id=user_id,
            event_type="rejected",
            to_status="rejected",
            actor="user",
            created_at=now - timedelta(days=3),
        ))

        # 3. App 3: Ghosted (submitted 40 days ago, no response)
        post3 = Posting(
            id=uuid.uuid4(),
            user_id=user_id,
            canonical_key=f"url:{uuid.uuid4().hex}",
            source="link_intake",
            title="Staff Engineer",
            company="Company C",
        )
        db.add(post3)
        app3 = Application(
            id=uuid.uuid4(),
            user_id=user_id,
            posting_id=post3.id,
            status="submitted",
            apply_mode_at_decision="copilot",
            rewrite_level=1,
            submitted_at=now - timedelta(days=40),
        )
        db.add(app3)

        await db.commit()

        # Query metrics for 60 days
        metrics = await get_user_metrics(db, user_id=user_id, days=60)

        funnel = metrics["funnel"]
        assert funnel["tailored"] >= 2
        assert funnel["submitted"] >= 2
        assert funnel["responded"] == 1
        assert funnel["interviewing"] == 1
        assert funnel["rejected"] == 1
        assert funnel["ghosted"] == 1  # App 3 derived as ghosted!

        # Check breakdowns exist
        breakdowns = metrics["breakdowns"]
        assert "copilot" in breakdowns["by_apply_mode"]
        assert "by_rewrite_level" in breakdowns
        assert "by_source" in breakdowns
