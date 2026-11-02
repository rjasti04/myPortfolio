"""The Hunter profile: identity for forms, apply mode, pace and rewrite level."""

from decimal import Decimal
from typing import Optional

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from server.config import settings
from server.models.hunter import HunterProfile
from server.models.user import User
from server.schemas.hunter import LinkItem, NarrativeAnchor, ProfileIn, ProfileOut, SkillItem
from server.services.hunter import catalog
from server.services.hunter.budget import ceiling_usd
from server.services.hunter.common import PHASE_UNAVAILABLE, conflict, unprocessable, utcnow, write_audit

SETTABLE_MODES = ("copilot", "review_each", "review_documents", "auto_strong", "auto_all", "autonomous", "paused")
# What runs without the Phase-2 worker. With `HUNTER_WORKER_ENABLED` off the
# automatic modes are refused with 409 `phase_unavailable` and shown disabled.
PHASE1_MODES = ("copilot", "review_each", "review_documents", "paused")
AUTO_MODES = frozenset({"auto_strong", "auto_all", "autonomous"})
# A first unlock trusts nothing yet: this many user approvals come before the
# autopilot approves anything itself (R60, R63).
WARMUP_APPROVALS = 5


def available_modes() -> list[str]:
    return list(SETTABLE_MODES if settings.HUNTER_WORKER_ENABLED else PHASE1_MODES)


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
        narrative_anchors=[NarrativeAnchor(**item) for item in profile.narrative_anchors] if profile.narrative_anchors is not None else None,
        use_plus_alias=bool(profile.use_plus_alias),
        job_checking_enabled=True if profile.job_checking_enabled is None else bool(profile.job_checking_enabled),
        jobs_per_day_searches=10 if profile.jobs_per_day_searches is None else profile.jobs_per_day_searches,
        jobs_per_day_alerts=10 if profile.jobs_per_day_alerts is None else profile.jobs_per_day_alerts,
        auto_enrich_enabled=bool(profile.auto_enrich_enabled),
        enrich_batch_size=20 if profile.enrich_batch_size is None else profile.enrich_batch_size,
        enrich_retry_minutes=60 if profile.enrich_retry_minutes is None else profile.enrich_retry_minutes,
        paused_at=profile.paused_at,
        paused_reason=profile.paused_reason,
        follow_up_after_days=profile.follow_up_after_days,
        auto_mode_confirmed_at=profile.auto_mode_confirmed_at,
        warmup_remaining=profile.warmup_remaining,
        parse_max_tokens=profile.parse_max_tokens,
        tailor_max_tokens=profile.tailor_max_tokens,
        preferred_format=profile.preferred_format if getattr(profile, "preferred_format", None) in ("pdf", "docx") else "pdf",
        available_modes=available_modes(),
    )


def refuse_auto_mode(mode) -> None:
    """An automatic mode needs the Phase-2 worker."""
    if mode in AUTO_MODES and not settings.HUNTER_WORKER_ENABLED:
        raise conflict(PHASE_UNAVAILABLE)


async def check_auto_mode_unlock(
    db: AsyncSession, user: User, profile: HunterProfile, fields: dict, terms_ack: bool, sid: Optional[str]
) -> None:
    """R60's gate for turning an automatic mode on, in its order of refusal:
    the worker, a ready profile and an active resume, the terms, then a fresh
    step-up for `enable_auto_mode` (spent last, so a refusal above costs the
    user no grant). `fields` are this request's changes, so a PUT that fills in
    the last missing field and unlocks at once is judged on the result."""
    from types import SimpleNamespace

    from server.services.hunter import documents as documents_service
    from server.services.hunter import setup as setup_service
    from server.services.hunter import step_up as step_up_service

    refuse_auto_mode(fields.get("apply_mode"))
    merged = SimpleNamespace(**{name: fields.get(name, getattr(profile, name)) for name in setup_service.PROFILE_FIELDS})
    if setup_service._profile_missing(merged):
        raise unprocessable("profile_incomplete")
    if await documents_service.active_master(db, user.id) is None:
        raise unprocessable("no_active_resume")
    if not terms_ack:
        raise unprocessable("terms_not_acknowledged")
    await step_up_service.spend_step_up(db, user, sid)


def confirm_auto_mode(profile: HunterProfile) -> None:
    """Record the consent: now, and a fresh warm-up on the very first one."""
    now = utcnow()
    if profile.auto_mode_confirmed_at is None:
        profile.warmup_remaining = WARMUP_APPROVALS
    profile.auto_mode_confirmed_at = now
    profile.automation_terms_ack_at = now


async def update(
    db: AsyncSession, user: User, data: ProfileIn, sid: Optional[str] = None, request=None
) -> ProfileOut:
    profile = await get_or_create(db, user)
    fields = data.model_dump(exclude_unset=True, mode="json")
    terms_ack = bool(fields.pop("automation_terms_ack", False))
    # R17, ADR-034: accepted from an older client and ignored - nothing reads it.
    fields.pop("enrich_retry_minutes", None)
    new_mode = fields.get("apply_mode")
    # Entering Autonomous is an unlock of its own, even from another auto mode:
    # it is the one mode that sends unconfirmed claims (ADR-032), so the
    # terms acknowledged for the others do not carry over, nor does the step-up.
    unlocking = new_mode in AUTO_MODES and (
        profile.apply_mode not in AUTO_MODES or (new_mode == "autonomous" and profile.apply_mode != "autonomous")
    )
    refuse_auto_mode(fields.get("apply_mode"))
    if "ai_daily_budget_usd" in fields:
        fields["ai_daily_budget_usd"] = Decimal(str(fields["ai_daily_budget_usd"]))
    start = fields.get("pace_active_start_min", profile.pace_active_start_min)
    end = fields.get("pace_active_end_min", profile.pace_active_end_min)
    if start >= end:
        raise unprocessable("pace_window_empty")
    if "regions" in fields:
        fields["regions"] = catalog.normalise_regions(fields["regions"] or [])
    if fields.get("contact_email") is None:
        fields.pop("contact_email", None)
    if unlocking:
        # Last of the checks: it spends the step-up grant.
        await check_auto_mode_unlock(db, user, profile, fields, terms_ack, sid)
    # `paused_at` is not among the fields: a pause the account lifecycle set
    # (`account_inactive`) is not the user's to clear.
    for name, value in fields.items():
        setattr(profile, name, value)
    if unlocking:
        confirm_auto_mode(profile)
        write_audit(db, user.id, "hunter.automation.confirmed", request, details={"apply_mode": profile.apply_mode})
    await db.commit()
    return to_out(profile)
