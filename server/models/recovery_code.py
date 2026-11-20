import uuid

from sqlalchemy import Column, DateTime, ForeignKey, String, UUID, func

from server.db.database import Base


class UserRecoveryCode(Base):
    """One single-use 2FA recovery code (services/recovery_codes.py).

    A set of ten is written when 2FA is enabled or the set is regenerated, and
    deleted when 2FA is disabled. Only an HMAC of the normalised code is kept,
    under a key derived from `JWT_SECRET`, so a database-only leak gives
    nothing to brute-force offline. Spent by a conditional UPDATE on `used_at`,
    so two requests presenting the same code cannot both win.
    """

    __tablename__ = "user_recovery_codes"

    id = Column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    user_id = Column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True
    )
    # hex HMAC-SHA256 of the normalised code - never the code itself.
    code_hash = Column(String(64), nullable=False)
    used_at = Column(DateTime(timezone=True), nullable=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)
