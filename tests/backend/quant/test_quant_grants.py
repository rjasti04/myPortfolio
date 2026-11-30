"""R2: the `quant_worker` grant matrix is a decision for every table.

`server/db/quant_worker_grants.py` is what revision `c5d6e7f8a9b0` (and, for
`instruments`, `d6e7f8a9b0c1`) grants from and what `scripts/check_quant_worker_grants.py` asserts in CI on PostgreSQL.
Here it is held against the models, so a new Quant table, or a renamed column,
fails before any database is involved.
"""

import importlib.util
from pathlib import Path

from server.db import quant_worker_grants as qg
from server.db.schemas import HUNTER_SCHEMA, QUANT_SCHEMA
from server.models import Base
from server.models.quant import _base as qb

REPO = Path(__file__).resolve().parents[3]
SCRIPT = REPO / "scripts/check_quant_worker_grants.py"
REVISION = REPO / "server/alembic/versions/c5d6e7f8a9b0_quant.py"
PR3_REVISION = REPO / "server/alembic/versions/d6e7f8a9b0c1_quant_instruments.py"


def _quant_tables():
    return {t.name: t for t in Base.metadata.tables.values() if t.schema == QUANT_SCHEMA}


def _script():
    spec = importlib.util.spec_from_file_location("check_quant_worker_grants", SCRIPT)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_every_quant_table_is_granted_or_forbidden():
    quant = set(_quant_tables())
    assert qg.GRANTED.isdisjoint(qg.FORBIDDEN)
    assert qg.GRANTED | qg.FORBIDDEN == quant
    assert len(quant) == 28
    assert qg.ROLE == "quant_worker" and qg.SCHEMA == QUANT_SCHEMA
    assert set(qg.DENIED_SCHEMAS) == {"public", HUNTER_SCHEMA}


def test_every_named_table_and_column_exists():
    tables = _quant_tables()
    for name, privileges in qg.QUANT_GRANTS.items():
        for privilege, columns in privileges.items():
            assert privilege in qg.TABLE_PRIVILEGES
            for column in columns or ():
                assert column in tables[name].c, f"{name}.{column}"
    for table, column in _script().OWNER_ONLY_COLUMNS.items():
        assert column in tables[table].c, f"{table}.{column}"


def test_no_never_privilege_and_updates_are_column_limited():
    for name, privileges in qg.QUANT_GRANTS.items():
        assert not set(privileges) & set(qg.NEVER), name
        if "UPDATE" in privileges:
            assert privileges["UPDATE"] is not qg.ALL_COLUMNS, f"{name}: UPDATE must be column-limited"


def test_updated_at_is_in_every_update_list_where_the_table_has_it():
    tables = _quant_tables()
    for name, privileges in qg.QUANT_GRANTS.items():
        if "UPDATE" in privileges and "updated_at" in tables[name].c:
            assert "updated_at" in privileges["UPDATE"], name


def test_nothing_outside_quant_is_granted():
    assert qg.expected_table_privileges(None, "users") == frozenset()
    assert qg.expected_table_privileges("public", "users") == frozenset()
    assert qg.expected_column_privileges("public", "users", "id") == frozenset()
    for table in (t for t in Base.metadata.tables.values() if t.schema != QUANT_SCHEMA):
        schema = table.schema or "public"
        assert qg.expected_table_privileges(schema, table.name) == frozenset(), table.fullname
        for column in table.c:
            assert qg.expected_column_privileges(schema, table.name, column.name) == frozenset()
    rendered = "\n".join(qg.grant_statements())
    assert '"public".' not in rendered and '"hunter"' not in rendered
    assert "SEQUENCE" not in rendered


