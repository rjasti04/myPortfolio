"""`hunter.profiles` and `hunter.answers`: who the user is, and how they answer."""

import sqlalchemy as sa
from sqlalchemy import Boolean, CHAR, CheckConstraint, Column, DateTime, Index, Integer, Numeric, SmallInteger, String

from server.db.database import Base
from server.db.schemas import HUNTER_SCHEMA
from server.models.hunter._base import (
    APPLY_MODES,
    JSONType,
    OptionalSealedMixin,
    TimestampMixin,
    in_list,
    user_fk,
    uuid_pk,
)


class HunterProfile(TimestampMixin, Base):
    """One per user. The pace fields bound what Phase 2's scheduler may do; the
    `admin_*` columns are the ceilings the owner sets above a delegated user."""

    __tablename__ = "profiles"

    id = uuid_pk()
    user_id = user_fk()

    legal_first_name = Column(String(100), nullable=True)
    legal_middle_name = Column(String(100), nullable=True)
    legal_last_name = Column(String(100), nullable=True)
    preferred_name = Column(String(100), nullable=True)
    contact_email = Column(String(255), nullable=False)
    phone_e164 = Column(String(16), nullable=True)
    city = Column(String(100), nullable=True)
    region = Column(String(100), nullable=True)
    postal_code = Column(String(20), nullable=True)
    country = Column(String(2), nullable=True)
    links = Column(JSONType, nullable=True)
    current_employer = Column(String(200), nullable=True)
    current_title = Column(String(200), nullable=True)

    apply_mode = Column(String(24), nullable=False, default="review_each", server_default="review_each")
    auto_min_fit_score = Column(SmallInteger, nullable=False, default=75, server_default=sa.text("75"))
    auto_mode_confirmed_at = Column(DateTime(timezone=True), nullable=True)
    default_rewrite_level = Column(SmallInteger, nullable=False, default=1, server_default=sa.text("1"))
    # off | when_required | always
    cover_letter_mode = Column(String(16), nullable=False, default="off", server_default="off")

    pace_max_per_day = Column(Integer, nullable=False, default=10, server_default=sa.text("10"))
    pace_min_interval_minutes = Column(Integer, nullable=False, default=60, server_default=sa.text("60"))
    pace_active_start_min = Column(Integer, nullable=False, default=540, server_default=sa.text("540"))
    pace_active_end_min = Column(Integer, nullable=False, default=1080, server_default=sa.text("1080"))
    pace_timezone = Column(String(64), nullable=False, default="UTC", server_default="UTC")
    # Bitmask, Monday = 1 ... Sunday = 64. 31 is Monday to Friday.
    pace_active_days = Column(Integer, nullable=False, default=31, server_default=sa.text("31"))
    per_company_cap_30d = Column(Integer, nullable=False, default=2, server_default=sa.text("2"))
    max_open_per_company = Column(Integer, nullable=False, default=3, server_default=sa.text("3"))
    max_ready_backlog = Column(Integer, nullable=False, default=15, server_default=sa.text("15"))
    ai_daily_budget_usd = Column(Numeric(6, 2), nullable=False, default=5, server_default=sa.text("5.00"))
    ghost_after_days = Column(Integer, nullable=False, default=30, server_default=sa.text("30"))

    skills_inventory = Column(JSONType, nullable=True)
    narrative_anchors = Column(JSONType, nullable=True)
    regions = Column(JSONType, nullable=True)
    portal_automation = Column(JSONType, nullable=True)
    portal_consent_version = Column(String(32), nullable=True)
    portal_consent_at = Column(DateTime(timezone=True), nullable=True)
    use_plus_alias = Column(Boolean, nullable=False, default=False, server_default=sa.false())
    job_checking_enabled = Column(Boolean, nullable=False, default=True, server_default=sa.true())
    # New jobs per local day, by source; the operator's
    # HUNTER_DISCOVERY_MAX_NEW_PER_DAY stays a combined ceiling above both.
    jobs_per_day_searches = Column(Integer, nullable=False, default=10, server_default=sa.text("10"))
    jobs_per_day_alerts = Column(Integer, nullable=False, default=10, server_default=sa.text("10"))
    # Auto-fill (LinkedIn guest lookups for `needs_input` jobs).
    auto_enrich_enabled = Column(Boolean, nullable=False, default=False, server_default=sa.false())
    enrich_batch_size = Column(Integer, nullable=False, default=20, server_default=sa.text("20"))
    enrich_retry_minutes = Column(Integer, nullable=False, default=60, server_default=sa.text("60"))

    next_eligible_at = Column(DateTime(timezone=True), nullable=True)
    paused_at = Column(DateTime(timezone=True), nullable=True)
    paused_reason = Column(String(32), nullable=True)
    admin_max_per_day = Column(Integer, nullable=True)
    admin_suspended_at = Column(DateTime(timezone=True), nullable=True)
    warmup_remaining = Column(Integer, nullable=False, default=5, server_default=sa.text("5"))
    onboarding_completed_at = Column(DateTime(timezone=True), nullable=True)
    automation_terms_ack_at = Column(DateTime(timezone=True), nullable=True)
    # Phase 2: days after submission before a follow-up is due (R81).
    follow_up_after_days = Column(SmallInteger, nullable=False, default=7, server_default=sa.text("7"))
    parse_max_tokens = Column(Integer, nullable=True)
    tailor_max_tokens = Column(Integer, nullable=True)
    preferred_format = Column(String(10), nullable=False, default="pdf", server_default="pdf")

    __table_args__ = (
        sa.UniqueConstraint("user_id", name="uq_hunter_profiles_user"),
        CheckConstraint(in_list("preferred_format", ("pdf", "docx")), name="ck_hunter_profiles_preferred_format"),
        CheckConstraint(in_list("apply_mode", APPLY_MODES), name="ck_hunter_profiles_apply_mode"),
        CheckConstraint("auto_min_fit_score BETWEEN 0 AND 100", name="ck_hunter_profiles_auto_min_fit"),
        CheckConstraint("default_rewrite_level BETWEEN 0 AND 3", name="ck_hunter_profiles_rewrite_level"),
        CheckConstraint(
            in_list("cover_letter_mode", ("off", "when_required", "always")),
            name="ck_hunter_profiles_cover_letter_mode",
        ),
        CheckConstraint("pace_max_per_day BETWEEN 1 AND 25", name="ck_hunter_profiles_pace_max"),
        CheckConstraint(
            "pace_min_interval_minutes BETWEEN 15 AND 1440", name="ck_hunter_profiles_pace_interval"
        ),
        CheckConstraint("pace_active_start_min BETWEEN 0 AND 1380", name="ck_hunter_profiles_pace_start"),
        CheckConstraint("pace_active_end_min BETWEEN 60 AND 1440", name="ck_hunter_profiles_pace_end"),
        CheckConstraint(
            "pace_active_start_min < pace_active_end_min", name="ck_hunter_profiles_pace_window"
        ),
        CheckConstraint("pace_active_days BETWEEN 1 AND 127", name="ck_hunter_profiles_pace_days"),
        CheckConstraint("per_company_cap_30d BETWEEN 1 AND 5", name="ck_hunter_profiles_company_cap"),
        CheckConstraint("max_open_per_company BETWEEN 1 AND 10", name="ck_hunter_profiles_open_cap"),
        CheckConstraint("max_ready_backlog BETWEEN 1 AND 100", name="ck_hunter_profiles_backlog"),
        CheckConstraint(
            "ai_daily_budget_usd >= 5 AND ai_daily_budget_usd <= 100", name="ck_hunter_profiles_ai_budget"
        ),
        CheckConstraint("ghost_after_days BETWEEN 7 AND 180", name="ck_hunter_profiles_ghost_days"),
        CheckConstraint("follow_up_after_days BETWEEN 1 AND 60", name="ck_hunter_profiles_follow_up_days"),
        CheckConstraint(
            "jobs_per_day_searches BETWEEN 1 AND 50", name="ck_hunter_profiles_jobs_per_day_searches"
        ),
        # 0 turns alert capture off.
        CheckConstraint("jobs_per_day_alerts BETWEEN 0 AND 50", name="ck_hunter_profiles_jobs_per_day_alerts"),
        CheckConstraint("enrich_batch_size BETWEEN 1 AND 50", name="ck_hunter_profiles_enrich_batch"),
        CheckConstraint("enrich_retry_minutes BETWEEN 15 AND 1440", name="ck_hunter_profiles_enrich_retry"),
        {"schema": HUNTER_SCHEMA},
    )


