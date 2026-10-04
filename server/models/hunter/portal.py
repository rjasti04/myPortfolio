"""Hunter PortalAccount and PortalSecret models."""
import uuid
from sqlalchemy import (
    Boolean,
    CheckConstraint,
    Column,
    DateTime,
    ForeignKey,
    ForeignKeyConstraint,
    Index,
    Integer,
    JSON,
    String,
    UniqueConstraint,
    func,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB, UUID

from server.db.database import Base
from server.db.schemas import HUNTER_SCHEMA
from server.models.hunter.sealed import SealedMixin


class PortalAccount(Base):
    """Job portal / ATS candidate account credentials container."""

    __tablename__ = "portal_accounts"

    id = Column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    user_id = Column(
        UUID(as_uuid=True),
        ForeignKey("users.id", ondelete="CASCADE"),
        nullable=False,
    )
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    updated_at = Column(DateTime(timezone=True), onupdate=func.now(), nullable=True)

    vendor = Column(String(64), nullable=False)
    tenant_id = Column(String(255), nullable=True)
    tenant_host = Column(String(255), nullable=True)
    site_path = Column(String(255), nullable=True)
    portal_key = Column(String(512), nullable=False)
    company_name = Column(String(255), nullable=True)
    login_url = Column(String(2048), nullable=False)
    auth_kind = Column(String(32), nullable=False, server_default="password")

    login_email = Column(String(255), nullable=False)
    username = Column(String(255), nullable=True)
    origin = Column(String(64), nullable=False)
    state = Column(String(32), nullable=False, server_default="active")
    bot_access_enabled = Column(Boolean, nullable=False, server_default="true")
    status_checks_enabled = Column(Boolean, nullable=False, server_default="true")

    consecutive_login_failures = Column(Integer, nullable=False, server_default="0")
    locked_until = Column(DateTime(timezone=True), nullable=True)
    last_login_at = Column(DateTime(timezone=True), nullable=True)
    last_status_check_at = Column(DateTime(timezone=True), nullable=True)
    next_status_check_at = Column(DateTime(timezone=True), nullable=True)

    password_policy = Column(JSON().with_variant(JSONB, "postgresql"), nullable=True)
    details_used = Column(JSON().with_variant(JSONB, "postgresql"), nullable=True)
    purged_at = Column(DateTime(timezone=True), nullable=True)

    __table_args__ = (
        UniqueConstraint("id", "user_id", name="uq_hunter_portal_accounts_id_user_id"),
        UniqueConstraint("user_id", "portal_key", name="uq_hunter_portal_accounts_user_portal_key"),
        CheckConstraint(
            "origin IN ('bot_created', 'user_created_with_generated_password', 'user_imported')",
            name="ck_hunter_portal_accounts_origin",
        ),
        CheckConstraint(
            "state IN ('pending_creation', 'awaiting_verification', 'active', 'needs_attention', "
            "'locked_out', 'user_managed', 'deletion_requested', 'purged')",
            name="ck_hunter_portal_accounts_state",
        ),
        {"schema": HUNTER_SCHEMA},
    )


class PortalSecret(Base, SealedMixin):
    """Encrypted credential or session secret for a portal account."""

    __tablename__ = "portal_secrets"

    id = Column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    user_id = Column(
        UUID(as_uuid=True),
        ForeignKey("users.id", ondelete="CASCADE"),
        nullable=False,
    )
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    updated_at = Column(DateTime(timezone=True), onupdate=func.now(), nullable=True)

    account_id = Column(UUID(as_uuid=True), nullable=False)
    kind = Column(String(32), nullable=False)
    label = Column(String(128), nullable=False, server_default="default")
    version = Column(Integer, nullable=False, server_default="1")
    status = Column(String(32), nullable=False, server_default="current")

    created_by = Column(String(64), nullable=True)
    activated_at = Column(DateTime(timezone=True), nullable=True)
    retired_at = Column(DateTime(timezone=True), nullable=True)
    purge_after = Column(DateTime(timezone=True), nullable=True)
    expires_at = Column(DateTime(timezone=True), nullable=True)

    __table_args__ = (
        ForeignKeyConstraint(
            ["account_id", "user_id"],
            ["hunter.portal_accounts.id", "hunter.portal_accounts.user_id"],
            ondelete="CASCADE",
            name="fk_hunter_portal_secrets_account",
        ),
        Index(
            "ux_hunter_portal_secrets_current",
            "account_id",
            "kind",
            "label",
            unique=True,
            postgresql_where=text("status = 'current'"),
            sqlite_where=text("status = 'current'"),
        ),
        CheckConstraint(
            "kind IN ('password', 'security_answer', 'recovery_note', 'session_state')",
            name="ck_hunter_portal_secrets_kind",
        ),
        CheckConstraint(
            "status IN ('pending', 'current', 'retired')",
            name="ck_hunter_portal_secrets_status",
        ),
        {"schema": HUNTER_SCHEMA},
    )