def test_the_matrix_is_r2():
    # The owner's tables: read only.
    for name in qg.OWNER_ONLY:
        assert qg.QUANT_GRANTS[name] == {"SELECT": qg.ALL_COLUMNS}, name
    assert qg.OWNER_ONLY == {
        "deployment_versions", "deployment_limits", "deployment_risk", "global_limits",
        "portfolio_risk_limits", "risk_budgets", "capital_movements",
    }
    # Pause only, on the deployment.
    deployments = qg.QUANT_GRANTS["deployments"]
    assert set(deployments) == {"SELECT", "UPDATE"}
    for column in (
        "active_version", "template", "mode", "name", "stopped_at", "stop_mode", "activated_at",
        # PR 3 contract A3: the activation label is the API's.
        "activation_label", "activation_backtest_run_id",
    ):
        assert column not in deployments["UPDATE"], column
    # Engage only, on the kill switch.
    controls = qg.QUANT_GRANTS["controls"]
    assert set(controls) == {"SELECT", "UPDATE"}
    assert not {"released_at", "released_by"} & set(controls["UPDATE"])
    assert "kill_switch_engaged" in controls["UPDATE"]
    # Snapshots and holdout runs are written once.
    assert set(qg.QUANT_GRANTS["data_snapshots"]) == {"SELECT", "INSERT"}
    assert set(qg.QUANT_GRANTS["holdout_runs"]) == {"SELECT", "INSERT"}
    # The owner's answers: never in a worker list.
    alerts = qg.QUANT_GRANTS["alerts"]
    for column in ("acknowledged_at", "acknowledged_by", "last_emailed_at", "email_count"):
        assert column not in alerts["INSERT"] and column not in alerts["UPDATE"], column
    risk_events = qg.QUANT_GRANTS["risk_events"]
    assert set(risk_events) == {"SELECT", "INSERT"}
    assert not {"decision", "decided_at", "decided_by"} & set(risk_events["INSERT"])
    # A column-limited INSERT must name every NOT NULL column without a default.
    tables = _quant_tables()
    for name, privileges in qg.QUANT_GRANTS.items():
        columns = privileges.get("INSERT")
        if columns is None:
            continue
        for column in tables[name].c:
            if not column.nullable and column.server_default is None:
                assert column.name in columns, f"{name}.{column.name}"
            # The ORM sends every column with a Python-side default; one the
            # grant leaves out would make every insert fail.
            if column.default is not None:
                assert column.name in columns, f"{name}.{column.name} has a Python default"
    # The instrument upsert (R80): SELECT, INSERT and UPDATE, nothing else new.
    instruments = qg.QUANT_GRANTS["instruments"]
    assert set(instruments) == {"SELECT", "INSERT", "UPDATE"}
    assert instruments["SELECT"] is qg.ALL_COLUMNS and instruments["INSERT"] is qg.ALL_COLUMNS
    assert set(instruments["UPDATE"]) == set(tables["instruments"].c.keys()) - {"permaticker", "created_at"}
    # The heartbeat upsert.
    assert set(qg.QUANT_GRANTS["worker_heartbeats"]) == {"SELECT", "INSERT", "UPDATE"}
    assert "worker_id" not in qg.QUANT_GRANTS["worker_heartbeats"]["UPDATE"]


def test_rendered_statements_are_guarded_and_reversible():
    grants = qg.grant_statements()
    revokes = qg.revoke_statements()
    assert grants[0] == 'GRANT USAGE ON SCHEMA "quant" TO "quant_worker"'
    assert revokes[-1] == 'REVOKE USAGE ON SCHEMA "quant" FROM "quant_worker"'
    assert len(grants) == len(revokes)
    assert [s.replace("GRANT", "REVOKE", 1).replace(" TO ", " FROM ") for s in grants[1:]] == revokes[:-1]
    for statement in grants + revokes:
        assert not any(word in statement for word in ("DELETE", "TRUNCATE", "ALL PRIVILEGES", "DEFAULT", "TRIGGER"))
    assert 'GRANT SELECT ON TABLE "quant"."deployment_limits" TO "quant_worker"' in grants
    assert not any('"deployment_limits"' in s and "UPDATE" in s for s in grants)
    block = qg.guarded_block(grants)
    assert block.startswith("DO $grants$")
    assert "IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'quant_worker') THEN" in block


def test_expected_privileges_follow_the_matrix():
    assert qg.expected_table_privileges("quant", "deployments") == {"SELECT"}
    assert qg.expected_column_privileges("quant", "deployments", "status") == {"SELECT", "UPDATE"}
    assert qg.expected_column_privileges("quant", "deployments", "active_version") == {"SELECT"}
    assert qg.expected_column_privileges("quant", "controls", "released_at") == {"SELECT"}
    assert qg.expected_table_privileges("quant", "jobs") == {"SELECT"}
    assert qg.expected_column_privileges("quant", "jobs", "requested_by") == {"SELECT"}
    assert qg.expected_column_privileges("quant", "jobs", "payload") == {"SELECT", "INSERT"}
    assert qg.expected_column_privileges("quant", "jobs", "status") == {"SELECT", "INSERT", "UPDATE"}
    assert qg.expected_column_privileges("quant", "alerts", "acknowledged_at") == {"SELECT"}
    assert qg.expected_column_privileges("quant", "alerts", "title") == {"SELECT", "INSERT"}
    assert qg.expected_table_privileges("hunter", "applications") == frozenset()
    assert qg.expected_table_privileges("quant", "instruments") == {"SELECT", "INSERT"}
    assert qg.expected_column_privileges("quant", "instruments", "alpaca_tradable") == {"SELECT", "INSERT", "UPDATE"}
    assert qg.expected_column_privileges("quant", "instruments", "permaticker") == {"SELECT", "INSERT"}
    for column in ("activation_label", "activation_backtest_run_id"):
        assert qg.expected_column_privileges("quant", "deployments", column) == {"SELECT"}, column


