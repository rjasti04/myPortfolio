"""add hunter schema, tables and step_up_at to refresh_tokens

Hunter — job-application copilot (ADR-027).
Creates the isolated 'hunter' schema containing 17 tables, composite foreign keys
scoped to (parent_id, user_id), envelope encryption columns, and indexes.
Also adds nullable `refresh_tokens.step_up_at` to support step-up authentication.

Revision ID: p9e0f1a2b3c4
Revises: o8d9e0f1a2b3
"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "p9e0f1a2b3c4"
down_revision: Union[str, Sequence[str], None] = "o8d9e0f1a2b3"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    # ── 1. Create hunter schema ─────────────────────────────────────────────
    op.execute("CREATE SCHEMA IF NOT EXISTS hunter")

    # ── 2. Add step_up_at to refresh_tokens in public schema ────────────────
    op.add_column(
        "refresh_tokens",
        sa.Column("step_up_at", sa.DateTime(timezone=True), nullable=True),
    )

    # ── 3. Create hunter.profiles ───────────────────────────────────────────
    op.create_table(
        "profiles",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("user_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("legal_first_name", sa.String(length=100), nullable=True),
        sa.Column("legal_middle_name", sa.String(length=100), nullable=True),
        sa.Column("legal_last_name", sa.String(length=100), nullable=True),
        sa.Column("preferred_name", sa.String(length=100), nullable=True),
        sa.Column("contact_email", sa.String(length=255), nullable=False),
        sa.Column("phone_e164", sa.String(length=32), nullable=True),
        sa.Column("city", sa.String(length=100), nullable=True),
        sa.Column("region", sa.String(length=100), nullable=True),
        sa.Column("postal_code", sa.String(length=32), nullable=True),
        sa.Column("country", sa.String(length=100), nullable=True),
        sa.Column("links", postgresql.JSONB(astext_type=sa.Text()).with_variant(sa.JSON(), "sqlite"), nullable=True),
        sa.Column("current_employer", sa.String(length=255), nullable=True),
        sa.Column("current_title", sa.String(length=255), nullable=True),
        sa.Column("apply_mode", sa.String(length=24), server_default="review_each", nullable=False),
        sa.Column("auto_min_fit_score", sa.Integer(), nullable=True),
        sa.Column("auto_mode_confirmed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("default_rewrite_level", sa.Integer(), server_default="1", nullable=False),
        sa.Column("cover_letter_mode", sa.String(length=24), nullable=True),
        sa.Column("pace_max_per_day", sa.Integer(), server_default="10", nullable=False),
        sa.Column("pace_min_interval_minutes", sa.Integer(), server_default="60", nullable=False),
        sa.Column("pace_active_start_min", sa.Integer(), server_default="540", nullable=False),
        sa.Column("pace_active_end_min", sa.Integer(), server_default="1080", nullable=False),
        sa.Column("pace_timezone", sa.String(length=64), server_default="UTC", nullable=False),
        sa.Column("pace_active_days", sa.Integer(), server_default="31", nullable=False),
        sa.Column("per_company_cap_30d", sa.Integer(), server_default="2", nullable=False),
        sa.Column("max_open_per_company", sa.Integer(), server_default="3", nullable=False),
        sa.Column("max_ready_backlog", sa.Integer(), server_default="15", nullable=False),
        sa.Column("ai_daily_budget_usd", sa.Numeric(precision=6, scale=2), server_default="1.00", nullable=False),
        sa.Column("ghost_after_days", sa.Integer(), server_default="30", nullable=False),
        sa.Column("skills_inventory", postgresql.JSONB(astext_type=sa.Text()).with_variant(sa.JSON(), "sqlite"), nullable=True),
        sa.Column("regions", postgresql.JSONB(astext_type=sa.Text()).with_variant(sa.JSON(), "sqlite"), nullable=True),
        sa.Column("portal_automation", postgresql.JSONB(astext_type=sa.Text()).with_variant(sa.JSON(), "sqlite"), nullable=True),
        sa.Column("portal_consent_version", sa.String(length=32), nullable=True),
        sa.Column("portal_consent_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("use_plus_alias", sa.Boolean(), server_default="false", nullable=False),
        sa.Column("next_eligible_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("paused_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("paused_reason", sa.String(length=64), nullable=True),
        sa.Column("admin_max_per_day", sa.Integer(), nullable=True),
        sa.Column("admin_suspended_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("warmup_remaining", sa.Integer(), server_default="5", nullable=False),
        sa.Column("onboarding_completed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("automation_terms_ack_at", sa.DateTime(timezone=True), nullable=True),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("user_id", name="uq_hunter_profiles_user_id"),
        sa.CheckConstraint(
            "apply_mode IN ('copilot','review_each','review_documents','auto_strong','auto_all','paused')",
            name="ck_hunter_profiles_apply_mode",
        ),
        sa.CheckConstraint(
            "default_rewrite_level >= 0 AND default_rewrite_level <= 3",
            name="ck_hunter_profiles_rewrite_level",
        ),
        sa.CheckConstraint(
            "pace_max_per_day >= 1 AND pace_max_per_day <= 25",
            name="ck_hunter_profiles_pace_max_per_day",
        ),
        sa.CheckConstraint(
            "pace_min_interval_minutes >= 15 AND pace_min_interval_minutes <= 1440",
            name="ck_hunter_profiles_pace_min_interval",
        ),
        sa.CheckConstraint(
            "pace_active_start_min >= 0 AND pace_active_start_min <= 1380",
            name="ck_hunter_profiles_pace_start_min",
        ),
        sa.CheckConstraint(
            "pace_active_end_min >= 60 AND pace_active_end_min <= 1440",
            name="ck_hunter_profiles_pace_end_min",
        ),
        sa.CheckConstraint(
            "pace_active_days >= 1 AND pace_active_days <= 127",
            name="ck_hunter_profiles_pace_active_days",
        ),
        sa.CheckConstraint(
            "per_company_cap_30d >= 1 AND per_company_cap_30d <= 5",
            name="ck_hunter_profiles_per_company_cap",
        ),
        sa.CheckConstraint(
            "auto_min_fit_score IS NULL OR (auto_min_fit_score >= 0 AND auto_min_fit_score <= 100)",
            name="ck_hunter_profiles_auto_min_fit",
        ),
        schema="hunter",
    )

    # ── 4. Create hunter.answers ────────────────────────────────────────────
    op.create_table(
        "answers",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("user_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("question_key", sa.String(length=120), nullable=False),
        sa.Column("scope", sa.String(length=140), server_default="global", nullable=False),
        sa.Column("answer_mode", sa.String(length=24), nullable=False),
        sa.Column("sensitivity", sa.String(length=24), nullable=False),
        sa.Column("value_kind", sa.String(length=32), nullable=True),
        sa.Column("value_json", postgresql.JSONB(astext_type=sa.Text()).with_variant(sa.JSON(), "sqlite"), nullable=True),
        sa.Column("ciphertext", sa.LargeBinary(), nullable=True),
        sa.Column("nonce", sa.LargeBinary(), nullable=True),
        sa.Column("wrapped_dek", sa.LargeBinary(), nullable=True),
        sa.Column("kms_key_arn", sa.String(length=255), nullable=True),
        sa.Column("alg", sa.String(length=32), nullable=True),
        sa.Column("enc_context", postgresql.JSONB(astext_type=sa.Text()).with_variant(sa.JSON(), "sqlite"), nullable=True),
        sa.Column("question_text", sa.String(length=1000), nullable=True),
        sa.Column("question_options", postgresql.JSONB(astext_type=sa.Text()).with_variant(sa.JSON(), "sqlite"), nullable=True),
        sa.Column("match_hash", sa.CHAR(length=64), nullable=True),
        sa.Column("source", sa.String(length=64), nullable=True),
        sa.Column("use_count", sa.Integer(), server_default="0", nullable=False),
        sa.Column("last_used_at", sa.DateTime(timezone=True), nullable=True),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("user_id", "question_key", "scope", name="uq_hunter_answers_user_key_scope"),
        sa.CheckConstraint(
            "answer_mode IN ('saved', 'ask', 'decline')",
            name="ck_hunter_answers_answer_mode",
        ),
        sa.CheckConstraint(
            "sensitivity IN ('normal', 'special')",
            name="ck_hunter_answers_sensitivity",
        ),
        sa.CheckConstraint(
            "(sensitivity = 'normal' AND value_json IS NOT NULL AND ciphertext IS NULL) OR "
            "(sensitivity = 'special' AND ciphertext IS NOT NULL AND value_json IS NULL)",
            name="ck_hunter_answers_sensitivity_storage",
        ),
        schema="hunter",
    )
    op.create_index(
        "ix_hunter_answers_user_match_hash",
        "answers",
        ["user_id", "match_hash"],
        schema="hunter",
    )

    # ── 5. Create hunter.documents ──────────────────────────────────────────
    op.create_table(
        "documents",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("user_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("kind", sa.String(length=32), nullable=False),
        sa.Column("label", sa.String(length=255), nullable=True),
        sa.Column("parent_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("mime", sa.String(length=128), nullable=False),
        sa.Column("filename", sa.String(length=255), nullable=False),
        sa.Column("content", sa.LargeBinary(), nullable=False),
        sa.Column("size_bytes", sa.Integer(), nullable=False),
        sa.Column("sha256", sa.String(length=64), nullable=False),
        sa.Column("structured", postgresql.JSONB(astext_type=sa.Text()).with_variant(sa.JSON(), "sqlite"), nullable=True),
        sa.Column("immutable_fingerprint", sa.String(length=64), nullable=True),
        sa.Column("text_plain", sa.Text(), nullable=True),
        sa.Column("rewrite_level", sa.Integer(), nullable=True),
        sa.Column("verification", postgresql.JSONB(astext_type=sa.Text()).with_variant(sa.JSON(), "sqlite"), nullable=True),
        sa.Column("active_since", sa.DateTime(timezone=True), nullable=True),
        sa.Column("archived_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("locked_at", sa.DateTime(timezone=True), nullable=True),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(
            ["parent_id", "user_id"],
            ["hunter.documents.id", "hunter.documents.user_id"],
            ondelete="NO ACTION",
            name="fk_hunter_documents_parent",
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("id", "user_id", name="uq_hunter_documents_id_user_id"),
        sa.CheckConstraint(
            "kind IN ('master_resume', 'tailored_resume', 'cover_letter')",
            name="ck_hunter_documents_kind",
        ),
        sa.CheckConstraint("size_bytes <= 921600", name="ck_hunter_documents_size_bytes"),
        sa.CheckConstraint(
            "rewrite_level IS NULL OR (rewrite_level >= 0 AND rewrite_level <= 3)",
            name="ck_hunter_documents_rewrite_level",
        ),
        sa.CheckConstraint(
            "active_since IS NULL OR (kind = 'master_resume' AND archived_at IS NULL)",
            name="ck_hunter_documents_active_master",
        ),
        sa.CheckConstraint(
            "kind != 'tailored_resume' OR parent_id IS NOT NULL",
            name="ck_hunter_documents_tailored_parent",
        ),
        schema="hunter",
    )
    op.create_index(
        "ux_hunter_documents_user_active_master",
        "documents",
        ["user_id"],
        unique=True,
        schema="hunter",
        postgresql_where=sa.text("active_since IS NOT NULL"),
    )

    # ── 6. Create hunter.searches ───────────────────────────────────────────
    op.create_table(
        "searches",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("user_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("name", sa.String(length=80), nullable=False),
        sa.Column("criteria", postgresql.JSONB(astext_type=sa.Text()).with_variant(sa.JSON(), "sqlite"), nullable=False),
        sa.Column("criteria_version", sa.Integer(), server_default="1", nullable=False),
        sa.Column("auto_queue", sa.Boolean(), server_default="false", nullable=False),
        sa.Column("master_document_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("rewrite_level_override", sa.Integer(), nullable=True),
        sa.Column("apply_mode_override", sa.String(length=24), nullable=True),
        sa.Column("poll_interval_minutes", sa.Integer(), server_default="360", nullable=False),
        sa.Column("last_matched_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("paused_at", sa.DateTime(timezone=True), nullable=True),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(
            ["master_document_id", "user_id"],
            ["hunter.documents.id", "hunter.documents.user_id"],
            ondelete="NO ACTION",
            name="fk_hunter_searches_master_document",
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("id", "user_id", name="uq_hunter_searches_id_user_id"),
        sa.UniqueConstraint("user_id", "name", name="uq_hunter_searches_user_id_name"),
        sa.CheckConstraint(
            "poll_interval_minutes >= 60 AND poll_interval_minutes <= 1440",
            name="ck_hunter_searches_poll_interval",
        ),
        sa.CheckConstraint(
            "rewrite_level_override IS NULL OR (rewrite_level_override >= 0 AND rewrite_level_override <= 3)",
            name="ck_hunter_searches_rewrite_override",
        ),
        schema="hunter",
    )

    # ── 7. Create hunter.boards (no user_id) ────────────────────────────────
    op.create_table(
        "boards",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("ats", sa.String(length=32), nullable=False),
        sa.Column("region", sa.String(length=32), server_default="us", nullable=False),
        sa.Column("board_token", sa.String(length=255), nullable=False),
        sa.Column("company_name", sa.String(length=255), nullable=True),
        sa.Column("company_key", sa.String(length=255), nullable=True),
        sa.Column("etag", sa.String(length=255), nullable=True),
        sa.Column("last_modified", sa.String(length=255), nullable=True),
        sa.Column("next_poll_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("last_polled_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("last_http_status", sa.Integer(), nullable=True),
        sa.Column("consecutive_failures", sa.Integer(), server_default="0", nullable=False),
        sa.Column("disabled_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("lease_until", sa.DateTime(timezone=True), nullable=True),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("ats", "region", "board_token", name="uq_hunter_boards_ats_region_token"),
        sa.CheckConstraint(
            "ats IN ('greenhouse', 'lever', 'ashby')",
            name="ck_hunter_boards_ats",
        ),
        schema="hunter",
    )
    op.create_index(
        "ix_hunter_boards_next_poll",
        "boards",
        ["next_poll_at"],
        schema="hunter",
        postgresql_where=sa.text("disabled_at IS NULL"),
    )

    # ── 8. Create hunter.portal_accounts ────────────────────────────────────
    op.create_table(
        "portal_accounts",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("user_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("vendor", sa.String(length=64), nullable=False),
        sa.Column("tenant_id", sa.String(length=255), nullable=True),
        sa.Column("tenant_host", sa.String(length=255), nullable=True),
        sa.Column("site_path", sa.String(length=255), nullable=True),
        sa.Column("portal_key", sa.String(length=512), nullable=False),
        sa.Column("company_name", sa.String(length=255), nullable=True),
        sa.Column("login_url", sa.String(length=2048), nullable=False),
        sa.Column("auth_kind", sa.String(length=32), server_default="password", nullable=False),
        sa.Column("login_email", sa.String(length=255), nullable=False),
        sa.Column("username", sa.String(length=255), nullable=True),
        sa.Column("origin", sa.String(length=64), nullable=False),
        sa.Column("state", sa.String(length=32), server_default="active", nullable=False),
        sa.Column("bot_access_enabled", sa.Boolean(), server_default="true", nullable=False),
        sa.Column("status_checks_enabled", sa.Boolean(), server_default="true", nullable=False),
        sa.Column("consecutive_login_failures", sa.Integer(), server_default="0", nullable=False),
        sa.Column("locked_until", sa.DateTime(timezone=True), nullable=True),
        sa.Column("last_login_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("last_status_check_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("next_status_check_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("password_policy", postgresql.JSONB(astext_type=sa.Text()).with_variant(sa.JSON(), "sqlite"), nullable=True),
        sa.Column("details_used", postgresql.JSONB(astext_type=sa.Text()).with_variant(sa.JSON(), "sqlite"), nullable=True),
        sa.Column("purged_at", sa.DateTime(timezone=True), nullable=True),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("id", "user_id", name="uq_hunter_portal_accounts_id_user_id"),
        sa.UniqueConstraint("user_id", "portal_key", name="uq_hunter_portal_accounts_user_portal_key"),
        sa.CheckConstraint(
            "origin IN ('bot_created', 'user_created_with_generated_password', 'user_imported')",
            name="ck_hunter_portal_accounts_origin",
        ),
        sa.CheckConstraint(
            "state IN ('pending_creation', 'awaiting_verification', 'active', 'needs_attention', "
            "'locked_out', 'user_managed', 'deletion_requested', 'purged')",
            name="ck_hunter_portal_accounts_state",
        ),
        schema="hunter",
    )

    # ── 9. Create hunter.portal_secrets ─────────────────────────────────────
    op.create_table(
        "portal_secrets",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("user_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("account_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("kind", sa.String(length=32), nullable=False),
        sa.Column("label", sa.String(length=128), server_default="default", nullable=False),
        sa.Column("version", sa.Integer(), server_default="1", nullable=False),
        sa.Column("status", sa.String(length=32), server_default="current", nullable=False),
        sa.Column("ciphertext", sa.LargeBinary(), nullable=True),
        sa.Column("nonce", sa.LargeBinary(), nullable=True),
        sa.Column("wrapped_dek", sa.LargeBinary(), nullable=True),
        sa.Column("kms_key_arn", sa.String(length=255), nullable=True),
        sa.Column("alg", sa.String(length=32), nullable=True),
        sa.Column("enc_context", postgresql.JSONB(astext_type=sa.Text()).with_variant(sa.JSON(), "sqlite"), nullable=True),
        sa.Column("created_by", sa.String(length=64), nullable=True),
        sa.Column("activated_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("retired_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("purge_after", sa.DateTime(timezone=True), nullable=True),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=True),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(
            ["account_id", "user_id"],
            ["hunter.portal_accounts.id", "hunter.portal_accounts.user_id"],
            ondelete="CASCADE",
            name="fk_hunter_portal_secrets_account",
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.CheckConstraint(
            "kind IN ('password', 'security_answer', 'recovery_note', 'session_state')",
            name="ck_hunter_portal_secrets_kind",
        ),
        sa.CheckConstraint(
            "status IN ('pending', 'current', 'retired')",
            name="ck_hunter_portal_secrets_status",
        ),
        schema="hunter",
    )
    op.create_index(
        "ux_hunter_portal_secrets_current",
        "portal_secrets",
        ["account_id", "kind", "label"],
        unique=True,
        schema="hunter",
        postgresql_where=sa.text("status = 'current'"),
    )

    # ── 10. Create hunter.mail_connections ──────────────────────────────────
    op.create_table(
        "mail_connections",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("user_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("provider", sa.String(length=32), nullable=False),
        sa.Column("address", sa.String(length=255), nullable=False),
        sa.Column("imap_host", sa.String(length=255), nullable=True),
        sa.Column("imap_port", sa.Integer(), nullable=True),
        sa.Column("state", sa.String(length=32), server_default="active", nullable=False),
        sa.Column("scopes_granted", postgresql.JSONB(astext_type=sa.Text()).with_variant(sa.JSON(), "sqlite"), nullable=True),
        sa.Column("sync_cursor", postgresql.JSONB(astext_type=sa.Text()).with_variant(sa.JSON(), "sqlite"), nullable=True),
        sa.Column("backfill_from", sa.DateTime(timezone=True), nullable=True),
        sa.Column("fast_poll_until", sa.DateTime(timezone=True), nullable=True),
        sa.Column("last_sync_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("last_success_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("last_error_code", sa.String(length=64), nullable=True),
        sa.Column("inbound_address", sa.String(length=255), nullable=True),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("id", "user_id", name="uq_hunter_mail_conn_id_user_id"),
        sa.UniqueConstraint("user_id", name="uq_hunter_mail_conn_user_id"),
        sa.CheckConstraint(
            "provider IN ('gmail_oauth', 'ms_graph_oauth', 'imap_app_password', 'fastmail_jmap', 'forward_inbound')",
            name="ck_hunter_mail_conn_provider",
        ),
        schema="hunter",
    )

    # ── 11. Create hunter.mail_secrets ──────────────────────────────────────
    op.create_table(
        "mail_secrets",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("user_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("connection_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("kind", sa.String(length=32), nullable=False),
        sa.Column("version", sa.Integer(), server_default="1", nullable=False),
        sa.Column("status", sa.String(length=32), server_default="current", nullable=False),
        sa.Column("ciphertext", sa.LargeBinary(), nullable=True),
        sa.Column("nonce", sa.LargeBinary(), nullable=True),
        sa.Column("wrapped_dek", sa.LargeBinary(), nullable=True),
        sa.Column("kms_key_arn", sa.String(length=255), nullable=True),
        sa.Column("alg", sa.String(length=32), nullable=True),
        sa.Column("enc_context", postgresql.JSONB(astext_type=sa.Text()).with_variant(sa.JSON(), "sqlite"), nullable=True),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(
            ["connection_id", "user_id"],
            ["hunter.mail_connections.id", "hunter.mail_connections.user_id"],
            ondelete="CASCADE",
            name="fk_hunter_mail_secrets_connection",
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.CheckConstraint(
            "kind IN ('refresh_token', 'app_password', 'jmap_token')",
            name="ck_hunter_mail_secrets_kind",
        ),
        sa.CheckConstraint(
            "status IN ('pending', 'current', 'retired')",
            name="ck_hunter_mail_secrets_status",
        ),
        schema="hunter",
    )

    # ── 12. Create hunter.ai_usage ──────────────────────────────────────────
    op.create_table(
        "ai_usage",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("user_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("usage_date", sa.Date(), nullable=False),
        sa.Column("reserved_micro_usd", sa.BigInteger(), server_default="0", nullable=False),
        sa.Column("spent_micro_usd", sa.BigInteger(), server_default="0", nullable=False),
        sa.Column("calls", sa.Integer(), server_default="0", nullable=False),
        sa.Column("input_tokens", sa.BigInteger(), server_default="0", nullable=False),
        sa.Column("output_tokens", sa.BigInteger(), server_default="0", nullable=False),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("user_id", "usage_date", name="uq_hunter_ai_usage_user_date"),
        schema="hunter",
    )

    # ── 13. Create hunter.mail_sender_rules ─────────────────────────────────
    op.create_table(
        "mail_sender_rules",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("user_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("pattern", sa.String(length=255), nullable=False),
        sa.Column("action", sa.String(length=32), nullable=False),
        sa.Column("created_by", sa.String(length=64), nullable=True),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("user_id", "pattern", name="uq_hunter_mail_sender_rules_user_pattern"),
        sa.CheckConstraint(
            "action IN ('track', 'ignore')",
            name="ck_hunter_mail_sender_rules_action",
        ),
        schema="hunter",
    )

    # ── 14. Create hunter.postings ──────────────────────────────────────────
    op.create_table(
        "postings",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("user_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("canonical_key", sa.String(length=300), nullable=False),
        sa.Column("duplicate_of_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("source", sa.String(length=64), nullable=False),
        sa.Column("source_kind", sa.String(length=32), nullable=True),
        sa.Column("search_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("board_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("target", sa.String(length=64), nullable=True),
        sa.Column("external_id", sa.String(length=255), nullable=True),
        sa.Column("shared_url", sa.String(length=2048), nullable=True),
        sa.Column("canonical_url", sa.String(length=2048), nullable=True),
        sa.Column("apply_url", sa.String(length=2048), nullable=True),
        sa.Column("resolved_ats_url", sa.String(length=2048), nullable=True),
        sa.Column("resolution_state", sa.String(length=32), nullable=True),
        sa.Column("title", sa.String(length=255), nullable=False),
        sa.Column("company", sa.String(length=255), nullable=False),
        sa.Column("company_key", sa.String(length=255), nullable=True),
        sa.Column("locations", postgresql.JSONB(astext_type=sa.Text()).with_variant(sa.JSON(), "sqlite"), nullable=True),
        sa.Column("workplace_type", sa.String(length=32), nullable=True),
        sa.Column("employment_type", sa.String(length=32), nullable=True),
        sa.Column("salary_min", sa.Numeric(precision=12, scale=2), nullable=True),
        sa.Column("salary_max", sa.Numeric(precision=12, scale=2), nullable=True),
        sa.Column("salary_currency", sa.String(length=3), nullable=True),
        sa.Column("posted_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("first_seen_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.Column("last_seen_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("closed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("jd_text", sa.Text(), nullable=True),
        sa.Column("jd_sha256", sa.String(length=64), nullable=True),
        sa.Column("jd_source", sa.String(length=64), nullable=True),
        sa.Column("jd_fetched_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("extracted", postgresql.JSONB(astext_type=sa.Text()).with_variant(sa.JSON(), "sqlite"), nullable=True),
        sa.Column("form_schema", postgresql.JSONB(astext_type=sa.Text()).with_variant(sa.JSON(), "sqlite"), nullable=True),
        sa.Column("form_schema_sha256", sa.String(length=64), nullable=True),
        sa.Column("fit_score", sa.Integer(), nullable=True),
        sa.Column("fit_detail", postgresql.JSONB(astext_type=sa.Text()).with_variant(sa.JSON(), "sqlite"), nullable=True),
        sa.Column("source_message_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["board_id"], ["hunter.boards.id"], ondelete="SET NULL"),
        sa.ForeignKeyConstraint(
            ["duplicate_of_id", "user_id"],
            ["hunter.postings.id", "hunter.postings.user_id"],
            ondelete="NO ACTION",
            name="fk_hunter_postings_duplicate_of",
        ),
        sa.ForeignKeyConstraint(
            ["search_id", "user_id"],
            ["hunter.searches.id", "hunter.searches.user_id"],
            ondelete="NO ACTION",
            name="fk_hunter_postings_search",
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("id", "user_id", name="uq_hunter_postings_id_user_id"),
        sa.UniqueConstraint("user_id", "canonical_key", name="uq_hunter_postings_user_canonical_key"),
        sa.CheckConstraint(
            "fit_score IS NULL OR (fit_score >= 0 AND fit_score <= 100)",
            name="ck_hunter_postings_fit_score",
        ),
        schema="hunter",
    )
    op.create_index(
        "ix_hunter_postings_board_external_id",
        "postings",
        ["board_id", "external_id"],
        schema="hunter",
    )

    # ── 15. Create hunter.applications ──────────────────────────────────────
    op.create_table(
        "applications",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("user_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("posting_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("search_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("status", sa.String(length=32), server_default="discovered", nullable=False),
        sa.Column("status_changed_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.Column("block_reason", sa.String(length=64), nullable=True),
        sa.Column("resume_status", sa.String(length=32), nullable=True),
        sa.Column("target", sa.String(length=64), nullable=True),
        sa.Column("executor", sa.String(length=32), nullable=True),
        sa.Column("apply_url", sa.String(length=2048), nullable=True),
        sa.Column("company_key", sa.String(length=255), nullable=True),
        sa.Column("apply_mode_at_decision", sa.String(length=24), nullable=True),
        sa.Column("rewrite_level", sa.Integer(), nullable=True),
        sa.Column("fit_score", sa.Integer(), nullable=True),
        sa.Column("fit_reasons", postgresql.JSONB(astext_type=sa.Text()).with_variant(sa.JSON(), "sqlite"), nullable=True),
        sa.Column("document_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("cover_letter_document_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("answers_plan", postgresql.JSONB(astext_type=sa.Text()).with_variant(sa.JSON(), "sqlite"), nullable=True),
        sa.Column("unverified_claims", postgresql.JSONB(astext_type=sa.Text()).with_variant(sa.JSON(), "sqlite"), nullable=True),
        sa.Column("package_sha256", sa.String(length=64), nullable=True),
        sa.Column("approved_snapshot_sha256", sa.String(length=64), nullable=True),
        sa.Column("approved_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("approved_by", sa.String(length=64), nullable=True),
        sa.Column("scheduled_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("lease_owner", sa.String(length=128), nullable=True),
        sa.Column("lease_token", sa.String(length=128), nullable=True),
        sa.Column("lease_expires_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("attempt_count", sa.Integer(), server_default="0", nullable=False),
        sa.Column("submit_started_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("first_click_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("submit_clicked_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("awaiting_code_until", sa.DateTime(timezone=True), nullable=True),
        sa.Column("submitted_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("submitted_via", sa.String(length=32), nullable=True),
        sa.Column("confirmation", postgresql.JSONB(astext_type=sa.Text()).with_variant(sa.JSON(), "sqlite"), nullable=True),
        sa.Column("submitted_document_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("submitted_document_sha256", sa.String(length=64), nullable=True),
        sa.Column("ciphertext", sa.LargeBinary(), nullable=True),
        sa.Column("nonce", sa.LargeBinary(), nullable=True),
        sa.Column("wrapped_dek", sa.LargeBinary(), nullable=True),
        sa.Column("kms_key_arn", sa.String(length=255), nullable=True),
        sa.Column("alg", sa.String(length=32), nullable=True),
        sa.Column("enc_context", postgresql.JSONB(astext_type=sa.Text()).with_variant(sa.JSON(), "sqlite"), nullable=True),
        sa.Column("submission_proof", postgresql.JSONB(astext_type=sa.Text()).with_variant(sa.JSON(), "sqlite"), nullable=True),
        sa.Column("portal_account_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("portal_job_ref", sa.String(length=255), nullable=True),
        sa.Column("portal_status_raw", sa.String(length=255), nullable=True),
        sa.Column("portal_status_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("responded_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("interviewing_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("offer_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("rejected_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("withdrawn_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("last_error", sa.Text(), nullable=True),
        sa.Column("notes", sa.Text(), nullable=True),
        sa.Column("version", sa.Integer(), server_default="1", nullable=False),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(
            ["posting_id", "user_id"],
            ["hunter.postings.id", "hunter.postings.user_id"],
            ondelete="CASCADE",
            name="fk_hunter_applications_posting",
        ),
        sa.ForeignKeyConstraint(
            ["search_id", "user_id"],
            ["hunter.searches.id", "hunter.searches.user_id"],
            ondelete="NO ACTION",
            name="fk_hunter_applications_search",
        ),
        sa.ForeignKeyConstraint(
            ["document_id", "user_id"],
            ["hunter.documents.id", "hunter.documents.user_id"],
            ondelete="NO ACTION",
            name="fk_hunter_applications_document",
        ),
        sa.ForeignKeyConstraint(
            ["cover_letter_document_id", "user_id"],
            ["hunter.documents.id", "hunter.documents.user_id"],
            ondelete="NO ACTION",
            name="fk_hunter_applications_cover_letter",
        ),
        sa.ForeignKeyConstraint(
            ["portal_account_id", "user_id"],
            ["hunter.portal_accounts.id", "hunter.portal_accounts.user_id"],
            ondelete="NO ACTION",
            name="fk_hunter_applications_portal_account",
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("id", "user_id", name="uq_hunter_applications_id_user_id"),
        sa.UniqueConstraint("posting_id", name="uq_hunter_applications_posting_id"),
        sa.CheckConstraint(
            "status IN ('discovered', 'queued', 'needs_input', 'skipped', 'filtered_out', "
            "'tailoring', 'ready_for_review', 'awaiting_submission', 'scheduled', 'submitting', "
            "'submit_uncertain', 'awaiting_verification', 'submitted', 'responded', "
            "'interviewing', 'offer', 'rejected', 'withdrawn', 'failed')",
            name="ck_hunter_applications_status",
        ),
        sa.CheckConstraint(
            "rewrite_level IS NULL OR (rewrite_level >= 0 AND rewrite_level <= 3)",
            name="ck_hunter_applications_rewrite_level",
        ),
        sa.CheckConstraint(
            "fit_score IS NULL OR (fit_score >= 0 AND fit_score <= 100)",
            name="ck_hunter_applications_fit_score",
        ),
        sa.CheckConstraint(
            "status != 'submitting' OR (lease_owner IS NOT NULL AND lease_expires_at IS NOT NULL)",
            name="ck_hunter_applications_submitting_lease",
        ),
        sa.CheckConstraint(
            "status NOT IN ('scheduled', 'submitting') OR approved_snapshot_sha256 IS NOT NULL",
            name="ck_hunter_applications_approved_snapshot",
        ),
        sa.CheckConstraint(
            "status NOT IN ('submitted', 'responded', 'interviewing', 'offer', 'rejected', 'withdrawn') "
            "OR submitted_at IS NOT NULL",
            name="ck_hunter_applications_outcome_submitted_at",
        ),
        schema="hunter",
    )
    op.create_index(
        "ux_hunter_applications_user_submitting",
        "applications",
        ["user_id"],
        unique=True,
        schema="hunter",
        postgresql_where=sa.text("status = 'submitting'"),
    )

    # ── 16. Create hunter.application_events ────────────────────────────────
    op.create_table(
        "application_events",
        sa.Column("id", sa.BigInteger().with_variant(sa.Integer(), "sqlite"), autoincrement=True, nullable=False),
        sa.Column("application_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("user_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.Column("event_type", sa.String(length=64), nullable=False),
        sa.Column("from_status", sa.String(length=32), nullable=True),
        sa.Column("to_status", sa.String(length=32), nullable=True),
        sa.Column("actor", sa.String(length=32), nullable=False),
        sa.Column("actor_ref", sa.String(length=255), nullable=True),
        sa.Column("reason_code", sa.String(length=64), nullable=True),
        sa.Column("details", postgresql.JSONB(astext_type=sa.Text()).with_variant(sa.JSON(), "sqlite"), nullable=True),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(
            ["application_id", "user_id"],
            ["hunter.applications.id", "hunter.applications.user_id"],
            ondelete="CASCADE",
            name="fk_hunter_app_events_application",
        ),
        sa.PrimaryKeyConstraint("id"),
        schema="hunter",
    )
    op.create_index(
        "ix_hunter_app_events_app_id",
        "application_events",
        ["application_id", "id"],
        schema="hunter",
    )
    op.create_index(
        "ix_hunter_app_events_user_submit_clicked",
        "application_events",
        ["user_id", "created_at"],
        schema="hunter",
        postgresql_where=sa.text("event_type = 'submit_clicked'"),
    )
    op.create_index(
        "ix_hunter_app_events_created_submit_clicked",
        "application_events",
        ["created_at"],
        schema="hunter",
        postgresql_where=sa.text("event_type = 'submit_clicked'"),
    )

    # ── 17. Create hunter.mail_messages ─────────────────────────────────────
    op.create_table(
        "mail_messages",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("user_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("connection_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("provider_message_id", sa.String(length=255), nullable=False),
        sa.Column("internet_message_id", sa.String(length=255), nullable=False),
        sa.Column("thread_key", sa.String(length=255), nullable=True),
        sa.Column("received_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("from_domain", sa.String(length=255), nullable=True),
        sa.Column("from_address", sa.String(length=255), nullable=True),
        sa.Column("to_tag", sa.String(length=128), nullable=True),
        sa.Column("subject_redacted", sa.String(length=200), nullable=True),
        sa.Column("class", sa.String(length=64), nullable=True),
        sa.Column("class_source", sa.String(length=32), nullable=True),
        sa.Column("confidence", sa.Numeric(precision=3, scale=2), nullable=True),
        sa.Column("application_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("portal_account_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("extracted", postgresql.JSONB(astext_type=sa.Text()).with_variant(sa.JSON(), "sqlite"), nullable=True),
        sa.Column("excerpt_redacted", sa.Text(), nullable=True),
        sa.Column("sensitive_flag", sa.Boolean(), server_default="false", nullable=False),
        sa.Column("dkim_aligned", sa.Boolean(), server_default="false", nullable=False),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(
            ["connection_id", "user_id"],
            ["hunter.mail_connections.id", "hunter.mail_connections.user_id"],
            ondelete="NO ACTION",
            name="fk_hunter_mail_messages_connection",
        ),
        sa.ForeignKeyConstraint(
            ["application_id", "user_id"],
            ["hunter.applications.id", "hunter.applications.user_id"],
            ondelete="NO ACTION",
            name="fk_hunter_mail_messages_application",
        ),
        sa.ForeignKeyConstraint(
            ["portal_account_id", "user_id"],
            ["hunter.portal_accounts.id", "hunter.portal_accounts.user_id"],
            ondelete="NO ACTION",
            name="fk_hunter_mail_messages_portal_account",
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("id", "user_id", name="uq_hunter_mail_messages_id_user_id"),
        sa.UniqueConstraint("user_id", "internet_message_id", name="uq_hunter_mail_messages_user_msg_id"),
        schema="hunter",
    )

    # ── 18. Deferred FK: postings -> mail_messages (resolves circular loop) ─
    op.create_foreign_key(
        "fk_hunter_postings_source_message",
        "postings",
        "mail_messages",
        ["source_message_id", "user_id"],
        ["id", "user_id"],
        source_schema="hunter",
        referent_schema="hunter",
        ondelete="NO ACTION",
    )

    # ── 19. Create hunter.mail_codes ────────────────────────────────────────
    op.create_table(
        "mail_codes",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("user_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("portal_account_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("application_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("kind", sa.String(length=32), nullable=False),
        sa.Column("ciphertext", sa.LargeBinary(), nullable=True),
        sa.Column("nonce", sa.LargeBinary(), nullable=True),
        sa.Column("wrapped_dek", sa.LargeBinary(), nullable=True),
        sa.Column("kms_key_arn", sa.String(length=255), nullable=True),
        sa.Column("alg", sa.String(length=32), nullable=True),
        sa.Column("enc_context", postgresql.JSONB(astext_type=sa.Text()).with_variant(sa.JSON(), "sqlite"), nullable=True),
        sa.Column("sender_domain", sa.String(length=255), nullable=True),
        sa.Column("link_host", sa.String(length=255), nullable=True),
        sa.Column("received_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("consumed_at", sa.DateTime(timezone=True), nullable=True),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(
            ["portal_account_id", "user_id"],
            ["hunter.portal_accounts.id", "hunter.portal_accounts.user_id"],
            ondelete="NO ACTION",
            name="fk_hunter_mail_codes_portal_account",
        ),
        sa.ForeignKeyConstraint(
            ["application_id", "user_id"],
            ["hunter.applications.id", "hunter.applications.user_id"],
            ondelete="NO ACTION",
            name="fk_hunter_mail_codes_application",
        ),
        sa.PrimaryKeyConstraint("id"),
        schema="hunter",
    )
    op.create_index(
        "ix_hunter_mail_codes_expires_at",
        "mail_codes",
        ["expires_at"],
        schema="hunter",
    )

    # ── 20. Create hunter.status_suggestions ────────────────────────────────
    op.create_table(
        "status_suggestions",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("user_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("application_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("source", sa.String(length=32), nullable=False),
        sa.Column("source_ref", sa.String(length=255), nullable=True),
        sa.Column("from_state", sa.String(length=32), nullable=True),
        sa.Column("to_state", sa.String(length=32), nullable=False),
        sa.Column("confidence", sa.Numeric(precision=3, scale=2), nullable=True),
        sa.Column("rule_id", sa.String(length=64), nullable=True),
        sa.Column("status", sa.String(length=32), server_default="pending", nullable=False),
        sa.Column("decided_at", sa.DateTime(timezone=True), nullable=True),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(
            ["application_id", "user_id"],
            ["hunter.applications.id", "hunter.applications.user_id"],
            ondelete="CASCADE",
            name="fk_hunter_status_suggestions_app",
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.CheckConstraint(
            "source IN ('mail', 'portal', 'derived')",
            name="ck_hunter_status_suggestions_source",
        ),
        sa.CheckConstraint(
            "status IN ('pending', 'approved', 'declined', 'auto_applied', 'superseded')",
            name="ck_hunter_status_suggestions_status",
        ),
        schema="hunter",
    )


def downgrade() -> None:
    # ── 1. Drop deferred foreign key ────────────────────────────────────────
    op.drop_constraint(
        "fk_hunter_postings_source_message",
        "postings",
        schema="hunter",
        type_="foreignkey",
    )

    # ── 2. Drop hunter tables in reverse dependency order ───────────────────
    op.drop_table("status_suggestions", schema="hunter")
    op.drop_index("ix_hunter_mail_codes_expires_at", table_name="mail_codes", schema="hunter")
    op.drop_table("mail_codes", schema="hunter")
    op.drop_table("mail_messages", schema="hunter")
    op.drop_index("ix_hunter_app_events_created_submit_clicked", table_name="application_events", schema="hunter")
    op.drop_index("ix_hunter_app_events_user_submit_clicked", table_name="application_events", schema="hunter")
    op.drop_index("ix_hunter_app_events_app_id", table_name="application_events", schema="hunter")
    op.drop_table("application_events", schema="hunter")
    op.drop_index("ux_hunter_applications_user_submitting", table_name="applications", schema="hunter")
    op.drop_table("applications", schema="hunter")
    op.drop_index("ix_hunter_postings_board_external_id", table_name="postings", schema="hunter")
    op.drop_table("postings", schema="hunter")
    op.drop_table("mail_sender_rules", schema="hunter")
    op.drop_table("ai_usage", schema="hunter")
    op.drop_table("mail_secrets", schema="hunter")
    op.drop_table("mail_connections", schema="hunter")
    op.drop_index("ux_hunter_portal_secrets_current", table_name="portal_secrets", schema="hunter")
    op.drop_table("portal_secrets", schema="hunter")
    op.drop_table("portal_accounts", schema="hunter")
    op.drop_index("ix_hunter_boards_next_poll", table_name="boards", schema="hunter")
    op.drop_table("boards", schema="hunter")
    op.drop_table("searches", schema="hunter")
    op.drop_index("ux_hunter_documents_user_active_master", table_name="documents", schema="hunter")
    op.drop_table("documents", schema="hunter")
    op.drop_index("ix_hunter_answers_user_match_hash", table_name="answers", schema="hunter")
    op.drop_table("answers", schema="hunter")
    op.drop_table("profiles", schema="hunter")

    # ── 3. Drop step_up_at from refresh_tokens ──────────────────────────────
    op.drop_column("refresh_tokens", "step_up_at")

    # ── 4. Drop hunter schema (NO CASCADE per R2) ───────────────────────────
    op.execute("DROP SCHEMA IF EXISTS hunter")
