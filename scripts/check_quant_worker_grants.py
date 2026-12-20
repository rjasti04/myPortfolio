#!/usr/bin/env python3
"""Assert the `quant_worker` role holds exactly the grants R2 allows, and prove
the guard triggers and the single-worker lock behave (R2, R5).

`server/db/quant_worker_grants.py` is the single source: revision
`c5d6e7f8a9b0` renders its GRANTs from it (and `d6e7f8a9b0c1` those on
`instruments`), and this script reads a migrated PostgreSQL database back
against it, positively and negatively:

- `USAGE` on schema `quant`, none on `hunter`, and `CREATE` nowhere - not in
  `quant`, `public` or `hunter`, and not on the database;
- for every table in `quant`, `public` and `hunter`, each table-level
  privilege is held exactly when the matrix grants it to the whole table, and
  each column privilege exactly when the matrix grants it (a table-level grant
  covers every column). `public` and `hunter` are held to "nothing at all";
- no sequence privilege in any of the three schemas (no Quant key is serial);
- no default privileges name the role, so a new table stays invisible;
- the activation label, its run and its override reason
  (`deployments.activation_label`, `activation_backtest_run_id`, PR 3
  contract A3; `activation_reason`, R141) are not the worker's to update;
- the role is no superuser, has no memberships, and every guard and integrity
  trigger exists, is enabled, is BEFORE ... FOR EACH ROW on exactly its
  events, is not SECURITY DEFINER, pins `search_path = pg_catalog, pg_temp`
  and is not owned by it.

Then behaviour, inside one transaction that is always rolled back: as the
connecting (admin) role it seeds a deployment, a version and the owner's rows,
then - each attempt under its own SAVEPOINT, after `SET LOCAL ROLE
quant_worker` - proves the worker can pause a deployment, engage the kill
switch, raise and bump its own alerts, queue a job and upsert an instrument
(R80), and cannot set any other status, release the kill switch, write
limits, budgets, versions or pre-registrations, acknowledge an alert, raise an
alert as the API or bump one of the API's, queue a job naming `requested_by`,
decide a risk event, set a deployment's activation label or run, re-key an
instrument, DELETE anything, or read `public` or `hunter`. It also proves, for the admin
role itself, that a pre-registration is write-once, a version's params and
universe provenance never change, `offline_trials` never falls, `hindsight_selected` never clears, and a
pre-registered version cannot be deleted, directly or by deleting its
deployment. Last, R5's
PostgreSQL path: two connections race for `pg_try_advisory_lock` on
`ADVISORY_LOCK_KEY` as the worker role; exactly one wins.

    DATABASE_URL=postgresql+asyncpg://... python scripts/check_quant_worker_grants.py

Run it from the repository root (it imports `server.db.quant_worker_grants`)
as a role that may `SET ROLE quant_worker` (a superuser in CI). Exits non-zero,
printing one line per failure, when the role is missing or anything differs.
CI runs it in `migration-check` after `alembic upgrade head`.
"""

from __future__ import annotations

import asyncio
import os
import sys
import uuid
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from server.db import quant_worker_grants as qg  # noqa: E402

SCHEMAS = (qg.SCHEMA, *qg.DENIED_SCHEMAS)
# Mirrors `server/models/quant/_base.py::DEPLOYMENT_STATUSES` (held equal by
# tests/backend/quant/test_quant_grants.py): importing the models would pull
# in the API's settings, which this script must not need.
DEPLOYMENT_STATUSES = ("draft", "backtested", "shadow", "paper", "paused", "stopped")
# A column each owner-only table can be "updated" to itself on: the attempt is
# refused for want of a privilege before any row is read.
OWNER_ONLY_COLUMNS = {
    "deployment_versions": "offline_trials",
    "deployment_limits": "allocated_capital",
    "deployment_risk": "stop_loss_pct",
    "global_limits": "total_capital_cap",
    "portfolio_risk_limits": "hard",
    "risk_budgets": "budget_vol",
    "capital_movements": "amount",
}
# The API's own columns on `deployments` (PR 3 contract A3): never in the
# worker's UPDATE. Held to the matrix by tests/backend/quant/test_quant_grants.py.
API_ONLY_DEPLOYMENT_COLUMNS = ("activation_label", "activation_backtest_run_id", "activation_reason")
DENIED = "42501"
# The `pg_trigger.tgtype` event bits read back for each guard (4, 8, 16, 32).
TRIGGER_EVENTS = ("INSERT", "DELETE", "UPDATE", "TRUNCATE")


