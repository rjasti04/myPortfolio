from sqlalchemy import BigInteger, Column, DateTime, ForeignKey, String, func
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.types import JSON
from server.db.database import Base
import uuid


def _json_column():
    """JSONB on PostgreSQL, JSON on SQLite (the test harness)."""
    from sqlalchemy import event as sa_event
    from sqlalchemy.engine import Engine
    import sqlite3

    # Resolved at column-definition time via the dialect-aware type system.
    # Using JSONB directly would break SQLite in tests.
    try:
        from sqlalchemy.dialects.postgresql import JSONB as _JSONB
        return _JSONB
    except ImportError:
        return JSON


class AuditEvent(Base):
    __tablename__ = "audit_events"

    # Same BigInteger / autoincrement pattern as user_activity_events.
    id = Column(BigInteger, primary_key=True, autoincrement=True)
    created_at = Column(
        DateTime(timezone=True), server_default=func.now(), nullable=False, index=True
    )
    event_type = Column(String(64), nullable=False, index=True)
    # ON DELETE SET NULL: an admin's action outlives the actor's account.
    actor_user_id = Column(
        String(36),
        ForeignKey("users.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    # ON DELETE CASCADE: a deleted account's own audit rows are purged with it.
    subject_user_id = Column(
        String(36),
        ForeignKey("users.id", ondelete="CASCADE"),
        nullable=True,
        index=True,
    )
    ip_address = Column(String(64), nullable=True)
    user_agent = Column(String(512), nullable=True)
    # Extra context: sign-in method, old/new role, etc.
    details = Column(JSON().with_variant(JSONB(), "postgresql"), nullable=True)
