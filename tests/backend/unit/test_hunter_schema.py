"""Hunter's 31 tables, held to the shape the spec fixes (R1, R3, R5).

Read from `Base.metadata`, which `alembic check` keeps equal to the migrated
schema in CI, so these guard the real tables without a database.
"""

import re
from pathlib import Path

import pytest

from server.db.schemas import HUNTER_SCHEMA, include_name
from server.models import Base

REPO = Path(__file__).resolve().parents[3]

HUNTER_TABLES = {
    "profiles", "answers", "documents", "searches", "boards", "postings",
    "applications", "application_events", "ai_usage", "portal_accounts",
    "portal_secrets", "mail_connections", "mail_secrets", "mail_codes",
    "mail_messages", "mail_sender_rules", "status_suggestions",
    # Phase 3 (spec Revision 4, §3.5).
    "resume_experiments", "retarget_reports", "contacts", "contact_interactions",
    "interview_sessions", "company_briefs", "sponsor_imports", "sponsor_employers",
    "translations",
    # A user's own Bedrock API keys (ADR-030).
    "ai_keys",
    # The employer match (spec 2026-10-28, revision A).
    "user_boards", "company_lookups",
    # The board directory (spec 2026-10-28, revision C).
    "board_imports",
    # The paid keyword search's daily calls (spec 2026-10-28, revision D).
    "search_api_usage",
}

# Shared by every user, so no `user_id`: polled boards, public sponsor data
# the resolver's company lookups, the board directory's import runs and the
# keyword search's daily call counts.
GLOBAL_TABLES = {
    "boards", "sponsor_imports", "sponsor_employers", "company_lookups", "board_imports", "search_api_usage",
}

# (child table, child column, parent table, ON DELETE) - spec §3. Required
# parents cascade; optional ones are NO ACTION and the owning service nulls
# the reference first.
USER_COMPOSITE_FKS = [
    ("documents", "parent_id", "documents", None),
    ("searches", "master_document_id", "documents", None),
    ("postings", "duplicate_of_id", "postings", None),
    ("postings", "search_id", "searches", None),
    ("postings", "source_message_id", "mail_messages", None),
    ("applications", "posting_id", "postings", "CASCADE"),
    ("applications", "search_id", "searches", None),
    ("applications", "document_id", "documents", None),
    ("applications", "cover_letter_document_id", "documents", None),
    ("applications", "submitted_document_id", "documents", None),
    ("applications", "portal_account_id", "portal_accounts", None),
    ("application_events", "application_id", "applications", "CASCADE"),
    ("portal_secrets", "account_id", "portal_accounts", "CASCADE"),
    ("mail_secrets", "connection_id", "mail_connections", "CASCADE"),
    ("mail_codes", "portal_account_id", "portal_accounts", None),
    ("mail_codes", "application_id", "applications", None),
    ("mail_messages", "connection_id", "mail_connections", None),
    ("mail_messages", "application_id", "applications", None),
    ("mail_messages", "portal_account_id", "portal_accounts", None),
    ("status_suggestions", "application_id", "applications", "CASCADE"),
    # Phase 3.
    ("resume_experiments", "search_id", "searches", None),
    ("resume_experiments", "winner_document_id", "documents", None),
    ("applications", "resume_experiment_id", "resume_experiments", None),
    ("contact_interactions", "contact_id", "contacts", "CASCADE"),
    ("contact_interactions", "application_id", "applications", None),
    ("interview_sessions", "application_id", "applications", "CASCADE"),
    ("company_briefs", "application_id", "applications", "CASCADE"),
    ("translations", "source_document_id", "documents", None),
]


def _hunter_tables():
    return {t.name: t for t in Base.metadata.tables.values() if t.schema == HUNTER_SCHEMA}


def _public_tables():
    return {t.name: t for t in Base.metadata.tables.values() if t.schema is None}


def test_every_hunter_table_is_in_hunter_schema():
    tables = _hunter_tables()
    assert set(tables) == HUNTER_TABLES
    assert len(tables) == 31
    for name in HUNTER_TABLES:
        assert f"{HUNTER_SCHEMA}.{name}" in Base.metadata.tables, name


def test_no_name_collision_with_public():
    """The SQLite suite maps `hunter` onto the main database, so a shared name
    would be one table there. PostgreSQL would accept it and hide the bug."""
    assert set(_hunter_tables()).isdisjoint(_public_tables())


