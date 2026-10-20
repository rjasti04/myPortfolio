"""hunter phase 3: experiments, retargeting, contacts, prep, sponsors, translations

Hunter Phase 3 (.claude/specs/2026-10-03-hunter.md, Revision 4, §3.5):

- `resume_experiments` (one active per user, a partial unique index) and
  `applications.resume_experiment_id` with its owned FK and a partial index
  over the assigned rows (R105, R106);
- `retarget_reports` (R108);
- `contacts` and `contact_interactions` (R109);
- `interview_sessions` and `company_briefs` (R113, R115);
- the global `sponsor_imports` and `sponsor_employers`, which like `boards`
  have no `user_id` (R116);
- `translations` (R119, R121);
- the `target` CHECKs on `postings` and `applications` rewritten with
  `successfactors` and `oracle` (R93).

No grants: all nine tables are in `worker_grants.FORBIDDEN`, and there are no
default privileges, so the `hunter_worker` role sees none of them. The new
`applications` column is nullable, so the previous release runs against this
schema unchanged: production rollback restores code, not schema.

The CHECK lists are written out here rather than read from `TARGETS`: a later
change to the constant must not change what this revision did.

Revision ID: u4d5e6f7a8b9
Revises: t3c4d5e6f7a8
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision: str = 'u4d5e6f7a8b9'
down_revision: Union[str, Sequence[str], None] = 't3c4d5e6f7a8'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

_PHASE2_TARGETS = (
    "'greenhouse', 'lever', 'ashby', 'workday', 'linkedin', 'indeed', "
    "'icims', 'taleo', 'smartrecruiters', 'other'"
)
_PHASE3_TARGETS = (
    "'greenhouse', 'lever', 'ashby', 'workday', 'linkedin', 'indeed', "
    "'icims', 'taleo', 'smartrecruiters', 'successfactors', 'oracle', 'other'"
)


def _json():
    return sa.JSON(none_as_null=True).with_variant(postgresql.JSONB(none_as_null=True, astext_type=sa.Text()), 'postgresql')


def _timestamps():
    return [
        sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
        sa.Column('updated_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    ]


def _rewrite_target_checks(values: str) -> None:
    for table in ('postings', 'applications'):
        name = f'ck_hunter_{table}_target'
        op.drop_constraint(name, table, type_='check', schema='hunter')
        op.create_check_constraint(name, table, f'target IN ({values})', schema='hunter')


def upgrade() -> None:
    op.create_table('resume_experiments',
    sa.Column('id', sa.UUID(), nullable=False),
    sa.Column('user_id', sa.UUID(), nullable=False),
    sa.Column('name', sa.String(length=80), nullable=False),
    sa.Column('variant_document_ids', _json(), nullable=False),
    sa.Column('search_id', sa.UUID(), nullable=True),
    sa.Column('status', sa.String(length=8), server_default='active', nullable=False),
    sa.Column('min_per_variant', sa.SmallInteger(), server_default=sa.text('20'), nullable=False),
    sa.Column('started_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.Column('stopped_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('winner_document_id', sa.UUID(), nullable=True),
    *_timestamps(),
    sa.CheckConstraint("status IN ('active', 'stopped')", name='ck_hunter_resume_experiments_status'),
    sa.CheckConstraint('min_per_variant BETWEEN 10 AND 200', name='ck_hunter_resume_experiments_min_per_variant'),
    sa.ForeignKeyConstraint(['search_id', 'user_id'], ['hunter.searches.id', 'hunter.searches.user_id'], name='fk_hunter_resume_experiments_search_id'),
    sa.ForeignKeyConstraint(['winner_document_id', 'user_id'], ['hunter.documents.id', 'hunter.documents.user_id'], name='fk_hunter_resume_experiments_winner_document_id'),
    sa.ForeignKeyConstraint(['user_id'], ['users.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id'),
    sa.UniqueConstraint('id', 'user_id', name='uq_hunter_resume_experiments_id_user'),
    schema='hunter'
    )
    op.create_index('uq_hunter_resume_experiments_one_active', 'resume_experiments', ['user_id'], unique=True, schema='hunter', postgresql_where=sa.text("status = 'active'"), sqlite_where=sa.text("status = 'active'"))

    op.add_column('applications', sa.Column('resume_experiment_id', sa.UUID(), nullable=True), schema='hunter')
    op.create_foreign_key('fk_hunter_applications_resume_experiment_id', 'applications', 'resume_experiments', ['resume_experiment_id', 'user_id'], ['id', 'user_id'], source_schema='hunter', referent_schema='hunter')
    op.create_index('ix_hunter_applications_resume_experiment', 'applications', ['resume_experiment_id'], unique=False, schema='hunter', postgresql_where=sa.text('resume_experiment_id IS NOT NULL'), sqlite_where=sa.text('resume_experiment_id IS NOT NULL'))

    op.create_table('retarget_reports',
    sa.Column('id', sa.UUID(), nullable=False),
    sa.Column('user_id', sa.UUID(), nullable=False),
    sa.Column('period_start', sa.DateTime(timezone=True), nullable=False),
    sa.Column('period_end', sa.DateTime(timezone=True), nullable=False),
    sa.Column('suggestions', _json(), nullable=False),
    sa.Column('dismissed', _json(), nullable=False),
    *_timestamps(),
    sa.ForeignKeyConstraint(['user_id'], ['users.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id'),
    schema='hunter'
    )
    op.create_index('ix_hunter_retarget_reports_user_period', 'retarget_reports', ['user_id', 'period_end'], unique=False, schema='hunter')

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

    op.create_table('sponsor_imports',
    sa.Column('id', sa.UUID(), nullable=False),
    sa.Column('source', sa.String(length=12), nullable=False),
    sa.Column('fiscal_year', sa.SmallInteger(), nullable=False),
    sa.Column('filename', sa.String(length=255), nullable=False),
    sa.Column('sha256', sa.CHAR(length=64), nullable=False),
    sa.Column('rows_read', sa.Integer(), server_default=sa.text('0'), nullable=False),
    sa.Column('rows_loaded', sa.Integer(), server_default=sa.text('0'), nullable=False),
    sa.Column('employers', sa.Integer(), server_default=sa.text('0'), nullable=False),
    sa.Column('imported_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    *_timestamps(),
    sa.CheckConstraint("source IN ('uscis_hub', 'dol_lca')", name='ck_hunter_sponsor_imports_source'),
    sa.CheckConstraint('fiscal_year BETWEEN 2000 AND 2100', name='ck_hunter_sponsor_imports_fiscal_year'),
    sa.PrimaryKeyConstraint('id'),
    sa.UniqueConstraint('source', 'fiscal_year', name='uq_hunter_sponsor_imports_source_year'),
    schema='hunter'
    )

    op.create_table('sponsor_employers',
    sa.Column('id', sa.UUID(), nullable=False),
    sa.Column('import_id', sa.UUID(), nullable=False),
    sa.Column('source', sa.String(length=12), nullable=False),
    sa.Column('fiscal_year', sa.SmallInteger(), nullable=False),
    sa.Column('name_key', sa.String(length=200), nullable=False),
    sa.Column('display_name', sa.String(length=300), nullable=False),
    sa.Column('state', sa.String(length=2), nullable=True),
    sa.Column('initial_approvals', sa.Integer(), server_default=sa.text('0'), nullable=False),
    sa.Column('initial_denials', sa.Integer(), server_default=sa.text('0'), nullable=False),
    sa.Column('continuing_approvals', sa.Integer(), server_default=sa.text('0'), nullable=False),
    sa.Column('continuing_denials', sa.Integer(), server_default=sa.text('0'), nullable=False),
    sa.Column('lca_certified', sa.Integer(), server_default=sa.text('0'), nullable=False),
    sa.Column('lca_denied', sa.Integer(), server_default=sa.text('0'), nullable=False),
    sa.Column('lca_withdrawn', sa.Integer(), server_default=sa.text('0'), nullable=False),
    sa.Column('wage_median', sa.Numeric(precision=12, scale=2), nullable=True),
    sa.Column('top_titles', _json(), nullable=True),
    *_timestamps(),
    sa.CheckConstraint("source IN ('uscis_hub', 'dol_lca')", name='ck_hunter_sponsor_employers_source'),
    sa.CheckConstraint('initial_approvals >= 0 AND initial_denials >= 0 AND continuing_approvals >= 0 AND continuing_denials >= 0 AND lca_certified >= 0 AND lca_denied >= 0 AND lca_withdrawn >= 0', name='ck_hunter_sponsor_employers_counts'),
    sa.ForeignKeyConstraint(['import_id'], ['hunter.sponsor_imports.id'], name='fk_hunter_sponsor_employers_import_id', ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id'),
    sa.UniqueConstraint('name_key', 'fiscal_year', 'source', name='uq_hunter_sponsor_employers_key_year_source'),
    schema='hunter'
    )
    op.create_index('ix_hunter_sponsor_employers_name_key', 'sponsor_employers', ['name_key'], unique=False, schema='hunter')

    op.create_table('translations',
    sa.Column('id', sa.UUID(), nullable=False),
    sa.Column('user_id', sa.UUID(), nullable=False),
    sa.Column('kind', sa.String(length=20), nullable=False),
    sa.Column('source_kind', sa.String(length=8), nullable=False),
    sa.Column('source_document_id', sa.UUID(), nullable=True),
    sa.Column('source_sha256', sa.CHAR(length=64), nullable=False),
    sa.Column('target_lang', sa.String(length=8), nullable=False),
    sa.Column('output', _json(), nullable=False),
    sa.Column('check_result', _json(), nullable=False),
    sa.Column('passed', sa.Boolean(), server_default=sa.text('false'), nullable=False),
    *_timestamps(),
    sa.CheckConstraint("kind IN ('translation', 'linkedin_headline', 'linkedin_about')", name='ck_hunter_translations_kind'),
    sa.CheckConstraint("source_kind IN ('document', 'text')", name='ck_hunter_translations_source_kind'),
    sa.ForeignKeyConstraint(['source_document_id', 'user_id'], ['hunter.documents.id', 'hunter.documents.user_id'], name='fk_hunter_translations_source_document_id'),
    sa.ForeignKeyConstraint(['user_id'], ['users.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id'),
    schema='hunter'
    )
    op.create_index('ix_hunter_translations_user_created', 'translations', ['user_id', 'created_at'], unique=False, schema='hunter')

    _rewrite_target_checks(_PHASE3_TARGETS)


def downgrade() -> None:
    # An application or posting whose target only Phase 3 knows would fail the
    # restored CHECK, so it is mapped to `other` first, as Phase 2 would have
    # classified it.
    for table in ('postings', 'applications'):
        op.execute(f"UPDATE hunter.{table} SET target = 'other' WHERE target IN ('successfactors', 'oracle')")
    _rewrite_target_checks(_PHASE2_TARGETS)

    op.drop_index('ix_hunter_translations_user_created', table_name='translations', schema='hunter')
    op.drop_table('translations', schema='hunter')
    op.drop_index('ix_hunter_sponsor_employers_name_key', table_name='sponsor_employers', schema='hunter')
    op.drop_table('sponsor_employers', schema='hunter')
    op.drop_table('sponsor_imports', schema='hunter')
    op.drop_index('ix_hunter_company_briefs_user_created', table_name='company_briefs', schema='hunter')
    op.drop_table('company_briefs', schema='hunter')
    op.drop_index('ix_hunter_interview_sessions_user_created', table_name='interview_sessions', schema='hunter')
    op.drop_table('interview_sessions', schema='hunter')
    op.drop_index('ix_hunter_contact_interactions_contact', table_name='contact_interactions', schema='hunter')
    op.drop_table('contact_interactions', schema='hunter')
    op.drop_index('ix_hunter_contacts_follow_up', table_name='contacts', schema='hunter', postgresql_where=sa.text('next_follow_up_at IS NOT NULL'), sqlite_where=sa.text('next_follow_up_at IS NOT NULL'))
    op.drop_index('ix_hunter_contacts_user_company', table_name='contacts', schema='hunter')
    op.drop_table('contacts', schema='hunter')
    op.drop_index('ix_hunter_retarget_reports_user_period', table_name='retarget_reports', schema='hunter')
    op.drop_table('retarget_reports', schema='hunter')

    op.drop_index('ix_hunter_applications_resume_experiment', table_name='applications', schema='hunter', postgresql_where=sa.text('resume_experiment_id IS NOT NULL'), sqlite_where=sa.text('resume_experiment_id IS NOT NULL'))
    op.drop_constraint('fk_hunter_applications_resume_experiment_id', 'applications', type_='foreignkey', schema='hunter')
    op.drop_column('applications', 'resume_experiment_id', schema='hunter')

    op.drop_index('uq_hunter_resume_experiments_one_active', table_name='resume_experiments', schema='hunter', postgresql_where=sa.text("status = 'active'"), sqlite_where=sa.text("status = 'active'"))
    op.drop_table('resume_experiments', schema='hunter')
