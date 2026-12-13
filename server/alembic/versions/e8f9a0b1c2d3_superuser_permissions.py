"""superuser permissions: five per-area columns, existing grants cleared

ADR-037 (.claude/specs/2026-12-12-superuser-permissions.md, R4). A superuser
now holds an explicit set of permissions instead of everything staff could
see, so `users` gains one boolean per permission (`perm_owner_analytics`,
`perm_client_errors`, `perm_visitor_ips`, `perm_hunter`, `perm_quant`), each
NOT NULL with a `false` server default.

Existing superusers start with nothing - the owner's choice. Since a superuser
must hold at least one permission, "nothing" means they become users:
`clear_superuser_grants` writes one `admin_superuser_revoked` audit row per
grant it clears (actor NULL, reason `permissions_migration`), then clears it.
Only then is the CHECK `ck_users_superuser_permissions` added, which would
otherwise reject every existing grant. Hunter state those accounts still hold
(an unpaused profile, scheduled applications, a mail connection) is left to the
operator CLI `python -m server.services.hunter.lifecycle reconcile`: a sweep in
here would need ADMIN_EMAIL, and every Hunter route, job and broker call
already refuses these accounts.

The previous release reads safely against this schema: the columns are
defaulted and it never reads them, and `superuser_granted_at` is NULL for every
account touched here. It cannot write a grant, though: its route sets
`superuser_granted_at` with no permission column, which the CHECK refuses, so
a code rollback without this downgrade fails grants closed (an error, never a
privilege) until the code rolls forward. The downgrade drops the CHECK and the
columns; the cleared grants are not restored.

Revision ID: e8f9a0b1c2d3
Revises: d6e7f8a9b0c1
Create Date: 2026-12-12 09:00:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql


# revision identifiers, used by Alembic.
revision: str = 'e8f9a0b1c2d3'
down_revision: Union[str, Sequence[str], None] = 'd6e7f8a9b0c1'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

# Frozen copies: a revision must not import the live models or
# `server.auth.permissions`, which may change after it ships.
PERMISSION_COLUMNS = (
    'perm_owner_analytics',
    'perm_client_errors',
    'perm_visitor_ips',
    'perm_hunter',
    'perm_quant',
)
CHECK_NAME = 'ck_users_superuser_permissions'
_ANY = ' OR '.join(PERMISSION_COLUMNS)
CHECK_SQL = (
    f'(superuser_granted_at IS NULL AND NOT ({_ANY}))'
    f' OR (superuser_granted_at IS NOT NULL AND ({_ANY}))'
)
REVOKE_DETAILS = {
    'previous_role': 'superuser',
    'new_role': 'user',
    'reason': 'permissions_migration',
}


def clear_superuser_grants(bind) -> list:
    """Audit and clear every superuser grant; returns the cleared user ids.

    One `admin_superuser_revoked` row per account, written before the clear in
    the same transaction, so the audit trail and the grants cannot disagree.
    `created_at` and `id` come from the table's own defaults.
    """
    json_type = sa.JSON().with_variant(postgresql.JSONB(astext_type=sa.Text()), 'postgresql')
    users = sa.table(
        'users',
        sa.column('id', sa.Uuid()),
        sa.column('superuser_granted_at', sa.DateTime(timezone=True)),
    )
    audit_events = sa.table(
        'audit_events',
        sa.column('event_type', sa.String()),
        sa.column('actor_user_id', sa.Uuid()),
        sa.column('subject_user_id', sa.Uuid()),
        sa.column('details', json_type),
    )
    ids = list(
        bind.execute(
            sa.select(users.c.id)
            .where(users.c.superuser_granted_at.is_not(None))
            .order_by(users.c.id)
        ).scalars()
    )
    if not ids:
        return []
    bind.execute(
        audit_events.insert(),
        [
            {
                'event_type': 'admin_superuser_revoked',
                'actor_user_id': None,
                'subject_user_id': user_id,
                'details': dict(REVOKE_DETAILS),
            }
            for user_id in ids
        ],
    )
    bind.execute(
        users.update().where(users.c.id.in_(ids)).values(superuser_granted_at=None)
    )
    return ids


def upgrade() -> None:
    for name in PERMISSION_COLUMNS:
        op.add_column(
            'users',
            sa.Column(name, sa.Boolean(), nullable=False, server_default=sa.false()),
        )

    clear_superuser_grants(op.get_bind())

    # Batch mode so SQLite (which cannot ALTER in a CHECK) recreates the table;
    # on Postgres it is a plain ALTER TABLE ... ADD CONSTRAINT.
    with op.batch_alter_table('users') as batch_op:
        batch_op.create_check_constraint(CHECK_NAME, sa.text(CHECK_SQL))


def downgrade() -> None:
    with op.batch_alter_table('users') as batch_op:
        batch_op.drop_constraint(CHECK_NAME, type_='check')
    for name in reversed(PERMISSION_COLUMNS):
        op.drop_column('users', name)
