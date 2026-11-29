"""add the quant schema: 27 tables for research and paper trading

Quant (ADR-035, .claude/specs/2026-11-28-quant.md R1-R2, intent §13) keeps its
tables in a schema of its own, as Hunter does (ADR-027), so the worker role can
be granted USAGE on `quant` alone and nothing on `public` or `hunter`. env.py
compares the three managed schemas and ignores any other
(server/db/schemas.py::include_name).

Every table is new, so this is expand-only and the previous release runs
against it unchanged: production rollback restores code, not schema. The
production app user needs CREATE on the database for the first statement;
where it lacks it, a DBA runs `CREATE SCHEMA quant AUTHORIZATION <app_user>`
first and the IF NOT EXISTS makes this a no-op.

`deployments.(id, active_version) -> deployment_versions.(deployment_id,
version)` closes a cycle (deployment_versions -> deployments), so that foreign
key is added after deployment_versions exists and dropped before it goes.

`controls` is seeded with its one row, kill switch off: the worker has no
INSERT on it, so the row it engages has to exist.

PostgreSQL only, as `op.execute` - SQLite, which runs the unit tests, has no
schemas, roles or this attack:

- five BEFORE ... FOR EACH ROW triggers. Two on `deployment_versions` bind
  every role, the API included: on UPDATE a version is immutable in its
  params, tickers, universe and hash, its pre-registration is write-once, its
  `offline_trials` never falls and its `hindsight_selected` is never cleared;
  on DELETE a pre-registered version is refused, so is the cascade from
  deleting its deployment. Three bind only `current_user = 'quant_worker'`:
  on `deployments` (UPDATE) a status may move only to `paused` (from `shadow`
  or `paper`); on `controls` (UPDATE) the kill switch may be engaged but
  never released; on `alerts` (INSERT OR UPDATE) the worker raises only
  `source = 'worker'` alerts and updates only its own, never their source.
  The functions are SECURITY INVOKER, pin `search_path` to
  `pg_catalog, pg_temp`, and are owned by the migration role; the worker holds
  no TRIGGER privilege and owns nothing, so it cannot drop or disable them.
- the `quant_worker` grants (R2), rendered from
  `server/db/quant_worker_grants.py` inside a role-exists `DO` block, so a
  database without the role migrates cleanly and grants nothing.

The downgrade revokes, drops the triggers, the tables and then the schema,
without CASCADE: anything in `quant` this revision did not create makes the
downgrade fail rather than silently destroying it.

Revision ID: c5d6e7f8a9b0
Revises: b4c5d6e7f8a9
Create Date: 2026-11-29 03:41:10.843481

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from server.db import quant_worker_grants

# revision identifiers, used by Alembic.
revision: str = 'c5d6e7f8a9b0'
down_revision: Union[str, Sequence[str], None] = 'b4c5d6e7f8a9'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

DEPLOYMENT_GUARD = """
CREATE OR REPLACE FUNCTION quant.guard_worker_deployment_update() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  IF current_user <> 'quant_worker' THEN
    RETURN NEW;
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    IF NEW.status <> 'paused' OR OLD.status NOT IN ('shadow', 'paper') THEN
      RAISE EXCEPTION 'quant_worker may not move a deployment from % to %', OLD.status, NEW.status
        USING ERRCODE = '42501';
    END IF;
    IF NEW.paused_by IS DISTINCT FROM 'worker' OR NEW.paused_at IS NULL THEN
      RAISE EXCEPTION 'quant_worker must pause a deployment as itself, with a time'
        USING ERRCODE = '42501';
    END IF;
  ELSIF NEW.paused_at IS DISTINCT FROM OLD.paused_at
     OR NEW.paused_by IS DISTINCT FROM OLD.paused_by
     OR NEW.pause_reason IS DISTINCT FROM OLD.pause_reason THEN
    RAISE EXCEPTION 'quant_worker may change the pause columns only in the statement that pauses'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END
$fn$
"""

CONTROLS_GUARD = """
CREATE OR REPLACE FUNCTION quant.guard_worker_controls_update() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  IF current_user <> 'quant_worker' THEN
    RETURN NEW;
  END IF;
  IF NEW.released_at IS DISTINCT FROM OLD.released_at OR NEW.released_by IS DISTINCT FROM OLD.released_by THEN
    RAISE EXCEPTION 'quant_worker may not touch the kill switch release'
      USING ERRCODE = '42501';
  END IF;
  IF OLD.kill_switch_engaged THEN
    IF NEW.kill_switch_engaged IS DISTINCT FROM TRUE
       OR NEW.engaged_at IS DISTINCT FROM OLD.engaged_at
       OR NEW.engaged_by IS DISTINCT FROM OLD.engaged_by
       OR NEW.engaged_reason IS DISTINCT FROM OLD.engaged_reason THEN
      RAISE EXCEPTION 'quant_worker may not release the kill switch or rewrite its engagement'
        USING ERRCODE = '42501';
    END IF;
  ELSIF NEW.kill_switch_engaged THEN
    IF NEW.engaged_by IS DISTINCT FROM 'worker' OR NEW.engaged_at IS NULL THEN
      RAISE EXCEPTION 'quant_worker must engage the kill switch as itself, with a time'
        USING ERRCODE = '42501';
    END IF;
  ELSIF NEW.engaged_at IS DISTINCT FROM OLD.engaged_at
     OR NEW.engaged_by IS DISTINCT FROM OLD.engaged_by
     OR NEW.engaged_reason IS DISTINCT FROM OLD.engaged_reason THEN
    RAISE EXCEPTION 'quant_worker may change the engage columns only in the statement that engages'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END
$fn$
"""

# Every role: the owner's API included.
VERSION_GUARD = """
CREATE OR REPLACE FUNCTION quant.guard_deployment_version_update() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.deployment_id IS DISTINCT FROM OLD.deployment_id
     OR NEW.version IS DISTINCT FROM OLD.version
     OR NEW.params IS DISTINCT FROM OLD.params
     OR NEW.tickers IS DISTINCT FROM OLD.tickers
     OR NEW.universe IS DISTINCT FROM OLD.universe
     OR NEW.config_hash IS DISTINCT FROM OLD.config_hash THEN
    RAISE EXCEPTION 'a deployment version is immutable: an edit is a new version'
      USING ERRCODE = '42501';
  END IF;
  IF OLD.preregistration IS NOT NULL
     AND (NEW.preregistration IS DISTINCT FROM OLD.preregistration
          OR NEW.preregistered_at IS DISTINCT FROM OLD.preregistered_at) THEN
    RAISE EXCEPTION 'a pre-registration is written once'
      USING ERRCODE = '42501';
  END IF;
  IF NEW.offline_trials < OLD.offline_trials THEN
    RAISE EXCEPTION 'a version''s offline trial count never falls'
      USING ERRCODE = '42501';
  END IF;
  IF OLD.hindsight_selected AND NOT NEW.hindsight_selected THEN
    RAISE EXCEPTION 'a version''s hindsight flag is never cleared'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END
$fn$
"""

# Every role: a pre-registered version is the research record. A row trigger,
# so a cascade from deleting its deployment is refused too.
VERSION_DELETE_GUARD = """
CREATE OR REPLACE FUNCTION quant.guard_deployment_version_delete() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  IF OLD.preregistration IS NOT NULL THEN
    RAISE EXCEPTION 'a pre-registered deployment version is never deleted'
      USING ERRCODE = '42501';
  END IF;
  RETURN OLD;
