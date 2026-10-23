"""hunter profile master toggle for job checking

Adds `job_checking_enabled` boolean column to `hunter.profiles` to allow users
to pause automated job checking and alert ingestion from Profile.

Revision ID: a1b2c3d4e5f6
Revises: z9c0d1e2f3a4
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = 'a1b2c3d4e5f6'
down_revision: Union[str, Sequence[str], None] = 'z9c0d1e2f3a4'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    bind = op.get_bind()
    is_sqlite = bind.dialect.name == 'sqlite'
    schema = None if is_sqlite else 'hunter'

    op.add_column(
        'profiles',
        sa.Column('job_checking_enabled', sa.Boolean(), nullable=False, server_default=sa.true()),
        schema=schema,
    )


def downgrade() -> None:
    bind = op.get_bind()
    is_sqlite = bind.dialect.name == 'sqlite'
    schema = None if is_sqlite else 'hunter'

    op.drop_column('profiles', 'job_checking_enabled', schema=schema)
