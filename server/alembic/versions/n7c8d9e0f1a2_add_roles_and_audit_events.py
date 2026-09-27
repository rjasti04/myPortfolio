"""add roles and audit_events (Phase A)

Adds `users.superuser_granted_at` (nullable TIMESTAMPTZ) and creates the
append-only `audit_events` table with indexes on (event_type, created_at) and
(ip_address, started_at) on user_sessions for the IP-activity dashboard.

The column is nullable, so rolling back the code alone is safe: the old code
ignores the column and the new column carries no NOT NULL constraint.

Revision ID: n7c8d9e0f1a2
Revises: m6b7c8d9e0f1
"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "n7c8d9e0f1a2"
down_revision: Union[str, Sequence[str], None] = "m6b7c8d9e0f1"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    # ── users: superuser grant timestamp ────────────────────────────────────
    op.add_column(
        "users",
        sa.Column("superuser_granted_at", sa.DateTime(timezone=True), nullable=True),
    )

    # ── audit_events ─────────────────────────────────────────────────────────
    op.create_table(
        "audit_events",
        sa.Column("id", sa.BigInteger(), autoincrement=True, nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column("event_type", sa.String(length=64), nullable=False),
        # ON DELETE SET NULL: an admin's action outlives the actor's account.
        sa.Column("actor_user_id", postgresql.UUID(as_uuid=True), nullable=True),
        # ON DELETE CASCADE: purge removes a deleted account's own rows.
        sa.Column("subject_user_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("ip_address", sa.String(length=64), nullable=True),
        sa.Column("user_agent", sa.String(length=512), nullable=True),
        sa.Column(
            "details",
            postgresql.JSONB(astext_type=sa.Text()).with_variant(sa.JSON(), "sqlite"),
            nullable=True,
        ),
        sa.ForeignKeyConstraint(
            ["actor_user_id"],
            ["users.id"],
            ondelete="SET NULL",
        ),
        sa.ForeignKeyConstraint(
            ["subject_user_id"],
            ["users.id"],
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_audit_events_created_at", "audit_events", ["created_at"])
    op.create_index("ix_audit_events_event_type", "audit_events", ["event_type"])
    op.create_index("ix_audit_events_actor_user_id", "audit_events", ["actor_user_id"])
    op.create_index("ix_audit_events_subject_user_id", "audit_events", ["subject_user_id"])

    # ── user_sessions: composite for IP-activity first-seen queries ──────────
    op.create_index(
        "ix_user_sessions_ip_started",
        "user_sessions",
        ["ip_address", "started_at"],
    )


def downgrade() -> None:
    op.drop_index("ix_user_sessions_ip_started", table_name="user_sessions")
    op.drop_index("ix_audit_events_subject_user_id", table_name="audit_events")
    op.drop_index("ix_audit_events_actor_user_id", table_name="audit_events")
    op.drop_index("ix_audit_events_event_type", table_name="audit_events")
    op.drop_index("ix_audit_events_created_at", table_name="audit_events")
    op.drop_table("audit_events")
    op.drop_column("users", "superuser_granted_at")
