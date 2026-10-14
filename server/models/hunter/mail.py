"""The personal email connector: `mail_connections`, `mail_secrets`,
`mail_codes`, `mail_messages` and `mail_sender_rules`."""

import sqlalchemy as sa
from sqlalchemy import Boolean, CheckConstraint, Column, DateTime, Index, Integer, Numeric, String, Text

from server.db.database import Base
from server.db.schemas import HUNTER_SCHEMA
from server.models.hunter._base import (
    JSONType,
    SealedMixin,
    TimestampMixin,
    in_list,
    owned_fk,
    owner_key,
    user_fk,
    uuid_pk,
)

MAIL_PROVIDERS = (
    "gmail_oauth", "ms_graph_oauth", "imap_app_password", "fastmail_jmap", "forward_inbound",
)
MAIL_CLASSES = (
    "verification", "application_received", "rejection", "interview_invite",
    "assessment_invite", "offer", "recruiter_human_reply", "job_alert", "not_job",
)


class HunterMailConnection(TimestampMixin, Base):
    """The one mailbox a user connects (v1). Read-only: an OAuth grant scoped to
    reading, an IMAP session opened with EXAMINE, or a forwarding alias."""

    __tablename__ = "mail_connections"

    id = uuid_pk()
    user_id = user_fk()
    provider = Column(String(24), nullable=False)
    address = Column(String(255), nullable=True)
    imap_host = Column(String(255), nullable=True)
    imap_port = Column(Integer, nullable=True)
    # pending | active | error | revoked
    state = Column(String(16), nullable=False, default="pending", server_default="pending")
    scopes_granted = Column(String(500), nullable=True)
    sync_cursor = Column(JSONType, nullable=True)
    backfill_from = Column(DateTime(timezone=True), nullable=True)
    fast_poll_until = Column(DateTime(timezone=True), nullable=True)
    last_sync_at = Column(DateTime(timezone=True), nullable=True)
    last_success_at = Column(DateTime(timezone=True), nullable=True)
    last_error_code = Column(String(48), nullable=True)
    inbound_address = Column(String(255), nullable=True)

    __table_args__ = (
        sa.UniqueConstraint("user_id", name="uq_hunter_mail_connections_user"),
        owner_key("mail_connections"),
        sa.UniqueConstraint("inbound_address", name="uq_hunter_mail_connections_inbound"),
        CheckConstraint(in_list("provider", MAIL_PROVIDERS), name="ck_hunter_mail_connections_provider"),
        CheckConstraint(
            in_list("state", ("pending", "active", "error", "revoked")), name="ck_hunter_mail_connections_state"
        ),
        {"schema": HUNTER_SCHEMA},
    )


class HunterMailSecret(SealedMixin, TimestampMixin, Base):
    """A sealed OAuth refresh token or IMAP app password."""

    __tablename__ = "mail_secrets"

    id = uuid_pk()
    user_id = user_fk()
    connection_id = Column(sa.UUID(as_uuid=True), nullable=False)
    kind = Column(String(16), nullable=False)
    version = Column(Integer, nullable=False, default=1, server_default=sa.text("1"))
    status = Column(String(8), nullable=False, default="current", server_default="current")
    retired_at = Column(DateTime(timezone=True), nullable=True)

    __table_args__ = (
        owned_fk("mail_secrets", "connection_id", "mail_connections", required=True),
        Index("ix_hunter_mail_secrets_user_connection", "user_id", "connection_id"),
        CheckConstraint(
            in_list("kind", ("refresh_token", "app_password", "jmap_token")), name="ck_hunter_mail_secrets_kind"
        ),
        CheckConstraint(
            in_list("status", ("pending", "current", "retired")), name="ck_hunter_mail_secrets_status"
        ),
        {"schema": HUNTER_SCHEMA},
    )


