"""What the `hunter_worker` database role may touch (R50, ADR-027).

The single source for the grants: revision `q0f1a2b3c4d5` renders its GRANT
and REVOKE statements from these constants, `tests/backend/unit/
test_hunter_worker_grants.py` holds them against the models, and
`scripts/check_hunter_worker_grants.py` asserts them against a migrated
PostgreSQL database in CI.

The worker drives a browser on untrusted pages, so it gets the least it needs:
its own lease and click journal on `applications`, the pace columns of the
profile, the locked resume's bytes, and an append-only ledger. Anything that
needs API logic - sealing the answers snapshot, releasing a credential,
editing a plan - is a broker operation instead. The tables in `FORBIDDEN`
hold secrets or nothing the worker needs, and get no privilege of any kind.
Every `hunter` table is in exactly one of the two sets, so a new table forces
a decision; there are no default privileges, so it stays invisible until then.

Standard library only: the revision imports it, and so may the worker's tests.

Changing a constant here after the revision has run anywhere changes nothing
there - a migration that has already run does not run again. A later change to
the matrix needs a new revision that grants or revokes the difference.
"""

from typing import Optional

ROLE = "hunter_worker"
SCHEMA = "hunter"

# The whole table, as opposed to a column list.
ALL_COLUMNS: Optional[tuple[str, ...]] = None

# `updated_at` is in every column-level UPDATE list: the models' `onupdate`
# sets it on every UPDATE SQLAlchemy emits, Core statements included, so an
# UPDATE grant without it would refuse every write the worker makes.
APPLICATION_UPDATE_COLUMNS = (
    "status", "status_changed_at", "block_reason", "scheduled_at", "lease_owner", "lease_token",
    "lease_expires_at", "attempt_count", "submit_started_at", "first_click_at", "submit_clicked_at",
    "awaiting_code_until", "last_error", "executor", "portal_job_ref",
    "portal_status_raw", "portal_status_at", "version", "updated_at",
)
# Identity and contact fields reach the worker only through the broker.
PROFILE_SELECT_COLUMNS = (
    "user_id", "apply_mode", "auto_mode_confirmed_at", "pace_max_per_day", "pace_min_interval_minutes",
    "pace_active_start_min", "pace_active_end_min", "pace_timezone", "pace_active_days",
    "per_company_cap_30d", "max_open_per_company", "next_eligible_at", "paused_at", "admin_max_per_day",
    "admin_suspended_at",
    # Whether Workday automation is still on for the user and consented (R69). None of
    # this is identity: it only lets the worker stop visiting a tenant for a user who
    # turned it off or whose consent lapsed. The broker re-checks the exact version.
    "portal_automation", "portal_consent_version", "portal_consent_at",
)
DOCUMENT_SELECT_COLUMNS = ("id", "user_id", "content", "sha256", "mime", "filename", "locked_at")
PORTAL_ACCOUNT_UPDATE_COLUMNS = (
    "state", "lease_token", "lease_expires_at", "last_login_at", "last_status_check_at",
    "next_status_check_at", "updated_at",
)

# table -> privilege -> ALL_COLUMNS or the columns it is limited to.
HUNTER_GRANTS: dict[str, dict[str, Optional[tuple[str, ...]]]] = {
    "applications": {"SELECT": ALL_COLUMNS, "UPDATE": APPLICATION_UPDATE_COLUMNS},
    "postings": {"SELECT": ALL_COLUMNS},
    "portal_accounts": {"SELECT": ALL_COLUMNS, "UPDATE": PORTAL_ACCOUNT_UPDATE_COLUMNS},
    "application_events": {"SELECT": ALL_COLUMNS, "INSERT": ALL_COLUMNS},
    "status_suggestions": {"INSERT": ALL_COLUMNS},
    "profiles": {"SELECT": PROFILE_SELECT_COLUMNS},
    "documents": {"SELECT": DOCUMENT_SELECT_COLUMNS},
}
# In the connection's default schema (`public`): whether the user still exists
# and is active, and nothing else of the account.
PUBLIC_GRANTS: dict[str, dict[str, Optional[tuple[str, ...]]]] = {
    "users": {"SELECT": ("id", "is_active", "deleted_at")},
}
# `application_events.id` is a bigserial: INSERT needs the sequence's nextval.
SEQUENCE_GRANTS: dict[str, tuple[str, ...]] = {
    "application_events_id_seq": ("USAGE",),
}

GRANTED = frozenset(HUNTER_GRANTS)
FORBIDDEN = frozenset({
    "answers", "portal_secrets", "mail_connections", "mail_secrets", "mail_codes", "mail_messages",
    "mail_sender_rules", "ai_usage", "boards", "searches",
    # Phase 3 (revision `u4d5e6f7a8b9`): nothing the worker does reads or writes
    # these - experiments, insights, the user's contacts (third-party personal
    # data), interview practice, briefs, sponsor data and translations.
    "resume_experiments", "retarget_reports", "contacts", "contact_interactions",
    "interview_sessions", "company_briefs", "sponsor_imports", "sponsor_employers", "translations",
    # A user's own Bedrock API keys (revision `x7a8b9c0d1e2`, ADR-030): sealed
    # credentials the worker never needs (ADR-028).
    "ai_keys",
    # The employer match (spec 2026-10-28, revision A): which boards a user
    # knows and the resolver's cache. Nothing the worker does reads them.
    "user_boards", "company_lookups",
    # The board directory (revision C): the operator's import runs. Nothing the worker does reads them.
    "board_imports",
    # The paid keyword search (revision D): its daily call counts. Nothing the worker does reads them.
    "search_api_usage",
})

