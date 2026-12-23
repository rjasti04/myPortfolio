"""R1: the `quant` schema's 28 tables, held to the shape the spec fixes.

Read from `Base.metadata`, which `alembic check` keeps equal to the migrated
schema in CI, so these guard the real tables without a database. The revision
itself is replayed against a recorder: CI runs the real upgrade -> downgrade
-> upgrade on PostgreSQL.
"""

import importlib.util
from pathlib import Path
from types import SimpleNamespace

import sqlalchemy as sa

from server.db import quant_worker_grants as qg
from server.db.schemas import HUNTER_SCHEMA, MANAGED_SCHEMAS, QUANT_SCHEMA, include_name
from server.models import QUANT_MODELS, Base
from server.models.quant import _base as qb

REPO = Path(__file__).resolve().parents[3]
REVISION = REPO / "server/alembic/versions/c5d6e7f8a9b0_quant.py"
# PR 3 (contract A1, A3, A4): `instruments`, the activation columns, the daily-loss sign.
PR3_REVISION = REPO / "server/alembic/versions/d6e7f8a9b0c1_quant_instruments.py"
# Review follow-up 2026-12-14 (R95): the API's half of the paper gate on `controls`.
ARMING_REVISION = REPO / "server/alembic/versions/f9a0b1c2d3e4_quant_api_arming.py"
GUARD_REVISION = REPO / "server/alembic/versions/a0b1c2d3e4f5_quant_controls_guard_arming.py"
ARMING_COLUMNS = {"controls": {"api_paper_armed", "api_armed_at"}}
# Follow-up 2026-12-16 (R137): where a derived universe came from.
PROVENANCE_REVISION = REPO / "server/alembic/versions/b1c2d3e4f5a7_quant_universe_provenance.py"
PROVENANCE_COLUMNS = {"deployment_versions": {"universe_provenance"}}
# Follow-up 2026-12-16 (R138, the owner's D8): the broker_check job kind.
BROKER_CHECK_REVISION = REPO / "server/alembic/versions/c4d5e6f7a8b0_quant_broker_check_job.py"
# Follow-up 2026-12-16 (R141, the owner's D4): an activation override's written reason.
REASON_REVISION = REPO / "server/alembic/versions/d5e6f7a8b9c1_quant_activation_reason.py"
REASON_COLUMNS = {"deployments": {"activation_reason"}}

# Intent §13, exactly.
QUANT_TABLES = {
    "deployments", "deployment_versions", "deployment_limits", "deployment_risk", "global_limits",
    "portfolio_risk_limits", "risk_budgets", "controls", "jobs", "data_snapshots", "backtest_runs",
    "holdout_runs", "target_portfolios", "orders", "order_allocations", "fills", "fill_allocations",
    "virtual_positions", "position_risk_state", "capital_movements", "risk_events", "alerts",
    "kill_stats", "deployment_nav_daily", "account_nav_daily", "worker_heartbeats", "events",
    # PR 3 contract A1.
    "instruments",
}
# What the first revision created: everything but PR 3's additions.
PR3_TABLES = {"instruments"}
PR3_COLUMNS = {"deployments": {"activation_label", "activation_backtest_run_id"}}
FIRST_TABLES = QUANT_TABLES - PR3_TABLES

