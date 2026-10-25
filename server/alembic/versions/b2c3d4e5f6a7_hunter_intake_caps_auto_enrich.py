"""hunter daily intake caps and automatic auto-fill

Hunter intake caps and auto-fill (.claude/specs/2026-10-24-hunter-intake-caps-and-auto-enrich.md,
R1, R5, R7, R9). Adds to `hunter.profiles` the per-day caps on new jobs from
board searches and from email alerts (1-50, default 10 each), the automatic
auto-fill switch (default off), the manual auto-fill batch size (1-50, default
20) and the retry cadence (15-1440 minutes, default 60); to `hunter.searches`
an optional per-search daily cap (1-50); and to `hunter.applications` the
auto-fill attempt count and next retry time.

Revision ID: b2c3d4e5f6a7
Revises: a1b2c3d4e5f6
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = 'b2c3d4e5f6a7'
down_revision: Union[str, Sequence[str], None] = 'a1b2c3d4e5f6'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

_PROFILE_INTS = (
    # column, server default, check name, check expression
    ('jobs_per_day_searches', '10', 'ck_hunter_profiles_jobs_per_day_searches', 'jobs_per_day_searches BETWEEN 1 AND 50'),
    ('jobs_per_day_alerts', '10', 'ck_hunter_profiles_jobs_per_day_alerts', 'jobs_per_day_alerts BETWEEN 1 AND 50'),
    ('enrich_batch_size', '20', 'ck_hunter_profiles_enrich_batch', 'enrich_batch_size BETWEEN 1 AND 50'),
    ('enrich_retry_minutes', '60', 'ck_hunter_profiles_enrich_retry', 'enrich_retry_minutes BETWEEN 15 AND 1440'),
)


def upgrade() -> None:
    for column, default, check, expression in _PROFILE_INTS:
        op.add_column(
            'profiles',
            sa.Column(column, sa.Integer(), nullable=False, server_default=sa.text(default)),
            schema='hunter',
        )
        op.create_check_constraint(check, 'profiles', expression, schema='hunter')
    op.add_column(
        'profiles',
        sa.Column('auto_enrich_enabled', sa.Boolean(), nullable=False, server_default=sa.false()),
        schema='hunter',
    )

    op.add_column('searches', sa.Column('max_new_per_day', sa.Integer(), nullable=True), schema='hunter')
    op.create_check_constraint(
        'ck_hunter_searches_max_new_per_day',
        'searches',
        'max_new_per_day IS NULL OR max_new_per_day BETWEEN 1 AND 50',
        schema='hunter',
    )

    op.add_column(
        'applications',
        sa.Column('enrich_attempts', sa.SmallInteger(), nullable=False, server_default=sa.text('0')),
        schema='hunter',
    )
    op.add_column(
        'applications', sa.Column('enrich_next_at', sa.DateTime(timezone=True), nullable=True), schema='hunter'
    )
    op.create_check_constraint(
        'ck_hunter_applications_enrich_attempts', 'applications', 'enrich_attempts >= 0', schema='hunter'
    )


def downgrade() -> None:
    op.drop_constraint('ck_hunter_applications_enrich_attempts', 'applications', type_='check', schema='hunter')
    op.drop_column('applications', 'enrich_next_at', schema='hunter')
    op.drop_column('applications', 'enrich_attempts', schema='hunter')

    op.drop_constraint('ck_hunter_searches_max_new_per_day', 'searches', type_='check', schema='hunter')
    op.drop_column('searches', 'max_new_per_day', schema='hunter')

    op.drop_column('profiles', 'auto_enrich_enabled', schema='hunter')
    for column, _default, check, _expression in reversed(_PROFILE_INTS):
        op.drop_constraint(check, 'profiles', type_='check', schema='hunter')
        op.drop_column('profiles', column, schema='hunter')
