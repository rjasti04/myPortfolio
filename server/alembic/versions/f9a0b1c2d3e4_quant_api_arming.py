"""quant: the API's half of the paper-trading gate on the controls row

Review follow-up 2026-12-14 (.claude/specs/2026-11-28-quant.md, R95). The API
read `QUANT_PAPER_TRADING_ENABLED` only when a deployment was activated, and
the worker never saw it, so switching the API flag off - or the whole surface
dark with `QUANT_ENABLED` - left the worker trading. `quant.controls` gains:

- `api_paper_armed` (BOOLEAN NOT NULL, server default false): written by the
  API at start-up as `QUANT_ENABLED and QUANT_PAPER_TRADING_ENABLED`. The
  worker reads it before every cycle and every order and sends nothing while
  it is false - including the window between this upgrade and the API's first
  start-up on the new code, which fails closed.
- `api_armed_at` (timestamptz, nullable): when the API last wrote it.

Neither column is added to the worker's column-limited UPDATE grant on
`controls` (`server/db/quant_worker_grants.py`), so the worker cannot arm
itself; its table-level SELECT already covers new columns, so no GRANT runs
here.

Expand-only for the previous release: the columns are defaulted or nullable
and the previous code never reads them. The downgrade drops both.

Revision ID: f9a0b1c2d3e4
Revises: e8f9a0b1c2d3
Create Date: 2026-12-14 09:00:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = 'f9a0b1c2d3e4'
down_revision: Union[str, Sequence[str], None] = 'e8f9a0b1c2d3'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        'controls',
        sa.Column('api_paper_armed', sa.Boolean(), server_default=sa.false(), nullable=False),
        schema='quant',
    )
    op.add_column('controls', sa.Column('api_armed_at', sa.DateTime(timezone=True), nullable=True), schema='quant')


def downgrade() -> None:
    op.drop_column('controls', 'api_armed_at', schema='quant')
    op.drop_column('controls', 'api_paper_armed', schema='quant')