def test_index_and_constraint_names_are_unique_across_both_schemas():
    """Index names are per-schema in PostgreSQL but global in SQLite."""
    names = []
    for table in Base.metadata.tables.values():
        names += [index.name for index in table.indexes]
        names += [
            constraint.name
            for constraint in table.constraints
            if constraint.name and not constraint.__class__.__name__.startswith("PrimaryKey")
        ]
    duplicates = sorted({name for name in names if names.count(name) > 1})
    assert duplicates == []


def test_every_hunter_table_but_the_global_ones_belongs_to_a_user():
    tables = _hunter_tables()
    assert GLOBAL_TABLES <= set(tables)
    for name, table in tables.items():
        if name in GLOBAL_TABLES:
            assert "user_id" not in table.c
            continue
        column = table.c.user_id
        assert column.nullable is False, name
        targets = {(fk.column.table.name, fk.column.name, fk.ondelete) for fk in column.foreign_keys}
        assert ("users", "id", "CASCADE") in targets, name


def test_include_name_filter():
    assert include_name("hunter", "schema", {}) is True
    assert include_name(None, "schema", {}) is True
    assert include_name("other", "schema", {}) is False
    # Only schemas are filtered; everything inside a managed one is compared.
    assert include_name("anything", "table", {"schema_name": "hunter"}) is True


def test_alembic_env_uses_the_filter_offline_and_online():
    source = (REPO / "server" / "alembic" / "env.py").read_text(encoding="utf-8")
    assert "from server.db.schemas import include_name" in source
    assert '"include_schemas": True' in source and '"include_name": include_name' in source
    # Both context.configure calls - offline and online - carry the options.
    assert len(re.findall(r"context\.configure\([^)]*\*\*SCHEMA_OPTIONS", source, re.S)) == 2


def test_parents_have_user_composite_keys():
    tables = _hunter_tables()
    for parent in {parent for _, _, parent, _ in USER_COMPOSITE_FKS}:
        uniques = {
            tuple(column.name for column in constraint.columns)
            for constraint in tables[parent].constraints
            if constraint.__class__.__name__ == "UniqueConstraint"
        }
        assert ("id", "user_id") in uniques, f"{parent} has no UNIQUE(id, user_id)"


@pytest.mark.parametrize("child, column, parent, ondelete", USER_COMPOSITE_FKS)
def test_child_fks_are_user_composite(child, column, parent, ondelete):
    table = _hunter_tables()[child]
    matches = [
        constraint
        for constraint in table.foreign_key_constraints
        if [c.name for c in constraint.columns] == [column, "user_id"]
    ]
    assert len(matches) == 1, f"{child}.{column} has no (col, user_id) composite FK"
    constraint = matches[0]
    assert [(e.column.table.name, e.column.name) for e in constraint.elements] == [
        (parent, "id"),
        (parent, "user_id"),
    ]
    assert constraint.elements[0].column.table.schema == HUNTER_SCHEMA
    assert constraint.ondelete == ondelete


def test_no_hunter_child_references_a_user_owned_parent_by_id_alone():
    """A single-column FK to a user-owned table would let a background job
    attach a row to another user's parent; only the global tables are shared."""
    for name, table in _hunter_tables().items():
        for constraint in table.foreign_key_constraints:
            referred = constraint.referred_table
            if referred.schema != HUNTER_SCHEMA or referred.name in GLOBAL_TABLES:
                continue
            assert "user_id" in [c.name for c in constraint.columns], (
                f"{name}.{[c.name for c in constraint.columns]} -> {referred.name} omits user_id"
            )
    declared = {(child, column) for child, column, _, _ in USER_COMPOSITE_FKS}
    found = {
        (name, constraint.column_keys[0])
        for name, table in _hunter_tables().items()
        for constraint in table.foreign_key_constraints
        if constraint.referred_table.schema == HUNTER_SCHEMA
        and constraint.referred_table.name not in GLOBAL_TABLES
    }
    assert found == declared


def test_partial_unique_indexes_hold_on_both_dialects():
    """One active master, one submitting application, one current secret per
    account+kind+label, one active resume experiment - each a partial index
    that SQLite must enforce too."""
    tables = _hunter_tables()
    for table, index_name in (
        ("documents", "uq_hunter_documents_one_active"),
        ("applications", "uq_hunter_applications_one_submitting"),
        ("portal_secrets", "uq_hunter_portal_secrets_one_current"),
        ("resume_experiments", "uq_hunter_resume_experiments_one_active"),
        ("ai_keys", "uq_hunter_ai_keys_one_active"),
        # Spec 2026-10-28, revision B (R26): a form vendor's board and a Workday site.
        ("boards", "uq_hunter_boards_ats_region_token_unsited"),
        ("boards", "uq_hunter_boards_ats_token_site"),
    ):
        index = next(i for i in tables[table].indexes if i.name == index_name)
        assert index.unique
        assert index.dialect_options["postgresql"]["where"] is not None
        assert index.dialect_options["sqlite"]["where"] is not None


