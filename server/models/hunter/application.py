"""`hunter.applications` and what hangs off them: the events ledger, AI spend
and status suggestions."""

import sqlalchemy as sa
from sqlalchemy import (
    BigInteger,
    CheckConstraint,
    Column,
    Date,
    DateTime,
    Index,
    Integer,
    LargeBinary,
    Numeric,
    SmallInteger,
    String,
    Text,
)

from server.db.database import Base
from server.db.schemas import HUNTER_SCHEMA
from server.models.hunter._base import (
    APPLICATION_STATUSES,
    EXECUTORS,
    JSONType,
    OUTCOME_STATUSES,
    TARGETS,
    TimestampMixin,
    in_list,
    owned_fk,
    owner_key,
    user_fk,
    uuid_pk,
)


class HunterApplication(TimestampMixin, Base):
    """One application per posting. Every status change is a compare-and-set on
    `(status, version)` and writes one `application_events` row
    (`services/hunter/pipeline.py`).
    """

    __tablename__ = "applications"

    id = uuid_pk()
    user_id = user_fk()
    posting_id = Column(sa.UUID(as_uuid=True), nullable=False)
    search_id = Column(sa.UUID(as_uuid=True), nullable=True)

    status = Column(String(24), nullable=False, default="discovered", server_default="discovered")
    status_changed_at = Column(DateTime(timezone=True), nullable=False, server_default=sa.func.now())
    block_reason = Column(String(48), nullable=True)
    resume_status = Column(String(24), nullable=True)
    target = Column(String(16), nullable=False)
    executor = Column(String(16), nullable=False, default="user", server_default="user")
    apply_url = Column(String(2048), nullable=True)
    company_key = Column(String(200), nullable=True)

    apply_mode_at_decision = Column(String(24), nullable=True)
    rewrite_level = Column(SmallInteger, nullable=True)
    fit_score = Column(SmallInteger, nullable=True)
    fit_reasons = Column(JSONType, nullable=True)

    document_id = Column(sa.UUID(as_uuid=True), nullable=True)
    cover_letter_document_id = Column(sa.UUID(as_uuid=True), nullable=True)
    # Question keys, sources and the values of normal answers only. A special
    # answer is never copied here; it stays sealed in `answers`.
    answers_plan = Column(JSONType, nullable=True)
    unverified_claims = Column(JSONType, nullable=True)
    outreach_drafts = Column(JSONType, nullable=True)

    package_sha256 = Column(String(64), nullable=True)
    approved_snapshot_sha256 = Column(String(64), nullable=True)
    approved_at = Column(DateTime(timezone=True), nullable=True)
    approved_by = Column(String(16), nullable=True)

    scheduled_at = Column(DateTime(timezone=True), nullable=True)
    lease_owner = Column(String(64), nullable=True)
    lease_token = Column(String(64), nullable=True)
    lease_expires_at = Column(DateTime(timezone=True), nullable=True)
    attempt_count = Column(Integer, nullable=False, default=0, server_default=sa.text("0"))
    submit_started_at = Column(DateTime(timezone=True), nullable=True)
    first_click_at = Column(DateTime(timezone=True), nullable=True)
    submit_clicked_at = Column(DateTime(timezone=True), nullable=True)
    awaiting_code_until = Column(DateTime(timezone=True), nullable=True)

    submitted_at = Column(DateTime(timezone=True), nullable=True)
    submitted_via = Column(String(16), nullable=True)
    confirmation = Column(JSONType, nullable=True)
    submitted_document_id = Column(sa.UUID(as_uuid=True), nullable=True)
    submitted_document_sha256 = Column(String(64), nullable=True)
    # The answers exactly as sent, special ones included - so sealed, under the
    # answers key, like the answer bank itself.
    submitted_answers_ciphertext = Column(LargeBinary, nullable=True)
    submitted_answers_nonce = Column(LargeBinary, nullable=True)
    submitted_answers_wrapped_dek = Column(LargeBinary, nullable=True)
    submitted_answers_kms_key_arn = Column(String(255), nullable=True)
    submitted_answers_alg = Column(String(32), nullable=True)
    submitted_answers_enc_context = Column(JSONType, nullable=True)
    submission_proof = Column(JSONType, nullable=True)

    portal_account_id = Column(sa.UUID(as_uuid=True), nullable=True)
    portal_job_ref = Column(String(200), nullable=True)
    portal_status_raw = Column(String(200), nullable=True)
    portal_status_at = Column(DateTime(timezone=True), nullable=True)

    responded_at = Column(DateTime(timezone=True), nullable=True)
    interviewing_at = Column(DateTime(timezone=True), nullable=True)
    offer_at = Column(DateTime(timezone=True), nullable=True)
    rejected_at = Column(DateTime(timezone=True), nullable=True)
    withdrawn_at = Column(DateTime(timezone=True), nullable=True)
    last_error = Column(String(500), nullable=True)
    notes = Column(Text, nullable=True)
    version = Column(Integer, nullable=False, default=1, server_default=sa.text("1"))

    # Phase 2 follow-ups (R81): due `follow_up_after_days` after submission,
    # cleared by a response, a withdrawal or a rejection. Hunter sends nothing.
    follow_up_due_at = Column(DateTime(timezone=True), nullable=True)
    follow_up_count = Column(SmallInteger, nullable=False, default=0, server_default=sa.text("0"))
    follow_up_dismissed_at = Column(DateTime(timezone=True), nullable=True)

    # Auto-fill (LinkedIn guest lookup) bookkeeping: failed attempts and when
    # the automatic sweep may try again. Cleared when a lookup succeeds.
    enrich_attempts = Column(SmallInteger, nullable=False, default=0, server_default=sa.text("0"))
    enrich_next_at = Column(DateTime(timezone=True), nullable=True)

    # Phase 3 (R106): the resume experiment whose variant tailoring picked.
    resume_experiment_id = Column(sa.UUID(as_uuid=True), nullable=True)

    __table_args__ = (
        sa.UniqueConstraint("posting_id", name="uq_hunter_applications_posting"),
        owner_key("applications"),
        owned_fk("applications", "posting_id", "postings", required=True),
        owned_fk("applications", "search_id", "searches", required=False),
        owned_fk("applications", "document_id", "documents", required=False),
        owned_fk("applications", "cover_letter_document_id", "documents", required=False),
        owned_fk("applications", "submitted_document_id", "documents", required=False),
        owned_fk("applications", "portal_account_id", "portal_accounts", required=False),
        owned_fk("applications", "resume_experiment_id", "resume_experiments", required=False),
        Index("ix_hunter_applications_user_status", "user_id", "status"),
        Index("ix_hunter_applications_user_status_changed", "user_id", "status_changed_at"),
        # Phase 2: one browser submission per user at a time.
        Index(
            "uq_hunter_applications_one_submitting",
            "user_id",
            unique=True,
            postgresql_where=sa.text("status = 'submitting'"),
            sqlite_where=sa.text("status = 'submitting'"),
        ),
        # Phase 2: the worker's claim (oldest due `scheduled` row) and the
        # reaper's sweep (expired `submitting` leases), each over the few rows
        # in that state rather than the whole table.
        Index(
            "ix_hunter_applications_scheduled",
            "scheduled_at",
            postgresql_where=sa.text("status = 'scheduled'"),
            sqlite_where=sa.text("status = 'scheduled'"),
        ),
        Index(
            "ix_hunter_applications_lease_expiry",
            "lease_expires_at",
            postgresql_where=sa.text("status = 'submitting'"),
            sqlite_where=sa.text("status = 'submitting'"),
        ),
        Index(
            "ix_hunter_applications_follow_up_due",
            "user_id",
            "follow_up_due_at",
            postgresql_where=sa.text("follow_up_due_at IS NOT NULL"),
            sqlite_where=sa.text("follow_up_due_at IS NOT NULL"),
        ),
        Index(
            "ix_hunter_applications_resume_experiment",
            "resume_experiment_id",
            postgresql_where=sa.text("resume_experiment_id IS NOT NULL"),
            sqlite_where=sa.text("resume_experiment_id IS NOT NULL"),
        ),
        CheckConstraint(in_list("status", APPLICATION_STATUSES), name="ck_hunter_applications_status"),
        CheckConstraint(in_list("executor", EXECUTORS), name="ck_hunter_applications_executor"),
        CheckConstraint(in_list("target", TARGETS), name="ck_hunter_applications_target"),
        CheckConstraint(
            "status <> 'submitting' OR (lease_token IS NOT NULL AND lease_expires_at IS NOT NULL)",
            name="ck_hunter_applications_submitting_lease",
        ),
        CheckConstraint(
            "status NOT IN ('scheduled', 'submitting') OR approved_snapshot_sha256 IS NOT NULL",
            name="ck_hunter_applications_scheduled_approved",
        ),
        CheckConstraint(
            f"NOT ({in_list('status', OUTCOME_STATUSES)}) OR submitted_at IS NOT NULL",
            name="ck_hunter_applications_outcome_submitted",
        ),
        CheckConstraint(
            "rewrite_level IS NULL OR rewrite_level BETWEEN 0 AND 3",
            name="ck_hunter_applications_rewrite_level",
        ),
        CheckConstraint("version >= 1", name="ck_hunter_applications_version"),
        CheckConstraint("enrich_attempts >= 0", name="ck_hunter_applications_enrich_attempts"),
        {"schema": HUNTER_SCHEMA},
    )


