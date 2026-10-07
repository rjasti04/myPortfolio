"""hunter phase 2: follow-ups, ghost score, leases, and the worker's grants

Hunter Phase 2 (.claude/specs/2026-10-03-hunter.md, Revision 3, §3.4). The
Phase-1 revision already created every Phase-2 status, the one-submitting
index and the application lease columns, so this one is small:

- `profiles.follow_up_after_days` and the three follow-up columns on
  `applications` (R81), with a partial index over the due ones;
- partial indexes for the worker's claim (`scheduled`) and the reaper's sweep
  (expired `submitting` leases) (R57, R59);
- `postings.ghost_score` / `ghost_reasons` (R80);
- a lease on `portal_accounts` and a partial index over the accounts whose
  status checks are on (R74);
- the `hunter_worker` grants (R50), rendered from `server/db/worker_grants.py`.

Every column is nullable or has a server default, so the previous release runs
against this schema unchanged: production rollback restores code, not schema.

The grants run on PostgreSQL only, and only if the role exists - a DBA creates
it (docs/OPERATIONS.md), since `CREATE ROLE ... PASSWORD` needs CREATEROLE and
would put a secret in a migration. The check is inside one `DO` block, so
`alembic upgrade --sql` renders the same guard a live upgrade runs. Re-running
a GRANT is harmless; a role created after this revision ran gets its grants by
re-running the block from the `--sql` output.

Revision ID: q0f1a2b3c4d5
Revises: p9e0f1a2b3c4
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from server.db import worker_grants

# revision identifiers, used by Alembic.
revision: str = 'q0f1a2b3c4d5'
down_revision: Union[str, Sequence[str], None] = 'p9e0f1a2b3c4'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def _is_postgresql() -> bool:
    return op.get_context().dialect.name == 'postgresql'


def upgrade() -> None:
    op.add_column('profiles', sa.Column('follow_up_after_days', sa.SmallInteger(), server_default=sa.text('7'), nullable=False), schema='hunter')
    op.create_check_constraint('ck_hunter_profiles_follow_up_days', 'profiles', 'follow_up_after_days BETWEEN 1 AND 60', schema='hunter')

    op.add_column('applications', sa.Column('follow_up_due_at', sa.DateTime(timezone=True), nullable=True), schema='hunter')
    op.add_column('applications', sa.Column('follow_up_count', sa.SmallInteger(), server_default=sa.text('0'), nullable=False), schema='hunter')
    op.add_column('applications', sa.Column('follow_up_dismissed_at', sa.DateTime(timezone=True), nullable=True), schema='hunter')
    op.create_index('ix_hunter_applications_follow_up_due', 'applications', ['user_id', 'follow_up_due_at'], unique=False, schema='hunter', postgresql_where=sa.text('follow_up_due_at IS NOT NULL'), sqlite_where=sa.text('follow_up_due_at IS NOT NULL'))
    op.create_index('ix_hunter_applications_scheduled', 'applications', ['scheduled_at'], unique=False, schema='hunter', postgresql_where=sa.text("status = 'scheduled'"), sqlite_where=sa.text("status = 'scheduled'"))
    op.create_index('ix_hunter_applications_lease_expiry', 'applications', ['lease_expires_at'], unique=False, schema='hunter', postgresql_where=sa.text("status = 'submitting'"), sqlite_where=sa.text("status = 'submitting'"))

    op.add_column('postings', sa.Column('ghost_score', sa.SmallInteger(), nullable=True), schema='hunter')
    op.add_column('postings', sa.Column('ghost_reasons', sa.JSON(none_as_null=True).with_variant(postgresql.JSONB(none_as_null=True, astext_type=sa.Text()), 'postgresql'), nullable=True), schema='hunter')
    op.create_check_constraint('ck_hunter_postings_ghost_score', 'postings', 'ghost_score IS NULL OR ghost_score BETWEEN 0 AND 100', schema='hunter')

    op.add_column('portal_accounts', sa.Column('lease_token', sa.String(length=64), nullable=True), schema='hunter')
    op.add_column('portal_accounts', sa.Column('lease_expires_at', sa.DateTime(timezone=True), nullable=True), schema='hunter')
    op.create_index('ix_hunter_portal_accounts_status_check', 'portal_accounts', ['next_status_check_at'], unique=False, schema='hunter', postgresql_where=sa.text('status_checks_enabled'), sqlite_where=sa.text('status_checks_enabled'))

    # Last, so the columns the grants name exist.
    if _is_postgresql():
        op.execute(worker_grants.guarded_block(worker_grants.grant_statements()))


def downgrade() -> None:
    # First, while every column the grants name still exists.
    if _is_postgresql():
        op.execute(worker_grants.guarded_block(worker_grants.revoke_statements()))

    op.drop_index('ix_hunter_portal_accounts_status_check', table_name='portal_accounts', schema='hunter', postgresql_where=sa.text('status_checks_enabled'), sqlite_where=sa.text('status_checks_enabled'))
    op.drop_column('portal_accounts', 'lease_expires_at', schema='hunter')
    op.drop_column('portal_accounts', 'lease_token', schema='hunter')

    op.drop_constraint('ck_hunter_postings_ghost_score', 'postings', type_='check', schema='hunter')
    op.drop_column('postings', 'ghost_reasons', schema='hunter')
    op.drop_column('postings', 'ghost_score', schema='hunter')

    op.drop_index('ix_hunter_applications_lease_expiry', table_name='applications', schema='hunter', postgresql_where=sa.text("status = 'submitting'"), sqlite_where=sa.text("status = 'submitting'"))
    op.drop_index('ix_hunter_applications_scheduled', table_name='applications', schema='hunter', postgresql_where=sa.text("status = 'scheduled'"), sqlite_where=sa.text("status = 'scheduled'"))
    op.drop_index('ix_hunter_applications_follow_up_due', table_name='applications', schema='hunter', postgresql_where=sa.text('follow_up_due_at IS NOT NULL'), sqlite_where=sa.text('follow_up_due_at IS NOT NULL'))
    op.drop_column('applications', 'follow_up_dismissed_at', schema='hunter')
    op.drop_column('applications', 'follow_up_count', schema='hunter')
    op.drop_column('applications', 'follow_up_due_at', schema='hunter')

    op.drop_constraint('ck_hunter_profiles_follow_up_days', 'profiles', type_='check', schema='hunter')
    op.drop_column('profiles', 'follow_up_after_days', schema='hunter')
