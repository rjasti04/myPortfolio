"""What the `quant_worker` database role may touch (R2, ADR-035).

The single source for the grants: revision `c5d6e7f8a9b0` renders its GRANT
and REVOKE statements from these constants (and `d6e7f8a9b0c1` those for
`instruments`), `tests/backend/quant/
test_quant_grants.py` holds them against the models, and
`scripts/check_quant_worker_grants.py` asserts them - and proves the guard
triggers' behaviour - against a migrated PostgreSQL database in CI.

The worker computes signals, runs research and drives the paper broker. It
gets USAGE on `quant` and nothing on `public` or `hunter`: no account data,
no Hunter row, no CREATE anywhere. Inside `quant`:

- **Read only** - everything the owner sets: `deployment_versions` (params,
  tickers and the write-once pre-registration), `deployment_limits`,
  `deployment_risk`, `global_limits`, `portfolio_risk_limits`, `risk_budgets`
  and `capital_movements`. The worker proposes a re-allocation as a
  `risk_events` row; the API applies it on the owner's confirmation (R61
  amendment: moving capital into a deployment raises its risk, which §14
  reserves to the owner).
- **`deployments`** - SELECT, and UPDATE on `status`, the pause columns,
  `state` and `updated_at`. A trigger lets `status` move only to `paused`,
  and only from `shadow` or `paper`. The activation label and the run it
  rests on (`activation_label`, `activation_backtest_run_id`) are the API's.
- **`controls`** - SELECT, and UPDATE on the engage columns. A trigger lets
  the kill switch go false -> true and never back; the release columns are
  not granted at all, and neither are the API's arming columns
  (`api_paper_armed`, `api_armed_at`), which the trigger refuses as well
  (revision `a0b1c2d3e4f5`), so a widened grant could not arm the worker.
- **Append-only** (SELECT + INSERT): `data_snapshots`, `holdout_runs` (one
  run per version, so no re-roll), `target_portfolios`, `order_allocations`,
  `fills`, `fill_allocations`, `kill_stats`, `events`; `risk_events` with a
  column-limited INSERT that leaves out the owner's decision columns.
- **Append and advance** (SELECT + INSERT + column UPDATE): `jobs` (claim,
  progress, result; the INSERT leaves out `requested_by`, the owner's),
  `worker_heartbeats` (the per-minute upsert), `instruments` (the listing
  upsert after each passed snapshot, and PR 4's Alpaca check; every column
  but the key), `backtest_runs`
  (results), `orders` (broker state), `virtual_positions` and
  `position_risk_state` (the sub-ledger), `deployment_nav_daily` and
  `account_nav_daily` (a recompute after reconciliation), and `alerts`
  (raise and bump an open incident; the email and acknowledgement columns
  are the API's and the owner's, and a trigger holds the worker to rows
  whose `source` is 'worker').

No column that names an account (`created_by`, `updated_by`, `requested_by`,
`decided_by`, `acknowledged_by`, `released_by`) is in any INSERT or UPDATE
the worker holds; it reads them only through a table-level SELECT.

Never DELETE, TRUNCATE, REFERENCES or TRIGGER on anything. No key is serial,
so there is no sequence to grant. `FORBIDDEN` is empty - nothing in `quant`
is secret from the worker - but every table must still be in exactly one of
the two sets, so a new table forces a decision; with no default privileges
it stays invisible until then.

Standard library only: the revision, the worker and the CI script import it.

Changing a constant here after the revision has run anywhere changes nothing
there - a migration that has already run does not run again. A later change
to the matrix needs a new revision that grants or revokes the difference.
That revision's tables go in `GRANTED_LATER`: `c5d6e7f8a9b0` still renders
`grant_statements()` from this module on a fresh database, before any later
table exists, so the default rendering leaves them out and each later
revision renders its own with `table_grant_statements`.
"""

from typing import Optional

ROLE = "quant_worker"
SCHEMA = "quant"
# The schemas the role must hold nothing in (R2). The CI script walks every
# table and column in each and expects no privilege at all.
DENIED_SCHEMAS = ("public", "hunter")

# `pg_try_advisory_lock` key for "one worker at a time" (R5, C3): the ASCII
# bytes of "QUANTWKR" as a signed 64-bit integer, so it cannot collide with a
# small hand-picked key elsewhere. The worker takes it at start-up on its own
# connection and exits if it is held.
ADVISORY_LOCK_KEY = 0x5155414E54574B52

# The whole table, as opposed to a column list.
ALL_COLUMNS: Optional[tuple[str, ...]] = None