# Column-level grants say which columns the worker may write, not which values.
# These BEFORE UPDATE triggers (revision `r1a2b3c4d5e6`) confine it to the moves
# `states.PHASE2_TRANSITIONS['worker']` allows, so a worker with its own database
# credentials still cannot mark an application submitted or put a submitted one
# back for a second click. (table, trigger) -> function; all in the hunter schema.
# (table, trigger) -> (function, event): UPDATE guards on the two tables the worker moves, and INSERT guards on the
# two it appends to, so a ledger row or a portal suggestion it forges still says only what it may.
GUARD_TRIGGERS: dict[tuple[str, str], tuple[str, str]] = {
    ("applications", "trg_hunter_worker_application_guard"): ("guard_worker_application_update", "UPDATE"),
    ("portal_accounts", "trg_hunter_worker_portal_account_guard"): ("guard_worker_portal_account_update", "UPDATE"),
    ("application_events", "trg_hunter_worker_event_guard"): ("guard_worker_event_insert", "INSERT"),
    ("status_suggestions", "trg_hunter_worker_suggestion_guard"): ("guard_worker_suggestion_insert", "INSERT"),
}

# Never granted on anything, checked positively by the CI script.
NEVER = ("DELETE", "TRUNCATE", "REFERENCES", "TRIGGER")
TABLE_PRIVILEGES = ("SELECT", "INSERT", "UPDATE", "DELETE", "TRUNCATE", "REFERENCES", "TRIGGER")
COLUMN_PRIVILEGES = ("SELECT", "INSERT", "UPDATE", "REFERENCES")


def _quote(name: str) -> str:
    """A double-quoted identifier. Every name here is a module constant."""
    return '"' + name.replace('"', '""') + '"'


def _target(schema: Optional[str], table: str) -> str:
    return f"{_quote(schema)}.{_quote(table)}" if schema else _quote(table)


def _privilege_clauses(privileges: dict[str, Optional[tuple[str, ...]]]) -> list[str]:
    clauses = []
    for privilege, columns in privileges.items():
        if columns is ALL_COLUMNS:
            clauses.append(privilege)
        else:
            clauses.append(f"{privilege} ({', '.join(_quote(column) for column in columns)})")
    return clauses


def _table_statements(verb: str, preposition: str, role: str) -> list[str]:
    statements = []
    for schema, grants in ((SCHEMA, HUNTER_GRANTS), (None, PUBLIC_GRANTS)):
        for table, privileges in grants.items():
            for clause in _privilege_clauses(privileges):
                statements.append(f"{verb} {clause} ON TABLE {_target(schema, table)} {preposition} {_quote(role)}")
    for sequence, privileges in SEQUENCE_GRANTS.items():
        statements.append(
            f"{verb} {', '.join(privileges)} ON SEQUENCE {_target(SCHEMA, sequence)} {preposition} {_quote(role)}"
        )
    return statements


def grant_statements(role: str = ROLE) -> list[str]:
    """Every GRANT, schema first. Re-running them is harmless."""
    return [f"GRANT USAGE ON SCHEMA {_quote(SCHEMA)} TO {_quote(role)}", *_table_statements("GRANT", "TO", role)]


def revoke_statements(role: str = ROLE) -> list[str]:
    """The exact reverse of `grant_statements`, schema last."""
    return [*_table_statements("REVOKE", "FROM", role), f"REVOKE USAGE ON SCHEMA {_quote(SCHEMA)} FROM {_quote(role)}"]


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


def expected_column_privileges(schema: Optional[str], table: str, column: str) -> frozenset[str]:
    """The column privileges the role should hold, table-level ones included
    (a table-level grant covers every column)."""
    grants = HUNTER_GRANTS if schema == SCHEMA else PUBLIC_GRANTS if schema in (None, "public") else {}
    held = set()
    for privilege, columns in grants.get(table, {}).items():
        if columns is ALL_COLUMNS or column in columns:
            held.add(privilege)
    return frozenset(held & set(COLUMN_PRIVILEGES))


def expected_table_privileges(schema: Optional[str], table: str) -> frozenset[str]:
    """The table-level privileges the role should hold (column-limited ones
    are not table-level)."""
    grants = HUNTER_GRANTS if schema == SCHEMA else PUBLIC_GRANTS if schema in (None, "public") else {}
    return frozenset(
        privilege for privilege, columns in grants.get(table, {}).items() if columns is ALL_COLUMNS
    )
