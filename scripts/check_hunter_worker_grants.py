#!/usr/bin/env python3
"""Assert the `hunter_worker` role holds exactly the grants R50 allows.

`server/db/worker_grants.py` is the single source: the Phase-2 revision
renders its GRANTs from it, and this script reads a migrated PostgreSQL
database back against it, positively and negatively:

- `USAGE` on schema `hunter` and no `CREATE`;
- for every table in `hunter` and in `public`, each table-level privilege is
  held exactly when the matrix grants it to the whole table;
- for every column of those tables, each column privilege is held exactly
  when the matrix grants it (a table-level grant covers every column);
- every sequence in either schema: `USAGE` only on the ones the matrix names,
  and `SELECT` / `UPDATE` on none;
- no default privileges name the role, so a new table stays invisible.

A table the matrix does not know is held to "nothing at all", which is the
negative half: any widening shows up as a failure line.

    DATABASE_URL=postgresql+asyncpg://... python scripts/check_hunter_worker_grants.py

Run it from the repository root (it imports `server.db.worker_grants`). Exits
non-zero, printing one line per failure, when the role is missing or any
privilege differs. CI runs it in `migration-check` after `alembic upgrade head`.
"""

from __future__ import annotations

import asyncio
import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from server.db import worker_grants as wg  # noqa: E402

SCHEMAS = (wg.SCHEMA, "public")


def _dsn() -> str:
    url = os.environ.get("DATABASE_URL", "").strip()
    if not url:
        raise SystemExit("DATABASE_URL must be set")
    scheme, sep, rest = url.partition("://")
    if not sep or not scheme.startswith(("postgres", "postgresql")):
        raise SystemExit("DATABASE_URL must be a PostgreSQL URL")
    return f"postgresql://{rest}"


async def check(conn, role: str = wg.ROLE) -> list[str]:
    failures: list[str] = []
    if not await conn.fetchval("SELECT 1 FROM pg_roles WHERE rolname = $1", role):
        return [f"role {role} does not exist"]

    usage = await conn.fetchval("SELECT has_schema_privilege($1, $2, 'USAGE')", role, wg.SCHEMA)
    create = await conn.fetchval("SELECT has_schema_privilege($1, $2, 'CREATE')", role, wg.SCHEMA)
    if not usage:
        failures.append(f"schema {wg.SCHEMA}: USAGE expected, not held")
    if create:
        failures.append(f"schema {wg.SCHEMA}: CREATE held, must not be")

    tables = await conn.fetch(
        "SELECT table_schema, table_name FROM information_schema.tables"
        " WHERE table_schema = ANY($1::text[]) AND table_type = 'BASE TABLE'"
        " ORDER BY table_schema, table_name",
        list(SCHEMAS),
    )
    seen = {(row["table_schema"], row["table_name"]) for row in tables}
    for table in sorted(wg.HUNTER_GRANTS):
        if (wg.SCHEMA, table) not in seen:
            failures.append(f"{wg.SCHEMA}.{table}: granted by the matrix but missing from the database")
    for table in sorted(wg.PUBLIC_GRANTS):
        if ("public", table) not in seen:
            failures.append(f"public.{table}: granted by the matrix but missing from the database")

    for row in tables:
        schema, table = row["table_schema"], row["table_name"]
        qualified = f'"{schema}"."{table}"'
        expected = wg.expected_table_privileges(schema, table)
        for privilege in wg.TABLE_PRIVILEGES:
            held = await conn.fetchval("SELECT has_table_privilege($1, $2, $3)", role, qualified, privilege)
            if held != (privilege in expected):
                failures.append(
                    f"{schema}.{table}: table {privilege} {'held' if held else 'missing'},"
                    f" expected {'granted' if privilege in expected else 'none'}"
                )
        columns = await conn.fetch(
            "SELECT column_name FROM information_schema.columns"
            " WHERE table_schema = $1 AND table_name = $2 ORDER BY ordinal_position",
            schema,
            table,
        )
        names = {column["column_name"] for column in columns}
        for privileges in (wg.HUNTER_GRANTS if schema == wg.SCHEMA else wg.PUBLIC_GRANTS).get(table, {}).values():
            for name in sorted(set(privileges or ()) - names):
                failures.append(f"{schema}.{table}.{name}: named by the matrix but not a column")
        for column in columns:
            name = column["column_name"]
            expected_columns = wg.expected_column_privileges(schema, table, name)
            for privilege in wg.COLUMN_PRIVILEGES:
                held = await conn.fetchval(
                    "SELECT has_column_privilege($1, $2, $3, $4)", role, qualified, name, privilege
                )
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
        allowed = set(wg.SEQUENCE_GRANTS.get(sequence, ())) if schema == wg.SCHEMA else set()
        for privilege in ("USAGE", "SELECT", "UPDATE"):
            held = await conn.fetchval(
                "SELECT has_sequence_privilege($1, $2, $3)", role, f'"{schema}"."{sequence}"', privilege
            )
            if held != (privilege in allowed):
                failures.append(
                    f"{schema}.{sequence}: sequence {privilege} {'held' if held else 'missing'},"
                    f" expected {'granted' if privilege in allowed else 'none'}"
                )
    known = {row["sequence_name"] for row in sequences if row["sequence_schema"] == wg.SCHEMA}
    for sequence in sorted(set(wg.SEQUENCE_GRANTS) - known):
        failures.append(f"{wg.SCHEMA}.{sequence}: granted by the matrix but missing from the database")

    defaults = await conn.fetchval(
        "SELECT count(*) FROM pg_default_acl d, aclexplode(d.defaclacl) a"
        " JOIN pg_roles r ON r.oid = a.grantee WHERE r.rolname = $1",
        role,
    )
    if defaults:
        failures.append(f"default privileges name {role} ({defaults} entries); there must be none")

    failures.extend(await _check_guards(conn, role))
    return failures