# `updated_at` is in every column-level UPDATE list of a table that has it:
# the models' `onupdate` sets it on every UPDATE SQLAlchemy emits, Core
# statements included, so an UPDATE grant without it would refuse every write.
DEPLOYMENT_UPDATE_COLUMNS = ("status", "paused_at", "paused_by", "pause_reason", "state", "updated_at")
CONTROLS_UPDATE_COLUMNS = ("kill_switch_engaged", "engaged_at", "engaged_by", "engaged_reason", "updated_at")
JOB_UPDATE_COLUMNS = (
    "status", "claimed_by", "claimed_at", "started_at", "finished_at", "attempts", "progress",
    "result", "error", "updated_at",
)
# Everything but `requested_by`, the owner's account (`jobs.enqueue` names it
# only when set, which the worker never does).
JOB_INSERT_COLUMNS = (
    "id", "kind", "priority", "status", "payload", "result", "error", "dedupe_key", "deployment_id",
    "claimed_by", "claimed_at", "started_at", "finished_at", "attempts", "progress", "created_at",
    "updated_at",
)
# The upsert's DO UPDATE set; `worker_id` is the conflict key and stays put.
HEARTBEAT_UPDATE_COLUMNS = ("beat_at", "started_at", "pid", "code_version", "current_job_id", "state")
# Every column but the key `permaticker` and `created_at`: the snapshot
# refresh rewrites the listing facts, and PR 4's broker client the Alpaca ones.
INSTRUMENT_UPDATE_COLUMNS = (
    "ticker", "table_name", "category", "exchange", "sector", "industry", "is_delisted", "first_price_date",
    "last_price_date", "sessions", "median_dollar_volume", "snapshot_id", "alpaca_tradable",
    "alpaca_fractionable", "alpaca_checked_at", "updated_at",
)
BACKTEST_UPDATE_COLUMNS = (
    "status", "start_date", "end_date", "metrics", "weekly_series", "diagnostics", "sensitivity",
    "gate_results", "verdict", "error", "finished_at", "updated_at",
)
ORDER_UPDATE_COLUMNS = (
    "broker_order_id", "status", "filled_quantity", "avg_fill_price", "submitted_at", "last_checked_at",
    "lookup_attempts", "broker_status_raw", "reject_reason", "updated_at",
)
VIRTUAL_POSITION_UPDATE_COLUMNS = ("symbol", "quantity", "avg_cost", "cost_basis", "updated_at")
POSITION_RISK_UPDATE_COLUMNS = (
    "entry_price", "high_water_price", "stop_price", "trailing_stop_price", "entered_on", "last_stop_on",
    "cooldown_until", "split_factor", "updated_at",
)
DEPLOYMENT_NAV_UPDATE_COLUMNS = (
    "nav", "cash", "gross_exposure", "daily_return", "drawdown", "ex_ante_vol", "risk_scale",
    "risk_budget_use", "detail", "updated_at",
)
ACCOUNT_NAV_UPDATE_COLUMNS = (
    "equity", "cash", "gross_exposure", "broker_equity", "daily_return", "drawdown", "realised_vol_20d",
    "detail", "updated_at",
)
# Everything but the owner's decision (`decision`, `decided_at`, `decided_by`).
RISK_EVENT_INSERT_COLUMNS = (
    "id", "deployment_id", "scope", "kind", "action", "detail", "cycle_id", "session_date", "occurred_at",
    "created_at",
)
# Everything but the API's email bookkeeping and the owner's acknowledgement.
ALERT_INSERT_COLUMNS = (
    "id", "incident_key", "severity", "kind", "source", "deployment_id", "title", "detail",
    "first_seen_at", "last_seen_at", "occurrences", "created_at", "updated_at",
)
ALERT_UPDATE_COLUMNS = ("detail", "last_seen_at", "occurrences", "updated_at")

_READ = {"SELECT": ALL_COLUMNS}
_APPEND = {"SELECT": ALL_COLUMNS, "INSERT": ALL_COLUMNS}


def _advance(columns: tuple[str, ...]) -> dict[str, Optional[tuple[str, ...]]]:
    return {"SELECT": ALL_COLUMNS, "INSERT": ALL_COLUMNS, "UPDATE": columns}