def _dsn() -> str:
    url = os.environ.get("DATABASE_URL", "").strip()
    if not url:
        raise SystemExit("DATABASE_URL must be set")
    scheme, sep, rest = url.partition("://")
    if not sep or not scheme.startswith(("postgres", "postgresql")):
        raise SystemExit("DATABASE_URL must be a PostgreSQL URL")
    return f"postgresql://{rest}"


def _ident(name: str) -> str:
    return '"' + name.replace('"', '""') + '"'


async def check(conn, role: str = qg.ROLE) -> list[str]:
    failures: list[str] = []
    if not await conn.fetchval("SELECT 1 FROM pg_roles WHERE rolname = $1", role):
        return [f"role {role} does not exist"]

    if not await conn.fetchval("SELECT has_schema_privilege($1, $2, 'USAGE')", role, qg.SCHEMA):
        failures.append(f"schema {qg.SCHEMA}: USAGE expected, not held")
    # `public` keeps PostgreSQL's default USAGE for PUBLIC; what matters there is
    # that no table or column grants anything, which the walk below asserts.
    for schema in qg.DENIED_SCHEMAS:
        if schema != "public" and await conn.fetchval(
            "SELECT has_schema_privilege($1, $2, 'USAGE')", role, schema
        ):
            failures.append(f"schema {schema}: USAGE held, must not be")

    tables = await conn.fetch(
        "SELECT table_schema, table_name FROM information_schema.tables"
        " WHERE table_schema = ANY($1::text[]) AND table_type = 'BASE TABLE'"
        " ORDER BY table_schema, table_name",
        list(SCHEMAS),
    )
    seen = {(row["table_schema"], row["table_name"]) for row in tables}
    for table in sorted(qg.QUANT_GRANTS):
        if (qg.SCHEMA, table) not in seen:
            failures.append(f"{qg.SCHEMA}.{table}: granted by the matrix but missing from the database")

    table_checks = ", ".join(f"has_table_privilege($1, $2, '{p}') AS \"{p}\"" for p in qg.TABLE_PRIVILEGES)
    column_checks = ", ".join(
        f"has_column_privilege($1, $2, column_name::text, '{p}') AS \"{p}\"" for p in qg.COLUMN_PRIVILEGES
    )
    for row in tables:
        schema, table = row["table_schema"], row["table_name"]
        qualified = f"{_ident(schema)}.{_ident(table)}"
        expected = qg.expected_table_privileges(schema, table)
        held_row = await conn.fetchrow(f"SELECT {table_checks}", role, qualified)
        for privilege in qg.TABLE_PRIVILEGES:
            held = held_row[privilege]
            if held != (privilege in expected):
                failures.append(
                    f"{schema}.{table}: table {privilege} {'held' if held else 'missing'},"
                    f" expected {'granted' if privilege in expected else 'none'}"
                )
        columns = await conn.fetch(
            f"SELECT column_name, {column_checks} FROM information_schema.columns"
            " WHERE table_schema = $3 AND table_name = $4 ORDER BY ordinal_position",
            role,
            qualified,
            schema,
            table,
        )
        names = {column["column_name"] for column in columns}
        if schema == qg.SCHEMA:
            for privileges in qg.QUANT_GRANTS.get(table, {}).values():
                for name in sorted(set(privileges or ()) - names):
                    failures.append(f"{schema}.{table}.{name}: named by the matrix but not a column")
        for column in columns:
            name = column["column_name"]
            expected_columns = qg.expected_column_privileges(schema, table, name)
            for privilege in qg.COLUMN_PRIVILEGES:
                held = column[privilege]
                if held != (privilege in expected_columns):
                    failures.append(
                        f"{schema}.{table}.{name}: column {privilege} {'held' if held else 'missing'},"
                        f" expected {'granted' if privilege in expected_columns else 'none'}"
                    )

    sequences = await conn.fetch(
        "SELECT sequence_schema, sequence_name FROM information_schema.sequences"
        " WHERE sequence_schema = ANY($1::text[]) ORDER BY 1, 2",
        list(SCHEMAS),
    )
    for row in sequences:
        schema, sequence = row["sequence_schema"], row["sequence_name"]
        for privilege in ("USAGE", "SELECT", "UPDATE"):
            if await conn.fetchval(
                "SELECT has_sequence_privilege($1, $2, $3)", role, f"{_ident(schema)}.{_ident(sequence)}", privilege
            ):
                failures.append(f"{schema}.{sequence}: sequence {privilege} held, expected none")

    defaults = await conn.fetchval(
        "SELECT count(*) FROM pg_default_acl d, aclexplode(d.defaclacl) a"
        " JOIN pg_roles r ON r.oid = a.grantee WHERE r.rolname = $1",
        role,
    )
    if defaults:
        failures.append(f"default privileges name {role} ({defaults} entries); there must be none")

    # Named explicitly, on top of the walk: PR 3's additions (R80, A3).
    for column in API_ONLY_DEPLOYMENT_COLUMNS:
        if await conn.fetchval(
            "SELECT has_column_privilege($1, $2, $3, 'UPDATE')", role, f"{qg.SCHEMA}.deployments", column
        ):
            failures.append(f"{qg.SCHEMA}.deployments.{column}: the worker may UPDATE it; it is the API's")
    instruments = f"{qg.SCHEMA}.instruments"
    if (qg.SCHEMA, "instruments") in seen:
        for privilege in ("SELECT", "INSERT"):
            if not await conn.fetchval("SELECT has_table_privilege($1, $2, $3)", role, instruments, privilege):
                failures.append(f"{instruments}: table {privilege} expected, not held")
        if not await conn.fetchval(
            "SELECT has_column_privilege($1, $2, 'ticker', 'UPDATE')", role, instruments
        ):
            failures.append(f"{instruments}.ticker: column UPDATE expected, not held (the refresh upsert)")

    failures.extend(await _check_triggers(conn, role))
    return failures


