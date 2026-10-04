"""Hunter Profile model."""
import uuid
from sqlalchemy import (
    Boolean,
    CheckConstraint,
    Column,
    DateTime,
    ForeignKey,
    Integer,
    JSON,
    Numeric,
    String,
    UniqueConstraint,
    func,
)
from sqlalchemy.dialects.postgresql import JSONB, UUID

from server.db.database import Base
from server.db.schemas import HUNTER_SCHEMA


class Profile(Base):
    """User-level Hunter configuration, pace controls, and personal details."""

    __tablename__ = "profiles"

    id = Column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    user_id = Column(
        UUID(as_uuid=True),
        ForeignKey("users.id", ondelete="CASCADE"),
        nullable=False,
    )
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    updated_at = Column(DateTime(timezone=True), onupdate=func.now(), nullable=True)

    # Personal info
    legal_first_name = Column(String(100), nullable=True)
    legal_middle_name = Column(String(100), nullable=True)
    legal_last_name = Column(String(100), nullable=True)
    preferred_name = Column(String(100), nullable=True)
    contact_email = Column(String(255), nullable=False)
    phone_e164 = Column(String(32), nullable=True)
    city = Column(String(100), nullable=True)
    region = Column(String(100), nullable=True)
    postal_code = Column(String(32), nullable=True)
    country = Column(String(100), nullable=True)
    links = Column(JSON().with_variant(JSONB, "postgresql"), nullable=True)
    current_employer = Column(String(255), nullable=True)
    current_title = Column(String(255), nullable=True)

    # Modes & rewriting
    apply_mode = Column(String(24), nullable=False, server_default="review_each")
    auto_min_fit_score = Column(Integer, nullable=True)
    auto_mode_confirmed_at = Column(DateTime(timezone=True), nullable=True)
    default_rewrite_level = Column(Integer, nullable=False, server_default="1")
    cover_letter_mode = Column(String(24), nullable=True)

    # Pace & limits
    pace_max_per_day = Column(Integer, nullable=False, server_default="10")
    pace_min_interval_minutes = Column(Integer, nullable=False, server_default="60")
    pace_active_start_min = Column(Integer, nullable=False, server_default="540")
    pace_active_end_min = Column(Integer, nullable=False, server_default="1080")
    pace_timezone = Column(String(64), nullable=False, server_default="UTC")
    pace_active_days = Column(Integer, nullable=False, server_default="31")
    per_company_cap_30d = Column(Integer, nullable=False, server_default="2")
    max_open_per_company = Column(Integer, nullable=False, server_default="3")
    max_ready_backlog = Column(Integer, nullable=False, server_default="15")
    ai_daily_budget_usd = Column(Numeric(6, 2), nullable=False, server_default="1.00")
    ghost_after_days = Column(Integer, nullable=False, server_default="30")

    # Inventory & portal automation
    skills_inventory = Column(JSON().with_variant(JSONB, "postgresql"), nullable=True)
    regions = Column(JSON().with_variant(JSONB, "postgresql"), nullable=True)
    portal_automation = Column(JSON().with_variant(JSONB, "postgresql"), nullable=True)
    portal_consent_version = Column(String(32), nullable=True)
    portal_consent_at = Column(DateTime(timezone=True), nullable=True)
    use_plus_alias = Column(Boolean, nullable=False, server_default="false")

    # Lifecycle & status
    next_eligible_at = Column(DateTime(timezone=True), nullable=True)
    paused_at = Column(DateTime(timezone=True), nullable=True)
    paused_reason = Column(String(64), nullable=True)
    admin_max_per_day = Column(Integer, nullable=True)
    admin_suspended_at = Column(DateTime(timezone=True), nullable=True)
    warmup_remaining = Column(Integer, nullable=False, server_default="5")
    onboarding_completed_at = Column(DateTime(timezone=True), nullable=True)
    automation_terms_ack_at = Column(DateTime(timezone=True), nullable=True)

    __table_args__ = (
        UniqueConstraint("user_id", name="uq_hunter_profiles_user_id"),
        CheckConstraint(
            "apply_mode IN ('copilot','review_each','review_documents','auto_strong','auto_all','paused')",
            name="ck_hunter_profiles_apply_mode",
        ),
        CheckConstraint(
            "default_rewrite_level >= 0 AND default_rewrite_level <= 3",
            name="ck_hunter_profiles_rewrite_level",
        ),
        CheckConstraint(
            "pace_max_per_day >= 1 AND pace_max_per_day <= 25",
            name="ck_hunter_profiles_pace_max_per_day",
        ),
        CheckConstraint(
            "pace_min_interval_minutes >= 15 AND pace_min_interval_minutes <= 1440",
            name="ck_hunter_profiles_pace_min_interval",
        ),
        CheckConstraint(
            "pace_active_start_min >= 0 AND pace_active_start_min <= 1380",
            name="ck_hunter_profiles_pace_start_min",
        ),
        CheckConstraint(
            "pace_active_end_min >= 60 AND pace_active_end_min <= 1440",
            name="ck_hunter_profiles_pace_end_min",
        ),
        CheckConstraint(
            "pace_active_days >= 1 AND pace_active_days <= 127",
            name="ck_hunter_profiles_pace_active_days",
        ),
        CheckConstraint(
            "per_company_cap_30d >= 1 AND per_company_cap_30d <= 5",
            name="ck_hunter_profiles_per_company_cap",
        ),
        CheckConstraint(
            "auto_min_fit_score IS NULL OR (auto_min_fit_score >= 0 AND auto_min_fit_score <= 100)",
            name="ck_hunter_profiles_auto_min_fit",
        ),
        {"schema": HUNTER_SCHEMA},
    )
