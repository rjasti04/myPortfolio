"""Hunter Answer Bank model."""
import uuid
from sqlalchemy import (
    CHAR,
    CheckConstraint,
    Column,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    JSON,
    String,
    UniqueConstraint,
    func,
)
from sqlalchemy.dialects.postgresql import JSONB, UUID

from server.db.database import Base
from server.db.schemas import HUNTER_SCHEMA
from server.models.hunter.sealed import SealedMixin


class Answer(Base, SealedMixin):
    """User-curated answer bank entry for job application questionnaires."""

    __tablename__ = "answers"

    id = Column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    user_id = Column(
        UUID(as_uuid=True),
        ForeignKey("users.id", ondelete="CASCADE"),
        nullable=False,
    )
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    updated_at = Column(DateTime(timezone=True), onupdate=func.now(), nullable=True)

    question_key = Column(String(120), nullable=False)
    scope = Column(String(140), nullable=False, server_default="global")
    answer_mode = Column(String(24), nullable=False)
    sensitivity = Column(String(24), nullable=False)
    value_kind = Column(String(32), nullable=True)
    value_json = Column(
        JSON(none_as_null=True).with_variant(JSONB(none_as_null=True), "postgresql"),
        nullable=True,
    )


    question_text = Column(String(1000), nullable=True)
    question_options = Column(JSON().with_variant(JSONB, "postgresql"), nullable=True)
    match_hash = Column(CHAR(64), nullable=True)
    source = Column(String(64), nullable=True)
    use_count = Column(Integer, nullable=False, server_default="0")
    last_used_at = Column(DateTime(timezone=True), nullable=True)

    __table_args__ = (
        UniqueConstraint("user_id", "question_key", "scope", name="uq_hunter_answers_user_key_scope"),
        Index("ix_hunter_answers_user_match_hash", "user_id", "match_hash"),
        CheckConstraint(
            "answer_mode IN ('saved', 'ask', 'decline')",
            name="ck_hunter_answers_answer_mode",
        ),
        CheckConstraint(
            "sensitivity IN ('normal', 'special')",
            name="ck_hunter_answers_sensitivity",
        ),
        CheckConstraint(
            "(sensitivity = 'normal' AND value_json IS NOT NULL AND ciphertext IS NULL) OR "
            "(sensitivity = 'special' AND ciphertext IS NOT NULL AND value_json IS NULL)",
            name="ck_hunter_answers_sensitivity_storage",
        ),
        {"schema": HUNTER_SCHEMA},
    )
