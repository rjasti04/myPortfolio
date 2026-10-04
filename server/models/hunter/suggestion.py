"""Hunter StatusSuggestion model."""
import uuid
from sqlalchemy import (
    CheckConstraint,
    Column,
    DateTime,
    ForeignKey,
    ForeignKeyConstraint,
    Numeric,
    String,
    func,
)
from sqlalchemy.dialects.postgresql import UUID

from server.db.database import Base
from server.db.schemas import HUNTER_SCHEMA


class StatusSuggestion(Base):
    """Suggested status change derived from email or portal sync awaiting user approval."""

    __tablename__ = "status_suggestions"

    id = Column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    user_id = Column(
        UUID(as_uuid=True),
        ForeignKey("users.id", ondelete="CASCADE"),
        nullable=False,
    )
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    updated_at = Column(DateTime(timezone=True), onupdate=func.now(), nullable=True)

    application_id = Column(UUID(as_uuid=True), nullable=False)
    source = Column(String(32), nullable=False)
    source_ref = Column(String(255), nullable=True)
    from_state = Column(String(32), nullable=True)
    to_state = Column(String(32), nullable=False)
    confidence = Column(Numeric(3, 2), nullable=True)
    rule_id = Column(String(64), nullable=True)
    status = Column(String(32), nullable=False, server_default="pending")
    decided_at = Column(DateTime(timezone=True), nullable=True)

    __table_args__ = (
        ForeignKeyConstraint(
            ["application_id", "user_id"],
            ["hunter.applications.id", "hunter.applications.user_id"],
            ondelete="CASCADE",
            name="fk_hunter_status_suggestions_app",
        ),
        CheckConstraint(
            "source IN ('mail', 'portal', 'derived')",
            name="ck_hunter_status_suggestions_source",
        ),
        CheckConstraint(
            "status IN ('pending', 'approved', 'declined', 'auto_applied', 'superseded')",
            name="ck_hunter_status_suggestions_status",
        ),
        {"schema": HUNTER_SCHEMA},
    )
