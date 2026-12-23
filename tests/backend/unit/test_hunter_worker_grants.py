"""R50: the `hunter_worker` grant matrix is a decision for every table.

`server/db/worker_grants.py` is what the Phase-2 revision grants from and what
`scripts/check_hunter_worker_grants.py` asserts in CI. Here it is held against
the models, so a new Hunter table, or a renamed column, fails before any
database is involved.
"""

from server.db import worker_grants as wg
from server.db.schemas import HUNTER_SCHEMA
from server.models import Base

MUTATING = {"INSERT", "UPDATE", "DELETE", "TRUNCATE"}


def _table(schema, name):
    return Base.metadata.tables[f"{schema}.{name}" if schema else name]


def test_granted_and_forbidden_are_disjoint_and_cover_every_hunter_table():
    hunter = {t.name for t in Base.metadata.tables.values() if t.schema == HUNTER_SCHEMA}
    assert wg.GRANTED.isdisjoint(wg.FORBIDDEN)
    assert wg.GRANTED | wg.FORBIDDEN == hunter
    assert len(hunter) == 27
    # Network's and Prep's tables, dropped by revision `e6f7a8b9c0d2`, are named
    # nowhere in the matrix: the drop takes nothing from the worker and adds nothing.
    assert not {"contacts", "contact_interactions", "interview_sessions", "company_briefs"} & (wg.GRANTED | wg.FORBIDDEN)
    # A user's own Bedrock API keys never reach the worker (ADR-028, ADR-030).
    assert "ai_keys" in wg.FORBIDDEN
    # Nor do the employer match's tables (spec 2026-10-28, §3).
    assert {"user_boards", "company_lookups", "board_imports", "search_api_usage"} <= wg.FORBIDDEN


def test_every_named_table_and_column_exists():
    for schema, grants in ((HUNTER_SCHEMA, wg.HUNTER_GRANTS), (None, wg.PUBLIC_GRANTS)):
        for name, privileges in grants.items():
            table = _table(schema, name)
            for privilege, columns in privileges.items():
                assert privilege in wg.TABLE_PRIVILEGES
                for column in columns or ():
                    assert column in table.c, f"{name}.{column}"


def test_the_matrix_is_r50():
    assert wg.HUNTER_GRANTS["applications"]["SELECT"] is wg.ALL_COLUMNS
    for name in ("applications", "postings", "portal_accounts", "application_events"):
        assert wg.HUNTER_GRANTS[name]["SELECT"] is wg.ALL_COLUMNS, name
    assert set(wg.HUNTER_GRANTS["application_events"]) == {"SELECT", "INSERT"}
    assert wg.HUNTER_GRANTS["status_suggestions"] == {"INSERT": wg.ALL_COLUMNS}
    # Identity and contact fields reach the worker only through the broker.
    profile = set(wg.HUNTER_GRANTS["profiles"]["SELECT"])
    assert not profile & {"legal_first_name", "legal_last_name", "contact_email", "phone_e164", "links"}
    # Read-only: nothing the worker does writes a profile, so a compromised worker cannot
    # park a user's queue by moving `next_eligible_at`.
    assert set(wg.HUNTER_GRANTS["profiles"]) == {"SELECT"}
    assert set(wg.HUNTER_GRANTS["documents"]) == {"SELECT"}
    assert "structured" not in wg.HUNTER_GRANTS["documents"]["SELECT"]
    assert wg.PUBLIC_GRANTS == {"users": {"SELECT": ("id", "is_active", "deleted_at")}}


def test_the_worker_cannot_record_a_submission_or_touch_evidence():
    updatable = set(wg.HUNTER_GRANTS["applications"]["UPDATE"])
    for column in ("submitted_at", "submitted_via", "submission_proof", "approved_snapshot_sha256",
                   "approved_by", "answers_plan", "package_sha256", "document_id", "submitted_document_id"):
        assert column not in updatable, column
    assert not any(column.startswith("submitted_answers_") for column in updatable)


def test_the_worker_cannot_reopen_a_sign_in_attempt():
    # R98: one sign-in code per attempt rests on the broker's own stamps
    # (revision `v5e6f7a8b9c0`), so no worker UPDATE list may name them.
    for name, privileges in wg.HUNTER_GRANTS.items():
        updatable = privileges.get("UPDATE", ())
        assert updatable is not wg.ALL_COLUMNS, name
        for column in ("sign_in_started_at", "sign_in_code_taken_at", "consecutive_login_failures"):
            assert column not in updatable, (name, column)


