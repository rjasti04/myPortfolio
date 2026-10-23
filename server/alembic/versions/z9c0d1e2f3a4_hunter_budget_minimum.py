"""hunter daily AI budget: minimum 5.00 and custom cap up to 100.00

Hunter daily AI budget minimum and custom cap (.claude/specs/2026-10-22-hunter-budget-minimum.md,
R1). `hunter.profiles.ai_daily_budget_usd` check constraint is updated to
`ai_daily_budget_usd >= 5 AND ai_daily_budget_usd <= 100`. Server default is updated
to 5.00, and existing profiles below 5.00 are bumped to 5.00.

Revision ID: z9c0d1e2f3a4
Revises: y8b9c0d1e2f3
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = 'z9c0d1e2f3a4'
down_revision: Union[str, Sequence[str], None] = 'y8b9c0d1e2f3'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    bind = op.get_bind()
    is_sqlite = bind.dialect.name == 'sqlite'
    table_ref = 'profiles' if is_sqlite else 'hunter.profiles'

    op.execute(f'UPDATE {table_ref} SET ai_daily_budget_usd = 5.00 WHERE ai_daily_budget_usd < 5.00')
    op.drop_constraint('ck_hunter_profiles_ai_budget', 'profiles', type_='check', schema='hunter')
    op.create_check_constraint(
        'ck_hunter_profiles_ai_budget',
        'profiles',
        'ai_daily_budget_usd >= 5 AND ai_daily_budget_usd <= 100',
        schema='hunter',
    )
    op.alter_column('profiles', 'ai_daily_budget_usd', server_default=sa.text('5.00'), schema='hunter')


def downgrade() -> None:
    op.drop_constraint('ck_hunter_profiles_ai_budget', 'profiles', type_='check', schema='hunter')
    op.create_check_constraint(
        'ck_hunter_profiles_ai_budget',
        'profiles',
        'ai_daily_budget_usd >= 0 AND ai_daily_budget_usd <= 100',
        schema='hunter',
    )
    op.alter_column('profiles', 'ai_daily_budget_usd', server_default=sa.text('1.00'), schema='hunter')