class HunterMailCode(SealedMixin, TimestampMixin, Base):
    """A verification code or link lifted from a portal's mail. Sealed, and
    deleted once used or after 900 seconds (`retention.py`)."""

    __tablename__ = "mail_codes"

    id = uuid_pk()
    user_id = user_fk()
    portal_account_id = Column(sa.UUID(as_uuid=True), nullable=True)
    application_id = Column(sa.UUID(as_uuid=True), nullable=True)
    # otp | verify_link | magic_link
    kind = Column(String(16), nullable=False)
    sender_domain = Column(String(255), nullable=True)
    link_host = Column(String(255), nullable=True)
    received_at = Column(DateTime(timezone=True), nullable=False)
    expires_at = Column(DateTime(timezone=True), nullable=False)
    consumed_at = Column(DateTime(timezone=True), nullable=True)

    __table_args__ = (
        owned_fk("mail_codes", "portal_account_id", "portal_accounts", required=False),
        owned_fk("mail_codes", "application_id", "applications", required=False),
        Index("ix_hunter_mail_codes_expires", "expires_at"),
        Index("ix_hunter_mail_codes_user_received", "user_id", "received_at"),
        CheckConstraint(
            in_list("kind", ("otp", "verify_link", "magic_link")), name="ck_hunter_mail_codes_kind"
        ),
        {"schema": HUNTER_SCHEMA},
    )


class HunterMailMessage(TimestampMixin, Base):
    """A message that matched an application, minimised: a redacted subject and
    excerpt (the excerpt is nulled after 30 days), never the body. A message
    that matched nothing is not stored at all, and a credential-class one
    keeps neither subject nor excerpt.
    """

    __tablename__ = "mail_messages"

    id = uuid_pk()
    user_id = user_fk()
    connection_id = Column(sa.UUID(as_uuid=True), nullable=True)
    provider_message_id = Column(String(255), nullable=True)
    internet_message_id = Column(String(998), nullable=False)
    thread_key = Column(String(255), nullable=True)
    received_at = Column(DateTime(timezone=True), nullable=False)
    from_domain = Column(String(255), nullable=True)
    from_address = Column(String(320), nullable=True)
    to_tag = Column(String(64), nullable=True)
    subject_redacted = Column(String(200), nullable=True)
    message_class = Column("class", String(32), nullable=False)
    # rule | llm | user
    class_source = Column(String(16), nullable=False)
    confidence = Column(Numeric(3, 2), nullable=True)
    application_id = Column(sa.UUID(as_uuid=True), nullable=True)
    portal_account_id = Column(sa.UUID(as_uuid=True), nullable=True)
    extracted = Column(JSONType, nullable=True)
    excerpt_redacted = Column(Text, nullable=True)
    sensitive_flag = Column(Boolean, nullable=False, default=False, server_default=sa.false())
    dkim_aligned = Column(Boolean, nullable=False, default=False, server_default=sa.false())

    __table_args__ = (
        sa.UniqueConstraint("user_id", "internet_message_id", name="uq_hunter_mail_messages_user_message"),
        owner_key("mail_messages"),
        owned_fk("mail_messages", "connection_id", "mail_connections", required=False),
        owned_fk("mail_messages", "application_id", "applications", required=False),
        owned_fk("mail_messages", "portal_account_id", "portal_accounts", required=False),
        Index("ix_hunter_mail_messages_application", "application_id"),
        CheckConstraint(in_list('"class"', MAIL_CLASSES), name="ck_hunter_mail_messages_class"),
        {"schema": HUNTER_SCHEMA},
    )


class HunterMailSenderRule(TimestampMixin, Base):
    """A user's own track/ignore rule for a sender address or domain."""

    __tablename__ = "mail_sender_rules"

    id = uuid_pk()
    user_id = user_fk()
    pattern = Column(String(255), nullable=False)
    action = Column(String(8), nullable=False)
    # user | system
    created_by = Column(String(8), nullable=False, default="user", server_default="user")

    __table_args__ = (
        sa.UniqueConstraint("user_id", "pattern", name="uq_hunter_mail_sender_rules_user_pattern"),
        CheckConstraint(in_list("action", ("track", "ignore")), name="ck_hunter_mail_sender_rules_action"),
        {"schema": HUNTER_SCHEMA},
    )
