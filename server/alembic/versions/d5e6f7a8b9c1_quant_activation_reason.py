"""quant: the written reason for activating a Rejected version

Follow-up 2026-12-16 (.claude/specs/2026-11-28-quant.md, R141; the owner's D4).
Activating a version whose run is `rejected` now needs a written reason, 20 to
500 characters, on top of the existing step-up. The reason is kept beside the
verdict it overrides, in `quant.deployments.activation_reason`, and in the
`quant.deployment.activated` audit event.

Additive: one nullable column, NULL on every existing row - no activation before
this revision needed a reason, and none is invented for them. The worker's
table-level SELECT on `deployments` covers the column; its UPDATE grant is
column-level and does not name it, so the reason is the API's alone, as
`activation_label` is (`scripts/check_quant_worker_grants.py`).

The downgrade drops the column, and with it every recorded reason; the audit
events keep their copies.

Revision ID: d5e6f7a8b9c1
Revises: c4d5e6f7a8b0
Create Date: 2026-12-16 20:00:00.000000

"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op


# revision identifiers, used by Alembic.
revision: str = 'd5e6f7a8b9c1'
down_revision: Union[str, Sequence[str], None] = 'c4d5e6f7a8b0'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column('deployments', sa.Column('activation_reason', sa.String(length=500), nullable=True),
                  schema='quant')


def downgrade() -> None:
    op.drop_column('deployments', 'activation_reason', schema='quant')
