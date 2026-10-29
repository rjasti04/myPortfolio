"""hunter employer match: user boards, company lookups, posting match state

Hunter employer match, Phase A, revision A
(.claude/specs/2026-10-28-hunter-employer-match.md, §3, R1, R4, R8-R13):

- `hunter.user_boards`: which public boards each user is known to care about,
  and how (`origin`), with a partial index over the unmuted rows by board;
- `hunter.company_lookups`: the resolver's cached answer per company key,
  global like `boards`;
- `boards.origin`, nullable;
- on `postings`: `employer_match_state` (server default `unchecked`, with its
  CHECK), `employer_checked_at`, `employer_checks` (default 0),
  `employer_twin`, and the partial index the match pass selects through.

No grants: both new tables are in `worker_grants.FORBIDDEN`, and there are no
default privileges, so the `hunter_worker` role sees neither. Its table-wide
SELECT on `postings` covers the new columns, as it does every other. Every new
column is nullable or defaulted, so the previous release runs against this
schema unchanged: production rollback restores code, not schema.

The CHECK lists are written out here rather than read from the models'
constants: a later change to a constant must not change what this revision did.

Revision ID: f6a7b8c9d0e1
Revises: e5f6a7b8c9d0
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql


# revision identifiers, used by Alembic.
revision: str = 'f6a7b8c9d0e1'
down_revision: Union[str, Sequence[str], None] = 'e5f6a7b8c9d0'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

_MATCH_STATES = "'unchecked', 'matched', 'duplicate', 'late', 'no_board', 'no_match', 'ambiguous'"
_BOARD_ORIGINS = "'search', 'harvested', 'resolved', 'manual', 'directory_match', 'search_api'"
_LOOKUP_STATUSES = "'found', 'none', 'error'"
_MATCH_WHERE = "target IN ('linkedin', 'indeed') AND duplicate_of_id IS NULL"


def _json():
    return sa.JSON(none_as_null=True).with_variant(postgresql.JSONB(none_as_null=True, astext_type=sa.Text()), 'postgresql')


def _timestamps():
    return [
        sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
        sa.Column('updated_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    ]


def upgrade() -> None:
    op.create_table('user_boards',
    sa.Column('id', sa.UUID(), nullable=False),
    sa.Column('user_id', sa.UUID(), nullable=False),
    sa.Column('board_id', sa.UUID(), nullable=False),
    sa.Column('origin', sa.String(length=16), nullable=False),
    sa.Column('muted_at', sa.DateTime(timezone=True), nullable=True),
    *_timestamps(),
    sa.CheckConstraint(f'origin IN ({_BOARD_ORIGINS})', name='ck_hunter_user_boards_origin'),
    sa.ForeignKeyConstraint(['board_id'], ['hunter.boards.id'], name='fk_hunter_user_boards_board_id', ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['user_id'], ['users.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id'),
    sa.UniqueConstraint('id', 'user_id', name='uq_hunter_user_boards_id_user'),
    sa.UniqueConstraint('user_id', 'board_id', name='uq_hunter_user_boards_user_board'),
    schema='hunter'
    )
    op.create_index('ix_hunter_user_boards_board', 'user_boards', ['board_id'], unique=False, schema='hunter', postgresql_where=sa.text('muted_at IS NULL'), sqlite_where=sa.text('muted_at IS NULL'))

    op.create_table('company_lookups',
    sa.Column('company_key', sa.String(length=200), nullable=False),
    sa.Column('status', sa.String(length=8), nullable=False),
    sa.Column('boards', _json(), nullable=True),
    sa.Column('probes', sa.SmallInteger(), server_default=sa.text('0'), nullable=False),
    sa.Column('checked_at', sa.DateTime(timezone=True), nullable=True),
    *_timestamps(),
    sa.CheckConstraint(f'status IN ({_LOOKUP_STATUSES})', name='ck_hunter_company_lookups_status'),
    sa.PrimaryKeyConstraint('company_key'),
    schema='hunter'
    )

    op.add_column('boards', sa.Column('origin', sa.String(length=16), nullable=True), schema='hunter')

    op.add_column('postings', sa.Column('employer_match_state', sa.String(length=16), server_default='unchecked', nullable=False), schema='hunter')
    op.add_column('postings', sa.Column('employer_checked_at', sa.DateTime(timezone=True), nullable=True), schema='hunter')
    op.add_column('postings', sa.Column('employer_checks', sa.SmallInteger(), server_default=sa.text('0'), nullable=False), schema='hunter')
    op.add_column('postings', sa.Column('employer_twin', _json(), nullable=True), schema='hunter')
    op.create_check_constraint('ck_hunter_postings_employer_match_state', 'postings', f'employer_match_state IN ({_MATCH_STATES})', schema='hunter')
    op.create_index('ix_hunter_postings_employer_match', 'postings', ['employer_match_state', 'created_at'], unique=False, schema='hunter', postgresql_where=sa.text(_MATCH_WHERE), sqlite_where=sa.text(_MATCH_WHERE))


def downgrade() -> None:
    op.drop_index('ix_hunter_postings_employer_match', table_name='postings', schema='hunter', postgresql_where=sa.text(_MATCH_WHERE), sqlite_where=sa.text(_MATCH_WHERE))
    op.drop_constraint('ck_hunter_postings_employer_match_state', 'postings', type_='check', schema='hunter')
    op.drop_column('postings', 'employer_twin', schema='hunter')
    op.drop_column('postings', 'employer_checks', schema='hunter')
    op.drop_column('postings', 'employer_checked_at', schema='hunter')
    op.drop_column('postings', 'employer_match_state', schema='hunter')

    op.drop_column('boards', 'origin', schema='hunter')

    op.drop_table('company_lookups', schema='hunter')

    op.drop_index('ix_hunter_user_boards_board', table_name='user_boards', schema='hunter', postgresql_where=sa.text('muted_at IS NULL'), sqlite_where=sa.text('muted_at IS NULL'))
    op.drop_table('user_boards', schema='hunter')