def test_answers_cannot_hold_special_plaintext():
    """R11's storage rule is a CHECK, so a code path that forgot to seal fails
    at the database rather than writing plaintext."""
    checks = {
        constraint.name: str(constraint.sqltext)
        for constraint in _hunter_tables()["answers"].constraints
        if constraint.__class__.__name__ == "CheckConstraint"
    }
    rule = checks["ck_hunter_answers_sealed_iff_special"]
    assert "sensitivity = 'special' AND ciphertext IS NOT NULL AND value_json IS NULL" in rule
    assert "sensitivity = 'normal' AND value_json IS NOT NULL AND ciphertext IS NULL" in rule


def test_step_up_column_lives_on_refresh_tokens():
    column = Base.metadata.tables["refresh_tokens"].c.step_up_at
    assert column.nullable is True


def _checks(table: str) -> dict[str, str]:
    return {
        constraint.name: str(constraint.sqltext)
        for constraint in _hunter_tables()[table].constraints
        if constraint.__class__.__name__ == "CheckConstraint"
    }


@pytest.mark.parametrize("table, column, nullable, default", [
    ("profiles", "follow_up_after_days", False, "7"),
    ("applications", "follow_up_due_at", True, None),
    ("applications", "follow_up_count", False, "0"),
    ("applications", "follow_up_dismissed_at", True, None),
    ("postings", "ghost_score", True, None),
    ("postings", "ghost_reasons", True, None),
    ("portal_accounts", "lease_token", True, None),
    ("portal_accounts", "lease_expires_at", True, None),
])
def test_phase_2_columns_are_additive(table, column, nullable, default):
    """Expand-only (spec §3.4): nullable or server-defaulted, so the previous
    release runs against the migrated schema."""
    col = _hunter_tables()[table].c[column]
    assert col.nullable is nullable
    if default is None:
        assert col.server_default is None
    else:
        assert str(col.server_default.arg) == default


def test_phase_2_checks():
    assert _checks("profiles")["ck_hunter_profiles_follow_up_days"] == "follow_up_after_days BETWEEN 1 AND 60"
    assert _checks("postings")["ck_hunter_postings_ghost_score"] == "ghost_score IS NULL OR ghost_score BETWEEN 0 AND 100"
    assert _hunter_tables()["portal_accounts"].c.lease_token.type.length == 64


@pytest.mark.parametrize("table, index_name, columns, where", [
    ("applications", "ix_hunter_applications_scheduled", ["scheduled_at"], "status = 'scheduled'"),
    ("applications", "ix_hunter_applications_lease_expiry", ["lease_expires_at"], "status = 'submitting'"),
    ("applications", "ix_hunter_applications_follow_up_due", ["user_id", "follow_up_due_at"], "follow_up_due_at IS NOT NULL"),
    ("portal_accounts", "ix_hunter_portal_accounts_status_check", ["next_status_check_at"], "status_checks_enabled"),
])
def test_phase_2_partial_indexes_hold_on_both_dialects(table, index_name, columns, where):
    index = next(i for i in _hunter_tables()[table].indexes if i.name == index_name)
    assert [c.name for c in index.columns] == columns
    assert not index.unique
    assert str(index.dialect_options["postgresql"]["where"]) == where
    assert str(index.dialect_options["sqlite"]["where"]) == where


def test_ai_keys_table_is_the_specs():
    """R1 (ADR-030): one active key per user, unique labels per user, the
    sealed columns, and the additive defaults."""
    table = _hunter_tables()["ai_keys"]
    index = next(i for i in table.indexes if i.name == "uq_hunter_ai_keys_one_active")
    assert index.unique and [c.name for c in index.columns] == ["user_id"]
    assert str(index.dialect_options["postgresql"]["where"]) == "active_since IS NOT NULL"
    assert str(index.dialect_options["sqlite"]["where"]) == "active_since IS NOT NULL"
    uniques = {
        constraint.name: [c.name for c in constraint.columns]
        for constraint in table.constraints
        if constraint.__class__.__name__ == "UniqueConstraint"
    }
    assert uniques["uq_hunter_ai_keys_user_label"] == ["user_id", "label"]
    assert _checks("ai_keys") == {"ck_hunter_ai_keys_version": "version >= 1", "ck_hunter_ai_keys_calls": "calls >= 0"}
    for name in ("ciphertext", "nonce", "wrapped_dek", "kms_key_arn", "alg", "enc_context"):
        assert table.c[name].nullable is False, name
    for name, length in (("label", 60), ("region", 32), ("model_id", 128), ("key_hint", 8), ("last_error", 48)):
        assert table.c[name].type.length == length, name
    for name, default in (("reads_documents", "false"), ("version", "1"), ("calls", "0"),
                          ("input_tokens", "0"), ("output_tokens", "0")):
        assert table.c[name].nullable is False and str(table.c[name].server_default.arg).lower() == default, name
    for name in ("active_since", "last_used_at", "last_checked_at", "last_error"):
        assert table.c[name].nullable is True, name