def test_a_later_table_is_granted_by_its_own_revision():
    """`c5d6e7f8a9b0` renders `grant_statements()` on a fresh database before
    `instruments` exists, so the default rendering must not name it; the PR 3
    revision grants exactly the difference."""
    assert qg.GRANTED_LATER == {"instruments": "d6e7f8a9b0c1"}
    assert set(qg.GRANTED_LATER) <= qg.GRANTED
    first = "\n".join(qg.grant_statements() + qg.revoke_statements())
    assert '"instruments"' not in first
    assert set(qg.first_revision_tables()) == qg.GRANTED - set(qg.GRANTED_LATER)
    assert qg.revision_tables("d6e7f8a9b0c1") == ("instruments",)
    grants = qg.table_grant_statements(("instruments",))
    revokes = qg.table_revoke_statements(("instruments",))
    assert grants and all('ON TABLE "quant"."instruments" TO "quant_worker"' in g for g in grants)
    assert [g.replace("GRANT", "REVOKE", 1).replace(" TO ", " FROM ") for g in grants] == revokes
    assert not any("USAGE" in g or "DELETE" in g for g in grants)
    source = PR3_REVISION.read_text(encoding="utf-8")
    assert "quant_worker_grants.guarded_block(quant_worker_grants.table_grant_statements(_tables()))" in source
    assert "quant_worker_grants.guarded_block(quant_worker_grants.table_revoke_statements(_tables()))" in source
    assert "return quant_worker_grants.revision_tables(revision)" in source
    assert "revision: str = 'd6e7f8a9b0c1'" in source


def test_the_revision_renders_from_the_module():
    source = REVISION.read_text(encoding="utf-8")
    assert "from server.db import quant_worker_grants" in source
    assert "quant_worker_grants.guarded_block(quant_worker_grants.grant_statements())" in source
    assert "quant_worker_grants.guarded_block(quant_worker_grants.revoke_statements())" in source
    assert "down_revision: Union[str, Sequence[str], None] = 'b4c5d6e7f8a9'" in source
    for (table, trigger), (function, events) in {**qg.GUARD_TRIGGERS, **qg.INTEGRITY_TRIGGERS}.items():
        assert f"'{trigger}', '{table}', '{function}', '{qg.trigger_events(events)}')" in source
        assert events and set(events) <= {"INSERT", "UPDATE", "DELETE"}
    assert {table for table, _ in qg.GUARD_TRIGGERS} == {"deployments", "controls", "alerts"}
    assert {table for table, _ in qg.INTEGRITY_TRIGGERS} == {"deployment_versions"}
    assert qg.GUARD_TRIGGERS[("alerts", "trg_quant_worker_alert_guard")][1] == ("INSERT", "UPDATE")
    assert qg.INTEGRITY_TRIGGERS[("deployment_versions", "trg_quant_deployment_version_retained")][1] == ("DELETE",)
    assert len({**qg.GUARD_TRIGGERS, **qg.INTEGRITY_TRIGGERS}) == 5


def test_the_worker_writes_no_account_column():
    """Every `user_ref` column (an owner action's author -> `public.users`) is
    out of the worker's INSERT and UPDATE grants: it may read them, never set them."""
    found = []
    for name, table in _quant_tables().items():
        for column in table.c:
            if any(fk.column.table.name == "users" for fk in column.foreign_keys):
                found.append((name, column.name))
                held = qg.expected_column_privileges(qg.SCHEMA, name, column.name)
                assert held <= {"SELECT"}, f"{name}.{column.name}: {sorted(held)}"
    assert ("jobs", "requested_by") in found and len(found) == 12
    assert "requested_by" not in qg.JOB_INSERT_COLUMNS
    # Everything else on `jobs` stays insertable: the worker's enqueue names those.
    assert set(qg.JOB_INSERT_COLUMNS) == set(_quant_tables()["jobs"].c.keys()) - {"requested_by"}


def test_the_advisory_lock_key_is_a_fixed_signed_bigint():
    assert isinstance(qg.ADVISORY_LOCK_KEY, int)
    assert -(2**63) <= qg.ADVISORY_LOCK_KEY < 2**63
    assert qg.ADVISORY_LOCK_KEY.to_bytes(8, "big") == b"QUANTWKR"


def test_the_grants_module_is_standard_library_only():
    import ast

    tree = ast.parse(Path(qg.__file__).read_text(encoding="utf-8"))
    imported = {
        (node.module or "").split(".")[0] if isinstance(node, ast.ImportFrom) else alias.name.split(".")[0]
        for node in ast.walk(tree)
        if isinstance(node, (ast.Import, ast.ImportFrom))
        for alias in node.names
    }
    assert imported <= {"typing", "__future__"}, imported


def test_the_ci_script_mirrors_the_model_statuses():
    script = _script()
    assert script.DEPLOYMENT_STATUSES == qb.DEPLOYMENT_STATUSES
    assert set(script.OWNER_ONLY_COLUMNS) == qg.OWNER_ONLY
    # PR 3 contract A3: the columns the script proves the worker cannot update.
    deployments = _quant_tables()["deployments"]
    for column in script.API_ONLY_DEPLOYMENT_COLUMNS:
        assert column in deployments.c and column not in qg.DEPLOYMENT_UPDATE_COLUMNS, column
    assert script.SCHEMAS == ("quant", "public", "hunter")