class HunterApplicationEvent(TimestampMixin, Base):
    """The append-only ledger. Metrics are computed from it alone (R25), so a
    status that moved without a row here would not count."""

    __tablename__ = "application_events"

    id = Column(BigInteger().with_variant(Integer, "sqlite"), primary_key=True, autoincrement=True)
    application_id = Column(sa.UUID(as_uuid=True), nullable=False)
    user_id = user_fk()
    # transition | created | prepared | note | ...
    event_type = Column(String(32), nullable=False)
    from_status = Column(String(24), nullable=True)
    to_status = Column(String(24), nullable=True)
    # user | system | mail | worker | admin
    actor = Column(String(16), nullable=False)
    actor_ref = Column(String(100), nullable=True)
    reason_code = Column(String(48), nullable=True)
    # Allowlisted keys only (`pipeline.EVENT_DETAIL_KEYS`).
    details = Column(JSONType, nullable=True)

    __table_args__ = (
        owned_fk("application_events", "application_id", "applications", required=True),
        Index("ix_hunter_application_events_application", "application_id", "id"),
        Index("ix_hunter_application_events_user_created", "user_id", "created_at"),
        Index(
            "ix_hunter_application_events_user_clicks",
            "user_id",
            "created_at",
            postgresql_where=sa.text("event_type = 'submit_clicked'"),
            sqlite_where=sa.text("event_type = 'submit_clicked'"),
        ),
        Index(
            "ix_hunter_application_events_clicks",
            "created_at",
            postgresql_where=sa.text("event_type = 'submit_clicked'"),
            sqlite_where=sa.text("event_type = 'submit_clicked'"),
        ),
        {"schema": HUNTER_SCHEMA},
    )


