"""Hunter AI Budget and Concurrency Management Service (R18).

Enforces daily spend limits in micro-USD against user's local timezone
and manages background AI execution slots.
"""
from datetime import datetime
import uuid
import zoneinfo

from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from server.config.bedrock import try_acquire_background_slot
from server.models.hunter.ai_usage import AIUsage
from server.models.hunter.profile import Profile

# Default estimate: $0.05 = 50,000 micro-USD
DEFAULT_CALL_ESTIMATE_MICRO_USD = 50_000


def get_user_today(tz_name: str | None) -> datetime.date:
    """Get current calendar date in user's configured timezone."""
    try:
        tz = zoneinfo.ZoneInfo(tz_name) if tz_name else zoneinfo.ZoneInfo("UTC")
    except Exception:
        tz = zoneinfo.ZoneInfo("UTC")
    return datetime.now(tz).date()


async def get_or_create_usage(
    session: AsyncSession,
    user_id: uuid.UUID,
    usage_date: datetime.date,
) -> AIUsage:
    """Fetch or initialize the AIUsage row for user and date."""
    stmt = select(AIUsage).where(
        AIUsage.user_id == user_id,
        AIUsage.usage_date == usage_date,
    )
    res = await session.execute(stmt)
    usage = res.scalar_one_or_none()
    if not usage:
        usage = AIUsage(
            id=uuid.uuid4(),
            user_id=user_id,
            usage_date=usage_date,
            reserved_micro_usd=0,
            spent_micro_usd=0,
            calls=0,
            input_tokens=0,
            output_tokens=0,
        )
        session.add(usage)
        await session.flush()
    return usage


async def reserve_ai_budget(
    session: AsyncSession,
    user_id: uuid.UUID,
    estimated_micro_usd: int = DEFAULT_CALL_ESTIMATE_MICRO_USD,
) -> datetime.date:
    """Reserve estimated spend in ai_usage.

    Raises 429 ai_budget_exhausted if reserve would exceed ai_daily_budget_usd (R18).
    """
    # 1. Fetch user profile for budget and timezone
    stmt = select(Profile).where(Profile.user_id == user_id)
    res = await session.execute(stmt)
    profile = res.scalar_one_or_none()

    daily_budget_usd = float(profile.ai_daily_budget_usd) if profile and profile.ai_daily_budget_usd else 1.00
    daily_budget_micro = int(daily_budget_usd * 1_000_000)
    tz_name = profile.pace_timezone if profile else "UTC"

    today = get_user_today(tz_name)

    # 2. Get or create AiUsage
    usage = await get_or_create_usage(session, user_id, today)

    # 3. Check if budget exceeded
    current_committed = usage.spent_micro_usd + usage.reserved_micro_usd
    if current_committed + estimated_micro_usd > daily_budget_micro:
        raise HTTPException(
            status_code=429,
            detail="ai_budget_exhausted: Daily AI spend budget exceeded",
        )

    # 4. Reserve
    usage.reserved_micro_usd += estimated_micro_usd
    await session.flush()
    return today


async def record_ai_spend(
    session: AsyncSession,
    user_id: uuid.UUID,
    usage_date: datetime.date,
    reserved_micro_usd: int,
    actual_micro_usd: int,
    input_tokens: int,
    output_tokens: int,
) -> None:
    """Record actual spend and release reservation (R18)."""
    usage = await get_or_create_usage(session, user_id, usage_date)
    usage.reserved_micro_usd = max(0, usage.reserved_micro_usd - reserved_micro_usd)
    usage.spent_micro_usd += actual_micro_usd
    usage.calls += 1
    usage.input_tokens += input_tokens
    usage.output_tokens += output_tokens
    await session.flush()


async def acquire_background_slot():
    """Attempt to acquire a background Bedrock slot without starving interactive chat (R18)."""
    return await try_acquire_background_slot(min_free=2)
