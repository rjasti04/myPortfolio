"""Hunter Mail models (connections, secrets, codes, messages, and sender rules)."""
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
    Numeric,
    String,
    Text,
    UniqueConstraint,
    func,
)
from sqlalchemy.dialects.postgresql import JSONB, UUID

from server.db.database import Base
from server.db.schemas import HUNTER_SCHEMA
from server.models.hunter.sealed import SealedMixin


class MailConnection(Base):
    """User mailbox connection (OAuth, IMAP, or forward-only)."""

    __tablename__ = "mail_connections"

    id = Column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    user_id = Column(
        UUID(as_uuid=True),
        ForeignKey("users.id", ondelete="CASCADE"),
        nullable=False,
    )
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    updated_at = Column(DateTime(timezone=True), onupdate=func.now(), nullable=True)

    provider = Column(String(32), nullable=False)
    address = Column(String(255), nullable=False)
    imap_host = Column(String(255), nullable=True)
    imap_port = Column(Integer, nullable=True)
    state = Column(String(32), nullable=False, server_default="active")
    scopes_granted = Column(JSON().with_variant(JSONB, "postgresql"), nullable=True)
    sync_cursor = Column(JSON().with_variant(JSONB, "postgresql"), nullable=True)
    backfill_from = Column(DateTime(timezone=True), nullable=True)
    fast_poll_until = Column(DateTime(timezone=True), nullable=True)
    last_sync_at = Column(DateTime(timezone=True), nullable=True)
    last_success_at = Column(DateTime(timezone=True), nullable=True)
    last_error_code = Column(String(64), nullable=True)
    inbound_address = Column(String(255), nullable=True)

    __table_args__ = (
        UniqueConstraint("id", "user_id", name="uq_hunter_mail_conn_id_user_id"),
        UniqueConstraint("user_id", name="uq_hunter_mail_conn_user_id"),
        CheckConstraint(
            "provider IN ('gmail_oauth', 'ms_graph_oauth', 'imap_app_password', 'fastmail_jmap', 'forward_inbound')",
            name="ck_hunter_mail_conn_provider",
        ),
        {"schema": HUNTER_SCHEMA},
    )


class MailSecret(Base, SealedMixin):
    """Encrypted mailbox token or app password."""

    __tablename__ = "mail_secrets"

    id = Column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    user_id = Column(
        UUID(as_uuid=True),
        ForeignKey("users.id", ondelete="CASCADE"),
        nullable=False,
    )
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    updated_at = Column(DateTime(timezone=True), onupdate=func.now(), nullable=True)

    connection_id = Column(UUID(as_uuid=True), nullable=False)
    kind = Column(String(32), nullable=False)
    version = Column(Integer, nullable=False, server_default="1")
    status = Column(String(32), nullable=False, server_default="current")

    __table_args__ = (
        ForeignKeyConstraint(
            ["connection_id", "user_id"],
            ["hunter.mail_connections.id", "hunter.mail_connections.user_id"],
            ondelete="CASCADE",
            name="fk_hunter_mail_secrets_connection",
        ),
        CheckConstraint(
            "kind IN ('refresh_token', 'app_password', 'jmap_token')",
            name="ck_hunter_mail_secrets_kind",
        ),
        CheckConstraint(
            "status IN ('pending', 'current', 'retired')",
            name="ck_hunter_mail_secrets_status",
        ),
        {"schema": HUNTER_SCHEMA},
    )