class HunterAIUsage(TimestampMixin, Base):
    """Bedrock spend per user per local day. A call reserves its estimate here
    before it runs and settles the actual figure after (`budget.py`)."""

    __tablename__ = "ai_usage"

    id = uuid_pk()
    user_id = user_fk()
    usage_date = Column(Date, nullable=False)
    reserved_micro_usd = Column(BigInteger, nullable=False, default=0, server_default=sa.text("0"))
    spent_micro_usd = Column(BigInteger, nullable=False, default=0, server_default=sa.text("0"))
    calls = Column(Integer, nullable=False, default=0, server_default=sa.text("0"))
    input_tokens = Column(BigInteger, nullable=False, default=0, server_default=sa.text("0"))
    output_tokens = Column(BigInteger, nullable=False, default=0, server_default=sa.text("0"))

    __table_args__ = (
        sa.UniqueConstraint("user_id", "usage_date", name="uq_hunter_ai_usage_user_date"),
        CheckConstraint(
            "reserved_micro_usd >= 0 AND spent_micro_usd >= 0", name="ck_hunter_ai_usage_non_negative"
        ),
        {"schema": HUNTER_SCHEMA},
    )


class HunterStatusSuggestion(TimestampMixin, Base):
    """A status change Hunter thinks happened but could not prove - a fuzzy mail
    match, say. It changes nothing until the user approves it."""

    __tablename__ = "status_suggestions"

    id = uuid_pk()
    user_id = user_fk()
    application_id = Column(sa.UUID(as_uuid=True), nullable=False)
    source = Column(String(8), nullable=False)
    source_ref = Column(String(255), nullable=True)
    from_state = Column(String(24), nullable=True)
    to_state = Column(String(24), nullable=False)
    confidence = Column(Numeric(3, 2), nullable=True)
    rule_id = Column(String(64), nullable=True)
    status = Column(String(16), nullable=False, default="pending", server_default="pending")
    decided_at = Column(DateTime(timezone=True), nullable=True)

    __table_args__ = (
        owned_fk("status_suggestions", "application_id", "applications", required=True),
        Index("ix_hunter_status_suggestions_user_status", "user_id", "status"),
        Index("ix_hunter_status_suggestions_application", "application_id"),
        CheckConstraint(in_list("source", ("mail", "portal", "derived")), name="ck_hunter_suggestions_source"),
        CheckConstraint(
            in_list("status", ("pending", "approved", "declined", "auto_applied", "superseded")),
            name="ck_hunter_suggestions_status",
        ),
        CheckConstraint(in_list("to_state", APPLICATION_STATUSES), name="ck_hunter_suggestions_to_state"),
        {"schema": HUNTER_SCHEMA},
    )
