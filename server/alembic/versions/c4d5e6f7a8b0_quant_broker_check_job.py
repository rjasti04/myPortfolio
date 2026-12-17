"""quant: the broker_check job kind

Follow-up 2026-12-16 (.claude/specs/2026-11-28-quant.md, R138; the owner's D8).
The Universe step queues a read-only lookup of Alpaca's tradable and fractionable
flags for the funds it warns about, so a preset's funds can be checked before
any is traded. The job is a new kind, so `ck_quant_jobs_kind` gains
`broker_check`.

Additive: the constraint accepts every value it accepted before, plus one. No
column, grant or data changes; the worker's INSERT and UPDATE grants on
`quant.jobs` already cover every column a broker check writes.

The downgrade deletes the broker-check jobs (each one a finished or pending
lookup; the flags they recorded on `instruments` stay), then narrows the
constraint back.

Revision ID: c4d5e6f7a8b0
Revises: b1c2d3e4f5a7
Create Date: 2026-12-16 18:00:00.000000

"""
from typing import Sequence, Union

from alembic import op


# revision identifiers, used by Alembic.
revision: str = 'c4d5e6f7a8b0'
down_revision: Union[str, Sequence[str], None] = 'b1c2d3e4f5a7'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

PREVIOUS_KINDS = ('trading_cycle', 'ingest', 'backtest', 'sensitivity_grid', 'monitoring')
KINDS = PREVIOUS_KINDS + ('broker_check',)


def _check(kinds) -> str:
    return "kind IN (" + ", ".join(f"'{k}'" for k in kinds) + ")"


def upgrade() -> None:
    op.drop_constraint('ck_quant_jobs_kind', 'jobs', schema='quant', type_='check')
    op.create_check_constraint('ck_quant_jobs_kind', 'jobs', _check(KINDS), schema='quant')


def downgrade() -> None:
    op.execute("DELETE FROM quant.jobs WHERE kind = 'broker_check'")
    op.drop_constraint('ck_quant_jobs_kind', 'jobs', schema='quant', type_='check')
    op.create_check_constraint('ck_quant_jobs_kind', 'jobs', _check(PREVIOUS_KINDS), schema='quant')