# table -> privilege -> ALL_COLUMNS or the columns it is limited to.
QUANT_GRANTS: dict[str, dict[str, Optional[tuple[str, ...]]]] = {
    # The owner's: read only.
    "deployment_versions": dict(_READ),
    "deployment_limits": dict(_READ),
    "deployment_risk": dict(_READ),
    "global_limits": dict(_READ),
    "portfolio_risk_limits": dict(_READ),
    "risk_budgets": dict(_READ),
    "capital_movements": dict(_READ),
    # Pause only, engage only (and the triggers below).
    "deployments": {"SELECT": ALL_COLUMNS, "UPDATE": DEPLOYMENT_UPDATE_COLUMNS},
    "controls": {"SELECT": ALL_COLUMNS, "UPDATE": CONTROLS_UPDATE_COLUMNS},
    # Append-only.
    "data_snapshots": dict(_APPEND),
    "holdout_runs": dict(_APPEND),
    "target_portfolios": dict(_APPEND),
    "order_allocations": dict(_APPEND),
    "fills": dict(_APPEND),
    "fill_allocations": dict(_APPEND),
    "kill_stats": dict(_APPEND),
    "events": dict(_APPEND),
    "risk_events": {"SELECT": ALL_COLUMNS, "INSERT": RISK_EVENT_INSERT_COLUMNS},
    # Append and advance.
    "jobs": {"SELECT": ALL_COLUMNS, "INSERT": JOB_INSERT_COLUMNS, "UPDATE": JOB_UPDATE_COLUMNS},
    "worker_heartbeats": _advance(HEARTBEAT_UPDATE_COLUMNS),
    "instruments": _advance(INSTRUMENT_UPDATE_COLUMNS),
    "backtest_runs": _advance(BACKTEST_UPDATE_COLUMNS),
    "orders": _advance(ORDER_UPDATE_COLUMNS),
    "virtual_positions": _advance(VIRTUAL_POSITION_UPDATE_COLUMNS),
    "position_risk_state": _advance(POSITION_RISK_UPDATE_COLUMNS),
    "deployment_nav_daily": _advance(DEPLOYMENT_NAV_UPDATE_COLUMNS),
    "account_nav_daily": _advance(ACCOUNT_NAV_UPDATE_COLUMNS),
    "alerts": {"SELECT": ALL_COLUMNS, "INSERT": ALERT_INSERT_COLUMNS, "UPDATE": ALERT_UPDATE_COLUMNS},
}

# The tables whose rows the owner alone writes (R2: "cannot write limits,
# budgets, versions or pre-registrations"). The CI script proves each refuses
# the worker's INSERT and UPDATE.
OWNER_ONLY = frozenset({
    "deployment_versions", "deployment_limits", "deployment_risk", "global_limits",
    "portfolio_risk_limits", "risk_budgets", "capital_movements",
})

GRANTED = frozenset(QUANT_GRANTS)
FORBIDDEN: frozenset[str] = frozenset()

# table -> the revision that created it and grants on it. `grant_statements()`
# leaves these out (see the module docstring); every other granted table is
# `c5d6e7f8a9b0`'s.
GRANTED_LATER: dict[str, str] = {
    "instruments": "d6e7f8a9b0c1",
}

# (table, trigger) -> (function, events). Every one is BEFORE ... FOR EACH ROW
# on all of `events`. These bind only `current_user = 'quant_worker'`; every
# other role, the API above all, passes through untouched.
GUARD_TRIGGERS: dict[tuple[str, str], tuple[str, tuple[str, ...]]] = {
    ("deployments", "trg_quant_worker_deployment_guard"): ("guard_worker_deployment_update", ("UPDATE",)),
    ("controls", "trg_quant_worker_controls_guard"): ("guard_worker_controls_update", ("UPDATE",)),
    # The worker raises and bumps its own alerts only: `source` is 'worker' on
    # what it inserts, and an alert it updates was, and stays, the worker's.
    ("alerts", "trg_quant_worker_alert_guard"): ("guard_worker_alert_write", ("INSERT", "UPDATE")),
}
# (table, trigger) -> (function, events). Bind every role, the owner's API
# included: a version's params, tickers, universe and hash never change, its
# pre-registration is written once, its trial count never falls, its
# hindsight flag is never cleared, and a pre-registered version is never
# deleted - nor its deployment, which would cascade to it.
INTEGRITY_TRIGGERS: dict[tuple[str, str], tuple[str, tuple[str, ...]]] = {
    ("deployment_versions", "trg_quant_deployment_version_immutable"): (
        "guard_deployment_version_update", ("UPDATE",),
    ),
    ("deployment_versions", "trg_quant_deployment_version_retained"): (
        "guard_deployment_version_delete", ("DELETE",),
    ),
}


def trigger_events(events: tuple[str, ...]) -> str:
    """`INSERT OR UPDATE`: the event clause of a CREATE TRIGGER."""
    return " OR ".join(events)

