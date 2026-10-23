"""`hunter.ai_keys`: a user's own Amazon Bedrock API keys (ADR-030).

The key itself is sealed under the `model` KMS purpose (`SealedMixin`); its
context binds the user, the row, its version and its region, so a ciphertext
copied onto another row or re-pointed at another region will not open.

At most one key per user is active (`active_since`), the same pattern as the
active master resume; none active means the System key. Never granted to the
browser worker (`worker_grants.FORBIDDEN`).
"""

import sqlalchemy as sa
from sqlalchemy import BigInteger, Boolean, CheckConstraint, Column, DateTime, Index, Integer, String, UniqueConstraint

from server.db.database import Base
from server.db.schemas import HUNTER_SCHEMA
from server.models.hunter._base import SealedMixin, TimestampMixin, user_fk, uuid_pk


class HunterAIKey(SealedMixin, TimestampMixin, Base):
    __tablename__ = "ai_keys"

    id = uuid_pk()
    user_id = user_fk()
    label = Column(String(60), nullable=False)
    region = Column(String(32), nullable=False)
    model_id = Column(String(128), nullable=False)
    key_hint = Column(String(8), nullable=False)
    reads_documents = Column(Boolean, nullable=False, default=False, server_default=sa.false())
    version = Column(Integer, nullable=False, default=1, server_default=sa.text("1"))
    active_since = Column(DateTime(timezone=True), nullable=True)
    last_used_at = Column(DateTime(timezone=True), nullable=True)
    last_checked_at = Column(DateTime(timezone=True), nullable=True)
    last_error = Column(String(48), nullable=True)
    calls = Column(Integer, nullable=False, default=0, server_default=sa.text("0"))
    input_tokens = Column(BigInteger, nullable=False, default=0, server_default=sa.text("0"))
    output_tokens = Column(BigInteger, nullable=False, default=0, server_default=sa.text("0"))

    __table_args__ = (
        UniqueConstraint("user_id", "label", name="uq_hunter_ai_keys_user_label"),
        # At most one active key per user. Activation clears the old one and
        # sets the new one in a single transaction.
        Index(
            "uq_hunter_ai_keys_one_active",
            "user_id",
            unique=True,
            postgresql_where=sa.text("active_since IS NOT NULL"),
            sqlite_where=sa.text("active_since IS NOT NULL"),
        ),
        CheckConstraint("version >= 1", name="ck_hunter_ai_keys_version"),
        CheckConstraint("calls >= 0", name="ck_hunter_ai_keys_calls"),
        {"schema": HUNTER_SCHEMA},
    )
