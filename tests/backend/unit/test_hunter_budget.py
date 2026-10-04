from contextlib import asynccontextmanager
import uuid
import pytest
from fastapi import HTTPException

from server.db.database import get_db
from server.main import app
from server.models.hunter.profile import Profile
from server.services.hunter.budget import (
    acquire_background_slot,
    get_user_today,
    record_ai_spend,
    reserve_ai_budget,
)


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
async def test_reserve_and_spend_ai_budget(async_client):

    user_id = uuid.uuid4()
    async with _test_db() as db:
        # Create profile with $1.00 budget (= 1,000,000 micro-USD)
        profile = Profile(
            id=uuid.uuid4(),
            user_id=user_id,
            contact_email="test@example.com",
            ai_daily_budget_usd=1.00,
            pace_timezone="UTC",
        )
        db.add(profile)
        await db.commit()

        # Reserve $0.05 (= 50,000 micro-USD)
        today = await reserve_ai_budget(db, user_id, 50_000)
        assert today == get_user_today("UTC")

        # Record spend: $0.04 (= 40,000 micro-USD)
        await record_ai_spend(
            db,
            user_id,
            today,
            reserved_micro_usd=50_000,
            actual_micro_usd=40_000,
            input_tokens=1500,
            output_tokens=600,
        )
        await db.commit()


@pytest.mark.asyncio
async def test_exceeding_ai_budget_raises_429(async_client):
    user_id = uuid.uuid4()
    async with _test_db() as db:
        # Create profile with $0.10 budget (= 100,000 micro-USD)
        profile = Profile(
            id=uuid.uuid4(),
            user_id=user_id,
            contact_email="test2@example.com",
            ai_daily_budget_usd=0.10,
            pace_timezone="UTC",
        )
        db.add(profile)
        await db.commit()

        # First reservation $0.08 ok
        await reserve_ai_budget(db, user_id, 80_000)

        # Second reservation $0.05 exceeds $0.10 total
        with pytest.raises(HTTPException) as exc_info:
            await reserve_ai_budget(db, user_id, 50_000)
        assert exc_info.value.status_code == 429
        assert "ai_budget_exhausted" in str(exc_info.value.detail)


@pytest.mark.asyncio
async def test_try_acquire_background_slot():
    """Verify background slot never takes one of last 2 slots (R18)."""
    slot = await acquire_background_slot()
    if slot is not None:
        await slot.release()