def test_nothing_deletes_and_nothing_is_table_wide_but_reads_and_appends():
    for grants in (wg.HUNTER_GRANTS, wg.PUBLIC_GRANTS):
        for name, privileges in grants.items():
            assert not set(privileges) & set(wg.NEVER), name
            for privilege, columns in privileges.items():
                if privilege == "UPDATE":
                    assert columns is not wg.ALL_COLUMNS, f"{name}: UPDATE must be column-limited"


def test_rendered_statements_are_guarded_and_reversible():
    grants = wg.grant_statements()
    revokes = wg.revoke_statements()
    assert grants[0] == 'GRANT USAGE ON SCHEMA "hunter" TO "hunter_worker"'
    assert revokes[-1] == 'REVOKE USAGE ON SCHEMA "hunter" FROM "hunter_worker"'
    assert len(grants) == len(revokes)
    assert [s.replace("GRANT", "REVOKE", 1).replace(" TO ", " FROM ") for s in grants[1:]] == revokes[:-1]
    for statement in grants + revokes:
        assert not any(word in statement for word in ("DELETE", "TRUNCATE", "ALL PRIVILEGES", "DEFAULT"))
    assert 'GRANT USAGE ON SEQUENCE "hunter"."application_events_id_seq" TO "hunter_worker"' in grants
    block = wg.guarded_block(grants)
    assert block.startswith("DO $grants$")
    assert "IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hunter_worker') THEN" in block
    for name in wg.FORBIDDEN:
        assert f'"{name}"' not in block, name


def test_expected_privileges_follow_the_matrix():
    assert wg.expected_table_privileges("hunter", "applications") == {"SELECT"}
    assert wg.expected_column_privileges("hunter", "applications", "status") == {"SELECT", "UPDATE"}
    assert wg.expected_column_privileges("hunter", "applications", "notes") == {"SELECT"}
    assert wg.expected_column_privileges("hunter", "profiles", "contact_email") == frozenset()
    assert wg.expected_table_privileges("hunter", "answers") == frozenset()
    assert wg.expected_column_privileges("public", "users", "is_active") == {"SELECT"}
    assert wg.expected_column_privileges("public", "users", "email") == frozenset()
    assert wg.expected_table_privileges("public", "refresh_tokens") == frozenset()


def test_the_revision_renders_from_the_module():
    from pathlib import Path

    source = (Path(__file__).resolve().parents[3] / "server/alembic/versions/q0f1a2b3c4d5_hunter_phase2.py").read_text()
    assert "from server.db import worker_grants" in source
    assert "worker_grants.guarded_block(worker_grants.grant_statements())" in source
    assert "worker_grants.guarded_block(worker_grants.revoke_statements())" in source
    assert "down_revision: Union[str, Sequence[str], None] = 'p9e0f1a2b3c4'" in source
    assert "op.execute(\"CREATE ROLE" not in source and "op.execute('CREATE ROLE" not in source


def test_the_guard_triggers_are_declared_by_a_revision():
    """`GUARD_TRIGGERS` (what the CI script asserts) is exactly what revision
    r1a2b3c4d5e6 creates, so the two cannot drift apart."""
    from pathlib import Path

    from server.db import worker_grants as wg

    revision = Path(__file__).resolve().parents[3] / "server/alembic/versions/r1a2b3c4d5e6_hunter_worker_guards.py"
    source = revision.read_text(encoding="utf-8")
    assert wg.GUARD_TRIGGERS
    for (table, trigger), (function, event) in wg.GUARD_TRIGGERS.items():
        assert f"CREATE TRIGGER {trigger} BEFORE {event} ON hunter.{table}" in source
        assert f"hunter.{function}()" in source
    assert {event for _, event in wg.GUARD_TRIGGERS.values()} == {"UPDATE", "INSERT"}
    # Every guard pins its search_path.
    assert source.count("SET search_path = pg_catalog, pg_temp") == len(wg.GUARD_TRIGGERS)
    assert "SECURITY DEFINER" not in source.upper().replace("NOT SECURITY DEFINER", "")
    # The guard must name the role it binds, and the revision must not hand it TRIGGER.
    assert "current_user <> 'hunter_worker'" in source