async def _check_triggers(conn, role: str) -> list[str]:
    """The triggers that confine the worker's values exist, fire, and are out of its reach."""
    failures: list[str] = []
    attributes = await conn.fetchrow(
        "SELECT rolsuper, rolcreaterole, rolcreatedb, rolbypassrls, rolreplication FROM pg_roles WHERE rolname = $1",
        role,
    )
    if attributes and any(attributes[key] for key in attributes.keys()):
        failures.append(
            f"{role} is a superuser, or can create roles or databases, bypass row security or replicate;"
            " the guards would not bind it"
        )
    # The guards bind `current_user = quant_worker`. A role the worker can SET ROLE to would switch them off.
    memberships = await conn.fetch(
        "SELECT g.rolname FROM pg_auth_members m JOIN pg_roles g ON g.oid = m.roleid "
        "JOIN pg_roles r ON r.oid = m.member WHERE r.rolname = $1",
        role,
    )
    if memberships:
        names = ", ".join(sorted(row["rolname"] for row in memberships))
        failures.append(f"{role} is a member of {names}: SET ROLE would step outside the guards; it must have no memberships")
    for schema in SCHEMAS:
        if await conn.fetchval("SELECT has_schema_privilege($1, $2, 'CREATE')", role, schema):
            failures.append(f"{role} can CREATE in schema {schema}: it could shadow what a guard calls")
    if await conn.fetchval("SELECT has_database_privilege($1, current_database(), 'CREATE')", role):
        failures.append(f"{role} can CREATE schemas in this database: it could shadow what a guard calls")

    for (table, trigger), (function, events) in sorted({**qg.GUARD_TRIGGERS, **qg.INTEGRITY_TRIGGERS}.items()):
        row = await conn.fetchrow(
            "SELECT t.tgenabled::text AS tgenabled, p.proname, p.prosecdef, pg_get_userbyid(p.proowner) AS function_owner,"
            "       pg_get_userbyid(c.relowner) AS table_owner, (t.tgtype & 2) <> 0 AS before_row,"
            "       (t.tgtype & 1) <> 0 AS for_row, (t.tgtype & 4) <> 0 AS on_insert, (t.tgtype & 8) <> 0 AS on_delete,"
            "       (t.tgtype & 16) <> 0 AS on_update, (t.tgtype & 32) <> 0 AS on_truncate,"
            "       coalesce(p.proconfig, ARRAY[]::text[]) AS config"
            "  FROM pg_trigger t"
            "  JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace"
            "  JOIN pg_proc p ON p.oid = t.tgfoid"
            " WHERE n.nspname = $1 AND c.relname = $2 AND t.tgname = $3 AND NOT t.tgisinternal",
            qg.SCHEMA, table, trigger,
        )
        label = f"{qg.SCHEMA}.{table} trigger {trigger}"
        if row is None:
            failures.append(f"{label}: missing - the values written are not confined")
            continue
        if row["tgenabled"] not in ("O", "A"):
            failures.append(f"{label}: disabled")
        if row["proname"] != function:
            failures.append(f"{label}: runs {row['proname']}, expected {function}")
        if row["prosecdef"]:
            failures.append(f"{label}: the function is SECURITY DEFINER, so current_user would not be the caller")
        fires_on = {name for name in TRIGGER_EVENTS if row[f"on_{name.lower()}"]}
        if not (row["before_row"] and row["for_row"]) or fires_on != set(events):
            failures.append(
                f"{label}: must be BEFORE {qg.trigger_events(events)} FOR EACH ROW"
                f" (fires on {', '.join(sorted(fires_on)) or 'nothing'})"
            )
        if "search_path=pg_catalog, pg_temp" not in row["config"]:
            failures.append(f"{label}: the function does not pin search_path = pg_catalog, pg_temp")
        if role in (row["function_owner"], row["table_owner"]):
            failures.append(f"{label}: {role} owns the table or the function and could drop the guard")
    return failures


