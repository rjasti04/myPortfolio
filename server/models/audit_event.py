from sqlalchemy import BigInteger, Column, DateTime, ForeignKey, Integer, String, func
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.types import JSON
from server.db.database import Base


class AuditEvent(Base):
    __tablename__ = "audit_events"

    id = Column(
        BigInteger().with_variant(Integer, "sqlite"),
        primary_key=True,
        autoincrement=True,
    )
    created_at = Column(
        DateTime(timezone=True), server_default=func.now(), nullable=False, index=True
    )
    event_type = Column(String(64), nullable=False, index=True)
    # ON DELETE SET NULL: an admin's action outlives the actor's account.
    actor_user_id = Column(
        UUID(as_uuid=True),
        ForeignKey("users.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    # ON DELETE CASCADE: a deleted account's own audit rows are purged with it.
    subject_user_id = Column(
        UUID(as_uuid=True),
        ForeignKey("users.id", ondelete="CASCADE"),
        nullable=True,
        index=True,
    )
    ip_address = Column(String(64), nullable=True)
    user_agent = Column(String(512), nullable=True)
    # Extra context: sign-in method, old/new role, etc.
    details = Column(JSON().with_variant(JSONB(), "postgresql"), nullable=True)