END
$fn$
"""

# The worker's own alerts only: what it raises says so, under a `worker:` key the
# API's watcher never uses (so it cannot open an incident ahead of the watcher's
# own and then rewrite its detail), and it bumps nothing else.
ALERT_GUARD = """
CREATE OR REPLACE FUNCTION quant.guard_worker_alert_write() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  IF current_user <> 'quant_worker' THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.source IS DISTINCT FROM 'worker' THEN
      RAISE EXCEPTION 'quant_worker may raise only alerts whose source is worker'
        USING ERRCODE = '42501';
    END IF;
    IF NEW.incident_key IS NULL OR NEW.incident_key NOT LIKE 'worker:%' THEN
      RAISE EXCEPTION 'quant_worker may raise only incidents whose key starts with worker:'
        USING ERRCODE = '42501';
    END IF;
  ELSIF OLD.source IS DISTINCT FROM 'worker' OR NEW.source IS DISTINCT FROM OLD.source THEN
    RAISE EXCEPTION 'quant_worker may update only its own alerts, and not their source'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END
$fn$
"""

# (function SQL, trigger, table, function name, events) in creation order.
# Every trigger is BEFORE <events> ... FOR EACH ROW.
TRIGGERS = (
    (VERSION_GUARD, 'trg_quant_deployment_version_immutable', 'deployment_versions', 'guard_deployment_version_update', 'UPDATE'),
    (VERSION_DELETE_GUARD, 'trg_quant_deployment_version_retained', 'deployment_versions', 'guard_deployment_version_delete', 'DELETE'),
    (DEPLOYMENT_GUARD, 'trg_quant_worker_deployment_guard', 'deployments', 'guard_worker_deployment_update', 'UPDATE'),
    (CONTROLS_GUARD, 'trg_quant_worker_controls_guard', 'controls', 'guard_worker_controls_update', 'UPDATE'),
    (ALERT_GUARD, 'trg_quant_worker_alert_guard', 'alerts', 'guard_worker_alert_write', 'INSERT OR UPDATE'),
)


def _is_postgresql() -> bool:
    return op.get_context().dialect.name == 'postgresql'


def upgrade() -> None:
    if _is_postgresql():
        op.execute("CREATE SCHEMA IF NOT EXISTS quant")
    op.create_table('account_nav_daily',
    sa.Column('session_date', sa.Date(), nullable=False),
    sa.Column('equity', sa.Numeric(precision=18, scale=2), nullable=False),
    sa.Column('cash', sa.Numeric(precision=18, scale=2), nullable=False),
    sa.Column('gross_exposure', sa.Numeric(precision=18, scale=2), nullable=False),
    sa.Column('broker_equity', sa.Numeric(precision=18, scale=2), nullable=True),
    sa.Column('daily_return', sa.Float(), nullable=True),
    sa.Column('drawdown', sa.Float(), nullable=True),
    sa.Column('realised_vol_20d', sa.Float(), nullable=True),
    sa.Column('detail', sa.JSON(none_as_null=True).with_variant(postgresql.JSONB(none_as_null=True, astext_type=sa.Text()), 'postgresql'), nullable=True),
    sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.Column('updated_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.PrimaryKeyConstraint('session_date'),
    schema='quant'
    )
    op.create_table('data_snapshots',
    sa.Column('id', sa.UUID(), nullable=False),
    sa.Column('kind', sa.String(length=10), nullable=False),
    sa.Column('session_date', sa.Date(), nullable=False),
    sa.Column('status', sa.String(length=8), nullable=False),
    sa.Column('checksum', sa.CHAR(length=64), nullable=False),
    sa.Column('row_counts', sa.JSON(none_as_null=True).with_variant(postgresql.JSONB(none_as_null=True, astext_type=sa.Text()), 'postgresql'), nullable=True),
    sa.Column('issues', sa.JSON(none_as_null=True).with_variant(postgresql.JSONB(none_as_null=True, astext_type=sa.Text()), 'postgresql'), nullable=True),
    sa.Column('diff', sa.JSON(none_as_null=True).with_variant(postgresql.JSONB(none_as_null=True, astext_type=sa.Text()), 'postgresql'), nullable=True),
    sa.Column('previous_snapshot_id', sa.UUID(), nullable=True),
    sa.Column('code_version', sa.String(length=64), nullable=True),
    sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.CheckConstraint("kind IN ('backfill', 'daily', 'tbill')", name='ck_quant_data_snapshots_kind'),
    sa.CheckConstraint("status IN ('passed', 'failed')", name='ck_quant_data_snapshots_status'),
    sa.CheckConstraint('length(checksum) = 64', name='ck_quant_data_snapshots_checksum'),
    sa.ForeignKeyConstraint(['previous_snapshot_id'], ['quant.data_snapshots.id'], name='fk_quant_data_snapshots_previous_snapshot_id', ondelete='SET NULL'),
    sa.PrimaryKeyConstraint('id'),
    schema='quant'
    )
    op.create_index('ix_quant_data_snapshots_session', 'data_snapshots', ['session_date', 'created_at'], unique=False, schema='quant')
    op.create_table('orders',
    sa.Column('id', sa.UUID(), nullable=False),
    sa.Column('cycle_id', sa.String(length=64), nullable=False),
    sa.Column('client_order_id', sa.String(length=64), nullable=False),
    sa.Column('broker_order_id', sa.String(length=64), nullable=True),
    sa.Column('permaticker', sa.BigInteger(), nullable=False),
    sa.Column('symbol', sa.String(length=16), nullable=False),
    sa.Column('side', sa.String(length=4), nullable=False),
    sa.Column('order_type', sa.String(length=8), nullable=False),
    sa.Column('time_in_force', sa.String(length=4), server_default='day', nullable=False),
    sa.Column('intent', sa.String(length=16), nullable=False),
    sa.Column('quantity', sa.Numeric(precision=20, scale=8), nullable=False),
    sa.Column('limit_price', sa.Numeric(precision=18, scale=6), nullable=True),
    sa.Column('notional', sa.Numeric(precision=18, scale=2), nullable=True),
    sa.Column('status', sa.String(length=18), server_default='journalled', nullable=False),
    sa.Column('filled_quantity', sa.Numeric(precision=20, scale=8), server_default=sa.text('0'), nullable=False),
    sa.Column('avg_fill_price', sa.Numeric(precision=18, scale=6), nullable=True),
    sa.Column('submitted_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('last_checked_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('lookup_attempts', sa.Integer(), server_default=sa.text('0'), nullable=False),
    sa.Column('broker_status_raw', sa.String(length=32), nullable=True),
    sa.Column('reject_reason', sa.String(length=500), nullable=True),
    sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.Column('updated_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.CheckConstraint("intent IN ('rebalance', 'protective_exit', 'liquidation')", name='ck_quant_orders_intent'),
    sa.CheckConstraint("order_type <> 'limit' OR limit_price IS NOT NULL", name='ck_quant_orders_limit_price'),
    sa.CheckConstraint("order_type IN ('market', 'limit')", name='ck_quant_orders_order_type'),
    sa.CheckConstraint("side IN ('buy', 'sell')", name='ck_quant_orders_side'),
    sa.CheckConstraint("status IN ('journalled', 'submitted', 'submit_unknown', 'partially_filled', 'filled', 'cancelled', 'rejected', 'expired')", name='ck_quant_orders_status'),
    sa.CheckConstraint("time_in_force IN ('day')", name='ck_quant_orders_time_in_force'),
    sa.CheckConstraint('quantity > 0 AND filled_quantity >= 0', name='ck_quant_orders_quantity'),
    sa.PrimaryKeyConstraint('id'),
    sa.UniqueConstraint('client_order_id', name='uq_quant_orders_client_order_id'),
    schema='quant'
    )
    op.create_index('ix_quant_orders_cycle', 'orders', ['cycle_id'], unique=False, schema='quant')
    op.create_index('ix_quant_orders_instrument', 'orders', ['permaticker', 'created_at'], unique=False, schema='quant')
    op.create_index('uq_quant_orders_broker_order_id', 'orders', ['broker_order_id'], unique=True, schema='quant', postgresql_where=sa.text('broker_order_id IS NOT NULL'), sqlite_where=sa.text('broker_order_id IS NOT NULL'))
    op.create_table('controls',
    sa.Column('id', sa.SmallInteger(), autoincrement=False, nullable=False),
    sa.Column('kill_switch_engaged', sa.Boolean(), server_default=sa.text('false'), nullable=False),
    sa.Column('engaged_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('engaged_by', sa.String(length=8), nullable=True),
    sa.Column('engaged_reason', sa.String(length=500), nullable=True),
    sa.Column('released_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('released_by', sa.UUID(), nullable=True),
    sa.Column('updated_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.CheckConstraint("engaged_by IS NULL OR engaged_by IN ('owner', 'worker')", name='ck_quant_controls_engaged_by'),
    sa.CheckConstraint('id = 1', name='ck_quant_controls_singleton'),
    sa.ForeignKeyConstraint(['released_by'], ['users.id'], name='fk_quant_controls_released_by', ondelete='SET NULL'),
    sa.PrimaryKeyConstraint('id'),
    schema='quant'
    )
    op.create_table('deployments',
    sa.Column('id', sa.UUID(), nullable=False),
    sa.Column('template', sa.String(length=32), nullable=False),
    sa.Column('name', sa.String(length=120), nullable=False),
    sa.Column('status', sa.String(length=16), server_default='draft', nullable=False),
    sa.Column('mode', sa.String(length=8), server_default='shadow', nullable=False),
    sa.Column('universe_kind', sa.String(length=8), nullable=False),
    sa.Column('universe_preset', sa.String(length=64), nullable=True),
    sa.Column('schedule', sa.String(length=32), nullable=False),
    sa.Column('active_version', sa.Integer(), nullable=True),
    sa.Column('state', sa.JSON(none_as_null=True).with_variant(postgresql.JSONB(none_as_null=True, astext_type=sa.Text()), 'postgresql'), nullable=True),
    sa.Column('paused_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('paused_by', sa.String(length=8), nullable=True),
    sa.Column('pause_reason', sa.String(length=500), nullable=True),
    sa.Column('activated_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('stopped_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('stop_mode', sa.String(length=12), nullable=True),
    sa.Column('created_by', sa.UUID(), nullable=True),
    sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.Column('updated_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.CheckConstraint("mode IN ('shadow', 'paper')", name='ck_quant_deployments_mode'),
    sa.CheckConstraint("paused_by IS NULL OR paused_by IN ('owner', 'worker')", name='ck_quant_deployments_paused_by'),
    sa.CheckConstraint("status IN ('draft', 'backtested', 'shadow', 'paper', 'paused', 'stopped')", name='ck_quant_deployments_status'),
    sa.CheckConstraint("stop_mode IS NULL OR stop_mode IN ('hold', 'liquidate')", name='ck_quant_deployments_stop_mode'),
    sa.CheckConstraint("template IN ('trend_ensemble', 'sma_timing', 'momentum_rotation', 'multi_factor', 'conservative_formula', 'residual_momentum')", name='ck_quant_deployments_template'),
    sa.CheckConstraint("universe_kind IN ('preset', 'custom')", name='ck_quant_deployments_universe_kind'),
    sa.ForeignKeyConstraint(['created_by'], ['users.id'], name='fk_quant_deployments_created_by', ondelete='SET NULL'),
    sa.PrimaryKeyConstraint('id'),
    sa.UniqueConstraint('name', name='uq_quant_deployments_name'),
    schema='quant'
    )
    op.create_index('ix_quant_deployments_status', 'deployments', ['status'], unique=False, schema='quant')
    op.create_table('fills',
    sa.Column('id', sa.UUID(), nullable=False),
    sa.Column('order_id', sa.UUID(), nullable=True),
    sa.Column('broker_fill_id', sa.String(length=64), nullable=True),
    sa.Column('source', sa.String(length=16), nullable=False),
    sa.Column('permaticker', sa.BigInteger(), nullable=False),
    sa.Column('symbol', sa.String(length=16), nullable=False),
    sa.Column('side', sa.String(length=4), nullable=False),
    sa.Column('quantity', sa.Numeric(precision=20, scale=8), nullable=False),
    sa.Column('price', sa.Numeric(precision=18, scale=6), nullable=False),
    sa.Column('filled_at', sa.DateTime(timezone=True), nullable=False),
    sa.Column('session_date', sa.Date(), nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.CheckConstraint("(source = 'broker') = (order_id IS NOT NULL)", name='ck_quant_fills_order_for_broker'),
    sa.CheckConstraint("side IN ('buy', 'sell')", name='ck_quant_fills_side'),
    sa.CheckConstraint("source IN ('broker', 'internal_cross')", name='ck_quant_fills_source'),
    sa.CheckConstraint('quantity > 0 AND price > 0', name='ck_quant_fills_positive'),
    sa.ForeignKeyConstraint(['order_id'], ['quant.orders.id'], name='fk_quant_fills_order_id', ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id'),
    schema='quant'
    )
    op.create_index('ix_quant_fills_order', 'fills', ['order_id'], unique=False, schema='quant')
    op.create_index('ix_quant_fills_session', 'fills', ['session_date'], unique=False, schema='quant')
    op.create_index('uq_quant_fills_broker_fill_id', 'fills', ['broker_fill_id'], unique=True, schema='quant', postgresql_where=sa.text('broker_fill_id IS NOT NULL'), sqlite_where=sa.text('broker_fill_id IS NOT NULL'))
    op.create_table('global_limits',
    sa.Column('id', sa.SmallInteger(), autoincrement=False, nullable=False),
    sa.Column('total_capital_cap', sa.Numeric(precision=18, scale=2), nullable=False),
    sa.Column('max_order_notional', sa.Numeric(precision=18, scale=2), nullable=False),
    sa.Column('max_daily_notional', sa.Numeric(precision=18, scale=2), nullable=False),
    sa.Column('max_active_deployments', sa.SmallInteger(), nullable=False),
    sa.Column('account_vol_target', sa.Numeric(precision=9, scale=6), server_default=sa.text('0.10'), nullable=False),
    sa.Column('updated_by', sa.UUID(), nullable=True),
    sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.Column('updated_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.CheckConstraint('id = 1', name='ck_quant_global_limits_singleton'),
    sa.CheckConstraint('total_capital_cap >= 0 AND max_order_notional >= 0 AND max_daily_notional >= 0 AND max_active_deployments >= 0 AND account_vol_target > 0', name='ck_quant_global_limits_non_negative'),
    sa.ForeignKeyConstraint(['updated_by'], ['users.id'], name='fk_quant_global_limits_updated_by', ondelete='SET NULL'),
    sa.PrimaryKeyConstraint('id'),
    schema='quant'
    )
    op.create_table('portfolio_risk_limits',
    sa.Column('limit_key', sa.String(length=40), nullable=False),
    sa.Column('soft', sa.Numeric(precision=9, scale=6), nullable=True),
    sa.Column('hard', sa.Numeric(precision=9, scale=6), nullable=True),
    sa.Column('enabled', sa.Boolean(), server_default=sa.text('true'), nullable=False),
    sa.Column('updated_by', sa.UUID(), nullable=True),
    sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.Column('updated_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.CheckConstraint("limit_key IN ('gross_exposure', 'short_gross', 'net_beta', 'equity_asset_class', 'commodities', 'single_country', 'ticker_broad_etf', 'ticker_sector_etf', 'ticker_stock', 'sector', 'top10', 'order_adv', 'position_adv', 'ex_ante_vol', 'realised_vol_degross', 'stress_loss', 'gap_loss', 'account_intraday_reduce_only', 'account_intraday_kill', 'account_rolling_21d', 'account_drawdown_75', 'account_drawdown_50', 'account_drawdown_kill', 'deployment_daily_loss', 'pairwise_correlation')", name='ck_quant_portfolio_risk_limits_key'),
    sa.ForeignKeyConstraint(['updated_by'], ['users.id'], name='fk_quant_portfolio_risk_limits_updated_by', ondelete='SET NULL'),
    sa.PrimaryKeyConstraint('limit_key'),
    schema='quant'
    )
    op.create_table('alerts',
    sa.Column('id', sa.UUID(), nullable=False),
    sa.Column('incident_key', sa.String(length=128), nullable=False),
    sa.Column('severity', sa.String(length=2), nullable=False),
    sa.Column('kind', sa.String(length=64), nullable=False),
    sa.Column('source', sa.String(length=8), nullable=False),
    sa.Column('deployment_id', sa.UUID(), nullable=True),
    sa.Column('title', sa.String(length=200), nullable=False),
    sa.Column('detail', sa.JSON(none_as_null=True).with_variant(postgresql.JSONB(none_as_null=True, astext_type=sa.Text()), 'postgresql'), nullable=True),
    sa.Column('first_seen_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.Column('last_seen_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.Column('occurrences', sa.Integer(), server_default=sa.text('1'), nullable=False),
    sa.Column('last_emailed_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('email_count', sa.Integer(), server_default=sa.text('0'), nullable=False),
    sa.Column('acknowledged_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('acknowledged_by', sa.UUID(), nullable=True),
    sa.Column('note', sa.Text(), nullable=True),
    sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.Column('updated_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.CheckConstraint("severity IN ('P1', 'P2', 'P3')", name='ck_quant_alerts_severity'),
    sa.CheckConstraint("source IN ('worker', 'api')", name='ck_quant_alerts_source'),
    sa.CheckConstraint('occurrences >= 1 AND email_count >= 0', name='ck_quant_alerts_counts'),
    sa.ForeignKeyConstraint(['acknowledged_by'], ['users.id'], name='fk_quant_alerts_acknowledged_by', ondelete='SET NULL'),
    sa.ForeignKeyConstraint(['deployment_id'], ['quant.deployments.id'], name='fk_quant_alerts_deployment_id', ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id'),
    schema='quant'
    )
    op.create_index('ix_quant_alerts_created', 'alerts', ['created_at'], unique=False, schema='quant')
    op.create_index('uq_quant_alerts_open_incident', 'alerts', ['incident_key'], unique=True, schema='quant', postgresql_where=sa.text('acknowledged_at IS NULL'), sqlite_where=sa.text('acknowledged_at IS NULL'))
    op.create_table('deployment_limits',
    sa.Column('deployment_id', sa.UUID(), nullable=False),
    sa.Column('allocated_capital', sa.Numeric(precision=18, scale=2), nullable=False),
    sa.Column('max_order_notional', sa.Numeric(precision=18, scale=2), nullable=False),
    sa.Column('max_daily_notional', sa.Numeric(precision=18, scale=2), nullable=False),
    sa.Column('max_position_notional', sa.Numeric(precision=18, scale=2), nullable=False),
    sa.Column('updated_by', sa.UUID(), nullable=True),
    sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.Column('updated_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.CheckConstraint('allocated_capital >= 0 AND max_order_notional >= 0 AND max_daily_notional >= 0 AND max_position_notional >= 0', name='ck_quant_deployment_limits_non_negative'),
    sa.ForeignKeyConstraint(['deployment_id'], ['quant.deployments.id'], name='fk_quant_deployment_limits_deployment_id', ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['updated_by'], ['users.id'], name='fk_quant_deployment_limits_updated_by', ondelete='SET NULL'),
    sa.PrimaryKeyConstraint('deployment_id'),
    schema='quant'
    )
    op.create_table('deployment_nav_daily',
    sa.Column('deployment_id', sa.UUID(), nullable=False),
    sa.Column('session_date', sa.Date(), nullable=False),
    sa.Column('nav', sa.Numeric(precision=18, scale=2), nullable=False),
    sa.Column('cash', sa.Numeric(precision=18, scale=2), nullable=False),
    sa.Column('gross_exposure', sa.Numeric(precision=18, scale=2), nullable=False),
    sa.Column('daily_return', sa.Float(), nullable=True),
    sa.Column('drawdown', sa.Float(), nullable=True),
    sa.Column('ex_ante_vol', sa.Float(), nullable=True),
    sa.Column('risk_scale', sa.Float(), nullable=True),
    sa.Column('risk_budget_use', sa.Float(), nullable=True),
    sa.Column('detail', sa.JSON(none_as_null=True).with_variant(postgresql.JSONB(none_as_null=True, astext_type=sa.Text()), 'postgresql'), nullable=True),
    sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.Column('updated_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.ForeignKeyConstraint(['deployment_id'], ['quant.deployments.id'], name='fk_quant_deployment_nav_daily_deployment_id', ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('deployment_id', 'session_date'),
    schema='quant'
    )
    op.create_table('deployment_risk',
    sa.Column('deployment_id', sa.UUID(), nullable=False),
    sa.Column('stop_loss_pct', sa.Numeric(precision=9, scale=6), nullable=True),
    sa.Column('trailing_stop_kind', sa.String(length=4), nullable=True),
    sa.Column('trailing_stop_value', sa.Numeric(precision=9, scale=6), nullable=True),
    sa.Column('reentry_cooldown_sessions', sa.SmallInteger(), server_default=sa.text('5'), nullable=False),
    sa.Column('losing_stop_cooldown_sessions', sa.SmallInteger(), server_default=sa.text('31'), nullable=False),
    sa.Column('stop_check', sa.String(length=8), server_default='close', nullable=False),
    sa.Column('drawdown_ladder', sa.Boolean(), server_default=sa.text('true'), nullable=False),
    sa.Column('active_breakdown', sa.Boolean(), server_default=sa.text('true'), nullable=False),
    sa.Column('breakdown_multiple', sa.Numeric(precision=9, scale=6), server_default=sa.text('1.25'), nullable=True),
    sa.Column('daily_loss_pct', sa.Numeric(precision=9, scale=6), server_default=sa.text('-0.05'), nullable=True),
    sa.Column('vol_breach_multiple', sa.Numeric(precision=9, scale=6), server_default=sa.text('1.5'), nullable=True),
    sa.Column('updated_by', sa.UUID(), nullable=True),
    sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.Column('updated_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.CheckConstraint("stop_check IN ('close', 'intraday')", name='ck_quant_deployment_risk_stop_check'),
    sa.CheckConstraint("trailing_stop_kind IS NULL OR trailing_stop_kind IN ('pct', 'atr')", name='ck_quant_deployment_risk_trailing_stop_kind'),
    sa.CheckConstraint('(trailing_stop_kind IS NULL) = (trailing_stop_value IS NULL)', name='ck_quant_deployment_risk_trailing_stop'),
    sa.CheckConstraint('reentry_cooldown_sessions >= 0 AND losing_stop_cooldown_sessions >= 0', name='ck_quant_deployment_risk_cooldowns'),
    sa.ForeignKeyConstraint(['deployment_id'], ['quant.deployments.id'], name='fk_quant_deployment_risk_deployment_id', ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['updated_by'], ['users.id'], name='fk_quant_deployment_risk_updated_by', ondelete='SET NULL'),
    sa.PrimaryKeyConstraint('deployment_id'),
    schema='quant'
    )
    op.create_table('deployment_versions',
    sa.Column('id', sa.UUID(), nullable=False),
    sa.Column('deployment_id', sa.UUID(), nullable=False),
    sa.Column('version', sa.Integer(), nullable=False),
    sa.Column('params', sa.JSON(none_as_null=True).with_variant(postgresql.JSONB(none_as_null=True, astext_type=sa.Text()), 'postgresql'), nullable=False),
    sa.Column('tickers', sa.JSON(none_as_null=True).with_variant(postgresql.JSONB(none_as_null=True, astext_type=sa.Text()), 'postgresql'), nullable=False),
    sa.Column('universe', sa.JSON(none_as_null=True).with_variant(postgresql.JSONB(none_as_null=True, astext_type=sa.Text()), 'postgresql'), nullable=False),
    sa.Column('config_hash', sa.CHAR(length=64), nullable=False),
    sa.Column('offline_trials', sa.Integer(), server_default=sa.text('0'), nullable=False),
    sa.Column('hindsight_selected', sa.Boolean(), server_default=sa.text('false'), nullable=False),
    sa.Column('preregistration', sa.JSON(none_as_null=True).with_variant(postgresql.JSONB(none_as_null=True, astext_type=sa.Text()), 'postgresql'), nullable=True),
    sa.Column('preregistered_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('created_by', sa.UUID(), nullable=True),
    sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.CheckConstraint('(preregistration IS NULL) = (preregistered_at IS NULL)', name='ck_quant_deployment_versions_preregistered'),
    sa.CheckConstraint('length(config_hash) = 64', name='ck_quant_deployment_versions_config_hash'),
    sa.CheckConstraint('offline_trials >= 0', name='ck_quant_deployment_versions_offline_trials'),
    sa.CheckConstraint('version >= 1', name='ck_quant_deployment_versions_version'),
    sa.ForeignKeyConstraint(['created_by'], ['users.id'], name='fk_quant_deployment_versions_created_by', ondelete='SET NULL'),
    sa.ForeignKeyConstraint(['deployment_id'], ['quant.deployments.id'], name='fk_quant_deployment_versions_deployment_id', ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id'),
    sa.UniqueConstraint('deployment_id', 'version', name='uq_quant_deployment_versions_deployment_version'),
    schema='quant'
    )
    op.create_index('ix_quant_deployment_versions_config_hash', 'deployment_versions', ['config_hash'], unique=False, schema='quant')
    op.create_foreign_key(
        'fk_quant_deployments_active_version', 'deployments', 'deployment_versions',
        ['id', 'active_version'], ['deployment_id', 'version'],
        source_schema='quant', referent_schema='quant',
    )
    op.create_table('fill_allocations',
    sa.Column('fill_id', sa.UUID(), nullable=False),
    sa.Column('deployment_id', sa.UUID(), nullable=False),
    sa.Column('quantity', sa.Numeric(precision=20, scale=8), nullable=False),
    sa.Column('price', sa.Numeric(precision=18, scale=6), nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.ForeignKeyConstraint(['deployment_id'], ['quant.deployments.id'], name='fk_quant_fill_allocations_deployment_id', ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['fill_id'], ['quant.fills.id'], name='fk_quant_fill_allocations_fill_id', ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('fill_id', 'deployment_id'),
    schema='quant'
    )
    op.create_index('ix_quant_fill_allocations_deployment', 'fill_allocations', ['deployment_id'], unique=False, schema='quant')
    op.create_table('jobs',
    sa.Column('id', sa.UUID(), nullable=False),
    sa.Column('kind', sa.String(length=20), nullable=False),
    sa.Column('priority', sa.Integer(), nullable=False),
    sa.Column('status', sa.String(length=12), server_default='queued', nullable=False),
    sa.Column('payload', sa.JSON(none_as_null=True).with_variant(postgresql.JSONB(none_as_null=True, astext_type=sa.Text()), 'postgresql'), nullable=True),
    sa.Column('result', sa.JSON(none_as_null=True).with_variant(postgresql.JSONB(none_as_null=True, astext_type=sa.Text()), 'postgresql'), nullable=True),
    sa.Column('error', sa.Text(), nullable=True),
    sa.Column('dedupe_key', sa.String(length=128), nullable=True),
    sa.Column('deployment_id', sa.UUID(), nullable=True),
    sa.Column('claimed_by', sa.String(length=128), nullable=True),
    sa.Column('claimed_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('started_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('finished_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('attempts', sa.Integer(), server_default=sa.text('0'), nullable=False),
    sa.Column('progress', sa.Float(), nullable=True),
    sa.Column('requested_by', sa.UUID(), nullable=True),
    sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.Column('updated_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.CheckConstraint("kind IN ('trading_cycle', 'ingest', 'backtest', 'sensitivity_grid', 'monitoring')", name='ck_quant_jobs_kind'),
    sa.CheckConstraint("status IN ('queued', 'running', 'succeeded', 'failed', 'cancelled')", name='ck_quant_jobs_status'),
    sa.CheckConstraint('attempts >= 0', name='ck_quant_jobs_attempts'),
    sa.CheckConstraint('progress IS NULL OR (progress >= 0 AND progress <= 1)', name='ck_quant_jobs_progress'),
    sa.ForeignKeyConstraint(['deployment_id'], ['quant.deployments.id'], name='fk_quant_jobs_deployment_id', ondelete='SET NULL'),
    sa.ForeignKeyConstraint(['requested_by'], ['users.id'], name='fk_quant_jobs_requested_by', ondelete='SET NULL'),
    sa.PrimaryKeyConstraint('id'),
    schema='quant'
    )
    op.create_index('ix_quant_jobs_created', 'jobs', ['created_at'], unique=False, schema='quant')
    op.create_index('ix_quant_jobs_queue', 'jobs', [sa.literal_column('priority DESC'), 'created_at'], unique=False, schema='quant', postgresql_where=sa.text("status = 'queued'"), sqlite_where=sa.text("status = 'queued'"))
    op.create_index('uq_quant_jobs_dedupe_active', 'jobs', ['dedupe_key'], unique=True, schema='quant', postgresql_where=sa.text("dedupe_key IS NOT NULL AND status IN ('queued', 'running')"), sqlite_where=sa.text("dedupe_key IS NOT NULL AND status IN ('queued', 'running')"))
    op.create_table('order_allocations',
    sa.Column('order_id', sa.UUID(), nullable=False),
    sa.Column('deployment_id', sa.UUID(), nullable=False),
    sa.Column('quantity', sa.Numeric(precision=20, scale=8), nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.ForeignKeyConstraint(['deployment_id'], ['quant.deployments.id'], name='fk_quant_order_allocations_deployment_id', ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['order_id'], ['quant.orders.id'], name='fk_quant_order_allocations_order_id', ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('order_id', 'deployment_id'),
    schema='quant'
    )
    op.create_index('ix_quant_order_allocations_deployment', 'order_allocations', ['deployment_id'], unique=False, schema='quant')
    op.create_table('position_risk_state',
    sa.Column('deployment_id', sa.UUID(), nullable=False),
    sa.Column('permaticker', sa.BigInteger(), autoincrement=False, nullable=False),
    sa.Column('entry_price', sa.Numeric(precision=18, scale=6), nullable=True),
    sa.Column('high_water_price', sa.Numeric(precision=18, scale=6), nullable=True),
    sa.Column('stop_price', sa.Numeric(precision=18, scale=6), nullable=True),
    sa.Column('trailing_stop_price', sa.Numeric(precision=18, scale=6), nullable=True),
    sa.Column('entered_on', sa.Date(), nullable=True),
    sa.Column('last_stop_on', sa.Date(), nullable=True),
    sa.Column('cooldown_until', sa.Date(), nullable=True),
    sa.Column('split_factor', sa.Numeric(precision=20, scale=10), server_default=sa.text('1'), nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.Column('updated_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.ForeignKeyConstraint(['deployment_id'], ['quant.deployments.id'], name='fk_quant_position_risk_state_deployment_id', ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('deployment_id', 'permaticker'),
    schema='quant'
    )
    op.create_table('risk_budgets',
    sa.Column('deployment_id', sa.UUID(), nullable=False),
    sa.Column('budget_vol', sa.Numeric(precision=9, scale=6), nullable=True),
    sa.Column('cluster_override', sa.String(length=64), nullable=True),
    sa.Column('updated_by', sa.UUID(), nullable=True),
    sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.Column('updated_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.CheckConstraint('budget_vol IS NULL OR budget_vol > 0', name='ck_quant_risk_budgets_budget_vol'),
    sa.ForeignKeyConstraint(['deployment_id'], ['quant.deployments.id'], name='fk_quant_risk_budgets_deployment_id', ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['updated_by'], ['users.id'], name='fk_quant_risk_budgets_updated_by', ondelete='SET NULL'),
    sa.PrimaryKeyConstraint('deployment_id'),
    schema='quant'
    )
    op.create_table('risk_events',
    sa.Column('id', sa.UUID(), nullable=False),
    sa.Column('deployment_id', sa.UUID(), nullable=True),
    sa.Column('scope', sa.String(length=12), nullable=False),
    sa.Column('kind', sa.String(length=64), nullable=False),
    sa.Column('action', sa.String(length=64), nullable=True),
    sa.Column('detail', sa.JSON(none_as_null=True).with_variant(postgresql.JSONB(none_as_null=True, astext_type=sa.Text()), 'postgresql'), nullable=True),
    sa.Column('cycle_id', sa.String(length=64), nullable=True),
    sa.Column('session_date', sa.Date(), nullable=True),
    sa.Column('occurred_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.Column('decision', sa.String(length=10), nullable=True),
    sa.Column('decided_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('decided_by', sa.UUID(), nullable=True),
    sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.CheckConstraint("decision IS NULL OR decision IN ('applied', 'dismissed')", name='ck_quant_risk_events_decision'),
    sa.CheckConstraint("scope IN ('position', 'deployment', 'account', 'portfolio', 'operational', 'allocation')", name='ck_quant_risk_events_scope'),
    sa.CheckConstraint('(decision IS NULL) = (decided_at IS NULL)', name='ck_quant_risk_events_decided'),
    sa.ForeignKeyConstraint(['decided_by'], ['users.id'], name='fk_quant_risk_events_decided_by', ondelete='SET NULL'),
    sa.ForeignKeyConstraint(['deployment_id'], ['quant.deployments.id'], name='fk_quant_risk_events_deployment_id', ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id'),
    schema='quant'
    )
    op.create_index('ix_quant_risk_events_deployment', 'risk_events', ['deployment_id', 'occurred_at'], unique=False, schema='quant')
    op.create_index('ix_quant_risk_events_occurred', 'risk_events', ['occurred_at'], unique=False, schema='quant')
    op.create_table('virtual_positions',
    sa.Column('deployment_id', sa.UUID(), nullable=False),
    sa.Column('permaticker', sa.BigInteger(), autoincrement=False, nullable=False),
    sa.Column('symbol', sa.String(length=16), nullable=False),
    sa.Column('quantity', sa.Numeric(precision=20, scale=8), server_default=sa.text('0'), nullable=False),
    sa.Column('avg_cost', sa.Numeric(precision=18, scale=6), nullable=True),
    sa.Column('cost_basis', sa.Numeric(precision=18, scale=2), server_default=sa.text('0'), nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.Column('updated_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.ForeignKeyConstraint(['deployment_id'], ['quant.deployments.id'], name='fk_quant_virtual_positions_deployment_id', ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('deployment_id', 'permaticker'),
    schema='quant'
    )
    op.create_table('backtest_runs',
    sa.Column('id', sa.UUID(), nullable=False),
    sa.Column('deployment_version_id', sa.UUID(), nullable=False),
    sa.Column('snapshot_id', sa.UUID(), nullable=False),
    sa.Column('job_id', sa.UUID(), nullable=True),
    sa.Column('config_hash', sa.CHAR(length=64), nullable=False),
    sa.Column('status', sa.String(length=10), server_default='running', nullable=False),
    sa.Column('start_date', sa.Date(), nullable=True),
    sa.Column('end_date', sa.Date(), nullable=True),
    sa.Column('metrics', sa.JSON(none_as_null=True).with_variant(postgresql.JSONB(none_as_null=True, astext_type=sa.Text()), 'postgresql'), nullable=True),
    sa.Column('weekly_series', sa.JSON(none_as_null=True).with_variant(postgresql.JSONB(none_as_null=True, astext_type=sa.Text()), 'postgresql'), nullable=True),
    sa.Column('diagnostics', sa.JSON(none_as_null=True).with_variant(postgresql.JSONB(none_as_null=True, astext_type=sa.Text()), 'postgresql'), nullable=True),
    sa.Column('sensitivity', sa.JSON(none_as_null=True).with_variant(postgresql.JSONB(none_as_null=True, astext_type=sa.Text()), 'postgresql'), nullable=True),
    sa.Column('gate_results', sa.JSON(none_as_null=True).with_variant(postgresql.JSONB(none_as_null=True, astext_type=sa.Text()), 'postgresql'), nullable=True),
    sa.Column('verdict', sa.String(length=12), nullable=True),
    sa.Column('error', sa.Text(), nullable=True),
    sa.Column('code_version', sa.String(length=64), nullable=True),
    sa.Column('finished_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.Column('updated_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.CheckConstraint("status IN ('running', 'succeeded', 'failed')", name='ck_quant_backtest_runs_status'),
    sa.CheckConstraint("verdict IS NULL OR verdict IN ('validated', 'unvalidated', 'rejected')", name='ck_quant_backtest_runs_verdict'),
    sa.ForeignKeyConstraint(['deployment_version_id'], ['quant.deployment_versions.id'], name='fk_quant_backtest_runs_deployment_version_id', ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['job_id'], ['quant.jobs.id'], name='fk_quant_backtest_runs_job_id', ondelete='SET NULL'),
    sa.ForeignKeyConstraint(['snapshot_id'], ['quant.data_snapshots.id'], name='fk_quant_backtest_runs_snapshot_id'),
    sa.PrimaryKeyConstraint('id'),
    schema='quant'
    )
    op.create_index('ix_quant_backtest_runs_config_hash', 'backtest_runs', ['config_hash'], unique=False, schema='quant')
    op.create_index('ix_quant_backtest_runs_version', 'backtest_runs', ['deployment_version_id', 'created_at'], unique=False, schema='quant')
    op.create_table('capital_movements',
    sa.Column('id', sa.UUID(), nullable=False),
    sa.Column('deployment_id', sa.UUID(), nullable=False),
    sa.Column('kind', sa.String(length=16), nullable=False),
    sa.Column('amount', sa.Numeric(precision=18, scale=2), nullable=False),
    sa.Column('group_id', sa.UUID(), nullable=True),
    sa.Column('risk_event_id', sa.UUID(), nullable=True),
    sa.Column('effective_date', sa.Date(), nullable=False),
    sa.Column('reason', sa.Text(), nullable=True),
    sa.Column('created_by', sa.UUID(), nullable=True),
    sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.CheckConstraint("kind IN ('allocation', 'reallocation', 'withdrawal', 'correction')", name='ck_quant_capital_movements_kind'),
    sa.CheckConstraint('amount <> 0', name='ck_quant_capital_movements_amount'),
    sa.ForeignKeyConstraint(['created_by'], ['users.id'], name='fk_quant_capital_movements_created_by', ondelete='SET NULL'),
    sa.ForeignKeyConstraint(['deployment_id'], ['quant.deployments.id'], name='fk_quant_capital_movements_deployment_id', ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['risk_event_id'], ['quant.risk_events.id'], name='fk_quant_capital_movements_risk_event_id', ondelete='SET NULL'),
    sa.PrimaryKeyConstraint('id'),
    schema='quant'
    )
    op.create_index('ix_quant_capital_movements_deployment', 'capital_movements', ['deployment_id', 'effective_date'], unique=False, schema='quant')
    op.create_table('events',
    sa.Column('id', sa.UUID(), nullable=False),
    sa.Column('occurred_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.Column('kind', sa.String(length=64), nullable=False),
    sa.Column('deployment_id', sa.UUID(), nullable=True),
    sa.Column('job_id', sa.UUID(), nullable=True),
    sa.Column('cycle_id', sa.String(length=64), nullable=True),
    sa.Column('code_version', sa.String(length=64), nullable=True),
    sa.Column('payload', sa.JSON(none_as_null=True).with_variant(postgresql.JSONB(none_as_null=True, astext_type=sa.Text()), 'postgresql'), nullable=True),
    sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.ForeignKeyConstraint(['deployment_id'], ['quant.deployments.id'], name='fk_quant_events_deployment_id', ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['job_id'], ['quant.jobs.id'], name='fk_quant_events_job_id', ondelete='SET NULL'),
    sa.PrimaryKeyConstraint('id'),
    schema='quant'
    )
    op.create_index('ix_quant_events_deployment', 'events', ['deployment_id', 'occurred_at'], unique=False, schema='quant')
    op.create_index('ix_quant_events_occurred', 'events', ['occurred_at'], unique=False, schema='quant')
    op.create_table('kill_stats',
    sa.Column('id', sa.UUID(), nullable=False),
    sa.Column('deployment_version_id', sa.UUID(), nullable=False),
    sa.Column('as_of', sa.Date(), nullable=False),
    sa.Column('tier', sa.String(length=16), nullable=False),
    sa.Column('statistic', sa.String(length=64), nullable=False),
    sa.Column('value', sa.Float(), nullable=True),
    sa.Column('band', sa.JSON(none_as_null=True).with_variant(postgresql.JSONB(none_as_null=True, astext_type=sa.Text()), 'postgresql'), nullable=True),
    sa.Column('action', sa.String(length=8), server_default='none', nullable=False),
    sa.Column('detail', sa.JSON(none_as_null=True).with_variant(postgresql.JSONB(none_as_null=True, astext_type=sa.Text()), 'postgresql'), nullable=True),
    sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.CheckConstraint("action IN ('none', 'review', 'pause', 'halve', 'stop')", name='ck_quant_kill_stats_action'),
    sa.CheckConstraint("tier IN ('implementation', 'mechanism', 'envelope', 'cusum')", name='ck_quant_kill_stats_tier'),
    sa.ForeignKeyConstraint(['deployment_version_id'], ['quant.deployment_versions.id'], name='fk_quant_kill_stats_deployment_version_id', ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id'),
    sa.UniqueConstraint('deployment_version_id', 'as_of', 'statistic', name='uq_quant_kill_stats_version_as_of_statistic'),
    schema='quant'
    )
    op.create_table('target_portfolios',
    sa.Column('id', sa.UUID(), nullable=False),
    sa.Column('deployment_id', sa.UUID(), nullable=False),
    sa.Column('deployment_version_id', sa.UUID(), nullable=False),
    sa.Column('snapshot_id', sa.UUID(), nullable=False),
    sa.Column('cycle_id', sa.String(length=64), nullable=False),
    sa.Column('session_date', sa.Date(), nullable=False),
    sa.Column('weights', sa.JSON(none_as_null=True).with_variant(postgresql.JSONB(none_as_null=True, astext_type=sa.Text()), 'postgresql'), nullable=False),
    sa.Column('risk_scale', sa.Float(), nullable=True),
    sa.Column('diagnostics', sa.JSON(none_as_null=True).with_variant(postgresql.JSONB(none_as_null=True, astext_type=sa.Text()), 'postgresql'), nullable=True),
    sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.ForeignKeyConstraint(['deployment_id'], ['quant.deployments.id'], name='fk_quant_target_portfolios_deployment_id', ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['deployment_version_id'], ['quant.deployment_versions.id'], name='fk_quant_target_portfolios_deployment_version_id', ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['snapshot_id'], ['quant.data_snapshots.id'], name='fk_quant_target_portfolios_snapshot_id'),
    sa.PrimaryKeyConstraint('id'),
    sa.UniqueConstraint('deployment_id', 'cycle_id', name='uq_quant_target_portfolios_deployment_cycle'),
    schema='quant'
    )
    op.create_table('worker_heartbeats',
    sa.Column('worker_id', sa.String(length=128), nullable=False),
    sa.Column('beat_at', sa.DateTime(timezone=True), nullable=False),
    sa.Column('started_at', sa.DateTime(timezone=True), nullable=False),
    sa.Column('pid', sa.Integer(), nullable=True),
    sa.Column('code_version', sa.String(length=64), nullable=True),
    sa.Column('current_job_id', sa.UUID(), nullable=True),
    sa.Column('state', sa.JSON(none_as_null=True).with_variant(postgresql.JSONB(none_as_null=True, astext_type=sa.Text()), 'postgresql'), nullable=True),
    sa.ForeignKeyConstraint(['current_job_id'], ['quant.jobs.id'], name='fk_quant_worker_heartbeats_current_job_id', ondelete='SET NULL'),
    sa.PrimaryKeyConstraint('worker_id'),
    schema='quant'
    )
    op.create_table('holdout_runs',
    sa.Column('id', sa.UUID(), nullable=False),
    sa.Column('deployment_version_id', sa.UUID(), nullable=False),
    sa.Column('backtest_run_id', sa.UUID(), nullable=True),
    sa.Column('snapshot_id', sa.UUID(), nullable=False),
    sa.Column('holdout_start', sa.Date(), nullable=False),
    sa.Column('holdout_end', sa.Date(), nullable=False),
    sa.Column('metrics', sa.JSON(none_as_null=True).with_variant(postgresql.JSONB(none_as_null=True, astext_type=sa.Text()), 'postgresql'), nullable=True),
    sa.Column('passed', sa.Boolean(), nullable=True),
    sa.Column('code_version', sa.String(length=64), nullable=True),
    sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.CheckConstraint('holdout_end >= holdout_start', name='ck_quant_holdout_runs_window'),
    sa.ForeignKeyConstraint(['backtest_run_id'], ['quant.backtest_runs.id'], name='fk_quant_holdout_runs_backtest_run_id', ondelete='SET NULL'),
    sa.ForeignKeyConstraint(['deployment_version_id'], ['quant.deployment_versions.id'], name='fk_quant_holdout_runs_deployment_version_id', ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['snapshot_id'], ['quant.data_snapshots.id'], name='fk_quant_holdout_runs_snapshot_id'),
    sa.PrimaryKeyConstraint('id'),
    sa.UniqueConstraint('deployment_version_id', name='uq_quant_holdout_runs_version'),
    schema='quant'
    )
    op.execute("INSERT INTO quant.controls (id, kill_switch_engaged) VALUES (1, false)")

    if _is_postgresql():
        for function_sql, trigger, table, function, events in TRIGGERS:
            op.execute(function_sql)
            op.execute(
                f"CREATE TRIGGER {trigger} BEFORE {events} ON quant.{table} "
                f"FOR EACH ROW EXECUTE FUNCTION quant.{function}()"
            )
        op.execute(quant_worker_grants.guarded_block(quant_worker_grants.grant_statements()))


def downgrade() -> None:
    if _is_postgresql():
        op.execute(quant_worker_grants.guarded_block(quant_worker_grants.revoke_statements()))
        for _, trigger, table, function, _ in reversed(TRIGGERS):
            op.execute(f"DROP TRIGGER IF EXISTS {trigger} ON quant.{table}")
            op.execute(f"DROP FUNCTION IF EXISTS quant.{function}()")
    op.drop_constraint('fk_quant_deployments_active_version', 'deployments', schema='quant', type_='foreignkey')
    op.drop_table('holdout_runs', schema='quant')
    op.drop_table('worker_heartbeats', schema='quant')
    op.drop_table('target_portfolios', schema='quant')
    op.drop_table('kill_stats', schema='quant')
    op.drop_index('ix_quant_events_occurred', table_name='events', schema='quant')
    op.drop_index('ix_quant_events_deployment', table_name='events', schema='quant')
    op.drop_table('events', schema='quant')
    op.drop_index('ix_quant_capital_movements_deployment', table_name='capital_movements', schema='quant')
    op.drop_table('capital_movements', schema='quant')
    op.drop_index('ix_quant_backtest_runs_version', table_name='backtest_runs', schema='quant')
    op.drop_index('ix_quant_backtest_runs_config_hash', table_name='backtest_runs', schema='quant')
    op.drop_table('backtest_runs', schema='quant')
    op.drop_table('virtual_positions', schema='quant')
    op.drop_index('ix_quant_risk_events_occurred', table_name='risk_events', schema='quant')
    op.drop_index('ix_quant_risk_events_deployment', table_name='risk_events', schema='quant')
    op.drop_table('risk_events', schema='quant')
    op.drop_table('risk_budgets', schema='quant')
    op.drop_table('position_risk_state', schema='quant')
    op.drop_index('ix_quant_order_allocations_deployment', table_name='order_allocations', schema='quant')
    op.drop_table('order_allocations', schema='quant')
    op.drop_index('uq_quant_jobs_dedupe_active', table_name='jobs', schema='quant', postgresql_where=sa.text("dedupe_key IS NOT NULL AND status IN ('queued', 'running')"), sqlite_where=sa.text("dedupe_key IS NOT NULL AND status IN ('queued', 'running')"))
    op.drop_index('ix_quant_jobs_queue', table_name='jobs', schema='quant', postgresql_where=sa.text("status = 'queued'"), sqlite_where=sa.text("status = 'queued'"))
    op.drop_index('ix_quant_jobs_created', table_name='jobs', schema='quant')
    op.drop_table('jobs', schema='quant')
    op.drop_index('ix_quant_fill_allocations_deployment', table_name='fill_allocations', schema='quant')
    op.drop_table('fill_allocations', schema='quant')
    op.drop_index('ix_quant_deployment_versions_config_hash', table_name='deployment_versions', schema='quant')
    op.drop_table('deployment_versions', schema='quant')
    op.drop_table('deployment_risk', schema='quant')
    op.drop_table('deployment_nav_daily', schema='quant')
    op.drop_table('deployment_limits', schema='quant')
    op.drop_index('uq_quant_alerts_open_incident', table_name='alerts', schema='quant', postgresql_where=sa.text('acknowledged_at IS NULL'), sqlite_where=sa.text('acknowledged_at IS NULL'))
    op.drop_index('ix_quant_alerts_created', table_name='alerts', schema='quant')
    op.drop_table('alerts', schema='quant')
    op.drop_table('portfolio_risk_limits', schema='quant')
    op.drop_table('global_limits', schema='quant')
    op.drop_index('uq_quant_fills_broker_fill_id', table_name='fills', schema='quant', postgresql_where=sa.text('broker_fill_id IS NOT NULL'), sqlite_where=sa.text('broker_fill_id IS NOT NULL'))
    op.drop_index('ix_quant_fills_session', table_name='fills', schema='quant')
    op.drop_index('ix_quant_fills_order', table_name='fills', schema='quant')
    op.drop_table('fills', schema='quant')
    op.drop_index('ix_quant_deployments_status', table_name='deployments', schema='quant')
    op.drop_table('deployments', schema='quant')
    op.drop_table('controls', schema='quant')
    op.drop_index('uq_quant_orders_broker_order_id', table_name='orders', schema='quant', postgresql_where=sa.text('broker_order_id IS NOT NULL'), sqlite_where=sa.text('broker_order_id IS NOT NULL'))
    op.drop_index('ix_quant_orders_instrument', table_name='orders', schema='quant')
    op.drop_index('ix_quant_orders_cycle', table_name='orders', schema='quant')
    op.drop_table('orders', schema='quant')
    op.drop_index('ix_quant_data_snapshots_session', table_name='data_snapshots', schema='quant')
    op.drop_table('data_snapshots', schema='quant')
    op.drop_table('account_nav_daily', schema='quant')
    if _is_postgresql():
        op.execute("DROP SCHEMA IF EXISTS quant")
