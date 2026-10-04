"""Hunter Board model (public ATS boards for Greenhouse, Lever, Ashby)."""
import uuid
from sqlalchemy import (
    CheckConstraint,
    Column,
    DateTime,
    Index,
    Integer,
    String,
    UniqueConstraint,
    func,
    text,
)
from sqlalchemy.dialects.postgresql import UUID

from server.db.database import Base
from server.db.schemas import HUNTER_SCHEMA


class Board(Base):
    """External ATS job board tracked for polling (shared across users)."""

    __tablename__ = "boards"

    id = Column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    updated_at = Column(DateTime(timezone=True), onupdate=func.now(), nullable=True)

    ats = Column(String(32), nullable=False)
    region = Column(String(32), nullable=False, server_default="us")
    board_token = Column(String(255), nullable=False)
    company_name = Column(String(255), nullable=True)
    company_key = Column(String(255), nullable=True)

    etag = Column(String(255), nullable=True)
    last_modified = Column(String(255), nullable=True)
    next_poll_at = Column(DateTime(timezone=True), nullable=True)
    last_polled_at = Column(DateTime(timezone=True), nullable=True)
    last_http_status = Column(Integer, nullable=True)
    consecutive_failures = Column(Integer, nullable=False, server_default="0")
    disabled_at = Column(DateTime(timezone=True), nullable=True)
    lease_until = Column(DateTime(timezone=True), nullable=True)

    __table_args__ = (
        UniqueConstraint("ats", "region", "board_token", name="uq_hunter_boards_ats_region_token"),
        Index(
            "ix_hunter_boards_next_poll",
            "next_poll_at",
            postgresql_where=text("disabled_at IS NULL"),
            sqlite_where=text("disabled_at IS NULL"),
        ),
        CheckConstraint(
            "ats IN ('greenhouse', 'lever', 'ashby')",
            name="ck_hunter_boards_ats",
        ),
        {"schema": HUNTER_SCHEMA},
    )