# (table, CHECK name, column, value list, nullable) - every value-list CHECK.
VALUE_CHECKS = [
    ("deployments", "ck_quant_deployments_template", "template", qb.TEMPLATES, False),
    ("deployments", "ck_quant_deployments_status", "status", qb.DEPLOYMENT_STATUSES, False),
    ("deployments", "ck_quant_deployments_mode", "mode", qb.DEPLOYMENT_MODES, False),
    ("deployments", "ck_quant_deployments_universe_kind", "universe_kind", qb.UNIVERSE_KINDS, False),
    ("deployments", "ck_quant_deployments_paused_by", "paused_by", qb.ACTORS, True),
    ("deployments", "ck_quant_deployments_stop_mode", "stop_mode", qb.STOP_MODES, True),
    ("deployments", "ck_quant_deployments_activation_label", "activation_label", qb.VALIDATION_VERDICTS, True),
    ("instruments", "ck_quant_instruments_table_name", "table_name", qb.INSTRUMENT_TABLES, False),
    ("deployment_risk", "ck_quant_deployment_risk_trailing_stop_kind", "trailing_stop_kind",
     qb.TRAILING_STOP_KINDS, True),
    ("deployment_risk", "ck_quant_deployment_risk_stop_check", "stop_check", qb.STOP_CHECKS, False),
    ("portfolio_risk_limits", "ck_quant_portfolio_risk_limits_key", "limit_key", qb.PORTFOLIO_LIMIT_KEYS, False),
    ("controls", "ck_quant_controls_engaged_by", "engaged_by", qb.ACTORS, True),
    ("capital_movements", "ck_quant_capital_movements_kind", "kind", qb.CAPITAL_MOVEMENT_KINDS, False),
    ("jobs", "ck_quant_jobs_kind", "kind", qb.JOB_KINDS, False),
    ("jobs", "ck_quant_jobs_status", "status", qb.JOB_STATUSES, False),
    ("data_snapshots", "ck_quant_data_snapshots_kind", "kind", qb.SNAPSHOT_KINDS, False),
    ("data_snapshots", "ck_quant_data_snapshots_status", "status", qb.SNAPSHOT_STATUSES, False),
    ("backtest_runs", "ck_quant_backtest_runs_status", "status", qb.RUN_STATUSES, False),
    ("backtest_runs", "ck_quant_backtest_runs_verdict", "verdict", qb.VALIDATION_VERDICTS, True),
    ("kill_stats", "ck_quant_kill_stats_tier", "tier", qb.KILL_TIERS, False),
    ("kill_stats", "ck_quant_kill_stats_action", "action", qb.KILL_ACTIONS, False),
    ("orders", "ck_quant_orders_side", "side", qb.ORDER_SIDES, False),
    ("orders", "ck_quant_orders_order_type", "order_type", qb.ORDER_TYPES, False),
    ("orders", "ck_quant_orders_time_in_force", "time_in_force", qb.TIME_IN_FORCE, False),
    ("orders", "ck_quant_orders_intent", "intent", qb.ORDER_INTENTS, False),
    ("orders", "ck_quant_orders_status", "status", qb.ORDER_STATUSES, False),
    ("fills", "ck_quant_fills_source", "source", qb.FILL_SOURCES, False),
    ("fills", "ck_quant_fills_side", "side", qb.ORDER_SIDES, False),
    ("risk_events", "ck_quant_risk_events_scope", "scope", qb.RISK_SCOPES, False),
    ("risk_events", "ck_quant_risk_events_decision", "decision", qb.RISK_DECISIONS, True),
    ("alerts", "ck_quant_alerts_severity", "severity", qb.ALERT_SEVERITIES, False),
    ("alerts", "ck_quant_alerts_source", "source", qb.ALERT_SOURCES, False),
]


def _tables(schema):
    return {t.name: t for t in Base.metadata.tables.values() if t.schema == schema}


def _checks(table):
    return {
        c.name: str(c.sqltext)
        for c in _tables(QUANT_SCHEMA)[table].constraints
        if isinstance(c, sa.CheckConstraint)
    }


def test_every_model_in_quant_schema():
    tables = _tables(QUANT_SCHEMA)
    assert set(tables) == QUANT_TABLES
    assert len(tables) == 28
    for name in QUANT_TABLES:
        assert f"{QUANT_SCHEMA}.{name}" in Base.metadata.tables, name
    assert {model.__table__.name for model in QUANT_MODELS} == QUANT_TABLES
    assert all(model.__table__.schema == QUANT_SCHEMA for model in QUANT_MODELS)
    assert QUANT_SCHEMA in MANAGED_SCHEMAS
    assert include_name(QUANT_SCHEMA, "schema", {}) is True


def test_no_name_collision_with_public_or_hunter():
    """The SQLite suite maps `quant` onto the main database, so a shared name
    would be one table there. PostgreSQL would accept it and hide the bug."""
    quant = set(_tables(QUANT_SCHEMA))
    assert quant.isdisjoint(_tables(None))
    assert quant.isdisjoint(_tables(HUNTER_SCHEMA))


