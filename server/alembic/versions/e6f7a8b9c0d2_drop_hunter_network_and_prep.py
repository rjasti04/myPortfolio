"""hunter: drop Network (contacts, interactions) and Prep (practice sessions, briefs)

Spec 2026-12-23 (.claude/specs/2026-12-23-hunter-remove-network-prep.md, N2).
Network and Prep left the Hunter page on 2026-11-02 and the owner decided on
2026-12-23 that they do not come back, so their four tables go:
`contact_interactions` first (it refers to `contacts`), then `contacts`,
`interview_sessions` and `company_briefs`. Their indexes, CHECKs and foreign
keys go with them. No column of any other table refers to them.

**Destructive.** Every stored contact, interaction, practice session and
company brief is deleted. The downgrade recreates the four tables exactly as
revision `u4d5e6f7a8b9` created them - columns, server defaults, CHECKs,
foreign keys and indexes - but empty: only a database backup brings rows back.

No grants either way: revision `u4d5e6f7a8b9` granted the `hunter_worker` role
nothing on these tables (they were in `worker_grants.FORBIDDEN`, and there are
no default privileges), so there is nothing to revoke here and nothing to
restore in the downgrade. `worker_grants.FORBIDDEN` no longer names them.

The table definitions in the downgrade are written out rather than read from
the models, which no longer exist: a later change elsewhere must not change
what this revision restores.

Revision ID: e6f7a8b9c0d2
Revises: d5e6f7a8b9c1
Create Date: 2026-12-23 12:00:00.000000

"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql


# revision identifiers, used by Alembic.
revision: str = 'e6f7a8b9c0d2'
down_revision: Union[str, Sequence[str], None] = 'd5e6f7a8b9c1'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def _json():
    return sa.JSON(none_as_null=True).with_variant(postgresql.JSONB(none_as_null=True, astext_type=sa.Text()), 'postgresql')


def _timestamps():
    return [
        sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
        sa.Column('updated_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    ]


def upgrade() -> None:
    op.drop_index('ix_hunter_contact_interactions_contact', table_name='contact_interactions', schema='hunter')
    op.drop_table('contact_interactions', schema='hunter')
    op.drop_index('ix_hunter_contacts_follow_up', table_name='contacts', schema='hunter', postgresql_where=sa.text('next_follow_up_at IS NOT NULL'), sqlite_where=sa.text('next_follow_up_at IS NOT NULL'))
    op.drop_index('ix_hunter_contacts_user_company', table_name='contacts', schema='hunter')
    op.drop_table('contacts', schema='hunter')
    op.drop_index('ix_hunter_interview_sessions_user_created', table_name='interview_sessions', schema='hunter')
    op.drop_table('interview_sessions', schema='hunter')
    op.drop_index('ix_hunter_company_briefs_user_created', table_name='company_briefs', schema='hunter')
    op.drop_table('company_briefs', schema='hunter')


def downgrade() -> None:
    op.create_table('contacts',
    sa.Column('id', sa.UUID(), nullable=False),
    sa.Column('user_id', sa.UUID(), nullable=False),
    sa.Column('full_name', sa.String(length=120), nullable=False),
    sa.Column('email', sa.String(length=255), nullable=True),
    sa.Column('company_name', sa.String(length=200), nullable=True),
    sa.Column('company_key', sa.String(length=200), nullable=True),
    sa.Column('title', sa.String(length=200), nullable=True),
    sa.Column('relationship', sa.String(length=24), server_default='other', nullable=False),
    sa.Column('linkedin_url', sa.String(length=500), nullable=True),
    sa.Column('notes', sa.Text(), nullable=True),
    sa.Column('tags', _json(), nullable=True),
    sa.Column('source', sa.String(length=16), server_default='manual', nullable=False),
    sa.Column('last_contacted_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('next_follow_up_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('archived_at', sa.DateTime(timezone=True), nullable=True),
    *_timestamps(),
    sa.CheckConstraint("relationship IN ('former_colleague', 'friend', 'alumni', 'recruiter', 'hiring_manager', 'referral', 'other')", name='ck_hunter_contacts_relationship'),
    sa.CheckConstraint("source IN ('manual', 'csv_import')", name='ck_hunter_contacts_source'),
    sa.CheckConstraint('notes IS NULL OR length(notes) <= 4000', name='ck_hunter_contacts_notes_length'),
    sa.ForeignKeyConstraint(['user_id'], ['users.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id'),
    sa.UniqueConstraint('id', 'user_id', name='uq_hunter_contacts_id_user'),
    schema='hunter'
    )
    op.create_index('ix_hunter_contacts_user_company', 'contacts', ['user_id', 'company_key'], unique=False, schema='hunter')
    op.create_index('ix_hunter_contacts_follow_up', 'contacts', ['user_id', 'next_follow_up_at'], unique=False, schema='hunter', postgresql_where=sa.text('next_follow_up_at IS NOT NULL'), sqlite_where=sa.text('next_follow_up_at IS NOT NULL'))

    op.create_table('contact_interactions',
    sa.Column('id', sa.UUID(), nullable=False),
    sa.Column('user_id', sa.UUID(), nullable=False),
    sa.Column('contact_id', sa.UUID(), nullable=False),
    sa.Column('application_id', sa.UUID(), nullable=True),
    sa.Column('kind', sa.String(length=24), nullable=False),
    sa.Column('occurred_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.Column('note', sa.Text(), nullable=True),
    *_timestamps(),
    sa.CheckConstraint("kind IN ('email_drafted', 'email_sent', 'call', 'meeting', 'message', 'referral_requested', 'referral_given', 'note')", name='ck_hunter_contact_interactions_kind'),
    sa.CheckConstraint('note IS NULL OR length(note) <= 2000', name='ck_hunter_contact_interactions_note_length'),
    sa.ForeignKeyConstraint(['contact_id', 'user_id'], ['hunter.contacts.id', 'hunter.contacts.user_id'], name='fk_hunter_contact_interactions_contact_id', ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['application_id', 'user_id'], ['hunter.applications.id', 'hunter.applications.user_id'], name='fk_hunter_contact_interactions_application_id'),
    sa.ForeignKeyConstraint(['user_id'], ['users.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id'),
    schema='hunter'
    )
    op.create_index('ix_hunter_contact_interactions_contact', 'contact_interactions', ['contact_id', 'occurred_at'], unique=False, schema='hunter')

    op.create_table('interview_sessions',
    sa.Column('id', sa.UUID(), nullable=False),
    sa.Column('user_id', sa.UUID(), nullable=False),
    sa.Column('application_id', sa.UUID(), nullable=False),
    sa.Column('kind', sa.String(length=16), nullable=False),
    sa.Column('status', sa.String(length=12), server_default='active', nullable=False),
    sa.Column('questions', _json(), nullable=False),
    sa.Column('turns', _json(), nullable=False),
    sa.Column('summary', _json(), nullable=True),
    sa.Column('completed_at', sa.DateTime(timezone=True), nullable=True),
    *_timestamps(),
    sa.CheckConstraint("kind IN ('behavioral', 'technical', 'role_fit')", name='ck_hunter_interview_sessions_kind'),
    sa.CheckConstraint("status IN ('active', 'completed')", name='ck_hunter_interview_sessions_status'),
    sa.ForeignKeyConstraint(['application_id', 'user_id'], ['hunter.applications.id', 'hunter.applications.user_id'], name='fk_hunter_interview_sessions_application_id', ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['user_id'], ['users.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id'),
    schema='hunter'
    )
    op.create_index('ix_hunter_interview_sessions_user_created', 'interview_sessions', ['user_id', 'created_at'], unique=False, schema='hunter')

    op.create_table('company_briefs',
    sa.Column('id', sa.UUID(), nullable=False),
    sa.Column('user_id', sa.UUID(), nullable=False),
    sa.Column('application_id', sa.UUID(), nullable=False),
    sa.Column('company_key', sa.String(length=200), nullable=True),
    sa.Column('company_name', sa.String(length=200), nullable=True),
    sa.Column('status', sa.String(length=8), nullable=False),
    sa.Column('sources', _json(), nullable=False),
    sa.Column('sections', _json(), nullable=False),
    sa.Column('dropped', sa.SmallInteger(), server_default=sa.text('0'), nullable=False),
    *_timestamps(),
    sa.CheckConstraint("status IN ('ready', 'empty')", name='ck_hunter_company_briefs_status'),
    sa.ForeignKeyConstraint(['application_id', 'user_id'], ['hunter.applications.id', 'hunter.applications.user_id'], name='fk_hunter_company_briefs_application_id', ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['user_id'], ['users.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id'),
    schema='hunter'
    )
    op.create_index('ix_hunter_company_briefs_user_created', 'company_briefs', ['user_id', 'created_at'], unique=False, schema='hunter')