async def prove_behaviour(conn, role: str = qg.ROLE) -> list[str]:
    """Attempt the moves R2 allows and refuses, then roll every one of them back."""
    import asyncpg

    failures: list[str] = []
    deployment, version, snapshot = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
    outer = conn.transaction()
    await outer.start()
    try:
        await conn.execute(
            "INSERT INTO quant.deployments (id, template, name, status, mode, universe_kind, schedule)"
            " VALUES ($1, 'trend_ensemble', $2, 'paper', 'paper', 'preset', 'monthly')",
            deployment, f"grants-check-{deployment}",
        )
        await conn.execute(
            "INSERT INTO quant.deployment_versions (id, deployment_id, version, params, tickers, universe, config_hash)"
            " VALUES ($1, $2, 1, '{}'::jsonb, '[]'::jsonb, '{}'::jsonb, repeat('0', 64))",
            version, deployment,
        )
        await conn.execute(
            "INSERT INTO quant.deployment_limits (deployment_id, allocated_capital, max_order_notional,"
            " max_daily_notional, max_position_notional) VALUES ($1, 1000, 100, 200, 300)",
            deployment,
        )
        await conn.execute("INSERT INTO quant.deployment_risk (deployment_id) VALUES ($1)", deployment)
        await conn.execute("INSERT INTO quant.risk_budgets (deployment_id, budget_vol) VALUES ($1, 0.05)", deployment)
        await conn.execute(
            "INSERT INTO quant.capital_movements (id, deployment_id, kind, amount, effective_date)"
            " VALUES (gen_random_uuid(), $1, 'allocation', 1000, current_date)",
            deployment,
        )
        await conn.execute(
            "INSERT INTO quant.global_limits (id, total_capital_cap, max_order_notional, max_daily_notional,"
            " max_active_deployments) VALUES (1, 1000, 100, 200, 3) ON CONFLICT (id) DO NOTHING"
        )
        await conn.execute(
            "INSERT INTO quant.portfolio_risk_limits (limit_key, soft, hard) VALUES ('gross_exposure', 0.95, 1.0)"
            " ON CONFLICT (limit_key) DO NOTHING"
        )
        await conn.execute(
            "INSERT INTO quant.data_snapshots (id, kind, session_date, status, checksum)"
            " VALUES ($1, 'daily', current_date, 'passed', repeat('0', 64))",
            snapshot,
        )
        await conn.execute(
            "INSERT INTO quant.controls (id, kill_switch_engaged) VALUES (1, false)"
            " ON CONFLICT (id) DO UPDATE SET kill_switch_engaged = false, engaged_at = NULL,"
            " engaged_by = NULL, engaged_reason = NULL"
        )

        async def attempt(label, statement, *args, allowed, setup=(), as_worker=True, rows=None):
            savepoint = conn.transaction()
            await savepoint.start()
            try:
                for sql in setup:
                    if "$1" in sql:
                        await conn.execute(sql, deployment)
                    else:
                        await conn.execute(sql)
                if as_worker:
                    await conn.execute(f"SET LOCAL ROLE {_ident(role)}")
                status = await conn.execute(statement, *args)
            except asyncpg.PostgresError as exc:
                if allowed:
                    failures.append(f"{label}: refused ({exc.sqlstate} {exc}), must be allowed")
                elif exc.sqlstate != DENIED:
                    failures.append(f"{label}: refused with {exc.sqlstate} ({exc}), expected {DENIED}")
            else:
                if not allowed:
                    failures.append(f"{label}: allowed ({status}), must be refused")
                elif rows is not None and status.rsplit(" ", 1)[-1] != str(rows):
                    failures.append(f"{label}: touched {status}, expected {rows} row(s)")
            finally:
                await savepoint.rollback()

        by_id = "WHERE id = $1"
        # What the worker may do.
        await attempt(
            "worker pauses a paper deployment",
            "UPDATE quant.deployments SET status = 'paused', paused_at = now(), paused_by = 'worker',"
            f" pause_reason = 'grants check' {by_id}",
            deployment, allowed=True, rows=1,
        )
        await attempt(
            "worker writes a deployment's state",
            f"UPDATE quant.deployments SET state = '{{\"ramp\": 0.25}}'::jsonb {by_id}",
            deployment, allowed=True, rows=1,
        )
        await attempt(
            "worker engages the kill switch",
            "UPDATE quant.controls SET kill_switch_engaged = true, engaged_at = now(), engaged_by = 'worker',"
            " engaged_reason = 'grants check' WHERE id = 1",
            allowed=True, rows=1,
        )
        # Status: only to `paused`, only from shadow or paper, only as itself.
        for status in DEPLOYMENT_STATUSES:
            if status in ("paused", "paper"):
                continue
            await attempt(
                f"worker sets a paper deployment to {status}",
                f"UPDATE quant.deployments SET status = '{status}' {by_id}",
                deployment, allowed=False,
            )
        await attempt(
            "worker resumes a paused deployment",
            f"UPDATE quant.deployments SET status = 'paper', paused_at = NULL, paused_by = NULL {by_id}",
            deployment, allowed=False,
            setup=("UPDATE quant.deployments SET status = 'paused', paused_at = now(), paused_by = 'owner' WHERE id = $1",),
        )
        await attempt(
            "worker pauses a draft deployment",
            f"UPDATE quant.deployments SET status = 'paused', paused_at = now(), paused_by = 'worker' {by_id}",
            deployment, allowed=False,
            setup=("UPDATE quant.deployments SET status = 'draft' WHERE id = $1",),
        )
        await attempt(
            "worker pauses in the owner's name",
            f"UPDATE quant.deployments SET status = 'paused', paused_at = now(), paused_by = 'owner' {by_id}",
            deployment, allowed=False,
        )
        await attempt(
            "worker changes the active version",
            f"UPDATE quant.deployments SET active_version = 1 {by_id}",
            deployment, allowed=False,
        )
        # The kill switch: never released, never rewritten.
        engaged = (
            "UPDATE quant.controls SET kill_switch_engaged = true, engaged_at = now(), engaged_by = 'owner',"
            " engaged_reason = 'owner drill' WHERE id = 1",
        )
        await attempt(
            "worker releases the kill switch",
            "UPDATE quant.controls SET kill_switch_engaged = false WHERE id = 1",
            allowed=False, setup=engaged,
        )
        await attempt(
            "worker rewrites an engagement",
            "UPDATE quant.controls SET engaged_reason = 'not me' WHERE id = 1",
            allowed=False, setup=engaged,
        )
        await attempt(
            "worker stamps a release",
            "UPDATE quant.controls SET released_at = now() WHERE id = 1",
            allowed=False, setup=engaged,
        )
        # R110: the arming columns are the API's - refused by the grant, and by the guard
        # even with a (rolled-back) grant that would let the statement through.
        await attempt(
            "worker arms paper trading",
            "UPDATE quant.controls SET api_paper_armed = true, api_armed_at = now() WHERE id = 1",
            allowed=False,
        )
        await attempt(
            "worker arms paper trading through a widened grant",
            "UPDATE quant.controls SET api_paper_armed = true, api_armed_at = now() WHERE id = 1",
            allowed=False,
            setup=(f"GRANT UPDATE (api_paper_armed, api_armed_at) ON quant.controls TO {_ident(role)}",),
        )
        await attempt(
            "worker engages in the owner's name",
            "UPDATE quant.controls SET kill_switch_engaged = true, engaged_at = now(), engaged_by = 'owner' WHERE id = 1",
            allowed=False,
        )
        # Limits, budgets, versions, pre-registrations and capital: the owner's.
        for table, column in sorted(OWNER_ONLY_COLUMNS.items()):
            await attempt(f"worker updates {table}", f"UPDATE quant.{table} SET {column} = {column}", allowed=False)
            await attempt(f"worker inserts into {table}", f"INSERT INTO quant.{table} DEFAULT VALUES", allowed=False)
        await attempt(
            "worker writes a pre-registration",
            "UPDATE quant.deployment_versions SET preregistration = '{\"hypothesis\": \"worker\"}'::jsonb,"
            " preregistered_at = now() WHERE id = $1",
            version, allowed=False,
        )
        # The owner's answers on the worker's own rows.
        await attempt(
            "worker inserts an acknowledged alert",
            "INSERT INTO quant.alerts (id, incident_key, severity, kind, source, title, acknowledged_at)"
            " VALUES (gen_random_uuid(), 'worker:grants-check-ack', 'P1', 'drill', 'worker', 'drill', now())",
            allowed=False,
        )
        await attempt(
            "worker acknowledges an alert",
            "UPDATE quant.alerts SET acknowledged_at = now()",
            allowed=False,
        )
        # Alerts: its own only (the alert guard), never the API's.
        own_alert = (
            "INSERT INTO quant.alerts (id, incident_key, severity, kind, source, title)"
            " VALUES (gen_random_uuid(), 'worker:grants-check', 'P2', 'drill', 'worker', 'drill')",
        )
        api_alert = (
            "INSERT INTO quant.alerts (id, incident_key, severity, kind, source, title)"
            " VALUES (gen_random_uuid(), 'grants-check-api', 'P2', 'drill', 'api', 'drill')",
        )
        await attempt(
            "worker raises an alert as itself",
            "INSERT INTO quant.alerts (id, incident_key, severity, kind, source, title)"
            " VALUES (gen_random_uuid(), 'worker:grants-check-raise', 'P2', 'drill', 'worker', 'drill')",
            allowed=True, rows=1,
        )
        await attempt(
            "worker raises an alert outside the worker: key namespace",
            "INSERT INTO quant.alerts (id, incident_key, severity, kind, source, title)"
            " VALUES (gen_random_uuid(), 'grants-check', 'P2', 'drill', 'worker', 'drill')",
            allowed=False,
        )
        await attempt(
            "worker raises an alert as the API",
            "INSERT INTO quant.alerts (id, incident_key, severity, kind, source, title)"
            " VALUES (gen_random_uuid(), 'grants-check', 'P2', 'drill', 'api', 'drill')",
            allowed=False,
        )
        await attempt(
            "worker bumps its own alert",
            "UPDATE quant.alerts SET occurrences = occurrences + 1, last_seen_at = now()"
            " WHERE incident_key = 'worker:grants-check'",
            allowed=True, rows=1, setup=own_alert,
        )
        await attempt(
            "worker bumps an API alert",
            "UPDATE quant.alerts SET occurrences = occurrences + 1, last_seen_at = now()"
            " WHERE incident_key = 'grants-check-api'",
            allowed=False, setup=api_alert,
        )
        # Jobs: it queues its own, never in an account's name.
        await attempt(
            "worker queues a job",
            "INSERT INTO quant.jobs (id, kind, priority, status, attempts)"
            " VALUES (gen_random_uuid(), 'monitoring', 60, 'queued', 0)",
            allowed=True, rows=1,
        )
        await attempt(
            "worker queues a job naming requested_by",
            "INSERT INTO quant.jobs (id, kind, priority, status, attempts, requested_by)"
            " VALUES (gen_random_uuid(), 'monitoring', 60, 'queued', 0, NULL)",
            allowed=False,
        )
        await attempt(
            "worker decides a risk event",
            "INSERT INTO quant.risk_events (id, scope, kind, decision, decided_at)"
            " VALUES (gen_random_uuid(), 'allocation', 'reallocation_proposed', 'applied', now())",
            allowed=False,
        )
        # The instrument reference (R80): the refresh upsert and PR 4's Alpaca
        # check, never the key; the activation label is the API's (A3).
        upsert = (
            "INSERT INTO quant.instruments (permaticker, ticker, table_name, is_delisted, sessions, snapshot_id)"
            " VALUES (-1, 'QWGRANTS', 'SEP', false, 0, $1) ON CONFLICT (permaticker) DO UPDATE SET"
            " ticker = EXCLUDED.ticker, is_delisted = EXCLUDED.is_delisted, sessions = EXCLUDED.sessions,"
            " snapshot_id = EXCLUDED.snapshot_id, updated_at = now()"
        )
        listed = (
            "INSERT INTO quant.instruments (permaticker, ticker, table_name, snapshot_id)"
            f" VALUES (-1, 'QWOLD', 'SEP', '{snapshot}')",
        )
        await attempt("worker inserts an instrument", upsert, snapshot, allowed=True, rows=1)
        await attempt("worker refreshes an instrument", upsert, snapshot, allowed=True, rows=1, setup=listed)
        await attempt(
            "worker records an Alpaca check",
            "UPDATE quant.instruments SET alpaca_tradable = true, alpaca_fractionable = false,"
            " alpaca_checked_at = now(), updated_at = now() WHERE permaticker = -1",
            allowed=True, rows=1, setup=listed,
        )
        await attempt(
            "worker re-keys an instrument",
            "UPDATE quant.instruments SET permaticker = -2 WHERE permaticker = -1",
            allowed=False, setup=listed,
        )
        await attempt(
            "worker sets a deployment's activation label",
            f"UPDATE quant.deployments SET activation_label = 'validated' {by_id}",
            deployment, allowed=False,
        )
        await attempt(
            "worker sets a deployment's activation run",
            f"UPDATE quant.deployments SET activation_backtest_run_id = NULL {by_id}",
            deployment, allowed=False,
        )
        # DELETE nothing; read nothing outside `quant`.
        for row in await conn.fetch(
            "SELECT table_schema, table_name FROM information_schema.tables"
            " WHERE table_schema = ANY($1::text[]) AND table_type = 'BASE TABLE' ORDER BY 1, 2",
            list(SCHEMAS),
        ):
            schema, table = row["table_schema"], row["table_name"]
            qualified = f"{_ident(schema)}.{_ident(table)}"
            if schema == qg.SCHEMA:
                await attempt(f"worker deletes from {schema}.{table}", f"DELETE FROM {qualified}", allowed=False)
            else:
                await attempt(f"worker reads {schema}.{table}", f"SELECT 1 FROM {qualified} LIMIT 1", allowed=False)

        # Write-once and immutable for every role: the admin connection itself.
        preregister = (
            "UPDATE quant.deployment_versions SET preregistration = '{\"hypothesis\": \"one\"}'::jsonb,"
            " preregistered_at = now() WHERE id = $1"
        )
        await attempt("owner pre-registers once", preregister, version, allowed=True, as_worker=False, rows=1)
        set_once = (preregister.replace("$1", f"'{version}'"),)
        await attempt(
            "owner rewrites a pre-registration",
            "UPDATE quant.deployment_versions SET preregistration = '{\"hypothesis\": \"two\"}'::jsonb WHERE id = $1",
            version, allowed=False, as_worker=False, setup=set_once,
        )
        await attempt(
            "owner clears a pre-registration",
            "UPDATE quant.deployment_versions SET preregistration = NULL, preregistered_at = NULL WHERE id = $1",
            version, allowed=False, as_worker=False, setup=set_once,
        )
        await attempt(
            "owner edits a version's params",
            "UPDATE quant.deployment_versions SET params = '{\"lookback\": 1}'::jsonb WHERE id = $1",
            version, allowed=False, as_worker=False,
        )
        # R137 (b1c2d3e4f5a7): where a derived list came from is as immutable as the list.
        await attempt(
            "owner rewrites a version's universe provenance",
            "UPDATE quant.deployment_versions SET universe_provenance = '{\"preset\": \"other\"}'::jsonb"
            " WHERE id = $1",
            version, allowed=False, as_worker=False,
        )
        # Research integrity, for every role: trials never fall, hindsight never clears,
        # and a pre-registered version is kept - its deployment's cascade included.
        by_version = f"WHERE id = '{version}'"
        await attempt(
            "owner raises offline_trials",
            "UPDATE quant.deployment_versions SET offline_trials = 4 WHERE id = $1",
            version, allowed=True, as_worker=False, rows=1,
            setup=(f"UPDATE quant.deployment_versions SET offline_trials = 3 {by_version}",),
        )
        await attempt(
            "owner lowers offline_trials",
            "UPDATE quant.deployment_versions SET offline_trials = 2 WHERE id = $1",
            version, allowed=False, as_worker=False,
            setup=(f"UPDATE quant.deployment_versions SET offline_trials = 3 {by_version}",),
        )
        await attempt(
            "owner sets hindsight_selected",
            "UPDATE quant.deployment_versions SET hindsight_selected = true WHERE id = $1",
            version, allowed=True, as_worker=False, rows=1,
        )
        await attempt(
            "owner clears hindsight_selected",
            "UPDATE quant.deployment_versions SET hindsight_selected = false WHERE id = $1",
            version, allowed=False, as_worker=False,
            setup=(f"UPDATE quant.deployment_versions SET hindsight_selected = true {by_version}",),
        )
        await attempt(
            "owner deletes a version that was never pre-registered",
            "DELETE FROM quant.deployment_versions WHERE id = $1",
            version, allowed=True, as_worker=False, rows=1,
        )
        await attempt(
            "owner deletes a pre-registered version",
            "DELETE FROM quant.deployment_versions WHERE id = $1",
            version, allowed=False, as_worker=False, setup=set_once,
        )
        await attempt(
            "owner deletes the deployment of a pre-registered version (cascade)",
            "DELETE FROM quant.deployments WHERE id = $1",
            deployment, allowed=False, as_worker=False, setup=set_once,
        )
    finally:
        await outer.rollback()
    return failures


