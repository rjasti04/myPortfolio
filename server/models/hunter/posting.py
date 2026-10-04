"""Hunter Job Posting model."""
import uuid
from sqlalchemy import (
    CheckConstraint,
    Column,
    DateTime,
    ForeignKey,
    ForeignKeyConstraint,
    Index,
    Integer,
    JSON,
    Numeric,
    String,
    Text,
    UniqueConstraint,
    func,
)
from sqlalchemy.dialects.postgresql import JSONB, UUID

from server.db.database import Base
from server.db.schemas import HUNTER_SCHEMA


class Posting(Base):
    """Job posting record ingested from link intake, email, or ATS boards."""

    __tablename__ = "postings"

    id = Column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    user_id = Column(
        UUID(as_uuid=True),
        ForeignKey("users.id", ondelete="CASCADE"),
        nullable=False,
    )
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    updated_at = Column(DateTime(timezone=True), onupdate=func.now(), nullable=True)

    canonical_key = Column(String(300), nullable=False)
    duplicate_of_id = Column(UUID(as_uuid=True), nullable=True)
    source = Column(String(64), nullable=False)
    source_kind = Column(String(32), nullable=True)
    search_id = Column(UUID(as_uuid=True), nullable=True)
    board_id = Column(UUID(as_uuid=True), ForeignKey("hunter.boards.id", ondelete="SET NULL"), nullable=True)

    target = Column(String(64), nullable=True)
    external_id = Column(String(255), nullable=True)
    shared_url = Column(String(2048), nullable=True)
    canonical_url = Column(String(2048), nullable=True)
    apply_url = Column(String(2048), nullable=True)
    resolved_ats_url = Column(String(2048), nullable=True)
    resolution_state = Column(String(32), nullable=True)

    title = Column(String(255), nullable=False)
    company = Column(String(255), nullable=False)
    company_key = Column(String(255), nullable=True)
    locations = Column(JSON().with_variant(JSONB, "postgresql"), nullable=True)
    workplace_type = Column(String(32), nullable=True)
    employment_type = Column(String(32), nullable=True)

    salary_min = Column(Numeric(12, 2), nullable=True)
    salary_max = Column(Numeric(12, 2), nullable=True)
    salary_currency = Column(String(3), nullable=True)

    posted_at = Column(DateTime(timezone=True), nullable=True)
    first_seen_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    last_seen_at = Column(DateTime(timezone=True), nullable=True)
    closed_at = Column(DateTime(timezone=True), nullable=True)

    jd_text = Column(Text, nullable=True)
    jd_sha256 = Column(String(64), nullable=True)
    jd_source = Column(String(64), nullable=True)
    jd_fetched_at = Column(DateTime(timezone=True), nullable=True)

    extracted = Column(JSON().with_variant(JSONB, "postgresql"), nullable=True)
    form_schema = Column(JSON().with_variant(JSONB, "postgresql"), nullable=True)
    form_schema_sha256 = Column(String(64), nullable=True)
    fit_score = Column(Integer, nullable=True)
    fit_detail = Column(JSON().with_variant(JSONB, "postgresql"), nullable=True)

    source_message_id = Column(UUID(as_uuid=True), nullable=True)

    __table_args__ = (
        UniqueConstraint("id", "user_id", name="uq_hunter_postings_id_user_id"),
        UniqueConstraint("user_id", "canonical_key", name="uq_hunter_postings_user_canonical_key"),
        ForeignKeyConstraint(
            ["duplicate_of_id", "user_id"],
            ["hunter.postings.id", "hunter.postings.user_id"],
            ondelete="NO ACTION",
            name="fk_hunter_postings_duplicate_of",
        ),
        ForeignKeyConstraint(
            ["search_id", "user_id"],
            ["hunter.searches.id", "hunter.searches.user_id"],
            ondelete="NO ACTION",
            name="fk_hunter_postings_search",
        ),
        ForeignKeyConstraint(
            ["source_message_id", "user_id"],
            ["hunter.mail_messages.id", "hunter.mail_messages.user_id"],
            ondelete="NO ACTION",
            name="fk_hunter_postings_source_message",
            use_alter=True,
        ),
        Index("ix_hunter_postings_board_external_id", "board_id", "external_id"),
        CheckConstraint(
            "fit_score IS NULL OR (fit_score >= 0 AND fit_score <= 100)",
            name="ck_hunter_postings_fit_score",
        ),
        {"schema": HUNTER_SCHEMA},
    )
