"""The Hunter profile: identity for forms, apply mode, pace and rewrite level."""

from decimal import Decimal
from typing import Optional

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from server.models.hunter import HunterProfile
from server.models.user import User
from server.schemas.hunter import LinkItem, ProfileIn, ProfileOut, SkillItem
from server.services.hunter import catalog
from server.services.hunter.budget import ceiling_usd
from server.services.hunter.common import PHASE_UNAVAILABLE, conflict, unprocessable

# What Phase 1 can run. The automatic modes need the Phase-2 worker, so setting
# one is refused with 409 `phase_unavailable` and the UI shows them disabled.
SETTABLE_MODES = ("copilot", "review_each", "review_documents", "paused")
AUTO_MODES = frozenset({"auto_strong", "auto_all"})


async def find(db: AsyncSession, user_id) -> Optional[HunterProfile]:
    """The user's profile, or None. Never creates one."""
    return (
        await db.execute(select(HunterProfile).where(HunterProfile.user_id == user_id))
    ).scalar_one_or_none()


async def get_or_create(db: AsyncSession, user: User) -> HunterProfile:
    """The profile, created on first use. Two first requests racing both try
    the insert; the unique `user_id` refuses the second inside its savepoint,
    and that one reads the winner's row instead of failing."""
    profile = await find(db, user.id)
    if profile is not None:
        return profile
    try:
        async with db.begin_nested():
            profile = HunterProfile(
                user_id=user.id, contact_email=user.email, regions=[], skills_inventory=[], links=[]
            )
            db.add(profile)
    except IntegrityError:
        profile = await find(db, user.id)
        if profile is None:
            raise
        return profile
    await db.commit()
    return profile


def to_out(profile: HunterProfile) -> ProfileOut:
    return ProfileOut(
        legal_first_name=profile.legal_first_name,
        legal_middle_name=profile.legal_middle_name,
        legal_last_name=profile.legal_last_name,
        preferred_name=profile.preferred_name,
        contact_email=profile.contact_email,
        phone_e164=profile.phone_e164,
        city=profile.city,
        region=profile.region,
        postal_code=profile.postal_code,
        country=profile.country,
        links=[LinkItem(**link) for link in profile.links or []],
        current_employer=profile.current_employer,
        current_title=profile.current_title,
        apply_mode=profile.apply_mode,
        auto_min_fit_score=profile.auto_min_fit_score,
        default_rewrite_level=profile.default_rewrite_level,
        cover_letter_mode=profile.cover_letter_mode,
        pace_max_per_day=profile.pace_max_per_day,
        pace_min_interval_minutes=profile.pace_min_interval_minutes,
        pace_active_start_min=profile.pace_active_start_min,
        pace_active_end_min=profile.pace_active_end_min,
        pace_timezone=profile.pace_timezone,
        pace_active_days=profile.pace_active_days,
        per_company_cap_30d=profile.per_company_cap_30d,
        max_open_per_company=profile.max_open_per_company,
        max_ready_backlog=profile.max_ready_backlog,
        ai_daily_budget_usd=Decimal(profile.ai_daily_budget_usd or 0),
        ai_daily_budget_ceiling_usd=ceiling_usd(),
        ghost_after_days=profile.ghost_after_days,
        regions=list(profile.regions or []),
        skills_inventory=[SkillItem(**item) for item in profile.skills_inventory or []],
        use_plus_alias=bool(profile.use_plus_alias),
        paused_at=profile.paused_at,
        paused_reason=profile.paused_reason,
        available_modes=list(SETTABLE_MODES),
    )


def refuse_auto_mode(mode) -> None:
    if mode in AUTO_MODES:
        raise conflict(PHASE_UNAVAILABLE)


async def update(db: AsyncSession, user: User, data: ProfileIn) -> ProfileOut:
    profile = await get_or_create(db, user)
    fields = data.model_dump(exclude_unset=True, mode="json")
    refuse_auto_mode(fields.get("apply_mode"))
    if "ai_daily_budget_usd" in fields:
        budget = Decimal(str(fields["ai_daily_budget_usd"]))
        if budget > ceiling_usd():
            raise unprocessable("ai_budget_above_ceiling")
        fields["ai_daily_budget_usd"] = budget
    start = fields.get("pace_active_start_min", profile.pace_active_start_min)
    end = fields.get("pace_active_end_min", profile.pace_active_end_min)
    if start >= end:
        raise unprocessable("pace_window_empty")
    if "regions" in fields:
        fields["regions"] = catalog.normalise_regions(fields["regions"] or [])
    if fields.get("contact_email") is None:
        fields.pop("contact_email", None)
    # `paused_at` is not among the fields: a pause the account lifecycle set
    # (`account_inactive`) is not the user's to clear.
    for name, value in fields.items():
        setattr(profile, name, value)
    await db.commit()
    return to_out(profile)
