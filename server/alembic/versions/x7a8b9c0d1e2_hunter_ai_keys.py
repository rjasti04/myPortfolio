"""hunter ai_keys: a user's own Bedrock API keys

Hunter's bring-your-own-key feature (.claude/specs/2026-10-22-hunter-own-bedrock-keys.md,
R1; ADR-030). `hunter.ai_keys` holds each key sealed under the `model` KMS
purpose, with its label, region, model id, last four characters, whether the
model reads documents, and usage counters. One active key per user is a
partial unique index over `active_since`, as for the active master resume;
`(user_id, label)` is unique.

No grants: `ai_keys` is in `worker_grants.FORBIDDEN`, and there are no default
privileges, so the `hunter_worker` role cannot see it. A new table only, so
the previous release runs against this schema unchanged: production rollback
restores code, not schema.

Revision ID: x7a8b9c0d1e2
Revises: w6f7a8b9c0d1
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision: str = 'x7a8b9c0d1e2'
down_revision: Union[str, Sequence[str], None] = 'w6f7a8b9c0d1'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def _json():
    return sa.JSON(none_as_null=True).with_variant(postgresql.JSONB(none_as_null=True, astext_type=sa.Text()), 'postgresql')


def upgrade() -> None:
    op.create_table('ai_keys',
    sa.Column('id', sa.UUID(), nullable=False),
    sa.Column('user_id', sa.UUID(), nullable=False),
    sa.Column('label', sa.String(length=60), nullable=False),
    sa.Column('region', sa.String(length=32), nullable=False),
    sa.Column('model_id', sa.String(length=128), nullable=False),
    sa.Column('key_hint', sa.String(length=8), nullable=False),
    sa.Column('reads_documents', sa.Boolean(), server_default=sa.text('false'), nullable=False),
    sa.Column('version', sa.Integer(), server_default=sa.text('1'), nullable=False),
    sa.Column('active_since', sa.DateTime(timezone=True), nullable=True),
    sa.Column('last_used_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('last_checked_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('last_error', sa.String(length=48), nullable=True),
    sa.Column('calls', sa.Integer(), server_default=sa.text('0'), nullable=False),
    sa.Column('input_tokens', sa.BigInteger(), server_default=sa.text('0'), nullable=False),
    sa.Column('output_tokens', sa.BigInteger(), server_default=sa.text('0'), nullable=False),
    sa.Column('ciphertext', sa.LargeBinary(), nullable=False),
    sa.Column('nonce', sa.LargeBinary(), nullable=False),
    sa.Column('wrapped_dek', sa.LargeBinary(), nullable=False),
    sa.Column('kms_key_arn', sa.String(length=255), nullable=False),
    sa.Column('alg', sa.String(length=32), nullable=False),
    sa.Column('enc_context', _json(), nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.Column('updated_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.CheckConstraint('calls >= 0', name='ck_hunter_ai_keys_calls'),
    sa.CheckConstraint('version >= 1', name='ck_hunter_ai_keys_version'),
    sa.ForeignKeyConstraint(['user_id'], ['users.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id'),
    sa.UniqueConstraint('user_id', 'label', name='uq_hunter_ai_keys_user_label'),
    schema='hunter'
    )
    op.create_index('uq_hunter_ai_keys_one_active', 'ai_keys', ['user_id'], unique=True, schema='hunter', postgresql_where=sa.text('active_since IS NOT NULL'), sqlite_where=sa.text('active_since IS NOT NULL'))


def downgrade() -> None:
    op.drop_index('uq_hunter_ai_keys_one_active', table_name='ai_keys', schema='hunter', postgresql_where=sa.text('active_since IS NOT NULL'), sqlite_where=sa.text('active_since IS NOT NULL'))
    op.drop_table('ai_keys', schema='hunter')