def test_ai_keys_revision_creates_and_drops_the_table():
    source = (REPO / "server/alembic/versions/x7a8b9c0d1e2_hunter_ai_keys.py").read_text(encoding="utf-8")
    assert "down_revision: Union[str, Sequence[str], None] = 'w6f7a8b9c0d1'" in source
    assert "op.create_table('ai_keys'" in source and "schema='hunter'" in source
    assert "'uq_hunter_ai_keys_one_active'" in source and "'uq_hunter_ai_keys_user_label'" in source
    assert "op.drop_table('ai_keys', schema='hunter')" in source
    assert "GRANT" not in source


def test_hunter_intake_caps_auto_enrich_checks():
    profile_checks = _checks("profiles")
    assert profile_checks["ck_hunter_profiles_jobs_per_day_searches"] == "jobs_per_day_searches BETWEEN 1 AND 50"
    # R4 (2026-10-27): 0 turns alert capture off.
    assert profile_checks["ck_hunter_profiles_jobs_per_day_alerts"] == "jobs_per_day_alerts BETWEEN 0 AND 50"
    assert profile_checks["ck_hunter_profiles_enrich_batch"] == "enrich_batch_size BETWEEN 1 AND 50"
    assert profile_checks["ck_hunter_profiles_enrich_retry"] == "enrich_retry_minutes BETWEEN 15 AND 1440"

    search_checks = _checks("searches")
    assert search_checks["ck_hunter_searches_max_new_per_day"] == "max_new_per_day IS NULL OR max_new_per_day BETWEEN 1 AND 50"

    app_checks = _checks("applications")
    assert app_checks["ck_hunter_applications_enrich_attempts"] == "enrich_attempts >= 0"


def test_hunter_intake_caps_revision():
    source = (REPO / "server/alembic/versions/b2c3d4e5f6a7_hunter_intake_caps_auto_enrich.py").read_text(encoding="utf-8")
    assert "down_revision: Union[str, Sequence[str], None] = 'a1b2c3d4e5f6'" in source
    assert "jobs_per_day_searches" in source
    assert "jobs_per_day_alerts" in source
    assert "auto_enrich_enabled" in source
    assert "enrich_batch_size" in source
    assert "enrich_retry_minutes" in source
    assert "max_new_per_day" in source
    assert "enrich_attempts" in source
    assert "enrich_next_at" in source
    assert "GRANT" not in source


def test_pydantic_hunter_intake_validation():
    from pydantic import ValidationError
    from server.schemas.hunter import EnrichIn, EnrichOut, ProfileIn, SearchIn, SearchPatch

    # Valid ProfileIn
    p = ProfileIn(
        jobs_per_day_searches=10,
        jobs_per_day_alerts=15,
        auto_enrich_enabled=True,
        enrich_batch_size=30,
        enrich_retry_minutes=120,
    )
    assert p.jobs_per_day_searches == 10
    assert p.jobs_per_day_alerts == 15
    assert p.auto_enrich_enabled is True
    assert p.enrich_batch_size == 30
    assert p.enrich_retry_minutes == 120

    # Invalid ProfileIn boundaries
    with pytest.raises(ValidationError):
        ProfileIn(jobs_per_day_searches=0)
    with pytest.raises(ValidationError):
        ProfileIn(jobs_per_day_searches=51)
    assert ProfileIn(jobs_per_day_alerts=0).jobs_per_day_alerts == 0
    with pytest.raises(ValidationError):
        ProfileIn(jobs_per_day_alerts=51)
    with pytest.raises(ValidationError):
        ProfileIn(enrich_batch_size=0)
    with pytest.raises(ValidationError):
        ProfileIn(enrich_batch_size=51)
    with pytest.raises(ValidationError):
        ProfileIn(enrich_retry_minutes=14)
    with pytest.raises(ValidationError):
        ProfileIn(enrich_retry_minutes=1441)

    # SearchIn & SearchPatch max_new_per_day
    s = SearchIn(name="Data Jobs", criteria={}, max_new_per_day=5)
    assert s.max_new_per_day == 5
    s_none = SearchIn(name="Data Jobs", criteria={}, max_new_per_day=None)
    assert s_none.max_new_per_day is None

    patch_set = SearchPatch(max_new_per_day=20)
    assert patch_set.max_new_per_day == 20
    patch_clear = SearchPatch(max_new_per_day=None)
    assert patch_clear.max_new_per_day is None

    with pytest.raises(ValidationError):
        SearchIn(name="Data Jobs", criteria={}, max_new_per_day=0)
    with pytest.raises(ValidationError):
        SearchIn(name="Data Jobs", criteria={}, max_new_per_day=51)
    with pytest.raises(ValidationError):
        SearchPatch(max_new_per_day=0)
    with pytest.raises(ValidationError):
        SearchPatch(max_new_per_day=51)

    # EnrichIn limit defaults to None
    e = EnrichIn()
    assert e.limit is None
    e_explicit = EnrichIn(limit=25)
    assert e_explicit.limit == 25
    with pytest.raises(ValidationError):
        EnrichIn(limit=0)
    with pytest.raises(ValidationError):
        EnrichIn(limit=51)

    # EnrichOut throttled default
    out = EnrichOut(processed=0, enriched=0, failed=0, message="done")
    assert out.throttled is False
    out_throttled = EnrichOut(processed=1, enriched=0, failed=0, throttled=True, message="rate limited")
    assert out_throttled.throttled is True


