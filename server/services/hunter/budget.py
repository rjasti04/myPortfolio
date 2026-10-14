"""Per-user daily Bedrock spend for Hunter (R18).

Every call reserves its estimated cost in `hunter.ai_usage` before it runs and
settles the actual cost afterwards. The reservation is a single conditional
UPDATE, so concurrent calls cannot jointly overshoot the budget: the database
hands the headroom out one call at a time.

The day is the user's own (their pace time zone), the budget is theirs capped
by the operator's ceiling, and a call that would exceed it is refused with 429
`ai_budget_exhausted` before Bedrock is touched.

Background work also yields to visitor chat: it runs only on a slot
`try_acquire_background_slot` grants, which never takes the last two.
"""

import uuid
from dataclasses import dataclass
from datetime import date, datetime
from decimal import Decimal
from typing import Awaitable, Callable, Optional
from zoneinfo import ZoneInfo

import structlog
from sqlalchemy import case, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from server.config.bedrock import try_acquire_background_slot
from server.config.settings import (
    HUNTER_AI_DAILY_CEILING_CENTS,
    HUNTER_AI_INPUT_MICRO_USD_PER_1K,
    HUNTER_AI_OUTPUT_MICRO_USD_PER_1K,
)
from server.models.hunter import HunterAIUsage, HunterProfile
from server.services.hunter.common import AI_BUDGET_EXHAUSTED, AI_BUSY, dialect_insert, too_many, utcnow

logger = structlog.get_logger(__name__)

MICRO = 1_000_000
# Characters per token for the estimate: conservative for English prose, so
# the reservation errs high.
CHARS_PER_TOKEN = 3


class BudgetExhausted(Exception):
    pass


class SlotUnavailable(Exception):
    pass


def ceiling_usd() -> Decimal:
    return Decimal(HUNTER_AI_DAILY_CEILING_CENTS) / 100


def daily_budget_micro(profile: HunterProfile) -> int:
    budget = min(Decimal(profile.ai_daily_budget_usd or 0), ceiling_usd())
    return int(budget * MICRO)


def cost_micro(input_tokens: int, output_tokens: int) -> int:
    return (
        input_tokens * HUNTER_AI_INPUT_MICRO_USD_PER_1K + output_tokens * HUNTER_AI_OUTPUT_MICRO_USD_PER_1K
    ) // 1000


def estimate_micro(input_chars: int, max_output_tokens: int, document_bytes: int = 0) -> int:
    """An upper-ish estimate: every output token spent, documents at ~1 token
    per 2 bytes."""
    input_tokens = input_chars // CHARS_PER_TOKEN + document_bytes // 2 + 1
    return cost_micro(input_tokens, max_output_tokens)


def local_day(profile: HunterProfile, now: Optional[datetime] = None) -> date:
    moment = now or utcnow()
    try:
        zone = ZoneInfo(profile.pace_timezone or "UTC")
    except Exception:  # noqa: BLE001 - a bad stored zone falls back to UTC
        zone = ZoneInfo("UTC")
    return moment.astimezone(zone).date()


@dataclass
class Reservation:
    usage_id: object
    estimate: int


async def _usage_row(db: AsyncSession, user_id, day: date) -> HunterAIUsage:
    """Today's ledger row, created on first use. ON CONFLICT DO NOTHING, so two
    first calls of the day cannot both insert."""
    insert = dialect_insert(db)
    await db.execute(
        insert(HunterAIUsage)
        .values(id=uuid.uuid4(), user_id=user_id, usage_date=day)
        .on_conflict_do_nothing(index_elements=["user_id", "usage_date"])
    )
    return (
        await db.execute(
            select(HunterAIUsage).where(HunterAIUsage.user_id == user_id, HunterAIUsage.usage_date == day)
        )
    ).scalar_one()


async def reserve(db: AsyncSession, profile: HunterProfile, estimate: int) -> Reservation:
    """Hold `estimate` micro-dollars of today's budget, or BudgetExhausted."""
    row = await _usage_row(db, profile.user_id, local_day(profile))
    budget = daily_budget_micro(profile)
    claimed = await db.execute(
        update(HunterAIUsage)
        .where(
            HunterAIUsage.id == row.id,
            HunterAIUsage.spent_micro_usd + HunterAIUsage.reserved_micro_usd + estimate <= budget,
        )
        .values(
            reserved_micro_usd=HunterAIUsage.reserved_micro_usd + estimate,
            calls=HunterAIUsage.calls + 1,
        )
        .execution_options(synchronize_session=False)
    )
    await db.commit()
    if claimed.rowcount != 1:
        raise BudgetExhausted()
    return Reservation(usage_id=row.id, estimate=estimate)


async def settle(db: AsyncSession, reservation: Reservation, input_tokens: int = 0, output_tokens: int = 0) -> int:
    """Release the hold and record what the call actually cost."""
    spent = cost_micro(input_tokens, output_tokens)
    held = HunterAIUsage.reserved_micro_usd
    await db.execute(
        update(HunterAIUsage)
        .where(HunterAIUsage.id == reservation.usage_id)
        .values(
            reserved_micro_usd=case((held >= reservation.estimate, held - reservation.estimate), else_=0),
            spent_micro_usd=HunterAIUsage.spent_micro_usd + spent,
            input_tokens=HunterAIUsage.input_tokens + input_tokens,
            output_tokens=HunterAIUsage.output_tokens + output_tokens,
        )
        .execution_options(synchronize_session=False)
    )
    await db.commit()
    return spent


async def run_metered(
    db: AsyncSession,
    profile: HunterProfile,
    estimate: int,
    call: Callable[[], Awaitable],
):
    """Reserve, take a background slot, run `call`, settle.

    `call` returns a `ConverseJSONResult`. BudgetExhausted when today's budget
    cannot cover the estimate; SlotUnavailable when visitor chat needs the
    remaining slots. Either way Bedrock was not called.
    """
    reservation = await reserve(db, profile, estimate)
    slot = await try_acquire_background_slot(min_free=2)
    if slot is None:
        await settle(db, reservation)
        raise SlotUnavailable()
    try:
        result = await call()
    except Exception:
        await slot.release()
        # Bedrock may have billed a failed call; the estimate is the honest
        # upper bound, so it is recorded as spent rather than dropped.
        await settle(db, reservation, *_estimate_tokens(estimate))
        raise
    await slot.release()
    await settle(db, reservation, result.input_tokens, result.output_tokens)
    return result


def _estimate_tokens(estimate: int) -> tuple[int, int]:
    """Tokens whose cost is about `estimate`, booked as output (the dearer kind)."""
    per_token = max(HUNTER_AI_OUTPUT_MICRO_USD_PER_1K, 1)
    return 0, (estimate * 1000) // per_token


def as_http(exc: Exception):
    """The 429 a user's request answers for a refused metered call."""
    if isinstance(exc, BudgetExhausted):
        return too_many(AI_BUDGET_EXHAUSTED)
    return too_many(AI_BUSY)
