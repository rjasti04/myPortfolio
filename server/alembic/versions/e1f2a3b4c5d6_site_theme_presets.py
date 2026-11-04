"""site_theme_preset: the admin's library of saved themes

Named palettes the admin can load back into the theme editor
(.claude/specs/2026-11-03-admin-uiux-and-theme-presets.md, R9). Saving one
never publishes it; `site_theme` stays the one row visitors read (ADR-033).

Expand only, so the previous release runs against this schema unchanged: it
never reads `site_theme_preset`. The downgrade drops the table and the saved
themes with it.

Revision ID: e1f2a3b4c5d6
Revises: d0e1f2a3b4c5
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql


# revision identifiers, used by Alembic.
revision: str = 'e1f2a3b4c5d6'
down_revision: Union[str, Sequence[str], None] = 'd0e1f2a3b4c5'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        'site_theme_preset',
        sa.Column('id', postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column('name', sa.String(length=40), nullable=False),
        sa.Column('name_key', sa.String(length=40), nullable=False),
        sa.Column('mode', sa.String(length=5), nullable=True),
        sa.Column('primary_hex', sa.String(length=7), nullable=False),
        sa.Column('secondary_hex', sa.String(length=7), nullable=False),
        sa.Column('accent_hex', sa.String(length=7), nullable=False),
        sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
        sa.Column('updated_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
        sa.Column('created_by', postgresql.UUID(as_uuid=True), nullable=True),
        sa.CheckConstraint("mode IS NULL OR mode IN ('light', 'dark')", name='ck_site_theme_preset_mode'),
        sa.ForeignKeyConstraint(['created_by'], ['users.id'], ondelete='SET NULL'),
        sa.PrimaryKeyConstraint('id'),
        sa.UniqueConstraint('name_key', name='uq_site_theme_preset_name_key'),
    )


def downgrade() -> None:
    op.drop_table('site_theme_preset')