def test_index_and_constraint_names_are_unique_and_prefixed():
    """Index names are per-schema in PostgreSQL but global in SQLite."""
    names = []
    for table in Base.metadata.tables.values():
        names += [index.name for index in table.indexes]
        names += [
            constraint.name
            for constraint in table.constraints
            if constraint.name and not isinstance(constraint, sa.PrimaryKeyConstraint)
        ]
    assert sorted({name for name in names if names.count(name) > 1}) == []
    for table in _tables(QUANT_SCHEMA).values():
        for index in table.indexes:
            assert index.name.startswith(("ix_quant_", "uq_quant_")), index.name
        for constraint in table.constraints:
            if isinstance(constraint, sa.PrimaryKeyConstraint):
                continue
            assert constraint.name, f"{table.name}: unnamed {type(constraint).__name__}"
            prefix = {
                sa.CheckConstraint: "ck_quant_",
                sa.UniqueConstraint: "uq_quant_",
                sa.ForeignKeyConstraint: "fk_quant_",
            }[type(constraint)]
            assert constraint.name.startswith(f"{prefix}{table.name}_"), constraint.name


def test_no_serial_keys():
    """No sequence, so the worker needs no sequence grant (quant_worker_grants)."""
    for name, table in _tables(QUANT_SCHEMA).items():
        assert table.autoincrement_column is None, name
        for column in table.primary_key.columns:
            assert column.server_default is None, (name, column.name)


def test_every_check_value_list_is_its_module_constant():
    seen = set()
    for table, name, column, values, nullable in VALUE_CHECKS:
        expected = qb.in_list(column, values)
        if nullable:
            expected = f"{column} IS NULL OR {expected}"
        assert _checks(table)[name] == expected, name
        seen.add(name)
    # Every CHECK that spells out a value list is in the table above.
    for table in QUANT_TABLES:
        for name, text in _checks(table).items():
            if " IN (" in text:
                assert name in seen, name


def test_job_priorities_follow_r6():
    assert set(qb.JOB_PRIORITIES) == set(qb.JOB_KINDS)
    order = sorted(qb.JOB_PRIORITIES, key=qb.JOB_PRIORITIES.get, reverse=True)
    assert order[0] == "trading_cycle"
    assert order[-1] == "sensitivity_grid"
    assert qb.JOB_PRIORITIES["trading_cycle"] > qb.JOB_PRIORITIES["backtest"] > qb.JOB_PRIORITIES["sensitivity_grid"]
    # R138: a research user's broker check never jumps the light slot ahead of monitoring.
    assert qb.JOB_PRIORITIES["monitoring"] > qb.JOB_PRIORITIES["broker_check"] > qb.JOB_PRIORITIES["backtest"]
    jobs = _tables(QUANT_SCHEMA)["jobs"]
    queue = next(index for index in jobs.indexes if index.name == "ix_quant_jobs_queue")
    assert [str(key) for key in queue.expressions] == ["priority DESC", "jobs.created_at"]
    assert str(queue.dialect_options["postgresql"]["where"]) == "status = 'queued'"
    assert str(queue.dialect_options["sqlite"]["where"]) == "status = 'queued'"


def test_the_columns_later_steps_build_on():
    tables = _tables(QUANT_SCHEMA)
    assert {
        "id", "kind", "priority", "status", "payload", "result", "error", "claimed_by", "claimed_at",
        "started_at", "finished_at", "progress", "requested_by", "created_at", "updated_at",
    } <= set(tables["jobs"].c.keys())
    assert set(tables["worker_heartbeats"].primary_key.columns.keys()) == {"worker_id"}
    assert {"beat_at", "started_at", "pid", "code_version", "current_job_id", "state"} <= set(
        tables["worker_heartbeats"].c.keys()
    )
    assert {
        "id", "kind", "session_date", "status", "checksum", "row_counts", "issues", "diff",
        "previous_snapshot_id", "code_version", "created_at",
    } <= set(tables["data_snapshots"].c.keys())
    assert {
        "kill_switch_engaged", "engaged_at", "engaged_by", "engaged_reason", "released_at", "released_by",
    } <= set(tables["controls"].c.keys())
    assert _checks("controls")["ck_quant_controls_singleton"] == "id = 1"
    assert {"offline_trials", "preregistration", "preregistered_at", "config_hash"} <= set(
        tables["deployment_versions"].c.keys()
    )
    # The worker must need nothing on `public`: the only FKs into it are owner
    # authorship columns, nulled with the account.
    for table in tables.values():
        for fk in table.foreign_keys:
            if fk.column.table.schema is None:
                assert fk.column.table.name == "users" and fk.ondelete == "SET NULL", fk.parent
                assert fk.parent.nullable, fk.parent