# --- 2026-10-27: autonomous mode, alert capture off, the site theme (R1, R4, R5) ---------

THEME_REVISION = REPO / "server/alembic/versions/e5f6a7b8c9d0_site_theme_and_autonomous_mode.py"


def test_the_apply_mode_checks_admit_autonomous():
    assert "'autonomous'" in _checks("profiles")["ck_hunter_profiles_apply_mode"]
    assert "'autonomous'" in _checks("searches")["ck_hunter_searches_apply_mode"]


def test_the_site_theme_table_is_one_row_in_public():
    table = Base.metadata.tables["site_theme"]
    assert table.schema is None
    assert [column.name for column in table.primary_key.columns] == ["id"]
    for name in ("primary_hex", "secondary_hex", "accent_hex"):
        assert table.c[name].nullable is False and table.c[name].type.length == 7, name
    assert table.c["mode"].nullable is True
    assert table.c["updated_at"].nullable is False
    (fk,) = table.c["updated_by"].foreign_keys
    assert fk.target_fullname == "users.id" and fk.ondelete == "SET NULL" and table.c["updated_by"].nullable
    checks = {c.name: str(c.sqltext) for c in table.constraints if c.__class__.__name__ == "CheckConstraint"}
    assert checks == {
        "ck_site_theme_single_row": "id = 1",
        "ck_site_theme_mode": "mode IS NULL OR mode IN ('light', 'dark')",
    }


def _revision_module():
    import importlib.util

    spec = importlib.util.spec_from_file_location("theme_revision", THEME_REVISION)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_the_theme_revision_is_in_the_single_chain():
    """The theme revision sits on the previous head, the employer match's
    revision A (spec 2026-10-28, R38) on it, revision B on that, revision C
    on B, revision D on C, and the saved-theme library's revision
    (spec 2026-11-03, R9) on D, and the contact inbox's revision
    (spec 2026-11-19, R12) on that, and the recovery codes' revision
    (spec 2026-11-19, R18) on that, and Quant's revision (spec 2026-11-28, R1)
    on that, and Quant's PR 3 revision (R80, R82) on that, and the superuser
    permissions revision (spec 2026-12-12, R4) on that, Quant's API arming
    revision (spec 2026-11-28, R95) on that, and Quant's controls-guard revision
    (R110) on that, Quant's universe-provenance revision (R137) on that, Quant's
    broker-check job kind (R138) on that, and Quant's activation-reason revision
    (R141) on that, the single head."""
    from alembic.config import Config
    from alembic.script import ScriptDirectory

    config = Config()
    config.set_main_option("script_location", str(REPO / "server/alembic"))
    script = ScriptDirectory.from_config(config)
    assert script.get_heads() == ["d5e6f7a8b9c1"]
    assert script.get_revision("d5e6f7a8b9c1").down_revision == "c4d5e6f7a8b0"
    assert script.get_revision("c4d5e6f7a8b0").down_revision == "b1c2d3e4f5a7"
    assert script.get_revision("b1c2d3e4f5a7").down_revision == "a0b1c2d3e4f5"
    assert script.get_revision("a0b1c2d3e4f5").down_revision == "f9a0b1c2d3e4"
    assert script.get_revision("f9a0b1c2d3e4").down_revision == "e8f9a0b1c2d3"
    assert script.get_revision("e8f9a0b1c2d3").down_revision == "d6e7f8a9b0c1"
    assert script.get_revision("d6e7f8a9b0c1").down_revision == "c5d6e7f8a9b0"
    assert script.get_revision("c5d6e7f8a9b0").down_revision == "b4c5d6e7f8a9"
    assert script.get_revision("b4c5d6e7f8a9").down_revision == "a3b4c5d6e7f8"
    assert script.get_revision("a3b4c5d6e7f8").down_revision == "f2a3b4c5d6e7"
    assert script.get_revision("f2a3b4c5d6e7").down_revision == "e1f2a3b4c5d6"
    assert script.get_revision("e1f2a3b4c5d6").down_revision == "d0e1f2a3b4c5"
    assert script.get_revision("d0e1f2a3b4c5").down_revision == "c9d0e1f2a3b4"
    assert script.get_revision("c9d0e1f2a3b4").down_revision == "b8c9d0e1f2a3"
    assert script.get_revision("b8c9d0e1f2a3").down_revision == "a7b8c9d0e1f2"
    assert script.get_revision("a7b8c9d0e1f2").down_revision == "f6a7b8c9d0e1"
    assert script.get_revision("f6a7b8c9d0e1").down_revision == "e5f6a7b8c9d0"
    assert script.get_revision("e5f6a7b8c9d0").down_revision == "d4e5f6a7b8c9"


