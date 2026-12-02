"""quant PR 3: the instrument reference, the stored activation label, and a positive daily-loss default

Three amendments to the PR 3 contract (.claude/specs/2026-11-28-quant.md, A1,
A3 and A4; R80 and R82):

- A1: `quant.instruments`, one row per Sharadar SEP or SFP listing, keyed on
  `permaticker`. The API cannot read the Parquet lake (R4), so ticker
  validation reads this table; the worker upserts it after each passed
  snapshot and never deletes from it. The worker gets SELECT, INSERT and a
  column UPDATE on it (every column but the key and `created_at`), rendered
  from `server/db/quant_worker_grants.py` inside the same role-exists `DO`
  block `c5d6e7f8a9b0` uses. That revision does not re-run, so this one grants
  only the new table: `quant_worker_grants.GRANTED_LATER` keeps it out of
  `c5d6e7f8a9b0`'s own rendering on a fresh database.
- A3: `deployments.activation_label` (a validation verdict, CHECKed) and
  `deployments.activation_backtest_run_id` (-> `backtest_runs`, SET NULL),
  written by the API on each activation. Neither is in the worker's UPDATE
  grant on `deployments`, so nothing here touches that grant.
- A4: `deployment_risk.daily_loss_pct` is a positive magnitude, as
  `alloc.thresholds.Thresholds` reads it: the server default becomes 0.05 and
  any stored negative value is flipped.

Expand-only for the previous release: the new table and both new columns are
nullable or defaulted, and the previous code never reads them. The A4 flip is
a data change the previous release does not depend on: nothing in it reads
`deployment_risk.daily_loss_pct`.

The downgrade revokes, drops what this revision added, restores the -0.05
default and flips positive values back to negative. That last step cannot tell
a value the upgrade flipped from one written positive since - after a
downgrade every value reads as the old, negative convention, which is what
that code expects.

Revision ID: d6e7f8a9b0c1
Revises: c5d6e7f8a9b0
Create Date: 2026-11-30 10:12:04.118022

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

from server.db import quant_worker_grants

# revision identifiers, used by Alembic.
revision: str = 'd6e7f8a9b0c1'
down_revision: Union[str, Sequence[str], None] = 'c5d6e7f8a9b0'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

ACTIVATION_LABEL_CHECK = "activation_label IS NULL OR activation_label IN ('validated', 'unvalidated', 'rejected')"


def _is_postgresql() -> bool:
    return op.get_context().dialect.name == 'postgresql'


def _tables() -> tuple[str, ...]:
    return quant_worker_grants.revision_tables(revision)


def upgrade() -> None:
    op.create_table('instruments',
    sa.Column('permaticker', sa.BigInteger(), autoincrement=False, nullable=False),
    sa.Column('ticker', sa.String(length=16), nullable=False),
    sa.Column('table_name', sa.String(length=3), nullable=False),
    sa.Column('category', sa.String(length=64), nullable=True),
    sa.Column('exchange', sa.String(length=16), nullable=True),
    sa.Column('sector', sa.String(length=64), nullable=True),
    sa.Column('industry', sa.String(length=128), nullable=True),
    sa.Column('is_delisted', sa.Boolean(), server_default=sa.text('false'), nullable=False),
    sa.Column('first_price_date', sa.Date(), nullable=True),
    sa.Column('last_price_date', sa.Date(), nullable=True),
    sa.Column('sessions', sa.Integer(), server_default=sa.text('0'), nullable=False),
    sa.Column('median_dollar_volume', sa.Float(), nullable=True),
    sa.Column('snapshot_id', sa.UUID(), nullable=False),
    sa.Column('alpaca_tradable', sa.Boolean(), nullable=True),
    sa.Column('alpaca_fractionable', sa.Boolean(), nullable=True),
    sa.Column('alpaca_checked_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.Column('updated_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.CheckConstraint("table_name IN ('SEP', 'SFP')", name='ck_quant_instruments_table_name'),
    sa.CheckConstraint('sessions >= 0', name='ck_quant_instruments_sessions'),
    sa.ForeignKeyConstraint(['snapshot_id'], ['quant.data_snapshots.id'], name='fk_quant_instruments_snapshot_id'),
    sa.PrimaryKeyConstraint('permaticker'),
    schema='quant'
    )
    op.create_index('ix_quant_instruments_ticker', 'instruments', ['ticker'], unique=False, schema='quant')

    op.add_column('deployments', sa.Column('activation_label', sa.String(length=12), nullable=True), schema='quant')
    op.add_column('deployments', sa.Column('activation_backtest_run_id', sa.UUID(), nullable=True), schema='quant')
    op.create_check_constraint(
        'ck_quant_deployments_activation_label', 'deployments', ACTIVATION_LABEL_CHECK, schema='quant'
    )
    op.create_foreign_key(
        'fk_quant_deployments_activation_backtest_run_id', 'deployments', 'backtest_runs',
        ['activation_backtest_run_id'], ['id'], ondelete='SET NULL',
        source_schema='quant', referent_schema='quant',
    )

    op.alter_column(
        'deployment_risk', 'daily_loss_pct',
        existing_type=sa.Numeric(precision=9, scale=6), existing_nullable=True,
        server_default=sa.text('0.05'), schema='quant',
    )
    op.execute("UPDATE quant.deployment_risk SET daily_loss_pct = -daily_loss_pct WHERE daily_loss_pct < 0")

    if _is_postgresql():
        op.execute(quant_worker_grants.guarded_block(quant_worker_grants.table_grant_statements(_tables())))


def downgrade() -> None:
    if _is_postgresql():
        op.execute(quant_worker_grants.guarded_block(quant_worker_grants.table_revoke_statements(_tables())))

    op.execute("UPDATE quant.deployment_risk SET daily_loss_pct = -daily_loss_pct WHERE daily_loss_pct > 0")
    op.alter_column(
        'deployment_risk', 'daily_loss_pct',
        existing_type=sa.Numeric(precision=9, scale=6), existing_nullable=True,
        server_default=sa.text('-0.05'), schema='quant',
    )

    op.drop_constraint('fk_quant_deployments_activation_backtest_run_id', 'deployments', schema='quant', type_='foreignkey')
    op.drop_constraint('ck_quant_deployments_activation_label', 'deployments', schema='quant', type_='check')
    op.drop_column('deployments', 'activation_backtest_run_id', schema='quant')
    op.drop_column('deployments', 'activation_label', schema='quant')

    op.drop_index('ix_quant_instruments_ticker', table_name='instruments', schema='quant')
    op.drop_table('instruments', schema='quant')
