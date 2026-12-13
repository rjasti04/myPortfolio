"""Revision e8f9a0b1c2d3 adds the five permission columns, clears every
existing superuser grant with an audit row each, and only then adds the CHECK
(superuser-permissions spec R4).

Runs against a real SQLite database, as test_narrative_anchor_cleanup.py does;
CI runs the full upgrade/downgrade chain and `alembic check` against Postgres.
"""
import importlib.util
import uuid
from datetime import datetime, timezone
from pathlib import Path

import pytest
import sqlalchemy as sa
from alembic.migration import MigrationContext
from alembic.operations import Operations

from server.auth.permissions import PERMISSION_COLUMNS

REPO = Path(__file__).resolve().parents[3]
REVISION = REPO / "server/alembic/versions/e8f9a0b1c2d3_superuser_permissions.py"


def _load():
    spec = importlib.util.spec_from_file_location("superuser_permissions_revision", REVISION)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _database(spec):
    """spec: list of (email, superuser) -> (engine, users, audit_events, ids).

    The tables as they stand at `d6e7f8a9b0c1`, trimmed to the columns the
    revision touches."""
    engine = sa.create_engine("sqlite://", poolclass=sa.pool.StaticPool)
    metadata = sa.MetaData()
    users = sa.Table(
        "users", metadata,
        sa.Column("id", sa.Uuid, primary_key=True),
        sa.Column("email", sa.String, nullable=False),
        sa.Column("superuser_granted_at", sa.DateTime(timezone=True)),
    )
    audit_events = sa.Table(
        "audit_events", metadata,
        sa.Column("id", sa.Integer, primary_key=True, autoincrement=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("event_type", sa.String(64), nullable=False),
        sa.Column("actor_user_id", sa.Uuid),
        sa.Column("subject_user_id", sa.Uuid),
        sa.Column("ip_address", sa.String(64)),
        sa.Column("user_agent", sa.String(512)),
        sa.Column("details", sa.JSON),
    )
    metadata.create_all(engine)
    now = datetime.now(timezone.utc)
    ids = []
    with engine.begin() as conn:
        for email, superuser in spec:
            user_id = uuid.uuid4()
            conn.execute(users.insert().values(
                id=user_id, email=email, superuser_granted_at=now if superuser else None,
            ))
            ids.append(user_id)
    return engine, audit_events, ids


def _run(engine, module, monkeypatch, step):
    with engine.begin() as conn:
        monkeypatch.setattr(module, "op", Operations(MigrationContext.configure(conn)))
        step()


def _users(engine):
    return sa.Table("users", sa.MetaData(), autoload_with=engine)


def test_the_frozen_columns_match_the_permissions():
    module = _load()
    assert list(module.PERMISSION_COLUMNS) == list(PERMISSION_COLUMNS.values())
    assert module.down_revision == "d6e7f8a9b0c1"
    from server.models.user import SUPERUSER_PERMISSIONS_CHECK

    assert module.CHECK_SQL == SUPERUSER_PERMISSIONS_CHECK


def test_the_data_step_clears_every_grant_with_one_audit_row_each():
    module = _load()
    engine, audit_events, (first, second, plain) = _database([
        ("one@example.com", True), ("two@example.com", True), ("plain@example.com", False),
    ])
    with engine.begin() as conn:
        cleared = module.clear_superuser_grants(conn)
    assert sorted(cleared) == sorted([first, second])
    with engine.connect() as conn:
        grants = dict(conn.execute(sa.text("SELECT id, superuser_granted_at FROM users")).all())
        rows = conn.execute(sa.select(
            audit_events.c.event_type, audit_events.c.actor_user_id, audit_events.c.subject_user_id,
            audit_events.c.details, audit_events.c.created_at,
        )).all()
    assert all(value is None for value in grants.values())
    assert sorted(row.subject_user_id for row in rows) == sorted([first, second])
    for row in rows:
        assert row.event_type == "admin_superuser_revoked"
        assert row.actor_user_id is None
        assert row.details == {"previous_role": "superuser", "new_role": "user", "reason": "permissions_migration"}
        assert row.created_at is not None
    # The non-superuser is untouched: no audit row, nothing cleared it had.
    assert plain not in {row.subject_user_id for row in rows}


def test_nothing_to_clear_writes_nothing():
    module = _load()
    engine, audit_events, _ = _database([("plain@example.com", False)])
    with engine.begin() as conn:
        assert module.clear_superuser_grants(conn) == []
    with engine.connect() as conn:
        assert conn.scalar(sa.select(sa.func.count()).select_from(audit_events)) == 0


def test_the_upgrade_adds_the_columns_then_the_check_and_the_downgrade_drops_them(monkeypatch):
    module = _load()
    engine, audit_events, (granted, plain) = _database([
        ("granted@example.com", True), ("plain@example.com", False),
    ])
    _run(engine, module, monkeypatch, module.upgrade)

    users = _users(engine)
    columns = {column.name for column in users.columns}
    assert set(PERMISSION_COLUMNS.values()) <= columns
    with engine.connect() as conn:
        rows = conn.execute(sa.select(users)).mappings().all()
    for row in rows:
        assert row["superuser_granted_at"] is None
        assert not any(row[column] for column in PERMISSION_COLUMNS.values())
    with engine.connect() as conn:
        assert conn.scalar(sa.select(sa.func.count()).select_from(audit_events)) == 1

    # The CHECK now holds, both ways.
    for values in ({"superuser_granted_at": datetime.now(timezone.utc)}, {"perm_hunter": True}):
        with pytest.raises(sa.exc.IntegrityError):
            with engine.begin() as conn:
                conn.execute(users.update().where(users.c.id == plain).values(**values))
    with engine.begin() as conn:
        conn.execute(users.update().where(users.c.id == plain).values(
            superuser_granted_at=datetime.now(timezone.utc), perm_quant=True,
        ))
        conn.execute(users.update().where(users.c.id == plain).values(superuser_granted_at=None, perm_quant=False))

    _run(engine, module, monkeypatch, module.downgrade)
    columns = {column.name for column in _users(engine).columns}
    assert not set(PERMISSION_COLUMNS.values()) & columns
    # The cleared grant is not restored.
    with engine.connect() as conn:
        assert conn.scalar(sa.text("SELECT superuser_granted_at FROM users WHERE email = 'granted@example.com'")) is None
