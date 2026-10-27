"""site_theme, the autonomous apply mode, and alert capture that can be 0

The site default theme and Hunter's autonomous mode
(.claude/specs/2026-10-27-hunter-autonomy-and-site-theme.md, R1, R4, R5):

- `site_theme`: one row (id fixed at 1) holding the admin's default palette
  and light/dark mode (ADR-033).
- `ck_hunter_profiles_apply_mode` and `ck_hunter_searches_apply_mode` admit
  `autonomous` (ADR-032).
- `ck_hunter_profiles_jobs_per_day_alerts` admits 0, which turns alert capture
  off.

Expand only, so the previous release runs against this schema unchanged: it
never writes `autonomous` or 0 and never reads `site_theme`. The downgrade
narrows the checks again, so it first rewrites the rows they would refuse:
`autonomous` to `auto_strong`, and an alert cap of 0 to the old minimum of 1.

Revision ID: e5f6a7b8c9d0
Revises: d4e5f6a7b8c9
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql


# revision identifiers, used by Alembic.
revision: str = 'e5f6a7b8c9d0'
down_revision: Union[str, Sequence[str], None] = 'd4e5f6a7b8c9'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

# Frozen here rather than imported from the models: a revision states the
# schema it was written for, whatever the models say later.
_OLD_MODES = "'copilot', 'review_each', 'review_documents', 'auto_strong', 'auto_all', 'paused'"
_NEW_MODES = "'copilot', 'review_each', 'review_documents', 'auto_strong', 'auto_all', 'autonomous', 'paused'"


def _apply_mode_checks(modes: str) -> None:
    op.drop_constraint('ck_hunter_profiles_apply_mode', 'profiles', type_='check', schema='hunter')
    op.create_check_constraint(
        'ck_hunter_profiles_apply_mode', 'profiles', f'apply_mode IN ({modes})', schema='hunter'
    )
    op.drop_constraint('ck_hunter_searches_apply_mode', 'searches', type_='check', schema='hunter')
    op.create_check_constraint(
        'ck_hunter_searches_apply_mode',
        'searches',
        f'apply_mode_override IS NULL OR apply_mode_override IN ({modes})',
        schema='hunter',
    )


def _alerts_check(minimum: int) -> None:
    op.drop_constraint('ck_hunter_profiles_jobs_per_day_alerts', 'profiles', type_='check', schema='hunter')
    op.create_check_constraint(
        'ck_hunter_profiles_jobs_per_day_alerts',
        'profiles',
        f'jobs_per_day_alerts BETWEEN {minimum} AND 50',
        schema='hunter',
    )


def upgrade() -> None:
    op.create_table(
        'site_theme',
        sa.Column('id', sa.Integer(), autoincrement=False, nullable=False),
        sa.Column('mode', sa.String(length=5), nullable=True),
        sa.Column('primary_hex', sa.String(length=7), nullable=False),
        sa.Column('secondary_hex', sa.String(length=7), nullable=False),
        sa.Column('accent_hex', sa.String(length=7), nullable=False),
        sa.Column('updated_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
        sa.Column('updated_by', postgresql.UUID(as_uuid=True), nullable=True),
        sa.CheckConstraint('id = 1', name='ck_site_theme_single_row'),
        sa.CheckConstraint("mode IS NULL OR mode IN ('light', 'dark')", name='ck_site_theme_mode'),
        sa.ForeignKeyConstraint(['updated_by'], ['users.id'], ondelete='SET NULL'),
        sa.PrimaryKeyConstraint('id'),
    )
    _apply_mode_checks(_NEW_MODES)
    _alerts_check(0)


def downgrade() -> None:
    op.execute("UPDATE hunter.profiles SET apply_mode = 'auto_strong' WHERE apply_mode = 'autonomous'")
    op.execute(
        "UPDATE hunter.searches SET apply_mode_override = 'auto_strong' WHERE apply_mode_override = 'autonomous'"
    )
    op.execute('UPDATE hunter.profiles SET jobs_per_day_alerts = 1 WHERE jobs_per_day_alerts = 0')
    _alerts_check(1)
    _apply_mode_checks(_OLD_MODES)
    op.drop_table('site_theme')
