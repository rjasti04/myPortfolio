"""`hunter.resume_experiments` and `hunter.retarget_reports`: which master resume
gets the responses, and what to change next (spec Revision 4, R105-R108)."""

import sqlalchemy as sa
from sqlalchemy import CheckConstraint, Column, DateTime, Index, SmallInteger, String

from server.db.database import Base
from server.db.schemas import HUNTER_SCHEMA
from server.models.hunter._base import (
    JSONType,
    TimestampMixin,
    in_list,
    owned_fk,
    owner_key,
    user_fk,
    uuid_pk,
)

EXPERIMENT_STATUSES = ("active", "stopped")


class HunterResumeExperiment(TimestampMixin, Base):
    """Two or three master resumes compared on response rate. At most one is
    active per user (a partial unique index, enforced on SQLite too); an
    application joins one through `applications.resume_experiment_id` when
    tailoring assigns it a variant (`services/hunter/variants.py`)."""

    __tablename__ = "resume_experiments"

    id = uuid_pk()
    user_id = user_fk()
    name = Column(String(80), nullable=False)
    # The masters compared, as id strings, in the order the user listed them.
    variant_document_ids = Column(JSONType, nullable=False)
    # Scope: NULL means every search; otherwise only this search's applications.
    search_id = Column(sa.UUID(as_uuid=True), nullable=True)
    status = Column(String(8), nullable=False, default="active", server_default="active")
    min_per_variant = Column(SmallInteger, nullable=False, default=20, server_default=sa.text("20"))
    started_at = Column(DateTime(timezone=True), nullable=False, server_default=sa.func.now())
    stopped_at = Column(DateTime(timezone=True), nullable=True)
    winner_document_id = Column(sa.UUID(as_uuid=True), nullable=True)

    __table_args__ = (
        owner_key("resume_experiments"),
        owned_fk("resume_experiments", "search_id", "searches", required=False),
        owned_fk("resume_experiments", "winner_document_id", "documents", required=False),
        Index(
            "uq_hunter_resume_experiments_one_active",
            "user_id",
            unique=True,
            postgresql_where=sa.text("status = 'active'"),
            sqlite_where=sa.text("status = 'active'"),
        ),
        CheckConstraint(in_list("status", EXPERIMENT_STATUSES), name="ck_hunter_resume_experiments_status"),
        CheckConstraint(
            "min_per_variant BETWEEN 10 AND 200", name="ck_hunter_resume_experiments_min_per_variant"
        ),
        {"schema": HUNTER_SCHEMA},
    )


class HunterRetargetReport(TimestampMixin, Base):
    """Deterministic suggestions over one period of the user's own outcomes,
    generated lazily when the newest report is a period old (R108)."""

    __tablename__ = "retarget_reports"

    id = uuid_pk()
    user_id = user_fk()
    period_start = Column(DateTime(timezone=True), nullable=False)
    period_end = Column(DateTime(timezone=True), nullable=False)
    suggestions = Column(JSONType, nullable=False, default=list)
    # Suggestion ids the user dismissed from this report.
    dismissed = Column(JSONType, nullable=False, default=list)

    __table_args__ = (
        Index("ix_hunter_retarget_reports_user_period", "user_id", "period_end"),
        {"schema": HUNTER_SCHEMA},
    )
