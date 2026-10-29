"""hunter workday boards: boards.host, boards.site, workday in the ats check

Hunter employer match, Phase B, revision B
(.claude/specs/2026-10-28-hunter-employer-match.md, §3, R26):

- `boards.ats` admits `workday`;
- nullable `boards.host` (String 253) and `boards.site` (String 100). A
  Workday board's `board_token` is its tenant;
- `uq_hunter_boards_ats_region_token` becomes two partial unique indexes: a
  form vendor's board stays unique by `(ats, region, board_token)` where
  `site IS NULL`, and a Workday career site by `(ats, board_token, site)`
  where `site IS NOT NULL`. Every insert into `boards` is a targetless
  `ON CONFLICT DO NOTHING`, which both indexes satisfy.

No grants: `boards` stays in `worker_grants.FORBIDDEN`, so the `hunter_worker`
role sees neither new column. Both columns are nullable, so the previous
release runs against this schema unchanged (production rollback restores code,
not schema). The downgrade deletes any Workday board first: neither the old
CHECK nor the old unique constraint could hold one.

The CHECK lists are written out here rather than read from the models'
constants: a later change to a constant must not change what this revision did.

Revision ID: a7b8c9d0e1f2
Revises: f6a7b8c9d0e1
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = 'a7b8c9d0e1f2'
down_revision: Union[str, Sequence[str], None] = 'f6a7b8c9d0e1'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

_ATS_BEFORE = "ats IN ('greenhouse', 'lever', 'ashby')"
_ATS_AFTER = "ats IN ('greenhouse', 'lever', 'ashby', 'workday')"
_UNSITED = "site IS NULL"
_SITED = "site IS NOT NULL"


def upgrade() -> None:
    op.drop_constraint('ck_hunter_boards_ats', 'boards', type_='check', schema='hunter')
    op.create_check_constraint('ck_hunter_boards_ats', 'boards', _ATS_AFTER, schema='hunter')
    op.add_column('boards', sa.Column('host', sa.String(length=253), nullable=True), schema='hunter')
    op.add_column('boards', sa.Column('site', sa.String(length=100), nullable=True), schema='hunter')
    op.drop_constraint('uq_hunter_boards_ats_region_token', 'boards', type_='unique', schema='hunter')
    op.create_index('uq_hunter_boards_ats_region_token_unsited', 'boards', ['ats', 'region', 'board_token'], unique=True, schema='hunter', postgresql_where=sa.text(_UNSITED), sqlite_where=sa.text(_UNSITED))
    op.create_index('uq_hunter_boards_ats_token_site', 'boards', ['ats', 'board_token', 'site'], unique=True, schema='hunter', postgresql_where=sa.text(_SITED), sqlite_where=sa.text(_SITED))


def downgrade() -> None:
    # A Workday board fits neither the old CHECK nor the old unique key; its
    # postings keep their rows (`postings.board_id` is ON DELETE SET NULL) and
    # its `user_boards` rows go with it (ON DELETE CASCADE).
    op.execute(sa.text("DELETE FROM hunter.boards WHERE ats = 'workday' OR site IS NOT NULL"))
    op.drop_index('uq_hunter_boards_ats_token_site', table_name='boards', schema='hunter', postgresql_where=sa.text(_SITED), sqlite_where=sa.text(_SITED))
    op.drop_index('uq_hunter_boards_ats_region_token_unsited', table_name='boards', schema='hunter', postgresql_where=sa.text(_UNSITED), sqlite_where=sa.text(_UNSITED))
    op.create_unique_constraint('uq_hunter_boards_ats_region_token', 'boards', ['ats', 'region', 'board_token'], schema='hunter')
    op.drop_column('boards', 'site', schema='hunter')
    op.drop_column('boards', 'host', schema='hunter')
    op.drop_constraint('ck_hunter_boards_ats', 'boards', type_='check', schema='hunter')
    op.create_check_constraint('ck_hunter_boards_ats', 'boards', _ATS_BEFORE, schema='hunter')
