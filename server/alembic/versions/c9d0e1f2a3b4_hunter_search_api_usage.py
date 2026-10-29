"""hunter paid keyword search: search_api_usage

Hunter employer match, Phase D, revision D
(.claude/specs/2026-10-28-hunter-employer-match.md, §3, R33):

- `hunter.search_api_usage(provider, day, calls)`, primary key
  `(provider, day)`: how many calls the paid keyword search made to a
  provider on one UTC day. The daily cap is checked against it, and a call is
  counted before it is sent. Global, like `boards`: no `user_id`.

No grants: `search_api_usage` is in `worker_grants.FORBIDDEN`, and there are
no default privileges, so the `hunter_worker` role sees nothing of it.
Nothing existing changes shape, so the previous release runs against this
schema unchanged (production rollback restores code, not schema).

Revision ID: c9d0e1f2a3b4
Revises: b8c9d0e1f2a3
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = 'c9d0e1f2a3b4'
down_revision: Union[str, Sequence[str], None] = 'b8c9d0e1f2a3'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table('search_api_usage',
    sa.Column('provider', sa.String(length=16), nullable=False),
    sa.Column('day', sa.Date(), nullable=False),
    sa.Column('calls', sa.Integer(), server_default=sa.text('0'), nullable=False),
    sa.PrimaryKeyConstraint('provider', 'day'),
    schema='hunter'
    )


def downgrade() -> None:
    op.drop_table('search_api_usage', schema='hunter')