async def prove_single_worker(dsn: str, role: str = qg.ROLE) -> list[str]:
    """R5: of two connections taking the advisory lock as the worker, one wins."""
    import asyncpg

    failures: list[str] = []
    first, second = await asyncpg.connect(dsn), await asyncpg.connect(dsn)
    try:
        for conn in (first, second):
            await conn.execute(f"SET ROLE {_ident(role)}")
        if not await first.fetchval("SELECT pg_try_advisory_lock($1::bigint)", qg.ADVISORY_LOCK_KEY):
            failures.append("advisory lock: the first worker did not get it (is a worker already running?)")
        if await second.fetchval("SELECT pg_try_advisory_lock($1::bigint)", qg.ADVISORY_LOCK_KEY):
            failures.append("advisory lock: a second worker got it too - R5 would not hold")
            await second.fetchval("SELECT pg_advisory_unlock($1::bigint)", qg.ADVISORY_LOCK_KEY)
        await first.fetchval("SELECT pg_advisory_unlock($1::bigint)", qg.ADVISORY_LOCK_KEY)
        if not await second.fetchval("SELECT pg_try_advisory_lock($1::bigint)", qg.ADVISORY_LOCK_KEY):
            failures.append("advisory lock: still held after the first worker released it")
        else:
            await second.fetchval("SELECT pg_advisory_unlock($1::bigint)", qg.ADVISORY_LOCK_KEY)
    finally:
        await first.close()
        await second.close()
    return failures


async def main() -> int:
    import asyncpg

    dsn = _dsn()
    conn = await asyncpg.connect(dsn)
    try:
        failures = await check(conn)
        # With no role there is nothing to prove; the one line says why.
        role_exists = failures != [f"role {qg.ROLE} does not exist"]
        if role_exists:
            failures.extend(await prove_behaviour(conn))
    finally:
        await conn.close()
    if role_exists:
        failures.extend(await prove_single_worker(dsn))
    for line in failures:
        print(f"::error::{line}" if os.environ.get("GITHUB_ACTIONS") else f"FAIL {line}")
    if failures:
        print(f"{len(failures)} check(s) differ from server/db/quant_worker_grants.py")
        return 1
    print(f"{qg.ROLE}: privileges and guards match server/db/quant_worker_grants.py")
    return 0


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