def test_the_theme_revision_round_trips(monkeypatch):
    """Upgrade then downgrade, recorded: the downgrade rewrites the rows the
    narrower checks would refuse before it narrows them, then drops the table
    the upgrade created (spec §3). CI runs the real round trip and
    `alembic check` against Postgres."""
    module = _revision_module()
    calls = []

    class Recorder:
        def __getattr__(self, name):
            return lambda *args, **kwargs: calls.append((name, args, kwargs))

    monkeypatch.setattr(module, "op", Recorder())

    module.upgrade()
    assert calls[0][0] == "create_table" and calls[0][1][0] == "site_theme"
    created = {(args[0], args[2]) for name, args, _ in calls if name == "create_check_constraint"}
    assert created == {
        ("ck_hunter_profiles_apply_mode",
         "apply_mode IN ('copilot', 'review_each', 'review_documents', 'auto_strong', 'auto_all', "
         "'autonomous', 'paused')"),
        ("ck_hunter_searches_apply_mode",
         "apply_mode_override IS NULL OR apply_mode_override IN ('copilot', 'review_each', "
         "'review_documents', 'auto_strong', 'auto_all', 'autonomous', 'paused')"),
        ("ck_hunter_profiles_jobs_per_day_alerts", "jobs_per_day_alerts BETWEEN 0 AND 50"),
    }
    # The revision's text matches what the models declare, so `alembic check` agrees.
    assert dict(created)["ck_hunter_profiles_apply_mode"] == _checks("profiles")["ck_hunter_profiles_apply_mode"]
    assert dict(created)["ck_hunter_searches_apply_mode"] == _checks("searches")["ck_hunter_searches_apply_mode"]
    assert (
        dict(created)["ck_hunter_profiles_jobs_per_day_alerts"]
        == _checks("profiles")["ck_hunter_profiles_jobs_per_day_alerts"]
    )

    calls.clear()
    module.downgrade()
    names = [name for name, _, _ in calls]
    executes = [args[0] for name, args, _ in calls if name == "execute"]
    assert executes == [
        "UPDATE hunter.profiles SET apply_mode = 'auto_strong' WHERE apply_mode = 'autonomous'",
        "UPDATE hunter.searches SET apply_mode_override = 'auto_strong' WHERE apply_mode_override = 'autonomous'",
        "UPDATE hunter.profiles SET jobs_per_day_alerts = 1 WHERE jobs_per_day_alerts = 0",
    ]
    assert names.index("create_check_constraint") > max(i for i, n in enumerate(names) if n == "execute")
    assert names[-1] == "drop_table" and calls[-1][1] == ("site_theme",)
    narrowed = {args[0]: args[2] for name, args, _ in calls if name == "create_check_constraint"}
    assert "autonomous" not in narrowed["ck_hunter_profiles_apply_mode"]
    assert "autonomous" not in narrowed["ck_hunter_searches_apply_mode"]
    assert narrowed["ck_hunter_profiles_jobs_per_day_alerts"] == "jobs_per_day_alerts BETWEEN 1 AND 50"
    assert "GRANT" not in THEME_REVISION.read_text(encoding="utf-8")


