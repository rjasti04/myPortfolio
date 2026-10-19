"""add unique index to users.username

Revision ID: t3c4d5e6f7a8
Revises: s2b3c4d5e6f7
Create Date: 2026-10-18 21:40:00.000000

"""
from typing import Sequence, Union
import re
from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = 't3c4d5e6f7a8'
down_revision: Union[str, Sequence[str], None] = 's2b3c4d5e6f7'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

RESERVED_USERNAMES = frozenset({
    "admin", "root", "support", "rjasti", "api", "system",
    "help", "moderator", "staff", "superuser",
})
USERNAME_PATTERN = re.compile(r"^[a-z0-9][a-z0-9._-]{2,29}$")


def upgrade() -> None:
    """Clean existing usernames and enforce case-insensitive uniqueness."""
    bind = op.get_bind()

    # Normalize existing usernames: lowercase and trim
    op.execute(
        "UPDATE users SET username = LOWER(TRIM(username)) WHERE username IS NOT NULL"
    )

    # Check and clean invalid handles or duplicates in existing data
    users_table = sa.table(
        "users",
        sa.column("id", sa.UUID),
        sa.column("username", sa.String),
        sa.column("created_at", sa.DateTime),
    )
    results = bind.execute(
        sa.select(users_table.c.id, users_table.c.username, users_table.c.created_at)
        .where(users_table.c.username.isnot(None))
        .order_by(users_table.c.created_at.asc(), users_table.c.id.asc())
    ).fetchall()

    seen_usernames = set()
    invalid_or_dup_ids = []

    for row in results:
        u_id = row[0]
        u_name = row[1]
        if not u_name:
            continue
        # Validate format & reserved status
        if not USERNAME_PATTERN.match(u_name) or u_name in RESERVED_USERNAMES:
            invalid_or_dup_ids.append(u_id)
        elif u_name in seen_usernames:
            # Duplicate - oldest row claims it, later rows get NULL
            invalid_or_dup_ids.append(u_id)
        else:
            seen_usernames.add(u_name)

    if invalid_or_dup_ids:
        bind.execute(
            users_table.update()
            .where(users_table.c.id.in_(invalid_or_dup_ids))
            .values(username=None)
        )

    # Alter column to String(30) if database supports it
    with op.batch_alter_table("users") as batch_op:
        batch_op.alter_column(
            "username",
            existing_type=sa.String(length=50),
            type_=sa.String(length=30),
            existing_nullable=True,
        )
        batch_op.create_index(
            batch_op.f("ix_users_username"),
            ["username"],
            unique=True,
        )


def downgrade() -> None:
    """Downgrade schema."""
    with op.batch_alter_table("users") as batch_op:
        batch_op.drop_index(batch_op.f("ix_users_username"))
        batch_op.alter_column(
            "username",
            existing_type=sa.String(length=30),
            type_=sa.String(length=50),
            existing_nullable=True,
        )
