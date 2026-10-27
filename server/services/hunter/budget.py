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

A user with their own Bedrock API key active (ADR-030, `ai_keys`) skips the
ledger entirely - their key bills their account - but still takes a slot, and
the call's usage is counted on the key's row instead.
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
from server.services.bedrock_service import BedrockKeyError, BedrockTarget
from server.services.hunter import ai_keys
from server.services.hunter.common import (
    AI_BUDGET_EXHAUSTED,
    AI_BUSY,
    AI_KEY_NO_DOCUMENTS,
    AI_KEY_THROTTLED,
    coded,
    dialect_insert,
    too_many,
    utcnow,
)

logger = structlog.get_logger(__name__)

MICRO = 1_000_000
# Characters per token for the estimate: conservative for English prose, so
# the reservation errs high.
CHARS_PER_TOKEN = 3


class BudgetExhausted(Exception):
    pass


class SlotUnavailable(Exception):
    pass


# Every refusal a metered call can end in before (or instead of) an answer.
# `ai_keys.AIKeyFailed` carries its own `ai_key_*` code.
REFUSED = (BudgetExhausted, SlotUnavailable, ai_keys.AIKeyFailed)


def ceiling_usd() -> Decimal:
    return Decimal(HUNTER_AI_DAILY_CEILING_CENTS) / 100


def daily_budget_micro(profile: HunterProfile) -> int:
    budget = max(Decimal(profile.ai_daily_budget_usd or 5), ceiling_usd())
    return int(budget * MICRO)


def cost_micro(input_tokens: int, output_tokens: int) -> int:
    return (
        input_tokens * HUNTER_AI_INPUT_MICRO_USD_PER_1K + output_tokens * HUNTER_AI_OUTPUT_MICRO_USD_PER_1K
    ) // 1000


DEFAULT_OUTPUT_TOKENS = {
    "parse": 8192,
    "tailor": 8192,
}
SYSTEM_TOKEN_CEILING = 8192
OWN_KEY_TOKEN_CEILING = 32000
MIN_TOKEN_FLOOR = 1000


def effective_max_tokens(profile: Optional[HunterProfile], kind: str, own_key_active: bool) -> int:
    """The output token ceiling for a parse or tailor Bedrock call (ADR-031).

    Returns 8192 by default (native model capacity), or clamped up to 32000 on an own key.
    """
    default = DEFAULT_OUTPUT_TOKENS.get(kind, 8192)
    if profile is None:
        return default
    stored = getattr(profile, f"{kind}_max_tokens", None)
    if stored is None:
        return default
    ceiling = OWN_KEY_TOKEN_CEILING if own_key_active else SYSTEM_TOKEN_CEILING
    return max(MIN_TOKEN_FLOOR, min(int(stored), ceiling))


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


async def reserve(db: AsyncSession, profile: HunterProfile, estimate: int, *, bypass_cap: bool = True) -> Reservation:
    """Hold `estimate` micro-dollars of today's budget for telemetry tracking."""
    row = await _usage_row(db, profile.user_id, local_day(profile))
    claimed = await db.execute(
        update(HunterAIUsage)
        .where(HunterAIUsage.id == row.id)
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
    call: Callable[[Optional[BedrockTarget]], Awaitable],
    *,
    needs_documents: bool = False,
    bypass_cap: bool = False,
):
    """Reserve, take a background slot, run `call`, settle.

    `call(target)` returns a `ConverseJSONResult` and must forward `target` to
    `converse_json`. With the System key (`target` None): BudgetExhausted when
    today's budget cannot cover the estimate; SlotUnavailable when visitor chat
    needs the remaining slots. Either way Bedrock was not called.

    With the user's own key active: no reservation and no spend on the ledger,
    usage counted on the key's row, and every failure AWS pins on the key is
    `ai_keys.AIKeyFailed` with its code - never a retry on the System key.
    `needs_documents` refuses, before Bedrock, a key whose model cannot read
    the attached file.
    """
    target = await ai_keys.active_target(db, profile.user_id)
    if target is not None:
        return await _run_on_user_key(db, target, call, needs_documents)
    reservation = await reserve(db, profile, estimate, bypass_cap=bypass_cap)
    slot = await try_acquire_background_slot(min_free=2)
    if slot is None:
        await settle(db, reservation)
        raise SlotUnavailable()
    try:
        result = await call(None)
    except Exception as exc:
        await slot.release()
        # Bedrock may have billed a failed call; the estimate is the honest
        # upper bound, so it is recorded as spent rather than dropped. A
        # multi-call run that failed partway adds the calls that returned.
        metered_in, metered_out = _metered(exc)
        estimated_in, estimated_out = _estimate_tokens(estimate)
        await settle(db, reservation, metered_in + estimated_in, metered_out + estimated_out)
        raise
    await slot.release()
    await settle(db, reservation, result.input_tokens, result.output_tokens)
    return result


async def _run_on_user_key(db: AsyncSession, target: BedrockTarget, call, needs_documents: bool):
    if needs_documents and not target.reads_documents:
        await ai_keys.record_error(db, target.key_id, AI_KEY_NO_DOCUMENTS)
        raise ai_keys.AIKeyFailed(AI_KEY_NO_DOCUMENTS)
    slot = await try_acquire_background_slot(min_free=2)
    if slot is None:
        raise SlotUnavailable()
    try:
        result = await call(target)
    except BedrockKeyError as exc:
        await slot.release()
        # The calls that returned before the failure, counted first: record_use
        # clears last_error, so the failure has to be the last word on the row.
        metered = _metered(exc)
        if any(metered):
            await ai_keys.record_use(db, target.key_id, *metered)
        await ai_keys.record_error(db, target.key_id, exc.code)
        raise ai_keys.AIKeyFailed(exc.code) from None
    except Exception as exc:
        await slot.release()
        # Not the key's fault, but the calls that returned were still billed to it.
        metered = _metered(exc)
        if any(metered):
            await ai_keys.record_use(db, target.key_id, *metered)
        raise
    except BaseException:
        await slot.release()
        raise
    await slot.release()
    await ai_keys.record_use(db, target.key_id, result.input_tokens, result.output_tokens)
    return result


def _metered(exc: BaseException) -> tuple[int, int]:
    """The (input, output) tokens a failed multi-call run attached to its
    exception as `metered` - the calls that did return - or (0, 0)."""
    metered = getattr(exc, "metered", None)
    if not isinstance(metered, tuple) or len(metered) != 2:
        return 0, 0
    try:
        return max(int(metered[0]), 0), max(int(metered[1]), 0)
    except (TypeError, ValueError):
        return 0, 0


def _estimate_tokens(estimate: int) -> tuple[int, int]:
    """Tokens whose cost is about `estimate`, booked as output (the dearer kind)."""
    per_token = max(HUNTER_AI_OUTPUT_MICRO_USD_PER_1K, 1)
    return 0, (estimate * 1000) // per_token


def as_http(exc: Exception):
    """The HTTP refusal a user's request answers for a refused metered call:
    429 for the budget, a busy Bedrock or a throttled own key; 502 for any
    other own-key failure."""
    if isinstance(exc, ai_keys.AIKeyFailed):
        return coded(429 if exc.code == AI_KEY_THROTTLED else 502, exc.code)
    if isinstance(exc, BudgetExhausted):
        return too_many(AI_BUDGET_EXHAUSTED)
    return too_many(AI_BUSY)
