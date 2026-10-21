"""`hunter.interview_sessions` and `hunter.company_briefs`: text-only interview
practice and cited company briefs (spec Revision 4, R113-R115)."""

import sqlalchemy as sa
from sqlalchemy import CheckConstraint, Column, DateTime, Index, SmallInteger, String

from server.db.database import Base
from server.db.schemas import HUNTER_SCHEMA
from server.models.hunter._base import (
    JSONType,
    TimestampMixin,
    in_list,
    owned_fk,
    user_fk,
    uuid_pk,
)

INTERVIEW_KINDS = ("behavioral", "technical", "role_fit")
SESSION_STATUSES = ("active", "completed")
BRIEF_STATUSES = ("ready", "empty")


class HunterInterviewSession(TimestampMixin, Base):
    """A practice session for one application. Feedback has no answer field:
    nothing stored here is a script to read out (R114)."""

    __tablename__ = "interview_sessions"

    id = uuid_pk()
    user_id = user_fk()
    application_id = Column(sa.UUID(as_uuid=True), nullable=False)
    kind = Column(String(16), nullable=False)
    status = Column(String(12), nullable=False, default="active", server_default="active")
    questions = Column(JSONType, nullable=False)
    # One entry per answered question: the answer and its feedback.
    turns = Column(JSONType, nullable=False, default=list)
    summary = Column(JSONType, nullable=True)
    completed_at = Column(DateTime(timezone=True), nullable=True)

    __table_args__ = (
        owned_fk("interview_sessions", "application_id", "applications", required=True),
        Index("ix_hunter_interview_sessions_user_created", "user_id", "created_at"),
        CheckConstraint(in_list("kind", INTERVIEW_KINDS), name="ck_hunter_interview_sessions_kind"),
        CheckConstraint(in_list("status", SESSION_STATUSES), name="ck_hunter_interview_sessions_status"),
        {"schema": HUNTER_SCHEMA},
    )


class HunterCompanyBrief(TimestampMixin, Base):
    """A brief whose every bullet quotes one of its stored sources verbatim;
    `dropped` counts the bullets the citation check refused (R115)."""

    __tablename__ = "company_briefs"

    id = uuid_pk()
    user_id = user_fk()
    application_id = Column(sa.UUID(as_uuid=True), nullable=False)
    company_key = Column(String(200), nullable=True)
    company_name = Column(String(200), nullable=True)
    status = Column(String(8), nullable=False)
    sources = Column(JSONType, nullable=False)
    sections = Column(JSONType, nullable=False)
    dropped = Column(SmallInteger, nullable=False, default=0, server_default=sa.text("0"))

    __table_args__ = (
        owned_fk("company_briefs", "application_id", "applications", required=True),
        Index("ix_hunter_company_briefs_user_created", "user_id", "created_at"),
        CheckConstraint(in_list("status", BRIEF_STATUSES), name="ck_hunter_company_briefs_status"),
        {"schema": HUNTER_SCHEMA},
    )
