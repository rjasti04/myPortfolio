"""Hunter Saved Search model."""
import uuid
from sqlalchemy import (
    Boolean,
    CheckConstraint,
    Column,
    DateTime,
    ForeignKey,
    ForeignKeyConstraint,
    Integer,
    JSON,
    String,
    UniqueConstraint,
    func,
)
from sqlalchemy.dialects.postgresql import JSONB, UUID

from server.db.database import Base
from server.db.schemas import HUNTER_SCHEMA


class Search(Base):
    """Saved search criteria and polling configuration."""

    __tablename__ = "searches"

    id = Column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    user_id = Column(
        UUID(as_uuid=True),
        ForeignKey("users.id", ondelete="CASCADE"),
        nullable=False,
    )
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    updated_at = Column(DateTime(timezone=True), onupdate=func.now(), nullable=True)

    name = Column(String(80), nullable=False)
    criteria = Column(JSON().with_variant(JSONB, "postgresql"), nullable=False)
    criteria_version = Column(Integer, nullable=False, server_default="1")
    auto_queue = Column(Boolean, nullable=False, server_default="false")

    master_document_id = Column(UUID(as_uuid=True), nullable=True)
    rewrite_level_override = Column(Integer, nullable=True)
    apply_mode_override = Column(String(24), nullable=True)
    poll_interval_minutes = Column(Integer, nullable=False, server_default="360")

    last_matched_at = Column(DateTime(timezone=True), nullable=True)
    paused_at = Column(DateTime(timezone=True), nullable=True)

    __table_args__ = (
        UniqueConstraint("id", "user_id", name="uq_hunter_searches_id_user_id"),
        UniqueConstraint("user_id", "name", name="uq_hunter_searches_user_id_name"),
        ForeignKeyConstraint(
            ["master_document_id", "user_id"],
            ["hunter.documents.id", "hunter.documents.user_id"],
            ondelete="NO ACTION",
            name="fk_hunter_searches_master_document",
        ),
        CheckConstraint(
            "poll_interval_minutes >= 60 AND poll_interval_minutes <= 1440",
            name="ck_hunter_searches_poll_interval",
        ),
        CheckConstraint(
            "rewrite_level_override IS NULL OR (rewrite_level_override >= 0 AND rewrite_level_override <= 3)",
            name="ck_hunter_searches_rewrite_override",
        ),
        {"schema": HUNTER_SCHEMA},
    )
