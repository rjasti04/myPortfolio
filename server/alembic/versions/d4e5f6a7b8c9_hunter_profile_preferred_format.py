"""hunter profile preferred_format column and constraint

Adds preferred_format VARCHAR(10) with default 'pdf' and check constraint
('pdf', 'docx') on hunter.profiles for dual-format resume support.

Revision ID: d4e5f6a7b8c9
Revises: c3d4e5f6a7b8
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = 'd4e5f6a7b8c9'
down_revision: Union[str, Sequence[str], None] = 'c3d4e5f6a7b8'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        'profiles',
        sa.Column('preferred_format', sa.String(10), nullable=False, server_default='pdf'),
        schema='hunter',
    )
    op.create_check_constraint(
        'ck_hunter_profiles_preferred_format',
        'profiles',
        "preferred_format IN ('pdf', 'docx')",
        schema='hunter',
    )


def downgrade() -> None:
    op.drop_constraint('ck_hunter_profiles_preferred_format', 'profiles', schema='hunter', type_='check')
    op.drop_column('profiles', 'preferred_format', schema='hunter')