class HunterAnswer(OptionalSealedMixin, TimestampMixin, Base):
    """One saved answer, per question and scope (`global` or `company:<key>`).

    A special-category answer (EEO, veteran, disability...) is stored only as
    ciphertext and a normal one only as `value_json`; the CHECK below makes the
    database refuse anything else, so a code path that forgets to seal cannot
    write the plaintext.
    """

    __tablename__ = "answers"

    id = uuid_pk()
    user_id = user_fk()
    question_key = Column(String(120), nullable=False)
    scope = Column(String(140), nullable=False, default="global", server_default="global")
    answer_mode = Column(String(8), nullable=False)
    sensitivity = Column(String(8), nullable=False)
    value_kind = Column(String(32), nullable=False, default="text", server_default="text")
    # `{"value": ...}`, so an `ask` or `decline` answer with no value is still a
    # non-NULL row and the CHECK holds. NULL exactly when the answer is sealed.
    value_json = Column(JSONType, nullable=True)
    question_text = Column(String(1000), nullable=True)
    question_options = Column(JSONType, nullable=True)
    # sha256 of the normalised question text, to match a form's own wording.
    match_hash = Column(CHAR(64), nullable=True)
    # user | catalog | form | import
    source = Column(String(16), nullable=False, default="user", server_default="user")
    use_count = Column(Integer, nullable=False, default=0, server_default=sa.text("0"))
    last_used_at = Column(DateTime(timezone=True), nullable=True)

    __table_args__ = (
        sa.UniqueConstraint("user_id", "question_key", "scope", name="uq_hunter_answers_user_key_scope"),
        Index("ix_hunter_answers_user_match_hash", "user_id", "match_hash"),
        CheckConstraint(in_list("answer_mode", ("saved", "ask", "decline")), name="ck_hunter_answers_mode"),
        CheckConstraint(in_list("sensitivity", ("normal", "special")), name="ck_hunter_answers_sensitivity"),
        CheckConstraint(
            "(sensitivity = 'normal' AND value_json IS NOT NULL AND ciphertext IS NULL)"
            " OR (sensitivity = 'special' AND ciphertext IS NOT NULL AND value_json IS NULL)",
            name="ck_hunter_answers_sealed_iff_special",
        ),
        {"schema": HUNTER_SCHEMA},
    )
