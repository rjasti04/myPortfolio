"""Hunter Document model (resumes and cover letters)."""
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
    LargeBinary,
    String,
    Text,
    UniqueConstraint,
    func,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB, UUID

from server.db.database import Base
from server.db.schemas import HUNTER_SCHEMA


class Document(Base):
    """Resume, tailored variant, or cover letter."""

    __tablename__ = "documents"

    id = Column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    user_id = Column(
        UUID(as_uuid=True),
        ForeignKey("users.id", ondelete="CASCADE"),
        nullable=False,
    )
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    updated_at = Column(DateTime(timezone=True), onupdate=func.now(), nullable=True)

    kind = Column(String(32), nullable=False)
    label = Column(String(255), nullable=True)
    parent_id = Column(UUID(as_uuid=True), nullable=True)

    mime = Column(String(128), nullable=False)
    filename = Column(String(255), nullable=False)
    content = Column(LargeBinary, nullable=False)
    size_bytes = Column(Integer, nullable=False)
    sha256 = Column(String(64), nullable=False)

    structured = Column(JSON().with_variant(JSONB, "postgresql"), nullable=True)
    immutable_fingerprint = Column(String(64), nullable=True)
    text_plain = Column(Text, nullable=True)
    rewrite_level = Column(Integer, nullable=True)
    verification = Column(JSON().with_variant(JSONB, "postgresql"), nullable=True)

    active_since = Column(DateTime(timezone=True), nullable=True)
    archived_at = Column(DateTime(timezone=True), nullable=True)
    locked_at = Column(DateTime(timezone=True), nullable=True)

    __table_args__ = (
        UniqueConstraint("id", "user_id", name="uq_hunter_documents_id_user_id"),
        ForeignKeyConstraint(
            ["parent_id", "user_id"],
            ["hunter.documents.id", "hunter.documents.user_id"],
            ondelete="NO ACTION",
            name="fk_hunter_documents_parent",
        ),
        Index(
            "ux_hunter_documents_user_active_master",
            "user_id",
            unique=True,
            postgresql_where=text("active_since IS NOT NULL"),
            sqlite_where=text("active_since IS NOT NULL"),
        ),
        CheckConstraint(
            "kind IN ('master_resume', 'tailored_resume', 'cover_letter')",
            name="ck_hunter_documents_kind",
        ),
        CheckConstraint("size_bytes <= 921600", name="ck_hunter_documents_size_bytes"),
        CheckConstraint(
            "rewrite_level IS NULL OR (rewrite_level >= 0 AND rewrite_level <= 3)",
            name="ck_hunter_documents_rewrite_level",
        ),
        CheckConstraint(
            "active_since IS NULL OR (kind = 'master_resume' AND archived_at IS NULL)",
            name="ck_hunter_documents_active_master",
        ),
        CheckConstraint(
            "kind != 'tailored_resume' OR parent_id IS NOT NULL",
            name="ck_hunter_documents_tailored_parent",
        ),
        {"schema": HUNTER_SCHEMA},
    )
