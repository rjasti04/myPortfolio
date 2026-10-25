"""hunter application user_id status_changed_at compound index

Adds compound index ix_hunter_applications_user_status_changed on hunter.applications
(user_id, status_changed_at) to avoid in-memory sorts on unfiltered Home pipeline queries.

Revision ID: c3d4e5f6a7b8
Revises: b2c3d4e5f6a7
"""
from typing import Sequence, Union

from alembic import op


# revision identifiers, used by Alembic.
revision: str = 'c3d4e5f6a7b8'
down_revision: Union[str, Sequence[str], None] = 'b2c3d4e5f6a7'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_index(
        'ix_hunter_applications_user_status_changed',
        'applications',
        ['user_id', 'status_changed_at'],
        unique=False,
        schema='hunter',
    )


def downgrade() -> None:
    op.drop_index(
        'ix_hunter_applications_user_status_changed',
        table_name='applications',
        schema='hunter',
    )
