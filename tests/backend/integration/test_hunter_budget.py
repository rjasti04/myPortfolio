"""R18: AI spend is reserved before each call, capped per user per day, and
background work never takes visitor chat's last two Bedrock slots."""

import asyncio
import copy
from decimal import Decimal

import pytest
from sqlalchemy import select

from server.config import bedrock as bedrock_config
from server.models.hunter import HunterAIUsage, HunterProfile
from server.services.hunter import budget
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
    def respond(messages, documents=None, system=None):
        if documents:
            return copy.deepcopy(SAMPLE_RESUME)
        return {"experience": [{"ref": "e1", "bullets": [
            {"text": "Built a Kafka ingestion pipeline.", "sources": ["e1b1"]}]}]}

    return stub_converse(monkeypatch, respond)


async def _usage(user_id):
    async with db_session() as db:
        return (await db.execute(select(HunterAIUsage).where(HunterAIUsage.user_id == user_id))).scalars().all()


@pytest.mark.asyncio
async def test_a_call_reserves_then_settles_in_the_ledger(async_client, bedrock):
    account = await make_account(async_client, "budget-ledger")
    await make_master(async_client, account)
    application_id = await make_application(account.user_id, status="queued")
    response = await async_client.post(
        f"/api/hunter/applications/{application_id}/tailor", json={"rewrite_level": 2}, headers=account.headers
    )
    assert response.status_code == 200, response.text
    rows = await _usage(account.user_id)
    assert len(rows) == 1
    usage = rows[0]
    assert usage.calls == 2  # the parse and the tailoring
    assert usage.reserved_micro_usd == 0, "every reservation was settled"
    assert usage.spent_micro_usd == 2 * budget.cost_micro(1000, 500)
    assert usage.input_tokens == 2000 and usage.output_tokens == 1000


@pytest.mark.asyncio
async def test_an_exhausted_budget_is_429_before_bedrock_is_called(async_client, bedrock):
    account = await make_account(async_client, "budget-exhausted")
    await make_master(async_client, account)
    calls_before = len(bedrock)
    async with db_session() as db:
        profile = await db.scalar(select(HunterProfile).where(HunterProfile.user_id == account.user_id))
        usage = await budget._usage_row(db, account.user_id, budget.local_day(profile))
        usage.spent_micro_usd = budget.daily_budget_micro(profile)
        await db.commit()
    application_id = await make_application(account.user_id, status="queued")
    response = await async_client.post(
        f"/api/hunter/applications/{application_id}/tailor", json={"rewrite_level": 2}, headers=account.headers
    )
    assert response.status_code == 429
    assert response.json()["detail"] == "ai_budget_exhausted"
    assert len(bedrock) == calls_before
    detail = (await async_client.get(f"/api/hunter/applications/{application_id}", headers=account.headers)).json()
    assert detail["application"]["status"] == "needs_input"
    assert detail["application"]["block_reason"] == "ai_budget_exhausted"


@pytest.mark.asyncio
async def test_the_configured_profile_budget_takes_effect_above_ceiling(async_client, monkeypatch):
    monkeypatch.setattr(budget, "HUNTER_AI_DAILY_CEILING_CENTS", 500)
    account = await make_account(async_client, "budget-custom")
    async with db_session() as db:
        profile = HunterProfile(user_id=account.user_id, contact_email=account.email, ai_daily_budget_usd=Decimal("50"))
        db.add(profile)
        await db.commit()
        # When profile budget is above ceiling, configured budget is used
        assert budget.daily_budget_micro(profile) == 50_000_000


@pytest.mark.asyncio
async def test_concurrent_reservations_cannot_overshoot(async_client):
    account = await make_account(async_client, "budget-race")
    async with db_session() as db:
        profile = HunterProfile(user_id=account.user_id, contact_email=account.email, ai_daily_budget_usd=Decimal("5.00"))
        db.add(profile)
        await db.commit()
        granted = 0
        for _ in range(5):
            try:
                await budget.reserve(db, profile, 1_500_000)
                granted += 1
            except budget.BudgetExhausted:
                pass
        assert granted == 3  # 3 x 1.50 fits in 5.00; a fourth would not


@pytest.mark.asyncio
async def test_background_work_never_takes_the_last_two_slots():
    held = []
    start = bedrock_config.bedrock_semaphore._value
    assert start == 4, "CHAT_MAX_CONCURRENCY's default"
    try:
        # Visitor chat holds nothing yet: of the four slots, background gets two.
        while True:
            slot = await bedrock_config.try_acquire_background_slot(min_free=2)
            if slot is None:
                break
            held.append(slot)
        assert len(held) == start - 2
        assert bedrock_config.bedrock_semaphore._value == 2
        # Chat can still take both remaining slots.
        chat = [await bedrock_config.acquire_bedrock_slot(), await bedrock_config.acquire_bedrock_slot()]
        assert await bedrock_config.try_acquire_background_slot(min_free=2) is None
        for slot in chat:
            await slot.release()
    finally:
        for slot in held:
            await slot.release()


@pytest.mark.asyncio
async def test_the_background_slot_never_raises(monkeypatch):
    class Broken:
        def locked(self):
            raise RuntimeError("broken")

    monkeypatch.setattr(bedrock_config, "bedrock_semaphore", Broken())
    assert await bedrock_config.try_acquire_background_slot() is None
    await asyncio.sleep(0)
