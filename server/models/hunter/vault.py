"""`hunter.portal_accounts` and `hunter.portal_secrets`: the credential vault."""

import sqlalchemy as sa
from sqlalchemy import Boolean, CheckConstraint, Column, DateTime, Index, Integer, String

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

PORTAL_ORIGINS = ("bot_created", "user_created_with_generated_password", "user_imported")
PORTAL_STATES = (
    "pending_creation", "awaiting_verification", "active", "needs_attention",
    "locked_out", "user_managed", "deletion_requested", "purged",
)
SECRET_KINDS = ("password", "security_answer", "recovery_note", "session_state")
SECRET_STATUSES = ("pending", "current", "retired")


class HunterPortalAccount(TimestampMixin, Base):
    """An account on an employer's job portal. Never the user's own password:
    Hunter generates one or the user imports a portal-only one.

    "Forget" deletes the secrets and keeps this row as a tombstone
    (`state='purged'`), because applications that used the account still name
    it as evidence of how they were submitted.
    """

    __tablename__ = "portal_accounts"

    id = uuid_pk()
    user_id = user_fk()
    vendor = Column(String(24), nullable=False)
    tenant_id = Column(String(120), nullable=True)
    tenant_host = Column(String(255), nullable=True)
    site_path = Column(String(255), nullable=True)
    # vendor:tenant_host:site_path - one account per portal per user.
    portal_key = Column(String(512), nullable=False)
    company_name = Column(String(200), nullable=True)
    login_url = Column(String(2048), nullable=True)
    # password | sso | magic_link
    auth_kind = Column(String(16), nullable=False, default="password", server_default="password")
    login_email = Column(String(255), nullable=False)
    username = Column(String(255), nullable=True)
    origin = Column(String(40), nullable=False)
    state = Column(String(24), nullable=False, default="user_managed", server_default="user_managed")
    bot_access_enabled = Column(Boolean, nullable=False, default=False, server_default=sa.false())
    status_checks_enabled = Column(Boolean, nullable=False, default=False, server_default=sa.false())
    # Set when an imported password is in a known breach (HIBP range API).
    rotation_recommended = Column(Boolean, nullable=False, default=False, server_default=sa.false())
    consecutive_login_failures = Column(Integer, nullable=False, default=0, server_default=sa.text("0"))
    locked_until = Column(DateTime(timezone=True), nullable=True)
    last_login_at = Column(DateTime(timezone=True), nullable=True)
    # Phase 3 (R98): an email-code vendor's sign-in attempt, stamped by the
    # broker alone - `portal_credentials('login')` sets the start, `mail_code`
    # the one code it took. No worker grant covers either (ADR-028).
    sign_in_started_at = Column(DateTime(timezone=True), nullable=True)
    sign_in_code_taken_at = Column(DateTime(timezone=True), nullable=True)
    last_status_check_at = Column(DateTime(timezone=True), nullable=True)
    next_status_check_at = Column(DateTime(timezone=True), nullable=True)
    # Phase 2: the worker's lease on account work (create, verify, status
    # check), fenced like an application's (R58, R74).
    lease_token = Column(String(64), nullable=True)
    lease_expires_at = Column(DateTime(timezone=True), nullable=True)
    password_policy = Column(JSONType, nullable=True)
    # The consent text shown at sign-up (and its sha256) and which profile
    # fields were used - Phase 2's record of what the bot agreed to.
    details_used = Column(JSONType, nullable=True)
    purged_at = Column(DateTime(timezone=True), nullable=True)

    __table_args__ = (
        sa.UniqueConstraint("user_id", "portal_key", name="uq_hunter_portal_accounts_user_key"),
        owner_key("portal_accounts"),
        # Phase 2: the accounts whose portal status is due a check.
        Index(
            "ix_hunter_portal_accounts_status_check",
            "next_status_check_at",
            postgresql_where=sa.text("status_checks_enabled"),
            sqlite_where=sa.text("status_checks_enabled"),
        ),
        CheckConstraint(in_list("origin", PORTAL_ORIGINS), name="ck_hunter_portal_accounts_origin"),
        CheckConstraint(in_list("state", PORTAL_STATES), name="ck_hunter_portal_accounts_state"),
        CheckConstraint(
            in_list("auth_kind", ("password", "sso", "magic_link")), name="ck_hunter_portal_accounts_auth_kind"
        ),
        {"schema": HUNTER_SCHEMA},
    )


class HunterPortalSecret(SealedMixin, TimestampMixin, Base):
    """One sealed secret for a portal account. Rotation writes a new version and
    retires the old one, which `retention.py` deletes 30 days later."""

    __tablename__ = "portal_secrets"

    id = uuid_pk()
    user_id = user_fk()
    account_id = Column(sa.UUID(as_uuid=True), nullable=False)
    kind = Column(String(16), nullable=False)
    label = Column(String(100), nullable=False, default="", server_default="")
    version = Column(Integer, nullable=False, default=1, server_default=sa.text("1"))
    status = Column(String(8), nullable=False, default="current", server_default="current")
    # user | generator | bot
    created_by = Column(String(16), nullable=False)
    activated_at = Column(DateTime(timezone=True), nullable=True)
    retired_at = Column(DateTime(timezone=True), nullable=True)
    purge_after = Column(DateTime(timezone=True), nullable=True)
    expires_at = Column(DateTime(timezone=True), nullable=True)

    __table_args__ = (
        owned_fk("portal_secrets", "account_id", "portal_accounts", required=True),
        Index("ix_hunter_portal_secrets_user_account", "user_id", "account_id"),
        Index(
            "uq_hunter_portal_secrets_one_current",
            "account_id",
            "kind",
            "label",
            unique=True,
            postgresql_where=sa.text("status = 'current'"),
            sqlite_where=sa.text("status = 'current'"),
        ),
        CheckConstraint(in_list("kind", SECRET_KINDS), name="ck_hunter_portal_secrets_kind"),
        CheckConstraint(in_list("status", SECRET_STATUSES), name="ck_hunter_portal_secrets_status"),
        CheckConstraint("version >= 1", name="ck_hunter_portal_secrets_version"),
        {"schema": HUNTER_SCHEMA},
    )
