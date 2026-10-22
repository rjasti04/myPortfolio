"""add ip_locations: approximate location per visitor address

The admin Visitors tab (.claude/specs/2026-10-21-visitor-ip-location.md, R1)
shows each address's city, region and country. `geoip_service` looks an
address up from GeoJS the first time it appears on a page the owner views and
stores the answer here, keyed by address, so it is never looked up twice. A
row with every field null records "GeoJS knows no location".

A new table only, so the previous release runs against this schema unchanged:
production rollback restores code, not schema.

Revision ID: w6f7a8b9c0d1
Revises: v5e6f7a8b9c0
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

# revision identifiers, used by Alembic.
revision: str = 'w6f7a8b9c0d1'
down_revision: Union[str, Sequence[str], None] = 'v5e6f7a8b9c0'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        'ip_locations',
        sa.Column('ip_address', sa.String(length=64), nullable=False),
        sa.Column('city', sa.String(length=128), nullable=True),
        sa.Column('region', sa.String(length=128), nullable=True),
        sa.Column('country', sa.String(length=128), nullable=True),
        sa.Column('country_code', sa.String(length=2), nullable=True),
        sa.Column('looked_up_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
        sa.PrimaryKeyConstraint('ip_address'),
    )


def downgrade() -> None:
    op.drop_table('ip_locations')
