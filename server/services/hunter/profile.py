"""Hunter Profile service (R2.3, R16, R25)."""
import uuid
import zoneinfo
from typing import Any, Dict
from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from server.models.hunter.profile import Profile
from server.models.user import User

VALID_APPLY_MODES = {
    "copilot",
    "review_each",
    "review_documents",
    "auto_strong",
    "auto_all",
    "paused",
}


def validate_timezone(tz_name: str) -> None:
    """Validate that the timezone string is recognized by zoneinfo."""
    if tz_name not in zoneinfo.available_timezones():
        raise ValueError(f"Invalid timezone '{tz_name}'")


async def get_or_create_profile(session: AsyncSession, user: User) -> Profile:
    """Get existing profile for user, or create initial default profile."""
    stmt = select(Profile).where(Profile.user_id == user.id)
    result = await session.execute(stmt)
    profile = result.scalar_one_or_none()
    if profile:
        return profile

    profile = Profile(
        user_id=user.id,
        contact_email=user.email,
        apply_mode="review_each",
        default_rewrite_level=1,
        pace_max_per_day=10,
        pace_min_interval_minutes=60,
        pace_active_start_min=540,
        pace_active_end_min=1080,
        pace_timezone="UTC",
        pace_active_days=31,
        per_company_cap_30d=2,
        max_open_per_company=3,
        max_ready_backlog=15,
        ai_daily_budget_usd=1.00,
        ghost_after_days=30,
        regions=["US"],
        skills_inventory=[],
    )
    session.add(profile)
    await session.flush()
    return profile


async def update_profile(
    session: AsyncSession,
    user_id: uuid.UUID,
    data: Dict[str, Any],
) -> Profile:
    """Update profile fields with validation against spec bounds."""
    stmt = select(Profile).where(Profile.user_id == user_id)
    result = await session.execute(stmt)
    profile = result.scalar_one_or_none()
    if not profile:
        raise ValueError("Profile not found for user")

    # Timezone validation
    if "pace_timezone" in data and data["pace_timezone"] is not None:
        validate_timezone(data["pace_timezone"])
        profile.pace_timezone = data["pace_timezone"]

    # Apply mode validation
    if "apply_mode" in data and data["apply_mode"] is not None:
        mode = data["apply_mode"]
        if mode not in VALID_APPLY_MODES:
            raise HTTPException(status_code=422, detail=f"Invalid apply_mode '{mode}'")
        if mode.startswith("auto_"):
            raise HTTPException(status_code=409, detail="phase_unavailable")
        profile.apply_mode = mode

    # Rewrite level
    if "default_rewrite_level" in data and data["default_rewrite_level"] is not None:
        lvl = data["default_rewrite_level"]
        if not (0 <= lvl <= 3):
            raise ValueError("default_rewrite_level must be between 0 and 3")
        profile.default_rewrite_level = lvl

    # Pace fields
    if "pace_max_per_day" in data and data["pace_max_per_day"] is not None:
        val = data["pace_max_per_day"]
        if not (1 <= val <= 25):
            raise ValueError("pace_max_per_day must be between 1 and 25")
        profile.pace_max_per_day = val

    if "pace_min_interval_minutes" in data and data["pace_min_interval_minutes"] is not None:
        val = data["pace_min_interval_minutes"]
        if not (15 <= val <= 1440):
            raise ValueError("pace_min_interval_minutes must be between 15 and 1440")
        profile.pace_min_interval_minutes = val

    if "pace_active_start_min" in data and data["pace_active_start_min"] is not None:
        val = data["pace_active_start_min"]
        if not (0 <= val <= 1380):
            raise ValueError("pace_active_start_min must be between 0 and 1380")
        profile.pace_active_start_min = val

    if "pace_active_end_min" in data and data["pace_active_end_min"] is not None:
        val = data["pace_active_end_min"]
        if not (60 <= val <= 1440):
            raise ValueError("pace_active_end_min must be between 60 and 1440")
        profile.pace_active_end_min = val

    if "per_company_cap_30d" in data and data["per_company_cap_30d"] is not None:
        val = data["per_company_cap_30d"]
        if not (1 <= val <= 5):
            raise ValueError("per_company_cap_30d must be between 1 and 5")
        profile.per_company_cap_30d = val

    # Personal info
    for field in (
        "legal_first_name",
        "legal_middle_name",
        "legal_last_name",
        "preferred_name",
        "phone_e164",
        "city",
        "region",
        "postal_code",
        "country",
        "current_employer",
        "current_title",
        "cover_letter_mode",
    ):
        if field in data:
            setattr(profile, field, data[field])

    if "contact_email" in data and data["contact_email"]:
        profile.contact_email = data["contact_email"]

    if "links" in data:
        profile.links = data["links"]

    if "regions" in data and data["regions"] is not None:
        regs = data["regions"]
        if len(regs) > 20:
            raise ValueError("regions list cannot exceed 20 entries")
        profile.regions = regs

    if "skills_inventory" in data and data["skills_inventory"] is not None:
        skills = data["skills_inventory"]
        if len(skills) > 200:
            raise ValueError("skills_inventory cannot exceed 200 entries")
        profile.skills_inventory = skills

    await session.flush()
    return profile


def profile_to_dict(profile: Profile) -> Dict[str, Any]:
    """Serialize Profile instance to dictionary matching ProfileOut schema."""
    return {
        "id": str(profile.id),
        "user_id": str(profile.user_id),
        "legal_first_name": profile.legal_first_name,
        "legal_middle_name": profile.legal_middle_name,
        "legal_last_name": profile.legal_last_name,
        "preferred_name": profile.preferred_name,
        "contact_email": profile.contact_email,
        "phone_e164": profile.phone_e164,
        "city": profile.city,
        "region": profile.region,
        "postal_code": profile.postal_code,
        "country": profile.country,
        "links": profile.links or {},
        "current_employer": profile.current_employer,
        "current_title": profile.current_title,
        "apply_mode": profile.apply_mode,
        "auto_min_fit_score": profile.auto_min_fit_score,
        "default_rewrite_level": profile.default_rewrite_level,
        "cover_letter_mode": profile.cover_letter_mode,
        "pace_max_per_day": profile.pace_max_per_day,
        "pace_min_interval_minutes": profile.pace_min_interval_minutes,
        "pace_active_start_min": profile.pace_active_start_min,
        "pace_active_end_min": profile.pace_active_end_min,
        "pace_timezone": profile.pace_timezone,
        "pace_active_days": profile.pace_active_days,
        "per_company_cap_30d": profile.per_company_cap_30d,
        "max_open_per_company": profile.max_open_per_company,
        "max_ready_backlog": profile.max_ready_backlog,
        "ai_daily_budget_usd": float(profile.ai_daily_budget_usd) if profile.ai_daily_budget_usd is not None else 1.0,
        "ghost_after_days": profile.ghost_after_days,
        "skills_inventory": profile.skills_inventory or [],
        "regions": profile.regions or [],
        "portal_consent_version": profile.portal_consent_version,
        "portal_consent_at": profile.portal_consent_at.isoformat() if profile.portal_consent_at else None,
        "use_plus_alias": profile.use_plus_alias,
        "paused_at": profile.paused_at.isoformat() if profile.paused_at else None,
        "paused_reason": profile.paused_reason,
        "warmup_remaining": profile.warmup_remaining,
    }
