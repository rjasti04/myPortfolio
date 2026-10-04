"""Hunter AI Usage ledger model."""
import uuid
from sqlalchemy import (
    BigInteger,
    Column,
    Date,
    DateTime,
    ForeignKey,
    Integer,
    UniqueConstraint,
    func,
)
from sqlalchemy.dialects.postgresql import UUID

from server.db.database import Base
from server.db.schemas import HUNTER_SCHEMA


class AIUsage(Base):
    """Daily Bedrock cost and token spend accounting per user."""

    __tablename__ = "ai_usage"

    id = Column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    user_id = Column(
        UUID(as_uuid=True),
        ForeignKey("users.id", ondelete="CASCADE"),
        nullable=False,
    )
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    updated_at = Column(DateTime(timezone=True), onupdate=func.now(), nullable=True)

    usage_date = Column(Date, nullable=False)
    reserved_micro_usd = Column(BigInteger, nullable=False, server_default="0")
    spent_micro_usd = Column(BigInteger, nullable=False, server_default="0")
    calls = Column(Integer, nullable=False, server_default="0")
    input_tokens = Column(BigInteger, nullable=False, server_default="0")
    output_tokens = Column(BigInteger, nullable=False, server_default="0")

    __table_args__ = (
        UniqueConstraint("user_id", "usage_date", name="uq_hunter_ai_usage_user_date"),
        {"schema": HUNTER_SCHEMA},
    )
