"""hunter portal sign-in attempt: broker-stamped start and code-taken times

Hunter Phase 3 (.claude/specs/2026-10-03-hunter.md, Revision 4, R98): an
email-code vendor's (Oracle, MyGreenhouse) one sign-in code per attempt was
bounded by `portal_accounts.last_login_at`, which the `hunter_worker` role may
UPDATE. Two broker-only columns replace it:

- `sign_in_started_at`, set by `portal_credentials('login')` in the same
  conditional UPDATE that spends the attempt;
- `sign_in_code_taken_at`, set by `mail_code` in one atomic UPDATE when it
  releases that attempt's code.

No grant: neither column is in `worker_grants.PORTAL_ACCOUNT_UPDATE_COLUMNS`,
so the worker's column-level UPDATE privilege does not reach them. Both are
nullable, so the previous release runs against this schema unchanged:
production rollback restores code, not schema.

Revision ID: v5e6f7a8b9c0
Revises: u4d5e6f7a8b9
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

# revision identifiers, used by Alembic.
revision: str = 'v5e6f7a8b9c0'
down_revision: Union[str, Sequence[str], None] = 'u4d5e6f7a8b9'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        'portal_accounts', sa.Column('sign_in_started_at', sa.DateTime(timezone=True), nullable=True),
        schema='hunter',
    )
    op.add_column(
        'portal_accounts', sa.Column('sign_in_code_taken_at', sa.DateTime(timezone=True), nullable=True),
        schema='hunter',
    )


def downgrade() -> None:
    op.drop_column('portal_accounts', 'sign_in_code_taken_at', schema='hunter')
    op.drop_column('portal_accounts', 'sign_in_started_at', schema='hunter')
