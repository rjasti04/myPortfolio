"""Hunter Application and ApplicationEvent models."""
import uuid
from sqlalchemy import (
    BigInteger,
    CheckConstraint,
    Column,
    DateTime,
    ForeignKey,
    ForeignKeyConstraint,
    Index,
    Integer,
    JSON,
    String,
    Text,
    UniqueConstraint,
    func,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB, UUID

from server.db.database import Base
from server.db.schemas import HUNTER_SCHEMA
from server.models.hunter.sealed import SealedMixin


class Application(Base, SealedMixin):
    """Job application lifecycle and pipeline state."""

    __tablename__ = "applications"

    id = Column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    user_id = Column(
        UUID(as_uuid=True),
        ForeignKey("users.id", ondelete="CASCADE"),
        nullable=False,
    )
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    updated_at = Column(DateTime(timezone=True), onupdate=func.now(), nullable=True)

    posting_id = Column(UUID(as_uuid=True), nullable=False)
    search_id = Column(UUID(as_uuid=True), nullable=True)

    status = Column(String(32), nullable=False, server_default="discovered")
    status_changed_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    block_reason = Column(String(64), nullable=True)
    resume_status = Column(String(32), nullable=True)
    target = Column(String(64), nullable=True)
    executor = Column(String(32), nullable=True)
    apply_url = Column(String(2048), nullable=True)
    company_key = Column(String(255), nullable=True)

    apply_mode_at_decision = Column(String(24), nullable=True)
    rewrite_level = Column(Integer, nullable=True)
    fit_score = Column(Integer, nullable=True)
    fit_reasons = Column(JSON().with_variant(JSONB, "postgresql"), nullable=True)

    document_id = Column(UUID(as_uuid=True), nullable=True)
    cover_letter_document_id = Column(UUID(as_uuid=True), nullable=True)
    answers_plan = Column(JSON().with_variant(JSONB, "postgresql"), nullable=True)
    unverified_claims = Column(JSON().with_variant(JSONB, "postgresql"), nullable=True)

    package_sha256 = Column(String(64), nullable=True)
    approved_snapshot_sha256 = Column(String(64), nullable=True)
    approved_at = Column(DateTime(timezone=True), nullable=True)
    approved_by = Column(String(64), nullable=True)

    scheduled_at = Column(DateTime(timezone=True), nullable=True)
    lease_owner = Column(String(128), nullable=True)
    lease_token = Column(String(128), nullable=True)
    lease_expires_at = Column(DateTime(timezone=True), nullable=True)
    attempt_count = Column(Integer, nullable=False, server_default="0")
    submit_started_at = Column(DateTime(timezone=True), nullable=True)
    first_click_at = Column(DateTime(timezone=True), nullable=True)
    submit_clicked_at = Column(DateTime(timezone=True), nullable=True)
    awaiting_code_until = Column(DateTime(timezone=True), nullable=True)

    submitted_at = Column(DateTime(timezone=True), nullable=True)
    submitted_via = Column(String(32), nullable=True)
    confirmation = Column(JSON().with_variant(JSONB, "postgresql"), nullable=True)
    submitted_document_id = Column(UUID(as_uuid=True), nullable=True)
    submitted_document_sha256 = Column(String(64), nullable=True)
    submission_proof = Column(JSON().with_variant(JSONB, "postgresql"), nullable=True)

    portal_account_id = Column(UUID(as_uuid=True), nullable=True)
    portal_job_ref = Column(String(255), nullable=True)
    portal_status_raw = Column(String(255), nullable=True)
    portal_status_at = Column(DateTime(timezone=True), nullable=True)

    responded_at = Column(DateTime(timezone=True), nullable=True)
    interviewing_at = Column(DateTime(timezone=True), nullable=True)
    offer_at = Column(DateTime(timezone=True), nullable=True)
    rejected_at = Column(DateTime(timezone=True), nullable=True)
    withdrawn_at = Column(DateTime(timezone=True), nullable=True)
    last_error = Column(Text, nullable=True)
    notes = Column(Text, nullable=True)
    version = Column(Integer, nullable=False, server_default="1")

    __table_args__ = (
        UniqueConstraint("id", "user_id", name="uq_hunter_applications_id_user_id"),
        UniqueConstraint("posting_id", name="uq_hunter_applications_posting_id"),
        ForeignKeyConstraint(
            ["posting_id", "user_id"],
            ["hunter.postings.id", "hunter.postings.user_id"],
            ondelete="CASCADE",
            name="fk_hunter_applications_posting",
        ),
        ForeignKeyConstraint(
            ["search_id", "user_id"],
            ["hunter.searches.id", "hunter.searches.user_id"],
            ondelete="NO ACTION",
            name="fk_hunter_applications_search",
        ),
        ForeignKeyConstraint(
            ["document_id", "user_id"],
            ["hunter.documents.id", "hunter.documents.user_id"],
            ondelete="NO ACTION",
            name="fk_hunter_applications_document",
        ),
        ForeignKeyConstraint(
            ["cover_letter_document_id", "user_id"],
            ["hunter.documents.id", "hunter.documents.user_id"],
            ondelete="NO ACTION",
            name="fk_hunter_applications_cover_letter",
        ),
        ForeignKeyConstraint(
            ["portal_account_id", "user_id"],
            ["hunter.portal_accounts.id", "hunter.portal_accounts.user_id"],
            ondelete="NO ACTION",
            name="fk_hunter_applications_portal_account",
        ),
        Index(
            "ux_hunter_applications_user_submitting",
            "user_id",
            unique=True,
            postgresql_where=text("status = 'submitting'"),
            sqlite_where=text("status = 'submitting'"),
        ),
        CheckConstraint(
            "status IN ('discovered', 'queued', 'needs_input', 'skipped', 'filtered_out', "
            "'tailoring', 'ready_for_review', 'awaiting_submission', 'scheduled', 'submitting', "
            "'submit_uncertain', 'awaiting_verification', 'submitted', 'responded', "
            "'interviewing', 'offer', 'rejected', 'withdrawn', 'failed')",
            name="ck_hunter_applications_status",
        ),
        CheckConstraint(
            "rewrite_level IS NULL OR (rewrite_level >= 0 AND rewrite_level <= 3)",
            name="ck_hunter_applications_rewrite_level",
        ),
        CheckConstraint(
            "fit_score IS NULL OR (fit_score >= 0 AND fit_score <= 100)",
            name="ck_hunter_applications_fit_score",
        ),
        CheckConstraint(
            "status != 'submitting' OR (lease_owner IS NOT NULL AND lease_expires_at IS NOT NULL)",
            name="ck_hunter_applications_submitting_lease",
        ),
        CheckConstraint(
            "status NOT IN ('scheduled', 'submitting') OR approved_snapshot_sha256 IS NOT NULL",
            name="ck_hunter_applications_approved_snapshot",
        ),
        CheckConstraint(
            "status NOT IN ('submitted', 'responded', 'interviewing', 'offer', 'rejected', 'withdrawn') "
            "OR submitted_at IS NOT NULL",
            name="ck_hunter_applications_outcome_submitted_at",
        ),
        {"schema": HUNTER_SCHEMA},
    )


class ApplicationEvent(Base):
    """Immutable audit trail of state transitions and submission actions."""

    __tablename__ = "application_events"

    id = Column(
        BigInteger().with_variant(Integer, "sqlite"),
        primary_key=True,
        autoincrement=True,
    )
    application_id = Column(UUID(as_uuid=True), nullable=False)
    user_id = Column(
        UUID(as_uuid=True),
        ForeignKey("users.id", ondelete="CASCADE"),
        nullable=False,
    )
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)

    event_type = Column(String(64), nullable=False)
    from_status = Column(String(32), nullable=True)
    to_status = Column(String(32), nullable=True)
    actor = Column(String(32), nullable=False)
    actor_ref = Column(String(255), nullable=True)
    reason_code = Column(String(64), nullable=True)
    details = Column(JSON().with_variant(JSONB, "postgresql"), nullable=True)

    __table_args__ = (
        ForeignKeyConstraint(
            ["application_id", "user_id"],
            ["hunter.applications.id", "hunter.applications.user_id"],
            ondelete="CASCADE",
            name="fk_hunter_app_events_application",
        ),
        Index("ix_hunter_app_events_app_id", "application_id", "id"),
        Index(
            "ix_hunter_app_events_user_submit_clicked",
            "user_id",
            "created_at",
            postgresql_where=text("event_type = 'submit_clicked'"),
            sqlite_where=text("event_type = 'submit_clicked'"),
        ),
        Index(
            "ix_hunter_app_events_created_submit_clicked",
            "created_at",
            postgresql_where=text("event_type = 'submit_clicked'"),
            sqlite_where=text("event_type = 'submit_clicked'"),
        ),
        {"schema": HUNTER_SCHEMA},
    )