# Never granted on anything, checked positively by the CI script.
NEVER = ("DELETE", "TRUNCATE", "REFERENCES", "TRIGGER")
TABLE_PRIVILEGES = ("SELECT", "INSERT", "UPDATE", "DELETE", "TRUNCATE", "REFERENCES", "TRIGGER")
COLUMN_PRIVILEGES = ("SELECT", "INSERT", "UPDATE", "REFERENCES")


def _quote(name: str) -> str:
    """A double-quoted identifier. Every name here is a module constant."""
    return '"' + name.replace('"', '""') + '"'


def _target(table: str) -> str:
    return f"{_quote(SCHEMA)}.{_quote(table)}"


def _privilege_clauses(privileges: dict[str, Optional[tuple[str, ...]]]) -> list[str]:
    clauses = []
    for privilege, columns in privileges.items():
        if columns is ALL_COLUMNS:
            clauses.append(privilege)
        else:
            clauses.append(f"{privilege} ({', '.join(_quote(column) for column in columns)})")
    return clauses


def _table_statements(verb: str, preposition: str, role: str, tables) -> list[str]:
    statements = []
    for table in tables:
        for clause in _privilege_clauses(QUANT_GRANTS[table]):
            statements.append(f"{verb} {clause} ON TABLE {_target(table)} {preposition} {_quote(role)}")
    return statements


def first_revision_tables() -> tuple[str, ...]:
    """The granted tables `c5d6e7f8a9b0` created, in matrix order."""
    return tuple(table for table in QUANT_GRANTS if table not in GRANTED_LATER)


def revision_tables(revision: str) -> tuple[str, ...]:
    """The granted tables a later revision created, in matrix order."""
    return tuple(table for table in QUANT_GRANTS if GRANTED_LATER.get(table) == revision)


def grant_statements(role: str = ROLE) -> list[str]:
    """`c5d6e7f8a9b0`'s GRANTs, schema first. Re-running them is harmless."""
    return [
        f"GRANT USAGE ON SCHEMA {_quote(SCHEMA)} TO {_quote(role)}",
        *_table_statements("GRANT", "TO", role, first_revision_tables()),
    ]


def revoke_statements(role: str = ROLE) -> list[str]:
    """The exact reverse of `grant_statements`, schema last."""
    return [
        *_table_statements("REVOKE", "FROM", role, first_revision_tables()),
        f"REVOKE USAGE ON SCHEMA {_quote(SCHEMA)} FROM {_quote(role)}",
    ]


def table_grant_statements(tables, role: str = ROLE) -> list[str]:
    """The GRANTs on `tables` alone, for the later revision that created them."""
    return _table_statements("GRANT", "TO", role, tables)


def table_revoke_statements(tables, role: str = ROLE) -> list[str]:
    """The exact reverse of `table_grant_statements`."""
    return _table_statements("REVOKE", "FROM", role, tables)


def guarded_block(statements: list[str], role: str = ROLE) -> str:
    """One PL/pgSQL `DO` block that runs `statements` only if `role` exists.

    The role is created by a DBA (`CREATE ROLE` needs CREATEROLE and a
    password), so a database without it - a developer's, or production before
    the worker is set up - migrates cleanly and grants nothing. One block
    rather than a Python-side check so `alembic upgrade --sql` renders the
    same guard a live upgrade runs.
    """
    literal = "'" + role.replace("'", "''") + "'"
    body = "\n".join(f"    {statement};" for statement in statements)
    return (
        "DO $grants$\nBEGIN\n"
        f"  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = {literal}) THEN\n"
        f"{body}\n"
        "  END IF;\n"
        "END\n$grants$"
    )


def _grants_for(schema: Optional[str]) -> dict[str, dict[str, Optional[tuple[str, ...]]]]:
    # `public`, `hunter` and anything else: nothing at all (R2).
    return QUANT_GRANTS if schema == SCHEMA else {}


def expected_column_privileges(schema: Optional[str], table: str, column: str) -> frozenset[str]:
    """The column privileges the role should hold, table-level ones included
    (a table-level grant covers every column)."""
    held = set()
    for privilege, columns in _grants_for(schema).get(table, {}).items():
        if columns is ALL_COLUMNS or column in columns:
            held.add(privilege)
    return frozenset(held & set(COLUMN_PRIVILEGES))


def expected_table_privileges(schema: Optional[str], table: str) -> frozenset[str]:
    """The table-level privileges the role should hold (column-limited ones
    are not table-level)."""
    return frozenset(
        privilege for privilege, columns in _grants_for(schema).get(table, {}).items() if columns is ALL_COLUMNS
    )
