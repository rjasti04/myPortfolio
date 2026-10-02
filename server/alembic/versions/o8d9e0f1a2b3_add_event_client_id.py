"""add client_event_id to user_activity_events, unique per session

20261001-C5 (docs/review/routine/20261001.md). analytics.js re-sends a batch on
a 5xx, a 429 or a network error. The API avoids answering 5xx after its own
commit, but a proxy 502/504 or a connection dropped after the commit looks the
same to the browser, so a committed batch came back and every event in it was
stored twice, inflating session summaries, funnels and the App activity totals.

The client now gives each event a UUID when it queues it, and the ingest
endpoints insert with ON CONFLICT DO NOTHING against the unique index below,
so a replay is a no-op. PostgreSQL never treats NULLs as equal in a unique
index, so rows written before this revision, and events from writers that
send no key, can never collide.

Nullable and additive, so the previous release runs against this schema:
production rollback restores code, not schema. The CREATE INDEX holds inserts
into user_activity_events while it builds - seconds at this site's size, as
with m6b7c8d9e0f1.

Revision ID: o8d9e0f1a2b3
Revises: n7c8d9e0f1a2
"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql


revision: str = 'o8d9e0f1a2b3'
down_revision: Union[str, Sequence[str], None] = 'n7c8d9e0f1a2'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        'user_activity_events',
        sa.Column('client_event_id', postgresql.UUID(as_uuid=True), nullable=True),
    )
    op.create_index(
        'ux_events_session_client_id',
        'user_activity_events',
        ['session_id', 'client_event_id'],
        unique=True,
    )


def downgrade() -> None:
    op.drop_index('ux_events_session_client_id', table_name='user_activity_events')
    op.drop_column('user_activity_events', 'client_event_id')