def _revision_module(path=REVISION):
    spec = importlib.util.spec_from_file_location(f"quant_revision_{path.stem}", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class _Recorder:
    def __init__(self, calls):
        self._calls = calls

    def get_context(self):
        return SimpleNamespace(dialect=SimpleNamespace(name="postgresql"))

    def __getattr__(self, name):
        return lambda *args, **kwargs: self._calls.append((name, args, kwargs))


def test_the_revision_round_trips():
    """Upgrade then downgrade, recorded: the schema first, every table in
    `quant` with the models' columns, the cyclic FK after both ends exist, the
    controls row, the triggers and the guarded grants; the downgrade is the
    reverse and drops the schema last."""
    module = _revision_module()
    calls = []
    module.op = _Recorder(calls)

    module.upgrade()
    assert calls[0] == ("execute", ("CREATE SCHEMA IF NOT EXISTS quant",), {})
    created = [(args[0], kwargs.get("schema")) for name, args, kwargs in calls if name == "create_table"]
    assert {table for table, _ in created} == FIRST_TABLES and len(created) == 27
    assert {schema for _, schema in created} == {"quant"}
    models = _tables(QUANT_SCHEMA)
    for name, args, _ in calls:
        if name == "create_table":
            columns = {item.name for item in args[1:] if isinstance(item, sa.Column)}
            later = (PR3_COLUMNS.get(args[0], set()) | ARMING_COLUMNS.get(args[0], set())
                     | PROVENANCE_COLUMNS.get(args[0], set()) | REASON_COLUMNS.get(args[0], set()))
            assert columns == set(models[args[0]].c.keys()) - later, args[0]
    names = [name for name, _, _ in calls]
    tables_in_order = [args[0] for name, args, _ in calls if name == "create_table"]
    fk = names.index("create_foreign_key")
    assert calls[fk][1][:3] == ("fk_quant_deployments_active_version", "deployments", "deployment_versions")
    assert fk > [i for i, (name, args, _) in enumerate(calls) if name == "create_table"][
        tables_in_order.index("deployment_versions")
    ]
    executes = [args[0] for name, args, _ in calls if name == "execute"]
    assert "INSERT INTO quant.controls (id, kill_switch_engaged) VALUES (1, false)" in executes
    for (table, trigger), (function, events) in {**qg.GUARD_TRIGGERS, **qg.INTEGRITY_TRIGGERS}.items():
        assert (
            f"CREATE TRIGGER {trigger} BEFORE {qg.trigger_events(events)} ON quant.{table} "
            f"FOR EACH ROW EXECUTE FUNCTION quant.{function}()"
        ) in executes
        assert any(f"CREATE OR REPLACE FUNCTION quant.{function}()" in sql for sql in executes), function
    assert executes[-1] == qg.guarded_block(qg.grant_statements())

    calls.clear()
    module.downgrade()
    names = [name for name, _, _ in calls]
    executes = [args[0] for name, args, _ in calls if name == "execute"]
    assert executes[0] == qg.guarded_block(qg.revoke_statements())
    assert executes[-1] == "DROP SCHEMA IF EXISTS quant"
    dropped = {args[0] for name, args, _ in calls if name == "drop_table"}
    assert dropped == FIRST_TABLES
    assert names.index("drop_constraint") < names.index("drop_table")
    for (table, trigger), (function, _) in {**qg.GUARD_TRIGGERS, **qg.INTEGRITY_TRIGGERS}.items():
        assert f"DROP TRIGGER IF EXISTS {trigger} ON quant.{table}" in executes
        assert f"DROP FUNCTION IF EXISTS quant.{function}()" in executes


def test_the_revision_is_the_single_head():
    from alembic.config import Config
    from alembic.script import ScriptDirectory

    config = Config()
    config.set_main_option("script_location", str(REPO / "server/alembic"))
    script = ScriptDirectory.from_config(config)
    # The first Quant revision is far from the head: the superuser permissions revision
    # (spec 2026-12-12) and the follow-ups sit on it; the activation reason (R141) is the
    # last Quant one, and Hunter's drop of Network and Prep (spec 2026-12-23) sits on it.
    assert script.get_heads() == ["e6f7a8b9c0d2"]
    assert script.get_revision("e6f7a8b9c0d2").down_revision == "d5e6f7a8b9c1"
    assert script.get_revision("d5e6f7a8b9c1").down_revision == "c4d5e6f7a8b0"
    assert script.get_revision("c4d5e6f7a8b0").down_revision == "b1c2d3e4f5a7"
    assert script.get_revision("b1c2d3e4f5a7").down_revision == "a0b1c2d3e4f5"
    assert script.get_revision("a0b1c2d3e4f5").down_revision == "f9a0b1c2d3e4"
    assert script.get_revision("f9a0b1c2d3e4").down_revision == "e8f9a0b1c2d3"
    assert script.get_revision("e8f9a0b1c2d3").down_revision == "d6e7f8a9b0c1"
    assert script.get_revision("d6e7f8a9b0c1").down_revision == "c5d6e7f8a9b0"
    assert script.get_revision("c5d6e7f8a9b0").down_revision == "b4c5d6e7f8a9"


def test_the_triggers_bind_who_they_should():
    """The worker guards bind `quant_worker` alone; the version guard binds
    every role, so it must not carry the role test. None is SECURITY DEFINER,
    and every function pins its search_path."""
    module = _revision_module()
    worker_guards = (module.DEPLOYMENT_GUARD, module.CONTROLS_GUARD, module.ALERT_GUARD)
    integrity_guards = (module.VERSION_GUARD, module.VERSION_DELETE_GUARD)
    for sql in worker_guards:
        assert "current_user <> 'quant_worker'" in sql
    for sql in integrity_guards:
        assert "current_user" not in sql
    for sql in worker_guards + integrity_guards:
        assert "SET search_path = pg_catalog, pg_temp" in sql
        assert "SECURITY DEFINER" not in sql.upper()
        assert "ERRCODE = '42501'" in sql
    assert len(module.TRIGGERS) == len(worker_guards + integrity_guards)
    # Research integrity: trials never fall, hindsight never clears, a pre-registered version stays.
    assert "NEW.offline_trials < OLD.offline_trials" in module.VERSION_GUARD
    assert "OLD.hindsight_selected AND NOT NEW.hindsight_selected" in module.VERSION_GUARD
    assert "OLD.preregistration IS NOT NULL" in module.VERSION_DELETE_GUARD
    assert "RETURN OLD;" in module.VERSION_DELETE_GUARD
    # Alerts: the worker raises its own and bumps only its own.
    assert "NEW.source IS DISTINCT FROM 'worker'" in module.ALERT_GUARD
    assert "OLD.source IS DISTINCT FROM 'worker' OR NEW.source IS DISTINCT FROM OLD.source" in module.ALERT_GUARD
    # ...and only under its own key namespace, which the API's watcher never uses.
    assert "NEW.incident_key NOT LIKE 'worker:%'" in module.ALERT_GUARD
    source = REVISION.read_text(encoding="utf-8")
    assert "CREATE ROLE" not in source
    # The status guard names exactly the pause move the constants allow.
    assert f"NEW.status <> '{qb.WORKER_PAUSE_STATUS}'" in module.DEPLOYMENT_GUARD
    assert "OLD.status NOT IN (" + ", ".join(f"'{s}'" for s in qb.WORKER_PAUSABLE_STATUSES) + ")" in module.DEPLOYMENT_GUARD


def test_daily_loss_pct_is_a_magnitude():
    """R82 (A4): a positive magnitude, as `alloc.thresholds.Thresholds` reads it."""
    from server.quant_worker.alloc.thresholds import Thresholds

    column = _tables(QUANT_SCHEMA)["deployment_risk"].c.daily_loss_pct
    assert column.default.arg == 0.05 > 0
    assert str(column.server_default.arg) == "0.05"
    assert column.default.arg == Thresholds().daily_loss_pct
    # The PR 3 revision moves the server default and flips stored negatives.
    module = _revision_module(PR3_REVISION)
    calls = []
    module.op = _Recorder(calls)
    module.upgrade()
    alter = next(kwargs for name, args, kwargs in calls if name == "alter_column" and args[:2] == ("deployment_risk", "daily_loss_pct"))
    assert str(alter["server_default"]) == "0.05" and alter["schema"] == "quant"
    executes = [args[0] for name, args, _ in calls if name == "execute"]
    assert "UPDATE quant.deployment_risk SET daily_loss_pct = -daily_loss_pct WHERE daily_loss_pct < 0" in executes
    calls.clear()
    module.downgrade()
    alter = next(kwargs for name, args, kwargs in calls if name == "alter_column")
    assert str(alter["server_default"]) == "-0.05"
    executes = [args[0] for name, args, _ in calls if name == "execute"]
    assert "UPDATE quant.deployment_risk SET daily_loss_pct = -daily_loss_pct WHERE daily_loss_pct > 0" in executes


def test_the_pr3_revision_round_trips():
    """`instruments` with the model's columns, the two activation columns with
    their CHECK and FK, and the worker's grant on the new table only; the
    downgrade revokes first and undoes each."""
    module = _revision_module(PR3_REVISION)
    calls = []
    module.op = _Recorder(calls)
    module.upgrade()
    models = _tables(QUANT_SCHEMA)
    created = [(args, kwargs) for name, args, kwargs in calls if name == "create_table"]
    assert [args[0] for args, _ in created] == ["instruments"] and created[0][1]["schema"] == "quant"
    args = created[0][0]
    assert {item.name for item in args[1:] if isinstance(item, sa.Column)} == set(models["instruments"].c.keys())
    constraint_names = {item.name for item in args[1:] if isinstance(item, sa.Constraint) and item.name}
    model_names = {c.name for c in models["instruments"].constraints if c.name and not isinstance(c, sa.PrimaryKeyConstraint)}
    assert constraint_names == model_names
    indexes = [args for name, args, _ in calls if name == "create_index"]
    assert indexes == [("ix_quant_instruments_ticker", "instruments", ["ticker"])]
    added = {args[1].name for name, args, kwargs in calls if name == "add_column" and args[0] == "deployments"}
    assert added == PR3_COLUMNS["deployments"]
    check = next(args for name, args, _ in calls if name == "create_check_constraint")
    assert check[:2] == ("ck_quant_deployments_activation_label", "deployments")
    assert check[2] == _checks("deployments")["ck_quant_deployments_activation_label"]
    fk = next((args, kwargs) for name, args, kwargs in calls if name == "create_foreign_key")
    assert fk[0] == (
        "fk_quant_deployments_activation_backtest_run_id", "deployments", "backtest_runs",
        ["activation_backtest_run_id"], ["id"],
    )
    assert fk[1]["ondelete"] == "SET NULL"
    model_fk = next(iter(models["deployments"].c.activation_backtest_run_id.foreign_keys))
    assert model_fk.ondelete == "SET NULL" and model_fk.column.table.name == "backtest_runs"
    executes = [args[0] for name, args, _ in calls if name == "execute"]
    assert executes[-1] == qg.guarded_block(qg.table_grant_statements(("instruments",)))
    assert '"deployments"' not in executes[-1]

    calls.clear()
    module.downgrade()
    executes = [args[0] for name, args, _ in calls if name == "execute"]
    assert executes[0] == qg.guarded_block(qg.table_revoke_statements(("instruments",)))
    assert [args[0] for name, args, _ in calls if name == "drop_table"] == ["instruments"]
    dropped_columns = {args[1] for name, args, _ in calls if name == "drop_column"}
    assert dropped_columns == PR3_COLUMNS["deployments"]
    dropped = {args[0] for name, args, _ in calls if name == "drop_constraint"}
    assert dropped == {"fk_quant_deployments_activation_backtest_run_id", "ck_quant_deployments_activation_label"}


def test_the_arming_revision_round_trips():
    """R95: two `controls` columns, the flag NOT NULL with a false server default (fail closed until
    the API writes it); no grant runs, since the worker's UPDATE on `controls` must not gain them."""
    module = _revision_module(ARMING_REVISION)
    calls = []
    module.op = _Recorder(calls)
    module.upgrade()
    added = {args[1].name: (args[1], kwargs) for name, args, kwargs in calls if name == "add_column"}
    assert set(added) == ARMING_COLUMNS["controls"]
    assert {args[0] for name, args, _ in calls if name == "add_column"} == {"controls"}
    assert {kwargs["schema"] for _, kwargs in added.values()} == {"quant"}
    flag = added["api_paper_armed"][0]
    assert flag.nullable is False and str(flag.server_default.arg) == str(sa.false())
    assert added["api_armed_at"][0].nullable is True
    assert [name for name, _, _ in calls if name == "execute"] == []
    model = _tables(QUANT_SCHEMA)["controls"]
    assert model.c.api_paper_armed.nullable is False and model.c.api_armed_at.nullable is True
    assert not ARMING_COLUMNS["controls"] & set(qg.CONTROLS_UPDATE_COLUMNS)

    calls.clear()
    module.downgrade()
    assert {args[1] for name, args, _ in calls if name == "drop_column"} == ARMING_COLUMNS["controls"]


def test_the_controls_guard_revision_round_trips():
    """R110: the worker's controls guard is replaced by the same body plus the arming check; the
    downgrade restores the first revision's body verbatim. PostgreSQL only; no table or grant changes."""
    module = _revision_module(GUARD_REVISION)
    first = _revision_module()
    assert module.PREVIOUS_GUARD == first.CONTROLS_GUARD
    assert module.CONTROLS_GUARD == first.CONTROLS_GUARD.replace(
        "  IF OLD.kill_switch_engaged THEN", module.ARMING_CHECK + "  IF OLD.kill_switch_engaged THEN", 1)
    assert "api_paper_armed" in module.CONTROLS_GUARD and "api_armed_at" in module.CONTROLS_GUARD
    assert "SECURITY DEFINER" not in module.CONTROLS_GUARD
    assert "SET search_path = pg_catalog, pg_temp" in module.CONTROLS_GUARD
    calls = []
    module.op = _Recorder(calls)
    module.upgrade()
    assert calls == [("execute", (module.CONTROLS_GUARD,), {})]
    calls.clear()
    module.downgrade()
    assert calls == [("execute", (module.PREVIOUS_GUARD,), {})]
    # On SQLite (the unit tests' database) neither direction runs anything.
    calls.clear()
    sqlite = _Recorder(calls)
    sqlite.get_context = lambda: SimpleNamespace(dialect=SimpleNamespace(name="sqlite"))
    module.op = sqlite
    module.upgrade()
    module.downgrade()
    assert calls == []


def test_the_broker_check_revision_round_trips():
    """R138 (D8): `ck_quant_jobs_kind` gains `broker_check` and keeps every kind it had, so the
    model's list is the revision's; the downgrade deletes the broker-check jobs before it narrows
    the constraint back, or the old check would refuse the rows."""
    module = _revision_module(BROKER_CHECK_REVISION)
    assert module.KINDS == qb.JOB_KINDS
    assert module.PREVIOUS_KINDS == tuple(kind for kind in qb.JOB_KINDS if kind != "broker_check")
    calls = []
    module.op = _Recorder(calls)
    module.upgrade()
    assert calls == [
        ("drop_constraint", ("ck_quant_jobs_kind", "jobs"), {"schema": "quant", "type_": "check"}),
        ("create_check_constraint", ("ck_quant_jobs_kind", "jobs", module._check(qb.JOB_KINDS)), {"schema": "quant"}),
    ]
    calls.clear()
    module.downgrade()
    assert calls == [
        ("execute", ("DELETE FROM quant.jobs WHERE kind = 'broker_check'",), {}),
        ("drop_constraint", ("ck_quant_jobs_kind", "jobs"), {"schema": "quant", "type_": "check"}),
        ("create_check_constraint", ("ck_quant_jobs_kind", "jobs", module._check(module.PREVIOUS_KINDS)),
         {"schema": "quant"}),
    ]


def test_the_activation_reason_revision_round_trips():
    """R141 (D4): one nullable column, as long as the model's, NULL on every existing row; the
    worker's UPDATE grant is column-level and does not name it, so the reason is the API's."""
    module = _revision_module(REASON_REVISION)
    model = _tables(QUANT_SCHEMA)["deployments"]
    assert model.c.activation_reason.nullable is True
    assert model.c.activation_reason.type.length == 500
    assert "activation_reason" not in qg.DEPLOYMENT_UPDATE_COLUMNS
    calls = []
    module.op = _Recorder(calls)
    module.upgrade()
    assert [name for name, _, _ in calls] == ["add_column"]
    (_, (table, column), kwargs) = calls[0]
    assert (table, column.name, column.nullable, column.type.length, kwargs) == (
        "deployments", "activation_reason", True, 500, {"schema": "quant"})
    assert column.server_default is None, "no reason is invented for an existing activation"
    calls.clear()
    module.downgrade()
    assert calls == [("drop_column", ("deployments", "activation_reason"), {"schema": "quant"})]


def test_the_provenance_revision_round_trips():
    """R137: one nullable JSONB column on `deployment_versions`, added before the version guard
    is replaced by the same body plus one check, so the provenance is as immutable as the
    tickers; the downgrade restores the first revision's body verbatim, then drops the column.
    The worker's table-level SELECT covers the column, so no grant runs."""
    module = _revision_module(PROVENANCE_REVISION)
    first = _revision_module()
    assert module.PREVIOUS_GUARD == first.VERSION_GUARD
    assert module.VERSION_GUARD == first.VERSION_GUARD.replace(
        "     OR NEW.config_hash IS DISTINCT FROM OLD.config_hash THEN",
        "     OR NEW.config_hash IS DISTINCT FROM OLD.config_hash\n" + module.PROVENANCE_CHECK + " THEN", 1)
    assert "NEW.universe_provenance IS DISTINCT FROM OLD.universe_provenance" in module.VERSION_GUARD
    assert "current_user" not in module.VERSION_GUARD and "SECURITY DEFINER" not in module.VERSION_GUARD
    assert "SET search_path = pg_catalog, pg_temp" in module.VERSION_GUARD
    assert qg.QUANT_GRANTS["deployment_versions"]["SELECT"] is qg.ALL_COLUMNS
    model = _tables(QUANT_SCHEMA)["deployment_versions"]
    assert model.c.universe_provenance.nullable is True

    calls = []
    module.op = _Recorder(calls)
    module.upgrade()
    assert [name for name, _, _ in calls] == ["add_column", "execute"]
    (_, (table, column), kwargs) = calls[0]
    assert (table, column.name, column.nullable, kwargs) == (
        "deployment_versions", "universe_provenance", True, {"schema": "quant"})
    assert calls[1] == ("execute", (module.VERSION_GUARD,), {})
    calls.clear()
    module.downgrade()
    assert calls == [("execute", (module.PREVIOUS_GUARD,), {}),
                     ("drop_column", ("deployment_versions", "universe_provenance"), {"schema": "quant"})]
    # On SQLite the column still comes and goes; no plpgsql runs.
    calls.clear()
    sqlite = _Recorder(calls)
    sqlite.get_context = lambda: SimpleNamespace(dialect=SimpleNamespace(name="sqlite"))
    module.op = sqlite
    module.upgrade()
    module.downgrade()
    assert [name for name, _, _ in calls] == ["add_column", "drop_column"]
