"""hunter token limits: parse_max_tokens and tailor_max_tokens on profiles

Hunter parse and tailoring token limits (.claude/specs/2026-10-22-hunter-token-limits.md,
R3; ADR-031). `hunter.profiles` gets nullable integer columns `parse_max_tokens`
and `tailor_max_tokens`. Leaving a field blank (null) falls back to the code default.

Revision ID: y8b9c0d1e2f3
Revises: x7a8b9c0d1e2
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = 'y8b9c0d1e2f3'
down_revision: Union[str, Sequence[str], None] = 'x7a8b9c0d1e2'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column('profiles', sa.Column('parse_max_tokens', sa.Integer(), nullable=True), schema='hunter')
    op.add_column('profiles', sa.Column('tailor_max_tokens', sa.Integer(), nullable=True), schema='hunter')


def downgrade() -> None:
    op.drop_column('profiles', 'tailor_max_tokens', schema='hunter')
    op.drop_column('profiles', 'parse_max_tokens', schema='hunter')
