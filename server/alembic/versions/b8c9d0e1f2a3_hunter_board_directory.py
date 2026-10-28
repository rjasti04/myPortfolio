"""hunter board directory: board_imports, the directory sweep's index on boards

Hunter employer match, Phase C, revision C
(.claude/specs/2026-10-28-hunter-employer-match.md, §3, R31, R32):

- `hunter.board_imports`, shaped like `sponsor_imports`: one row per run of
  the operator's directory import (`source` CHECK `common_crawl`, `csv`), with
  the file's name and sha256 and its counts. Every run adds a row, so there is
  no unique key;
- partial index `ix_hunter_boards_directory (last_polled_at) WHERE origin =
  'directory' AND disabled_at IS NULL`, which the sweep's lease query reads.
  `boards.origin` has no CHECK, so its new value `directory` needs no change
  to the column.

No grants: `board_imports` is in `worker_grants.FORBIDDEN`, and there are no
default privileges, so the `hunter_worker` role sees nothing of it. Nothing
existing changes shape, so the previous release runs against this schema
unchanged (production rollback restores code, not schema). The downgrade
leaves directory boards in place: the previous schema holds them as it holds
any other board.

The CHECK list is written out here rather than read from the models'
constants: a later change to a constant must not change what this revision did.

Revision ID: b8c9d0e1f2a3
Revises: a7b8c9d0e1f2
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = 'b8c9d0e1f2a3'
down_revision: Union[str, Sequence[str], None] = 'a7b8c9d0e1f2'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

_SOURCES = "source IN ('common_crawl', 'csv')"
_DIRECTORY = "origin = 'directory' AND disabled_at IS NULL"


def upgrade() -> None:
    op.create_table('board_imports',
    sa.Column('id', sa.UUID(), nullable=False),
    sa.Column('source', sa.String(length=12), nullable=False),
    sa.Column('filename', sa.String(length=255), nullable=False),
    sa.Column('sha256', sa.CHAR(length=64), nullable=False),
    sa.Column('rows_read', sa.Integer(), server_default=sa.text('0'), nullable=False),
    sa.Column('boards_added', sa.Integer(), server_default=sa.text('0'), nullable=False),
    sa.Column('boards_seen', sa.Integer(), server_default=sa.text('0'), nullable=False),
    sa.Column('imported_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.Column('updated_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.CheckConstraint(_SOURCES, name='ck_hunter_board_imports_source'),
    sa.PrimaryKeyConstraint('id'),
    schema='hunter'
    )
    op.create_index('ix_hunter_boards_directory', 'boards', ['last_polled_at'], unique=False, schema='hunter', postgresql_where=sa.text(_DIRECTORY), sqlite_where=sa.text(_DIRECTORY))


def downgrade() -> None:
    op.drop_index('ix_hunter_boards_directory', table_name='boards', schema='hunter', postgresql_where=sa.text(_DIRECTORY), sqlite_where=sa.text(_DIRECTORY))
    op.drop_table('board_imports', schema='hunter')
