"""Revision e6f7a8b9c0d2 drops Network's and Prep's four tables, and its
downgrade puts them back, empty, as revision u4d5e6f7a8b9 created them
(spec 2026-12-23, N2).

Runs both directions against a real SQLite database, as
test_narrative_anchor_cleanup.py does; CI runs the full upgrade/downgrade chain
and `alembic check` against Postgres.
"""
import importlib.util
import uuid
from pathlib import Path

import sqlalchemy as sa
from alembic.migration import MigrationContext
from alembic.operations import Operations

REPO = Path(__file__).resolve().parents[3]
REVISION = REPO / "server/alembic/versions/e6f7a8b9c0d2_drop_hunter_network_and_prep.py"
PHASE3 = REPO / "server/alembic/versions/u4d5e6f7a8b9_hunter_phase3.py"
DROPPED = ["contacts", "contact_interactions", "interview_sessions", "company_briefs"]
INDEXES = {
    "contacts": {"ix_hunter_contacts_user_company", "ix_hunter_contacts_follow_up"},
    "contact_interactions": {"ix_hunter_contact_interactions_contact"},
    "interview_sessions": {"ix_hunter_interview_sessions_user_created"},
    "company_briefs": {"ix_hunter_company_briefs_user_created"},
}


def _load():
    spec = importlib.util.spec_from_file_location("drop_network_prep_revision", REVISION)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _database():
    """`users` and `hunter.applications` trimmed to what the four tables refer to."""
    # StaticPool keeps one connection, so the attached `hunter` schema survives.
    engine = sa.create_engine("sqlite://", poolclass=sa.pool.StaticPool)
    with engine.begin() as conn:
        conn.exec_driver_sql("ATTACH DATABASE ':memory:' AS hunter")
    metadata = sa.MetaData()
    sa.Table("users", metadata, sa.Column("id", sa.Uuid, primary_key=True))
    sa.Table(
        "applications", metadata,
        sa.Column("id", sa.Uuid, primary_key=True),
        sa.Column("user_id", sa.Uuid, nullable=False),
        sa.UniqueConstraint("id", "user_id"),
        schema="hunter",
    )
    metadata.create_all(engine)
    return engine


def _run(engine, module, monkeypatch, step):
    with engine.begin() as conn:
        monkeypatch.setattr(module, "op", Operations(MigrationContext.configure(conn)))
        step()


def _hunter_tables(engine):
    return set(sa.inspect(engine).get_table_names(schema="hunter"))


def test_the_revision_sits_on_the_previous_head():
    module = _load()
    assert (module.revision, module.down_revision) == ("e6f7a8b9c0d2", "d5e6f7a8b9c1")


def test_the_downgrade_restores_exactly_what_phase_3_created():
    """Written out by hand, so held to the original text: a drifted column,
    CHECK or index here would make `downgrade -1` leave a different schema."""
    phase3 = PHASE3.read_text(encoding="utf-8")
    original = phase3[phase3.index("    op.create_table('contacts',"):phase3.index("    op.create_table('sponsor_imports',")]
    source = REVISION.read_text(encoding="utf-8")
    restored = source[source.index("def downgrade() -> None:\n") + len("def downgrade() -> None:\n"):]
    assert restored.strip() == original.strip()


def test_downgrade_then_upgrade_round_trips_the_four_tables(monkeypatch):
    module = _load()
    engine = _database()
    assert _hunter_tables(engine) == {"applications"}

    _run(engine, module, monkeypatch, module.downgrade)
    assert _hunter_tables(engine) == {"applications", *DROPPED}
    inspector = sa.inspect(engine)
    for table, names in INDEXES.items():
        assert {ix["name"] for ix in inspector.get_indexes(table, schema="hunter")} == names, table
    # Recreated with their CHECKs: a bad relationship is refused, a good one stored.
    user_id = uuid.uuid4()
    with engine.begin() as conn:
        conn.exec_driver_sql(
            "INSERT INTO hunter.contacts (id, user_id, full_name, created_at, updated_at)"
            " VALUES (?, ?, 'Grace Example', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)",
            (uuid.uuid4().hex, user_id.hex),
        )
    try:
        with engine.begin() as conn:
            conn.exec_driver_sql(
                "INSERT INTO hunter.contacts (id, user_id, full_name, relationship, created_at, updated_at)"
                " VALUES (?, ?, 'Bad Example', 'boss', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)",
                (uuid.uuid4().hex, user_id.hex),
            )
    except sa.exc.IntegrityError:
        pass
    else:
        raise AssertionError("ck_hunter_contacts_relationship was not restored")

    _run(engine, module, monkeypatch, module.upgrade)
    # The four are gone, rows and all, and the table they referred to is untouched.
    assert _hunter_tables(engine) == {"applications"}