# --- Spec 2026-10-28, Phase B: search scope and Workday boards (R23, R26) -----------------------


def test_scope_default_is_listed_when_a_search_names_boards():
    from server.schemas.hunter import SearchCriteria

    criteria = SearchCriteria(**{"roles": ["SRE"], "boards": [{"ats": "lever", "token": "acme"}]})
    assert criteria.scope == "listed"


def test_scope_default_is_known_without_boards_and_v1_v2_rows_still_parse():
    from server.schemas.hunter import SearchCriteria

    assert SearchCriteria().scope == "known"
    assert SearchCriteria(**{"roles": ["Backend Engineer"], "min_salary": 100000}).scope == "known"  # v1
    assert SearchCriteria(**{"boards": [], "hide_ghost": False}).scope == "known"  # v2


def test_scope_default_never_overrides_a_stated_scope():
    from pydantic import ValidationError

    from server.schemas.hunter import CRITERIA_VERSION, SearchCriteria

    assert CRITERIA_VERSION == 3
    criteria = SearchCriteria(scope="all", boards=[{"ats": "lever", "token": "acme"}])
    assert criteria.scope == "all"
    assert SearchCriteria(**criteria.model_dump(mode="json")).scope == "all"
    assert SearchCriteria(scope="listed").scope == "listed"
    with pytest.raises(ValidationError):
        SearchCriteria(scope="everywhere")


def test_workday_board_columns_are_additive():
    tables = _hunter_tables()
    boards = tables["boards"]
    assert boards.c.host.nullable and boards.c.host.type.length == 253
    assert boards.c.site.nullable and boards.c.site.type.length == 100
    check = next(c for c in boards.constraints if getattr(c, "name", None) == "ck_hunter_boards_ats")
    assert "'workday'" in str(check.sqltext)
    assert not any(getattr(c, "name", None) == "uq_hunter_boards_ats_region_token" for c in boards.constraints)