async def _check_guards(conn, role: str) -> list[str]:
    """The triggers that confine the worker's values exist, fire, and are out of its reach."""
    failures: list[str] = []
    attributes = await conn.fetchrow(
        "SELECT rolsuper, rolcreaterole, rolbypassrls, rolreplication FROM pg_roles WHERE rolname = $1", role
    )
    if attributes and (
        attributes["rolsuper"] or attributes["rolcreaterole"] or attributes["rolbypassrls"] or attributes["rolreplication"]
    ):
        failures.append(f"{role} is a superuser, or can create roles, bypass row security or replicate; the guards would not bind it")
    # The triggers bind `current_user = hunter_worker`. A role the worker can SET ROLE to (a membership, inherited
    # or not) would make `current_user` something else and switch them off, whatever the privilege checks above say.
    memberships = await conn.fetch(
        "SELECT g.rolname FROM pg_auth_members m JOIN pg_roles g ON g.oid = m.roleid "
        "JOIN pg_roles r ON r.oid = m.member WHERE r.rolname = $1",
        role,
    )
    if memberships:
        names = ", ".join(sorted(row["rolname"] for row in memberships))
        failures.append(f"{role} is a member of {names}: SET ROLE would step outside the guards; it must have no memberships")
    # An operator or object the worker can create next to the catalog could shadow the operators a guard uses.
    for schema in ("public", wg.SCHEMA):
        if await conn.fetchval("SELECT has_schema_privilege($1, $2, 'CREATE')", role, schema):
            failures.append(f"{role} can CREATE in schema {schema}: it could shadow what a guard calls")
    if await conn.fetchval("SELECT has_database_privilege($1, current_database(), 'CREATE')", role):
        failures.append(f"{role} can CREATE schemas in this database: it could shadow what a guard calls")
    for (table, trigger), (function, event) in sorted(wg.GUARD_TRIGGERS.items()):
        row = await conn.fetchrow(
            "SELECT t.tgenabled::text AS tgenabled, p.proname, p.prosecdef, pg_get_userbyid(p.proowner) AS function_owner,"
            "       pg_get_userbyid(c.relowner) AS table_owner, (t.tgtype & 2) <> 0 AS before_row,"
            "       (t.tgtype & 1) <> 0 AS for_row, (t.tgtype & 4) <> 0 AS on_insert, (t.tgtype & 16) <> 0 AS on_update,"
            "       coalesce(p.proconfig, ARRAY[]::text[]) AS config"
            "  FROM pg_trigger t"
            "  JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace"
            "  JOIN pg_proc p ON p.oid = t.tgfoid"
            " WHERE n.nspname = $1 AND c.relname = $2 AND t.tgname = $3 AND NOT t.tgisinternal",
            wg.SCHEMA, table, trigger,
        )
        label = f"{wg.SCHEMA}.{table} trigger {trigger}"
        if row is None:
            failures.append(f"{label}: missing - the worker's values are not confined")
            continue
        if row["tgenabled"] not in ("O", "A"):
            failures.append(f"{label}: disabled")
        if row["proname"] != function:
            failures.append(f"{label}: runs {row['proname']}, expected {function}")
        if row["prosecdef"]:
            failures.append(f"{label}: the function is SECURITY DEFINER, so current_user would not be the worker")
        fires = row["on_insert"] if event == "INSERT" else row["on_update"]
        if not (row["before_row"] and row["for_row"] and fires):
            failures.append(f"{label}: must be BEFORE {event} FOR EACH ROW")
        if "search_path=pg_catalog, pg_temp" not in row["config"]:
            failures.append(f"{label}: the function does not pin search_path = pg_catalog, pg_temp")
        if role in (row["function_owner"], row["table_owner"]):
            failures.append(f"{label}: {role} owns the table or the function and could drop the guard")
    return failures


async def main() -> int:
    import asyncpg

    conn = await asyncpg.connect(_dsn())
    try:
        failures = await check(conn)
    finally:
        await conn.close()
    for line in failures:
        print(f"::error::{line}" if os.environ.get("GITHUB_ACTIONS") else f"FAIL {line}")
    if failures:
        print(f"{len(failures)} privilege(s) differ from server/db/worker_grants.py")
        return 1
    print(f"{wg.ROLE}: privileges match server/db/worker_grants.py")
    return 0


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
