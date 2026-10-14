"""add the hunter schema: 17 tables for the job-application copilot

Hunter (ADR-027, .claude/specs/2026-10-03-hunter.md) keeps its tables in a
schema of its own rather than as job_* tables in public, so the Phase-2 worker
role can be granted USAGE on `hunter` alone and Hunter can be backed up or
purged on its own. env.py compares this schema and the default one and ignores
any other (server/db/schemas.py::include_name).

Every table is new, so this is expand-only and the previous release runs
against it unchanged: production rollback restores code, not schema. The one
change outside the schema is refresh_tokens.step_up_at, nullable and additive.

The production app user needs CREATE on the database for the first statement.
Where it lacks it, a DBA runs `CREATE SCHEMA hunter AUTHORIZATION <app_user>`
first (docs/OPERATIONS.md) and the IF NOT EXISTS makes this a no-op.

postings.source_message_id -> mail_messages closes a cycle (mail_messages ->
applications -> postings), so that foreign key is added after mail_messages
exists and dropped before it goes.

The downgrade drops the tables and then the schema, without CASCADE: anything
in `hunter` this revision did not create makes the downgrade fail rather than
silently destroying it.

Revision ID: p9e0f1a2b3c4
Revises: o8d9e0f1a2b3
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision: str = 'p9e0f1a2b3c4'
down_revision: Union[str, Sequence[str], None] = 'o8d9e0f1a2b3'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.execute("CREATE SCHEMA IF NOT EXISTS hunter")
    op.create_table('boards',
    sa.Column('id', sa.UUID(), nullable=False),
    sa.Column('ats', sa.String(length=16), nullable=False),
    sa.Column('region', sa.String(length=8), server_default='global', nullable=False),
    sa.Column('board_token', sa.String(length=200), nullable=False),
    sa.Column('company_name', sa.String(length=200), nullable=True),
    sa.Column('company_key', sa.String(length=200), nullable=True),
    sa.Column('etag', sa.String(length=255), nullable=True),
    sa.Column('last_modified', sa.String(length=64), nullable=True),
    sa.Column('next_poll_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('last_polled_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('last_http_status', sa.SmallInteger(), nullable=True),
    sa.Column('consecutive_failures', sa.Integer(), server_default=sa.text('0'), nullable=False),
    sa.Column('disabled_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('lease_until', sa.DateTime(timezone=True), nullable=True),
    sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.Column('updated_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.CheckConstraint("ats IN ('greenhouse', 'lever', 'ashby')", name='ck_hunter_boards_ats'),
    sa.PrimaryKeyConstraint('id'),
    sa.UniqueConstraint('ats', 'region', 'board_token', name='uq_hunter_boards_ats_region_token'),
    schema='hunter'
    )
    op.create_index('ix_hunter_boards_next_poll', 'boards', ['next_poll_at'], unique=False, schema='hunter', postgresql_where=sa.text('disabled_at IS NULL'), sqlite_where=sa.text('disabled_at IS NULL'))
    op.create_table('ai_usage',
    sa.Column('id', sa.UUID(), nullable=False),
    sa.Column('user_id', sa.UUID(), nullable=False),
    sa.Column('usage_date', sa.Date(), nullable=False),
    sa.Column('reserved_micro_usd', sa.BigInteger(), server_default=sa.text('0'), nullable=False),
    sa.Column('spent_micro_usd', sa.BigInteger(), server_default=sa.text('0'), nullable=False),
    sa.Column('calls', sa.Integer(), server_default=sa.text('0'), nullable=False),
    sa.Column('input_tokens', sa.BigInteger(), server_default=sa.text('0'), nullable=False),
    sa.Column('output_tokens', sa.BigInteger(), server_default=sa.text('0'), nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.Column('updated_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.CheckConstraint('reserved_micro_usd >= 0 AND spent_micro_usd >= 0', name='ck_hunter_ai_usage_non_negative'),
    sa.ForeignKeyConstraint(['user_id'], ['users.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id'),
    sa.UniqueConstraint('user_id', 'usage_date', name='uq_hunter_ai_usage_user_date'),
    schema='hunter'
    )
    op.create_table('answers',
    sa.Column('id', sa.UUID(), nullable=False),
    sa.Column('user_id', sa.UUID(), nullable=False),
    sa.Column('question_key', sa.String(length=120), nullable=False),
    sa.Column('scope', sa.String(length=140), server_default='global', nullable=False),
    sa.Column('answer_mode', sa.String(length=8), nullable=False),
    sa.Column('sensitivity', sa.String(length=8), nullable=False),
    sa.Column('value_kind', sa.String(length=32), server_default='text', nullable=False),
    sa.Column('value_json', sa.JSON(none_as_null=True).with_variant(postgresql.JSONB(none_as_null=True, astext_type=sa.Text()), 'postgresql'), nullable=True),
    sa.Column('question_text', sa.String(length=1000), nullable=True),
    sa.Column('question_options', sa.JSON(none_as_null=True).with_variant(postgresql.JSONB(none_as_null=True, astext_type=sa.Text()), 'postgresql'), nullable=True),
    sa.Column('match_hash', sa.CHAR(length=64), nullable=True),
    sa.Column('source', sa.String(length=16), server_default='user', nullable=False),
    sa.Column('use_count', sa.Integer(), server_default=sa.text('0'), nullable=False),
    sa.Column('last_used_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('ciphertext', sa.LargeBinary(), nullable=True),
    sa.Column('nonce', sa.LargeBinary(), nullable=True),
    sa.Column('wrapped_dek', sa.LargeBinary(), nullable=True),
    sa.Column('kms_key_arn', sa.String(length=255), nullable=True),
    sa.Column('alg', sa.String(length=32), nullable=True),
    sa.Column('enc_context', sa.JSON(none_as_null=True).with_variant(postgresql.JSONB(none_as_null=True, astext_type=sa.Text()), 'postgresql'), nullable=True),
    sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.Column('updated_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.CheckConstraint("(sensitivity = 'normal' AND value_json IS NOT NULL AND ciphertext IS NULL) OR (sensitivity = 'special' AND ciphertext IS NOT NULL AND value_json IS NULL)", name='ck_hunter_answers_sealed_iff_special'),
    sa.CheckConstraint("answer_mode IN ('saved', 'ask', 'decline')", name='ck_hunter_answers_mode'),
    sa.CheckConstraint("sensitivity IN ('normal', 'special')", name='ck_hunter_answers_sensitivity'),
    sa.ForeignKeyConstraint(['user_id'], ['users.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id'),
    sa.UniqueConstraint('user_id', 'question_key', 'scope', name='uq_hunter_answers_user_key_scope'),
    schema='hunter'
    )
    op.create_index('ix_hunter_answers_user_match_hash', 'answers', ['user_id', 'match_hash'], unique=False, schema='hunter')
    op.create_table('documents',
    sa.Column('id', sa.UUID(), nullable=False),
    sa.Column('user_id', sa.UUID(), nullable=False),
    sa.Column('kind', sa.String(length=16), nullable=False),
    sa.Column('label', sa.String(length=120), nullable=True),
    sa.Column('parent_id', sa.UUID(), nullable=True),
    sa.Column('mime', sa.String(length=100), nullable=False),
    sa.Column('filename', sa.String(length=255), nullable=False),
    sa.Column('content', sa.LargeBinary(), nullable=False),
    sa.Column('size_bytes', sa.Integer(), nullable=False),
    sa.Column('sha256', sa.String(length=64), nullable=False),
    sa.Column('structured', sa.JSON(none_as_null=True).with_variant(postgresql.JSONB(none_as_null=True, astext_type=sa.Text()), 'postgresql'), nullable=True),
    sa.Column('immutable_fingerprint', sa.String(length=64), nullable=True),
    sa.Column('text_plain', sa.Text(), nullable=True),
    sa.Column('rewrite_level', sa.SmallInteger(), nullable=True),
    sa.Column('verification', sa.JSON(none_as_null=True).with_variant(postgresql.JSONB(none_as_null=True, astext_type=sa.Text()), 'postgresql'), nullable=True),
    sa.Column('active_since', sa.DateTime(timezone=True), nullable=True),
    sa.Column('archived_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('locked_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.Column('updated_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.CheckConstraint("active_since IS NULL OR (kind = 'master_resume' AND archived_at IS NULL)", name='ck_hunter_documents_active_master'),
    sa.CheckConstraint("kind <> 'tailored_resume' OR parent_id IS NOT NULL", name='ck_hunter_documents_tailored_parent'),
    sa.CheckConstraint("kind IN ('master_resume', 'tailored_resume', 'cover_letter')", name='ck_hunter_documents_kind'),
    sa.CheckConstraint('rewrite_level IS NULL OR rewrite_level BETWEEN 0 AND 3', name='ck_hunter_documents_rewrite_level'),
    sa.CheckConstraint('size_bytes > 0 AND size_bytes <= 921600', name='ck_hunter_documents_size'),
    sa.ForeignKeyConstraint(['parent_id', 'user_id'], ['hunter.documents.id', 'hunter.documents.user_id'], name='fk_hunter_documents_parent_id'),
    sa.ForeignKeyConstraint(['user_id'], ['users.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id'),
    sa.UniqueConstraint('id', 'user_id', name='uq_hunter_documents_id_user'),
    schema='hunter'
    )
    op.create_index('ix_hunter_documents_user_kind', 'documents', ['user_id', 'kind'], unique=False, schema='hunter')
    op.create_index('uq_hunter_documents_one_active', 'documents', ['user_id'], unique=True, schema='hunter', postgresql_where=sa.text('active_since IS NOT NULL'), sqlite_where=sa.text('active_since IS NOT NULL'))
    op.create_table('mail_connections',
    sa.Column('id', sa.UUID(), nullable=False),
    sa.Column('user_id', sa.UUID(), nullable=False),
    sa.Column('provider', sa.String(length=24), nullable=False),
    sa.Column('address', sa.String(length=255), nullable=True),
    sa.Column('imap_host', sa.String(length=255), nullable=True),
    sa.Column('imap_port', sa.Integer(), nullable=True),
    sa.Column('state', sa.String(length=16), server_default='pending', nullable=False),
    sa.Column('scopes_granted', sa.String(length=500), nullable=True),
    sa.Column('sync_cursor', sa.JSON(none_as_null=True).with_variant(postgresql.JSONB(none_as_null=True, astext_type=sa.Text()), 'postgresql'), nullable=True),
    sa.Column('backfill_from', sa.DateTime(timezone=True), nullable=True),
    sa.Column('fast_poll_until', sa.DateTime(timezone=True), nullable=True),
    sa.Column('last_sync_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('last_success_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('last_error_code', sa.String(length=48), nullable=True),
    sa.Column('inbound_address', sa.String(length=255), nullable=True),
    sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.Column('updated_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.CheckConstraint("provider IN ('gmail_oauth', 'ms_graph_oauth', 'imap_app_password', 'fastmail_jmap', 'forward_inbound')", name='ck_hunter_mail_connections_provider'),
    sa.CheckConstraint("state IN ('pending', 'active', 'error', 'revoked')", name='ck_hunter_mail_connections_state'),
    sa.ForeignKeyConstraint(['user_id'], ['users.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id'),
    sa.UniqueConstraint('id', 'user_id', name='uq_hunter_mail_connections_id_user'),
    sa.UniqueConstraint('inbound_address', name='uq_hunter_mail_connections_inbound'),
    sa.UniqueConstraint('user_id', name='uq_hunter_mail_connections_user'),
    schema='hunter'
    )
    op.create_table('mail_sender_rules',
    sa.Column('id', sa.UUID(), nullable=False),
    sa.Column('user_id', sa.UUID(), nullable=False),
    sa.Column('pattern', sa.String(length=255), nullable=False),
    sa.Column('action', sa.String(length=8), nullable=False),
    sa.Column('created_by', sa.String(length=8), server_default='user', nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.Column('updated_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.CheckConstraint("action IN ('track', 'ignore')", name='ck_hunter_mail_sender_rules_action'),
    sa.ForeignKeyConstraint(['user_id'], ['users.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id'),
    sa.UniqueConstraint('user_id', 'pattern', name='uq_hunter_mail_sender_rules_user_pattern'),
    schema='hunter'
    )
    op.create_table('portal_accounts',
    sa.Column('id', sa.UUID(), nullable=False),
    sa.Column('user_id', sa.UUID(), nullable=False),
    sa.Column('vendor', sa.String(length=24), nullable=False),
    sa.Column('tenant_id', sa.String(length=120), nullable=True),
    sa.Column('tenant_host', sa.String(length=255), nullable=True),
    sa.Column('site_path', sa.String(length=255), nullable=True),
    sa.Column('portal_key', sa.String(length=512), nullable=False),
    sa.Column('company_name', sa.String(length=200), nullable=True),
    sa.Column('login_url', sa.String(length=2048), nullable=True),
    sa.Column('auth_kind', sa.String(length=16), server_default='password', nullable=False),
    sa.Column('login_email', sa.String(length=255), nullable=False),
    sa.Column('username', sa.String(length=255), nullable=True),
    sa.Column('origin', sa.String(length=40), nullable=False),
    sa.Column('state', sa.String(length=24), server_default='user_managed', nullable=False),
    sa.Column('bot_access_enabled', sa.Boolean(), server_default=sa.text('false'), nullable=False),
    sa.Column('status_checks_enabled', sa.Boolean(), server_default=sa.text('false'), nullable=False),
    sa.Column('rotation_recommended', sa.Boolean(), server_default=sa.text('false'), nullable=False),
    sa.Column('consecutive_login_failures', sa.Integer(), server_default=sa.text('0'), nullable=False),
    sa.Column('locked_until', sa.DateTime(timezone=True), nullable=True),
    sa.Column('last_login_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('last_status_check_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('next_status_check_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('password_policy', sa.JSON(none_as_null=True).with_variant(postgresql.JSONB(none_as_null=True, astext_type=sa.Text()), 'postgresql'), nullable=True),
    sa.Column('details_used', sa.JSON(none_as_null=True).with_variant(postgresql.JSONB(none_as_null=True, astext_type=sa.Text()), 'postgresql'), nullable=True),
    sa.Column('purged_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.Column('updated_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.CheckConstraint("auth_kind IN ('password', 'sso', 'magic_link')", name='ck_hunter_portal_accounts_auth_kind'),
    sa.CheckConstraint("origin IN ('bot_created', 'user_created_with_generated_password', 'user_imported')", name='ck_hunter_portal_accounts_origin'),
    sa.CheckConstraint("state IN ('pending_creation', 'awaiting_verification', 'active', 'needs_attention', 'locked_out', 'user_managed', 'deletion_requested', 'purged')", name='ck_hunter_portal_accounts_state'),
    sa.ForeignKeyConstraint(['user_id'], ['users.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id'),
    sa.UniqueConstraint('id', 'user_id', name='uq_hunter_portal_accounts_id_user'),
    sa.UniqueConstraint('user_id', 'portal_key', name='uq_hunter_portal_accounts_user_key'),
    schema='hunter'
    )
    op.create_table('profiles',
    sa.Column('id', sa.UUID(), nullable=False),
    sa.Column('user_id', sa.UUID(), nullable=False),
    sa.Column('legal_first_name', sa.String(length=100), nullable=True),
    sa.Column('legal_middle_name', sa.String(length=100), nullable=True),
    sa.Column('legal_last_name', sa.String(length=100), nullable=True),
    sa.Column('preferred_name', sa.String(length=100), nullable=True),
    sa.Column('contact_email', sa.String(length=255), nullable=False),
    sa.Column('phone_e164', sa.String(length=16), nullable=True),
    sa.Column('city', sa.String(length=100), nullable=True),
    sa.Column('region', sa.String(length=100), nullable=True),
    sa.Column('postal_code', sa.String(length=20), nullable=True),
    sa.Column('country', sa.String(length=2), nullable=True),
    sa.Column('links', sa.JSON(none_as_null=True).with_variant(postgresql.JSONB(none_as_null=True, astext_type=sa.Text()), 'postgresql'), nullable=True),
    sa.Column('current_employer', sa.String(length=200), nullable=True),
    sa.Column('current_title', sa.String(length=200), nullable=True),
    sa.Column('apply_mode', sa.String(length=24), server_default='review_each', nullable=False),
    sa.Column('auto_min_fit_score', sa.SmallInteger(), server_default=sa.text('75'), nullable=False),
    sa.Column('auto_mode_confirmed_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('default_rewrite_level', sa.SmallInteger(), server_default=sa.text('1'), nullable=False),
    sa.Column('cover_letter_mode', sa.String(length=16), server_default='off', nullable=False),
    sa.Column('pace_max_per_day', sa.Integer(), server_default=sa.text('10'), nullable=False),
    sa.Column('pace_min_interval_minutes', sa.Integer(), server_default=sa.text('60'), nullable=False),
    sa.Column('pace_active_start_min', sa.Integer(), server_default=sa.text('540'), nullable=False),
    sa.Column('pace_active_end_min', sa.Integer(), server_default=sa.text('1080'), nullable=False),
    sa.Column('pace_timezone', sa.String(length=64), server_default='UTC', nullable=False),
    sa.Column('pace_active_days', sa.Integer(), server_default=sa.text('31'), nullable=False),
    sa.Column('per_company_cap_30d', sa.Integer(), server_default=sa.text('2'), nullable=False),
    sa.Column('max_open_per_company', sa.Integer(), server_default=sa.text('3'), nullable=False),
    sa.Column('max_ready_backlog', sa.Integer(), server_default=sa.text('15'), nullable=False),
    sa.Column('ai_daily_budget_usd', sa.Numeric(precision=6, scale=2), server_default=sa.text('1.00'), nullable=False),
    sa.Column('ghost_after_days', sa.Integer(), server_default=sa.text('30'), nullable=False),
    sa.Column('skills_inventory', sa.JSON(none_as_null=True).with_variant(postgresql.JSONB(none_as_null=True, astext_type=sa.Text()), 'postgresql'), nullable=True),
    sa.Column('regions', sa.JSON(none_as_null=True).with_variant(postgresql.JSONB(none_as_null=True, astext_type=sa.Text()), 'postgresql'), nullable=True),
    sa.Column('portal_automation', sa.JSON(none_as_null=True).with_variant(postgresql.JSONB(none_as_null=True, astext_type=sa.Text()), 'postgresql'), nullable=True),
    sa.Column('portal_consent_version', sa.String(length=32), nullable=True),
    sa.Column('portal_consent_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('use_plus_alias', sa.Boolean(), server_default=sa.text('false'), nullable=False),
    sa.Column('next_eligible_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('paused_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('paused_reason', sa.String(length=32), nullable=True),
    sa.Column('admin_max_per_day', sa.Integer(), nullable=True),
    sa.Column('admin_suspended_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('warmup_remaining', sa.Integer(), server_default=sa.text('5'), nullable=False),
    sa.Column('onboarding_completed_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('automation_terms_ack_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.Column('updated_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.CheckConstraint("apply_mode IN ('copilot', 'review_each', 'review_documents', 'auto_strong', 'auto_all', 'paused')", name='ck_hunter_profiles_apply_mode'),
    sa.CheckConstraint("cover_letter_mode IN ('off', 'when_required', 'always')", name='ck_hunter_profiles_cover_letter_mode'),
    sa.CheckConstraint('ai_daily_budget_usd >= 0 AND ai_daily_budget_usd <= 100', name='ck_hunter_profiles_ai_budget'),
    sa.CheckConstraint('auto_min_fit_score BETWEEN 0 AND 100', name='ck_hunter_profiles_auto_min_fit'),
    sa.CheckConstraint('default_rewrite_level BETWEEN 0 AND 3', name='ck_hunter_profiles_rewrite_level'),
    sa.CheckConstraint('ghost_after_days BETWEEN 7 AND 180', name='ck_hunter_profiles_ghost_days'),
    sa.CheckConstraint('max_open_per_company BETWEEN 1 AND 10', name='ck_hunter_profiles_open_cap'),
    sa.CheckConstraint('max_ready_backlog BETWEEN 1 AND 100', name='ck_hunter_profiles_backlog'),
    sa.CheckConstraint('pace_active_days BETWEEN 1 AND 127', name='ck_hunter_profiles_pace_days'),
    sa.CheckConstraint('pace_active_end_min BETWEEN 60 AND 1440', name='ck_hunter_profiles_pace_end'),
    sa.CheckConstraint('pace_active_start_min < pace_active_end_min', name='ck_hunter_profiles_pace_window'),
    sa.CheckConstraint('pace_active_start_min BETWEEN 0 AND 1380', name='ck_hunter_profiles_pace_start'),
    sa.CheckConstraint('pace_max_per_day BETWEEN 1 AND 25', name='ck_hunter_profiles_pace_max'),
    sa.CheckConstraint('pace_min_interval_minutes BETWEEN 15 AND 1440', name='ck_hunter_profiles_pace_interval'),
    sa.CheckConstraint('per_company_cap_30d BETWEEN 1 AND 5', name='ck_hunter_profiles_company_cap'),
    sa.ForeignKeyConstraint(['user_id'], ['users.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id'),
    sa.UniqueConstraint('user_id', name='uq_hunter_profiles_user'),
    schema='hunter'
    )
    op.create_table('mail_secrets',
    sa.Column('id', sa.UUID(), nullable=False),
    sa.Column('user_id', sa.UUID(), nullable=False),
    sa.Column('connection_id', sa.UUID(), nullable=False),
    sa.Column('kind', sa.String(length=16), nullable=False),
    sa.Column('version', sa.Integer(), server_default=sa.text('1'), nullable=False),
    sa.Column('status', sa.String(length=8), server_default='current', nullable=False),
    sa.Column('retired_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('ciphertext', sa.LargeBinary(), nullable=False),
    sa.Column('nonce', sa.LargeBinary(), nullable=False),
    sa.Column('wrapped_dek', sa.LargeBinary(), nullable=False),
    sa.Column('kms_key_arn', sa.String(length=255), nullable=False),
    sa.Column('alg', sa.String(length=32), nullable=False),
    sa.Column('enc_context', sa.JSON(none_as_null=True).with_variant(postgresql.JSONB(none_as_null=True, astext_type=sa.Text()), 'postgresql'), nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.Column('updated_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.CheckConstraint("kind IN ('refresh_token', 'app_password', 'jmap_token')", name='ck_hunter_mail_secrets_kind'),
    sa.CheckConstraint("status IN ('pending', 'current', 'retired')", name='ck_hunter_mail_secrets_status'),
    sa.ForeignKeyConstraint(['connection_id', 'user_id'], ['hunter.mail_connections.id', 'hunter.mail_connections.user_id'], name='fk_hunter_mail_secrets_connection_id', ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['user_id'], ['users.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id'),
    schema='hunter'
    )
    op.create_index('ix_hunter_mail_secrets_user_connection', 'mail_secrets', ['user_id', 'connection_id'], unique=False, schema='hunter')
    op.create_table('portal_secrets',
    sa.Column('id', sa.UUID(), nullable=False),
    sa.Column('user_id', sa.UUID(), nullable=False),
    sa.Column('account_id', sa.UUID(), nullable=False),
    sa.Column('kind', sa.String(length=16), nullable=False),
    sa.Column('label', sa.String(length=100), server_default='', nullable=False),
    sa.Column('version', sa.Integer(), server_default=sa.text('1'), nullable=False),
    sa.Column('status', sa.String(length=8), server_default='current', nullable=False),
    sa.Column('created_by', sa.String(length=16), nullable=False),
    sa.Column('activated_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('retired_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('purge_after', sa.DateTime(timezone=True), nullable=True),
    sa.Column('expires_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('ciphertext', sa.LargeBinary(), nullable=False),
    sa.Column('nonce', sa.LargeBinary(), nullable=False),
    sa.Column('wrapped_dek', sa.LargeBinary(), nullable=False),
    sa.Column('kms_key_arn', sa.String(length=255), nullable=False),
    sa.Column('alg', sa.String(length=32), nullable=False),
    sa.Column('enc_context', sa.JSON(none_as_null=True).with_variant(postgresql.JSONB(none_as_null=True, astext_type=sa.Text()), 'postgresql'), nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.Column('updated_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.CheckConstraint("kind IN ('password', 'security_answer', 'recovery_note', 'session_state')", name='ck_hunter_portal_secrets_kind'),
    sa.CheckConstraint("status IN ('pending', 'current', 'retired')", name='ck_hunter_portal_secrets_status'),
    sa.CheckConstraint('version >= 1', name='ck_hunter_portal_secrets_version'),
    sa.ForeignKeyConstraint(['account_id', 'user_id'], ['hunter.portal_accounts.id', 'hunter.portal_accounts.user_id'], name='fk_hunter_portal_secrets_account_id', ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['user_id'], ['users.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id'),
    schema='hunter'
    )
    op.create_index('ix_hunter_portal_secrets_user_account', 'portal_secrets', ['user_id', 'account_id'], unique=False, schema='hunter')
    op.create_index('uq_hunter_portal_secrets_one_current', 'portal_secrets', ['account_id', 'kind', 'label'], unique=True, schema='hunter', postgresql_where=sa.text("status = 'current'"), sqlite_where=sa.text("status = 'current'"))
    op.create_table('searches',
    sa.Column('id', sa.UUID(), nullable=False),
    sa.Column('user_id', sa.UUID(), nullable=False),
    sa.Column('name', sa.String(length=80), nullable=False),
    sa.Column('criteria', sa.JSON(none_as_null=True).with_variant(postgresql.JSONB(none_as_null=True, astext_type=sa.Text()), 'postgresql'), nullable=False),
    sa.Column('criteria_version', sa.SmallInteger(), server_default=sa.text('1'), nullable=False),
    sa.Column('auto_queue', sa.Boolean(), server_default=sa.text('false'), nullable=False),
    sa.Column('master_document_id', sa.UUID(), nullable=True),
    sa.Column('rewrite_level_override', sa.SmallInteger(), nullable=True),
    sa.Column('apply_mode_override', sa.String(length=24), nullable=True),
    sa.Column('poll_interval_minutes', sa.Integer(), server_default=sa.text('360'), nullable=False),
    sa.Column('last_matched_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('paused_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.Column('updated_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.CheckConstraint("apply_mode_override IS NULL OR apply_mode_override IN ('copilot', 'review_each', 'review_documents', 'auto_strong', 'auto_all', 'paused')", name='ck_hunter_searches_apply_mode'),
    sa.CheckConstraint('poll_interval_minutes BETWEEN 60 AND 1440', name='ck_hunter_searches_poll_interval'),
    sa.CheckConstraint('rewrite_level_override IS NULL OR rewrite_level_override BETWEEN 0 AND 3', name='ck_hunter_searches_rewrite_level'),
    sa.ForeignKeyConstraint(['master_document_id', 'user_id'], ['hunter.documents.id', 'hunter.documents.user_id'], name='fk_hunter_searches_master_document_id'),
    sa.ForeignKeyConstraint(['user_id'], ['users.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id'),
    sa.UniqueConstraint('id', 'user_id', name='uq_hunter_searches_id_user'),
    sa.UniqueConstraint('user_id', 'name', name='uq_hunter_searches_user_name'),
    schema='hunter'
    )
    op.create_table('postings',
    sa.Column('id', sa.UUID(), nullable=False),
    sa.Column('user_id', sa.UUID(), nullable=False),
    sa.Column('canonical_key', sa.String(length=300), nullable=False),
    sa.Column('duplicate_of_id', sa.UUID(), nullable=True),
    sa.Column('source', sa.String(length=24), nullable=False),
    sa.Column('source_kind', sa.String(length=24), nullable=True),
    sa.Column('search_id', sa.UUID(), nullable=True),
    sa.Column('board_id', sa.UUID(), nullable=True),
    sa.Column('target', sa.String(length=16), nullable=False),
    sa.Column('external_id', sa.String(length=200), nullable=True),
    sa.Column('shared_url', sa.String(length=2048), nullable=True),
    sa.Column('canonical_url', sa.String(length=2048), nullable=True),
    sa.Column('apply_url', sa.String(length=2048), nullable=True),
    sa.Column('resolved_ats_url', sa.String(length=2048), nullable=True),
    sa.Column('resolution_state', sa.String(length=24), server_default='unresolved', nullable=False),
    sa.Column('title', sa.String(length=300), nullable=True),
    sa.Column('company', sa.String(length=200), nullable=True),
    sa.Column('company_key', sa.String(length=200), nullable=True),
    sa.Column('locations', sa.JSON(none_as_null=True).with_variant(postgresql.JSONB(none_as_null=True, astext_type=sa.Text()), 'postgresql'), nullable=True),
    sa.Column('workplace_type', sa.String(length=16), nullable=True),
    sa.Column('employment_type', sa.String(length=24), nullable=True),
    sa.Column('salary_min', sa.Numeric(precision=12, scale=2), nullable=True),
    sa.Column('salary_max', sa.Numeric(precision=12, scale=2), nullable=True),
    sa.Column('salary_currency', sa.String(length=3), nullable=True),
    sa.Column('posted_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('first_seen_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('last_seen_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('closed_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('jd_text', sa.Text(), nullable=True),
    sa.Column('jd_sha256', sa.String(length=64), nullable=True),
    sa.Column('jd_source', sa.String(length=16), nullable=True),
    sa.Column('jd_fetched_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('extracted', sa.JSON(none_as_null=True).with_variant(postgresql.JSONB(none_as_null=True, astext_type=sa.Text()), 'postgresql'), nullable=True),
    sa.Column('form_schema', sa.JSON(none_as_null=True).with_variant(postgresql.JSONB(none_as_null=True, astext_type=sa.Text()), 'postgresql'), nullable=True),
    sa.Column('form_schema_sha256', sa.String(length=64), nullable=True),
    sa.Column('fit_score', sa.SmallInteger(), nullable=True),
    sa.Column('fit_detail', sa.JSON(none_as_null=True).with_variant(postgresql.JSONB(none_as_null=True, astext_type=sa.Text()), 'postgresql'), nullable=True),
    sa.Column('source_message_id', sa.UUID(), nullable=True),
    sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.Column('updated_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.CheckConstraint("target IN ('greenhouse', 'lever', 'ashby', 'workday', 'linkedin', 'indeed', 'icims', 'taleo', 'smartrecruiters', 'other')", name='ck_hunter_postings_target'),
    sa.CheckConstraint('fit_score IS NULL OR fit_score BETWEEN 0 AND 100', name='ck_hunter_postings_fit_score'),
    sa.CheckConstraint('jd_text IS NULL OR length(jd_text) <= 200000', name='ck_hunter_postings_jd_length'),
    sa.ForeignKeyConstraint(['board_id'], ['hunter.boards.id'], name='fk_hunter_postings_board_id', ondelete='SET NULL'),
    sa.ForeignKeyConstraint(['duplicate_of_id', 'user_id'], ['hunter.postings.id', 'hunter.postings.user_id'], name='fk_hunter_postings_duplicate_of_id'),
    sa.ForeignKeyConstraint(['search_id', 'user_id'], ['hunter.searches.id', 'hunter.searches.user_id'], name='fk_hunter_postings_search_id'),
    sa.ForeignKeyConstraint(['user_id'], ['users.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id'),
    sa.UniqueConstraint('id', 'user_id', name='uq_hunter_postings_id_user'),
    sa.UniqueConstraint('user_id', 'canonical_key', name='uq_hunter_postings_user_key'),
    schema='hunter'
    )
    op.create_index('ix_hunter_postings_board_external', 'postings', ['board_id', 'external_id'], unique=False, schema='hunter')
    op.create_table('applications',
    sa.Column('id', sa.UUID(), nullable=False),
    sa.Column('user_id', sa.UUID(), nullable=False),
    sa.Column('posting_id', sa.UUID(), nullable=False),
    sa.Column('search_id', sa.UUID(), nullable=True),
    sa.Column('status', sa.String(length=24), server_default='discovered', nullable=False),
    sa.Column('status_changed_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.Column('block_reason', sa.String(length=48), nullable=True),
    sa.Column('resume_status', sa.String(length=24), nullable=True),
    sa.Column('target', sa.String(length=16), nullable=False),
    sa.Column('executor', sa.String(length=16), server_default='user', nullable=False),
    sa.Column('apply_url', sa.String(length=2048), nullable=True),
    sa.Column('company_key', sa.String(length=200), nullable=True),
    sa.Column('apply_mode_at_decision', sa.String(length=24), nullable=True),
    sa.Column('rewrite_level', sa.SmallInteger(), nullable=True),
    sa.Column('fit_score', sa.SmallInteger(), nullable=True),
    sa.Column('fit_reasons', sa.JSON(none_as_null=True).with_variant(postgresql.JSONB(none_as_null=True, astext_type=sa.Text()), 'postgresql'), nullable=True),
    sa.Column('document_id', sa.UUID(), nullable=True),
    sa.Column('cover_letter_document_id', sa.UUID(), nullable=True),
    sa.Column('answers_plan', sa.JSON(none_as_null=True).with_variant(postgresql.JSONB(none_as_null=True, astext_type=sa.Text()), 'postgresql'), nullable=True),
    sa.Column('unverified_claims', sa.JSON(none_as_null=True).with_variant(postgresql.JSONB(none_as_null=True, astext_type=sa.Text()), 'postgresql'), nullable=True),
    sa.Column('package_sha256', sa.String(length=64), nullable=True),
    sa.Column('approved_snapshot_sha256', sa.String(length=64), nullable=True),
    sa.Column('approved_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('approved_by', sa.String(length=16), nullable=True),
    sa.Column('scheduled_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('lease_owner', sa.String(length=64), nullable=True),
    sa.Column('lease_token', sa.String(length=64), nullable=True),
    sa.Column('lease_expires_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('attempt_count', sa.Integer(), server_default=sa.text('0'), nullable=False),
    sa.Column('submit_started_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('first_click_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('submit_clicked_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('awaiting_code_until', sa.DateTime(timezone=True), nullable=True),
    sa.Column('submitted_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('submitted_via', sa.String(length=16), nullable=True),
    sa.Column('confirmation', sa.JSON(none_as_null=True).with_variant(postgresql.JSONB(none_as_null=True, astext_type=sa.Text()), 'postgresql'), nullable=True),
    sa.Column('submitted_document_id', sa.UUID(), nullable=True),
    sa.Column('submitted_document_sha256', sa.String(length=64), nullable=True),
    sa.Column('submitted_answers_ciphertext', sa.LargeBinary(), nullable=True),
    sa.Column('submitted_answers_nonce', sa.LargeBinary(), nullable=True),
    sa.Column('submitted_answers_wrapped_dek', sa.LargeBinary(), nullable=True),
    sa.Column('submitted_answers_kms_key_arn', sa.String(length=255), nullable=True),
    sa.Column('submitted_answers_alg', sa.String(length=32), nullable=True),
    sa.Column('submitted_answers_enc_context', sa.JSON(none_as_null=True).with_variant(postgresql.JSONB(none_as_null=True, astext_type=sa.Text()), 'postgresql'), nullable=True),
    sa.Column('submission_proof', sa.JSON(none_as_null=True).with_variant(postgresql.JSONB(none_as_null=True, astext_type=sa.Text()), 'postgresql'), nullable=True),
    sa.Column('portal_account_id', sa.UUID(), nullable=True),
    sa.Column('portal_job_ref', sa.String(length=200), nullable=True),
    sa.Column('portal_status_raw', sa.String(length=200), nullable=True),
    sa.Column('portal_status_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('responded_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('interviewing_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('offer_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('rejected_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('withdrawn_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('last_error', sa.String(length=500), nullable=True),
    sa.Column('notes', sa.Text(), nullable=True),
    sa.Column('version', sa.Integer(), server_default=sa.text('1'), nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.Column('updated_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.CheckConstraint("NOT (status IN ('submitted', 'responded', 'interviewing', 'offer', 'rejected', 'withdrawn')) OR submitted_at IS NOT NULL", name='ck_hunter_applications_outcome_submitted'),
    sa.CheckConstraint("executor IN ('user', 'form_bot', 'portal_bot')", name='ck_hunter_applications_executor'),
    sa.CheckConstraint("status <> 'submitting' OR (lease_token IS NOT NULL AND lease_expires_at IS NOT NULL)", name='ck_hunter_applications_submitting_lease'),
    sa.CheckConstraint("status IN ('discovered', 'filtered_out', 'queued', 'tailoring', 'ready_for_review', 'needs_input', 'awaiting_submission', 'submitted', 'responded', 'interviewing', 'offer', 'rejected', 'withdrawn', 'skipped', 'failed', 'scheduled', 'submitting', 'submit_uncertain', 'awaiting_verification')", name='ck_hunter_applications_status'),
    sa.CheckConstraint("status NOT IN ('scheduled', 'submitting') OR approved_snapshot_sha256 IS NOT NULL", name='ck_hunter_applications_scheduled_approved'),
    sa.CheckConstraint("target IN ('greenhouse', 'lever', 'ashby', 'workday', 'linkedin', 'indeed', 'icims', 'taleo', 'smartrecruiters', 'other')", name='ck_hunter_applications_target'),
    sa.CheckConstraint('rewrite_level IS NULL OR rewrite_level BETWEEN 0 AND 3', name='ck_hunter_applications_rewrite_level'),
    sa.CheckConstraint('version >= 1', name='ck_hunter_applications_version'),
    sa.ForeignKeyConstraint(['cover_letter_document_id', 'user_id'], ['hunter.documents.id', 'hunter.documents.user_id'], name='fk_hunter_applications_cover_letter_document_id'),
    sa.ForeignKeyConstraint(['document_id', 'user_id'], ['hunter.documents.id', 'hunter.documents.user_id'], name='fk_hunter_applications_document_id'),
    sa.ForeignKeyConstraint(['portal_account_id', 'user_id'], ['hunter.portal_accounts.id', 'hunter.portal_accounts.user_id'], name='fk_hunter_applications_portal_account_id'),
    sa.ForeignKeyConstraint(['posting_id', 'user_id'], ['hunter.postings.id', 'hunter.postings.user_id'], name='fk_hunter_applications_posting_id', ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['search_id', 'user_id'], ['hunter.searches.id', 'hunter.searches.user_id'], name='fk_hunter_applications_search_id'),
    sa.ForeignKeyConstraint(['submitted_document_id', 'user_id'], ['hunter.documents.id', 'hunter.documents.user_id'], name='fk_hunter_applications_submitted_document_id'),
    sa.ForeignKeyConstraint(['user_id'], ['users.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id'),
    sa.UniqueConstraint('id', 'user_id', name='uq_hunter_applications_id_user'),
    sa.UniqueConstraint('posting_id', name='uq_hunter_applications_posting'),
    schema='hunter'
    )
    op.create_index('ix_hunter_applications_user_status', 'applications', ['user_id', 'status'], unique=False, schema='hunter')
    op.create_index('uq_hunter_applications_one_submitting', 'applications', ['user_id'], unique=True, schema='hunter', postgresql_where=sa.text("status = 'submitting'"), sqlite_where=sa.text("status = 'submitting'"))
    op.create_table('application_events',
    sa.Column('id', sa.BigInteger().with_variant(sa.Integer(), 'sqlite'), autoincrement=True, nullable=False),
    sa.Column('application_id', sa.UUID(), nullable=False),
    sa.Column('user_id', sa.UUID(), nullable=False),
    sa.Column('event_type', sa.String(length=32), nullable=False),
    sa.Column('from_status', sa.String(length=24), nullable=True),
    sa.Column('to_status', sa.String(length=24), nullable=True),
    sa.Column('actor', sa.String(length=16), nullable=False),
    sa.Column('actor_ref', sa.String(length=100), nullable=True),
    sa.Column('reason_code', sa.String(length=48), nullable=True),
    sa.Column('details', sa.JSON(none_as_null=True).with_variant(postgresql.JSONB(none_as_null=True, astext_type=sa.Text()), 'postgresql'), nullable=True),
    sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.Column('updated_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.ForeignKeyConstraint(['application_id', 'user_id'], ['hunter.applications.id', 'hunter.applications.user_id'], name='fk_hunter_application_events_application_id', ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['user_id'], ['users.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id'),
    schema='hunter'
    )
    op.create_index('ix_hunter_application_events_application', 'application_events', ['application_id', 'id'], unique=False, schema='hunter')
    op.create_index('ix_hunter_application_events_clicks', 'application_events', ['created_at'], unique=False, schema='hunter', postgresql_where=sa.text("event_type = 'submit_clicked'"), sqlite_where=sa.text("event_type = 'submit_clicked'"))
    op.create_index('ix_hunter_application_events_user_clicks', 'application_events', ['user_id', 'created_at'], unique=False, schema='hunter', postgresql_where=sa.text("event_type = 'submit_clicked'"), sqlite_where=sa.text("event_type = 'submit_clicked'"))
    op.create_index('ix_hunter_application_events_user_created', 'application_events', ['user_id', 'created_at'], unique=False, schema='hunter')
    op.create_table('mail_codes',
    sa.Column('id', sa.UUID(), nullable=False),
    sa.Column('user_id', sa.UUID(), nullable=False),
    sa.Column('portal_account_id', sa.UUID(), nullable=True),
    sa.Column('application_id', sa.UUID(), nullable=True),
    sa.Column('kind', sa.String(length=16), nullable=False),
    sa.Column('sender_domain', sa.String(length=255), nullable=True),
    sa.Column('link_host', sa.String(length=255), nullable=True),
    sa.Column('received_at', sa.DateTime(timezone=True), nullable=False),
    sa.Column('expires_at', sa.DateTime(timezone=True), nullable=False),
    sa.Column('consumed_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('ciphertext', sa.LargeBinary(), nullable=False),
    sa.Column('nonce', sa.LargeBinary(), nullable=False),
    sa.Column('wrapped_dek', sa.LargeBinary(), nullable=False),
    sa.Column('kms_key_arn', sa.String(length=255), nullable=False),
    sa.Column('alg', sa.String(length=32), nullable=False),
    sa.Column('enc_context', sa.JSON(none_as_null=True).with_variant(postgresql.JSONB(none_as_null=True, astext_type=sa.Text()), 'postgresql'), nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.Column('updated_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.CheckConstraint("kind IN ('otp', 'verify_link', 'magic_link')", name='ck_hunter_mail_codes_kind'),
    sa.ForeignKeyConstraint(['application_id', 'user_id'], ['hunter.applications.id', 'hunter.applications.user_id'], name='fk_hunter_mail_codes_application_id'),
    sa.ForeignKeyConstraint(['portal_account_id', 'user_id'], ['hunter.portal_accounts.id', 'hunter.portal_accounts.user_id'], name='fk_hunter_mail_codes_portal_account_id'),
    sa.ForeignKeyConstraint(['user_id'], ['users.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id'),
    schema='hunter'
    )
    op.create_index('ix_hunter_mail_codes_expires', 'mail_codes', ['expires_at'], unique=False, schema='hunter')
    op.create_index('ix_hunter_mail_codes_user_received', 'mail_codes', ['user_id', 'received_at'], unique=False, schema='hunter')
    op.create_table('mail_messages',
    sa.Column('id', sa.UUID(), nullable=False),
    sa.Column('user_id', sa.UUID(), nullable=False),
    sa.Column('connection_id', sa.UUID(), nullable=True),
    sa.Column('provider_message_id', sa.String(length=255), nullable=True),
    sa.Column('internet_message_id', sa.String(length=998), nullable=False),
    sa.Column('thread_key', sa.String(length=255), nullable=True),
    sa.Column('received_at', sa.DateTime(timezone=True), nullable=False),
    sa.Column('from_domain', sa.String(length=255), nullable=True),
    sa.Column('from_address', sa.String(length=320), nullable=True),
    sa.Column('to_tag', sa.String(length=64), nullable=True),
    sa.Column('subject_redacted', sa.String(length=200), nullable=True),
    sa.Column('class', sa.String(length=32), nullable=False),
    sa.Column('class_source', sa.String(length=16), nullable=False),
    sa.Column('confidence', sa.Numeric(precision=3, scale=2), nullable=True),
    sa.Column('application_id', sa.UUID(), nullable=True),
    sa.Column('portal_account_id', sa.UUID(), nullable=True),
    sa.Column('extracted', sa.JSON(none_as_null=True).with_variant(postgresql.JSONB(none_as_null=True, astext_type=sa.Text()), 'postgresql'), nullable=True),
    sa.Column('excerpt_redacted', sa.Text(), nullable=True),
    sa.Column('sensitive_flag', sa.Boolean(), server_default=sa.text('false'), nullable=False),
    sa.Column('dkim_aligned', sa.Boolean(), server_default=sa.text('false'), nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.Column('updated_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.CheckConstraint('"class" IN (\'verification\', \'application_received\', \'rejection\', \'interview_invite\', \'assessment_invite\', \'offer\', \'recruiter_human_reply\', \'job_alert\', \'not_job\')', name='ck_hunter_mail_messages_class'),
    sa.ForeignKeyConstraint(['application_id', 'user_id'], ['hunter.applications.id', 'hunter.applications.user_id'], name='fk_hunter_mail_messages_application_id'),
    sa.ForeignKeyConstraint(['connection_id', 'user_id'], ['hunter.mail_connections.id', 'hunter.mail_connections.user_id'], name='fk_hunter_mail_messages_connection_id'),
    sa.ForeignKeyConstraint(['portal_account_id', 'user_id'], ['hunter.portal_accounts.id', 'hunter.portal_accounts.user_id'], name='fk_hunter_mail_messages_portal_account_id'),
    sa.ForeignKeyConstraint(['user_id'], ['users.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id'),
    sa.UniqueConstraint('id', 'user_id', name='uq_hunter_mail_messages_id_user'),
    sa.UniqueConstraint('user_id', 'internet_message_id', name='uq_hunter_mail_messages_user_message'),
    schema='hunter'
    )
    op.create_index('ix_hunter_mail_messages_application', 'mail_messages', ['application_id'], unique=False, schema='hunter')
    op.create_foreign_key(
        'fk_hunter_postings_source_message_id',
        'postings', 'mail_messages',
        ['source_message_id', 'user_id'], ['id', 'user_id'],
        source_schema='hunter', referent_schema='hunter',
    )
    op.create_table('status_suggestions',
    sa.Column('id', sa.UUID(), nullable=False),
    sa.Column('user_id', sa.UUID(), nullable=False),
    sa.Column('application_id', sa.UUID(), nullable=False),
    sa.Column('source', sa.String(length=8), nullable=False),
    sa.Column('source_ref', sa.String(length=255), nullable=True),
    sa.Column('from_state', sa.String(length=24), nullable=True),
    sa.Column('to_state', sa.String(length=24), nullable=False),
    sa.Column('confidence', sa.Numeric(precision=3, scale=2), nullable=True),
    sa.Column('rule_id', sa.String(length=64), nullable=True),
    sa.Column('status', sa.String(length=16), server_default='pending', nullable=False),
    sa.Column('decided_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.Column('updated_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.CheckConstraint("source IN ('mail', 'portal', 'derived')", name='ck_hunter_suggestions_source'),
    sa.CheckConstraint("status IN ('pending', 'approved', 'declined', 'auto_applied', 'superseded')", name='ck_hunter_suggestions_status'),
    sa.CheckConstraint("to_state IN ('discovered', 'filtered_out', 'queued', 'tailoring', 'ready_for_review', 'needs_input', 'awaiting_submission', 'submitted', 'responded', 'interviewing', 'offer', 'rejected', 'withdrawn', 'skipped', 'failed', 'scheduled', 'submitting', 'submit_uncertain', 'awaiting_verification')", name='ck_hunter_suggestions_to_state'),
    sa.ForeignKeyConstraint(['application_id', 'user_id'], ['hunter.applications.id', 'hunter.applications.user_id'], name='fk_hunter_status_suggestions_application_id', ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['user_id'], ['users.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id'),
    schema='hunter'
    )
    op.create_index('ix_hunter_status_suggestions_application', 'status_suggestions', ['application_id'], unique=False, schema='hunter')
    op.create_index('ix_hunter_status_suggestions_user_status', 'status_suggestions', ['user_id', 'status'], unique=False, schema='hunter')
    op.add_column('refresh_tokens', sa.Column('step_up_at', sa.DateTime(timezone=True), nullable=True))


def downgrade() -> None:
    op.drop_column('refresh_tokens', 'step_up_at')
    op.drop_constraint(
        'fk_hunter_postings_source_message_id', 'postings', schema='hunter', type_='foreignkey'
    )
    op.drop_index('ix_hunter_status_suggestions_user_status', table_name='status_suggestions', schema='hunter')
    op.drop_index('ix_hunter_status_suggestions_application', table_name='status_suggestions', schema='hunter')
    op.drop_table('status_suggestions', schema='hunter')
    op.drop_index('ix_hunter_mail_messages_application', table_name='mail_messages', schema='hunter')
    op.drop_table('mail_messages', schema='hunter')
    op.drop_index('ix_hunter_mail_codes_user_received', table_name='mail_codes', schema='hunter')
    op.drop_index('ix_hunter_mail_codes_expires', table_name='mail_codes', schema='hunter')
    op.drop_table('mail_codes', schema='hunter')
    op.drop_index('ix_hunter_application_events_user_created', table_name='application_events', schema='hunter')
    op.drop_index('ix_hunter_application_events_user_clicks', table_name='application_events', schema='hunter', postgresql_where=sa.text("event_type = 'submit_clicked'"), sqlite_where=sa.text("event_type = 'submit_clicked'"))
    op.drop_index('ix_hunter_application_events_clicks', table_name='application_events', schema='hunter', postgresql_where=sa.text("event_type = 'submit_clicked'"), sqlite_where=sa.text("event_type = 'submit_clicked'"))
    op.drop_index('ix_hunter_application_events_application', table_name='application_events', schema='hunter')
    op.drop_table('application_events', schema='hunter')
    op.drop_index('uq_hunter_applications_one_submitting', table_name='applications', schema='hunter', postgresql_where=sa.text("status = 'submitting'"), sqlite_where=sa.text("status = 'submitting'"))
    op.drop_index('ix_hunter_applications_user_status', table_name='applications', schema='hunter')
    op.drop_table('applications', schema='hunter')
    op.drop_index('ix_hunter_postings_board_external', table_name='postings', schema='hunter')
    op.drop_table('postings', schema='hunter')
    op.drop_table('searches', schema='hunter')
    op.drop_index('uq_hunter_portal_secrets_one_current', table_name='portal_secrets', schema='hunter', postgresql_where=sa.text("status = 'current'"), sqlite_where=sa.text("status = 'current'"))
    op.drop_index('ix_hunter_portal_secrets_user_account', table_name='portal_secrets', schema='hunter')
    op.drop_table('portal_secrets', schema='hunter')
    op.drop_index('ix_hunter_mail_secrets_user_connection', table_name='mail_secrets', schema='hunter')
    op.drop_table('mail_secrets', schema='hunter')
    op.drop_table('profiles', schema='hunter')
    op.drop_table('portal_accounts', schema='hunter')
    op.drop_table('mail_sender_rules', schema='hunter')
    op.drop_table('mail_connections', schema='hunter')
    op.drop_index('uq_hunter_documents_one_active', table_name='documents', schema='hunter', postgresql_where=sa.text('active_since IS NOT NULL'), sqlite_where=sa.text('active_since IS NOT NULL'))
    op.drop_index('ix_hunter_documents_user_kind', table_name='documents', schema='hunter')
    op.drop_table('documents', schema='hunter')
    op.drop_index('ix_hunter_answers_user_match_hash', table_name='answers', schema='hunter')
    op.drop_table('answers', schema='hunter')
    op.drop_table('ai_usage', schema='hunter')
    op.drop_index('ix_hunter_boards_next_poll', table_name='boards', schema='hunter', postgresql_where=sa.text('disabled_at IS NULL'), sqlite_where=sa.text('disabled_at IS NULL'))
    op.drop_table('boards', schema='hunter')
    op.execute("DROP SCHEMA IF EXISTS hunter")