class MailCode(Base, SealedMixin):
    """Ephemeral portal verification or OTP code captured from inbound email."""

    __tablename__ = "mail_codes"

    id = Column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    user_id = Column(
        UUID(as_uuid=True),
        ForeignKey("users.id", ondelete="CASCADE"),
        nullable=False,
    )
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    updated_at = Column(DateTime(timezone=True), onupdate=func.now(), nullable=True)

    portal_account_id = Column(UUID(as_uuid=True), nullable=True)
    application_id = Column(UUID(as_uuid=True), nullable=True)
    kind = Column(String(32), nullable=False)

    sender_domain = Column(String(255), nullable=True)
    link_host = Column(String(255), nullable=True)
    received_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    expires_at = Column(DateTime(timezone=True), nullable=False)
    consumed_at = Column(DateTime(timezone=True), nullable=True)

    __table_args__ = (
        ForeignKeyConstraint(
            ["portal_account_id", "user_id"],
            ["hunter.portal_accounts.id", "hunter.portal_accounts.user_id"],
            ondelete="NO ACTION",
            name="fk_hunter_mail_codes_portal_account",
        ),
        ForeignKeyConstraint(
            ["application_id", "user_id"],
            ["hunter.applications.id", "hunter.applications.user_id"],
            ondelete="NO ACTION",
            name="fk_hunter_mail_codes_application",
        ),
        Index("ix_hunter_mail_codes_expires_at", "expires_at"),
        {"schema": HUNTER_SCHEMA},
    )


class MailMessage(Base):
    """Ingested and classified email message metadata."""

    __tablename__ = "mail_messages"

    id = Column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    user_id = Column(
        UUID(as_uuid=True),
        ForeignKey("users.id", ondelete="CASCADE"),
        nullable=False,
    )
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    updated_at = Column(DateTime(timezone=True), onupdate=func.now(), nullable=True)

    connection_id = Column(UUID(as_uuid=True), nullable=False)
    provider_message_id = Column(String(255), nullable=False)
    internet_message_id = Column(String(255), nullable=False)
    thread_key = Column(String(255), nullable=True)
    received_at = Column(DateTime(timezone=True), nullable=False)

    from_domain = Column(String(255), nullable=True)
    from_address = Column(String(255), nullable=True)
    to_tag = Column(String(128), nullable=True)
    subject_redacted = Column(String(200), nullable=True)
    class_ = Column("class", String(64), nullable=True)
    class_source = Column(String(32), nullable=True)
    confidence = Column(Numeric(3, 2), nullable=True)

    application_id = Column(UUID(as_uuid=True), nullable=True)
    portal_account_id = Column(UUID(as_uuid=True), nullable=True)
    extracted = Column(JSON().with_variant(JSONB, "postgresql"), nullable=True)
    excerpt_redacted = Column(Text, nullable=True)
    sensitive_flag = Column(Boolean, nullable=False, server_default="false")
    dkim_aligned = Column(Boolean, nullable=False, server_default="false")

    __table_args__ = (
        UniqueConstraint("id", "user_id", name="uq_hunter_mail_messages_id_user_id"),
        UniqueConstraint("user_id", "internet_message_id", name="uq_hunter_mail_messages_user_msg_id"),
        ForeignKeyConstraint(
            ["connection_id", "user_id"],
            ["hunter.mail_connections.id", "hunter.mail_connections.user_id"],
            ondelete="NO ACTION",
            name="fk_hunter_mail_messages_connection",
        ),
        ForeignKeyConstraint(
            ["application_id", "user_id"],
            ["hunter.applications.id", "hunter.applications.user_id"],
            ondelete="NO ACTION",
            name="fk_hunter_mail_messages_application",
        ),
        ForeignKeyConstraint(
            ["portal_account_id", "user_id"],
            ["hunter.portal_accounts.id", "hunter.portal_accounts.user_id"],
            ondelete="NO ACTION",
            name="fk_hunter_mail_messages_portal_account",
        ),
        {"schema": HUNTER_SCHEMA},
    )


class MailSenderRule(Base):
    """User rule for filtering or prioritizing specific email domains/senders."""

    __tablename__ = "mail_sender_rules"

    id = Column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    user_id = Column(
        UUID(as_uuid=True),
        ForeignKey("users.id", ondelete="CASCADE"),
        nullable=False,
    )
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    updated_at = Column(DateTime(timezone=True), onupdate=func.now(), nullable=True)

    pattern = Column(String(255), nullable=False)
    action = Column(String(32), nullable=False)
    created_by = Column(String(64), nullable=True)

    __table_args__ = (
        UniqueConstraint("user_id", "pattern", name="uq_hunter_mail_sender_rules_user_pattern"),
        CheckConstraint(
            "action IN ('track', 'ignore')",
            name="ck_hunter_mail_sender_rules_action",
        ),
        {"schema": HUNTER_SCHEMA},
    )