def test_the_workday_revision_round_trips():
    """Revision B, recorded: the downgrade deletes Workday boards before it
    restores the narrower CHECK and the old unique key (CI runs it on Postgres)."""
    import importlib.util

    path = REPO / "server/alembic/versions/a7b8c9d0e1f2_hunter_workday_boards.py"
    spec = importlib.util.spec_from_file_location("revision_b", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    calls = []

    class Recorder:
        def __getattr__(self, name):
            return lambda *args, **kwargs: calls.append((name, args, kwargs))

    module.op = Recorder()
    module.upgrade()
    up = [(name, args[0]) for name, args, _ in calls]
    assert ("add_column", "boards") in up and ("drop_constraint", "uq_hunter_boards_ats_region_token") in up
    assert ("create_index", "uq_hunter_boards_ats_region_token_unsited") in up
    assert ("create_index", "uq_hunter_boards_ats_token_site") in up
    calls.clear()
    module.downgrade()
    down = [name for name, _, _ in calls]
    assert down[0] == "execute" and "DELETE FROM hunter.boards" in str(calls[0][1][0])
    assert down.count("drop_column") == 2 and "create_unique_constraint" in down


# --- Spec 2026-10-28, Phase C: the board directory (R31, R32) ---------------------------------


def test_board_imports_and_the_directory_index_are_the_specs():
    import sqlalchemy as sa

    from server.models.hunter._base import BOARD_ORIGINS, BOARD_ROW_ORIGINS

    tables = _hunter_tables()
    imports = tables["board_imports"]
    assert imports.c.source.type.length == 12 and not imports.c.source.nullable
    for column in ("rows_read", "boards_added", "boards_seen"):
        assert not imports.c[column].nullable and imports.c[column].server_default is not None
    assert imports.c.sha256.type.length == 64
    assert not [c for c in imports.constraints if isinstance(c, sa.UniqueConstraint)]  # every run adds a row
    check = next(c for c in imports.constraints if getattr(c, "name", None) == "ck_hunter_board_imports_source")
    assert str(check.sqltext) == "source IN ('common_crawl', 'csv')"
    index = next(i for i in tables["boards"].indexes if i.name == "ix_hunter_boards_directory")
    assert [c.name for c in index.columns] == ["last_polled_at"]
    for dialect in ("postgresql", "sqlite"):
        assert str(index.dialect_options[dialect]["where"]) == "origin = 'directory' AND disabled_at IS NULL"
    # `boards.origin` may say `directory`; nobody follows a board with it.
    assert BOARD_ROW_ORIGINS == BOARD_ORIGINS + ("directory",) and "directory" not in BOARD_ORIGINS


def test_the_directory_revision_round_trips():
    """Revision C, recorded: the table and the index, both dropped again (CI
    runs it and `alembic check` on Postgres)."""
    import importlib.util

    import sqlalchemy as sa

    path = REPO / "server/alembic/versions/b8c9d0e1f2a3_hunter_board_directory.py"
    spec = importlib.util.spec_from_file_location("revision_c", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    calls = []

    class Recorder:
        def __getattr__(self, name):
            return lambda *args, **kwargs: calls.append((name, args, kwargs))

    module.op = Recorder()
    module.upgrade()
    assert [(name, args[0]) for name, args, _ in calls] == [
        ("create_table", "board_imports"), ("create_index", "ix_hunter_boards_directory"),
    ]
    checks = [arg for arg in calls[0][1] if isinstance(arg, sa.CheckConstraint)]
    assert [str(c.sqltext) for c in checks] == ["source IN ('common_crawl', 'csv')"]
    assert str(calls[1][2]["postgresql_where"]) == str(calls[1][2]["sqlite_where"]) == (
        "origin = 'directory' AND disabled_at IS NULL"
    )
    calls.clear()
    module.downgrade()
    assert [(name, args[0]) for name, args, _ in calls] == [
        ("drop_index", "ix_hunter_boards_directory"), ("drop_table", "board_imports"),
    ]
    assert "GRANT" not in path.read_text(encoding="utf-8")


def test_search_api_usage_is_the_specs():
    """Revision D's table (spec 2026-10-28, §3, R33): one row per provider and
    UTC day, its calls defaulted to 0."""
    import sqlalchemy as sa

    table = _hunter_tables()["search_api_usage"]
    assert [column.name for column in table.primary_key.columns] == ["provider", "day"]
    assert set(table.c.keys()) == {"provider", "day", "calls"}
    assert table.c.provider.type.length == 16 and isinstance(table.c.day.type, sa.Date)
    assert not table.c.calls.nullable and table.c.calls.server_default is not None


def test_the_search_api_revision_round_trips():
    """Revision D, recorded: the table, dropped again (CI runs it and
    `alembic check` on Postgres)."""
    import importlib.util

    path = REPO / "server/alembic/versions/c9d0e1f2a3b4_hunter_search_api_usage.py"
    spec = importlib.util.spec_from_file_location("revision_d", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    calls = []

    class Recorder:
        def __getattr__(self, name):
            return lambda *args, **kwargs: calls.append((name, args, kwargs))

    module.op = Recorder()
    module.upgrade()
    assert [(name, args[0], kwargs.get("schema")) for name, args, kwargs in calls] == [
        ("create_table", "search_api_usage", "hunter"),
    ]
    calls.clear()
    module.downgrade()
    assert [(name, args[0]) for name, args, _ in calls] == [("drop_table", "search_api_usage")]
    assert "GRANT" not in path.read_text(encoding="utf-8")


def test_the_narrative_anchors_and_outreach_revision_round_trips():
    """Revision adding narrative_anchors on profiles and outreach_drafts on applications."""
    import importlib.util

    path = REPO / "server/alembic/versions/d0e1f2a3b4c5_hunter_narrative_anchors_and_outreach.py"
    spec = importlib.util.spec_from_file_location("revision_anchors", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    calls = []

    class Recorder:
        def __getattr__(self, name):
            return lambda *args, **kwargs: calls.append((name, args, kwargs))

    module.op = Recorder()
    module.upgrade()
    added_cols = [(name, args[0], args[1].name, kwargs.get("schema")) for name, args, kwargs in calls if name == "add_column"]
    assert added_cols == [
        ("add_column", "profiles", "narrative_anchors", "hunter"),
        ("add_column", "applications", "outreach_drafts", "hunter"),
    ]
    calls.clear()
    module.downgrade()
    dropped_cols = [(name, args[0], args[1], kwargs.get("schema")) for name, args, kwargs in calls if name == "drop_column"]
    assert dropped_cols == [
        ("drop_column", "applications", "outreach_drafts", "hunter"),
        ("drop_column", "profiles", "narrative_anchors", "hunter"),
    ]
    assert "GRANT" not in path.read_text(encoding="utf-8")


def test_use_search_api_is_a_defaulted_criteria_key():
    """Phase D (R33): a stored search without it parses as off, still version 3."""
    from server.schemas.hunter import CRITERIA_VERSION, SearchCriteria

    assert SearchCriteria(**{"roles": ["SRE"]}).use_search_api is False
    assert SearchCriteria(use_search_api=True).use_search_api is True
    assert CRITERIA_VERSION == 3
