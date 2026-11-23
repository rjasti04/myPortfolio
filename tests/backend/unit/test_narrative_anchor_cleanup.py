"""Revision b4c5d6e7f8a9 clears the owner's seeded pillars from other profiles.

Weekly audit 20261109-C1: `d0e1f2a3b4c5` copied the owner's four career
pillars into every Hunter profile. The cleanup runs here against a real SQLite
database with two (and more) profiles; CI runs the full upgrade/downgrade chain
and `alembic check` against Postgres.
"""
import importlib.util
import uuid
from datetime import datetime, timezone
from pathlib import Path

import sqlalchemy as sa
from alembic.migration import MigrationContext
from alembic.operations import Operations

REPO = Path(__file__).resolve().parents[3]
REVISION = REPO / "server/alembic/versions/b4c5d6e7f8a9_clear_foreign_narrative_anchors.py"
SEED_REVISION = REPO / "server/alembic/versions/d0e1f2a3b4c5_hunter_narrative_anchors_and_outreach.py"


def _load(path: Path, name: str):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _tables():
    metadata = sa.MetaData()
    users = sa.Table(
        "users", metadata,
        sa.Column("id", sa.Uuid, primary_key=True),
        sa.Column("email", sa.String),
        sa.Column("email_verified_at", sa.DateTime(timezone=True)),
    )
    profiles = sa.Table(
        "profiles", metadata,
        sa.Column("id", sa.Uuid, primary_key=True),
        sa.Column("user_id", sa.Uuid),
        sa.Column("narrative_anchors", sa.JSON(none_as_null=True)),
        schema="hunter",
    )
    return metadata, users, profiles


def _run_upgrade(engine, module, monkeypatch, **env):
    for name in ("ADMIN_EMAIL", "OWNER_EMAIL"):
        monkeypatch.delenv(name, raising=False)
    for name, value in env.items():
        monkeypatch.setenv(name, value)
    with engine.begin() as conn:
        monkeypatch.setattr(module, "op", Operations(MigrationContext.configure(conn)))
        module.upgrade()


def _seeded_database(profiles_spec):
    """profiles_spec: list of (email, verified, anchors) -> (engine, profiles, ids)."""
    # StaticPool keeps one connection, so the attached `hunter` schema survives.
    engine = sa.create_engine("sqlite://", poolclass=sa.pool.StaticPool)
    with engine.begin() as conn:
        conn.exec_driver_sql("ATTACH DATABASE ':memory:' AS hunter")
    metadata, users, profiles = _tables()
    metadata.create_all(engine)
    ids = []
    now = datetime.now(timezone.utc)
    with engine.begin() as conn:
        for email, verified, anchors in profiles_spec:
            user_id, profile_id = uuid.uuid4(), uuid.uuid4()
            conn.execute(users.insert().values(id=user_id, email=email, email_verified_at=now if verified else None))
            conn.execute(profiles.insert().values(id=profile_id, user_id=user_id, narrative_anchors=anchors))
            ids.append(profile_id)
    return engine, profiles, ids


def _anchors(engine, profiles, profile_id):
    with engine.connect() as conn:
        return conn.execute(sa.select(profiles.c.narrative_anchors).where(profiles.c.id == profile_id)).scalar_one()


def test_the_frozen_copy_matches_the_seed():
    seed = _load(SEED_REVISION, "seed_revision")
    cleanup = _load(REVISION, "cleanup_revision")
    assert cleanup.SEEDED_NARRATIVE_ANCHORS == seed.DEFAULT_NARRATIVE_ANCHORS


def test_two_profiles_keep_only_the_owners_pillars(monkeypatch):
    module = _load(REVISION, "cleanup_revision")
    seed = module.SEEDED_NARRATIVE_ANCHORS
    engine, profiles, (owner_id, other_id) = _seeded_database([
        ("Owner@Example.com", True, seed),
        ("someone@example.com", True, seed),
    ])
    _run_upgrade(engine, module, monkeypatch, ADMIN_EMAIL="owner@example.com")
    assert _anchors(engine, profiles, owner_id) == seed
    assert _anchors(engine, profiles, other_id) is None


def test_a_users_own_anchors_and_an_unverified_owner_address(monkeypatch):
    module = _load(REVISION, "cleanup_revision")
    seed = module.SEEDED_NARRATIVE_ANCHORS
    own = [{"domain_trigger": "x", "pain_point": "y", "proof_points": "z"}]
    engine, profiles, (edited_id, unverified_id, empty_id) = _seeded_database([
        ("someone@example.com", True, own),
        ("owner@example.com", False, seed),
        ("third@example.com", True, None),
    ])
    _run_upgrade(engine, module, monkeypatch, OWNER_EMAIL=" OWNER@example.com ")
    assert _anchors(engine, profiles, edited_id) == own
    # The address alone is not the owner: resolve_role needs it verified.
    assert _anchors(engine, profiles, unverified_id) is None
    assert _anchors(engine, profiles, empty_id) is None


def test_owner_resolution_mirrors_settings():
    module = _load(REVISION, "cleanup_revision")
    from server.config.settings import _resolve_admin_email

    for env in ({}, {"ADMIN_EMAIL": " A@B.C "}, {"OWNER_EMAIL": "o@b.c"},
                {"ADMIN_EMAIL": "", "OWNER_EMAIL": "o@b.c"}, {"ADMIN_EMAIL": "a@b.c", "OWNER_EMAIL": "o@b.c"}):
        assert module.owner_email(env) == _resolve_admin_email(env), env


def test_the_kill_switch_leaves_no_owner():
    module = _load(REVISION, "cleanup_revision")
    seed = module.SEEDED_NARRATIVE_ANCHORS
    now = datetime.now(timezone.utc)
    rows = [("p1", "owner@example.com", now, seed)]
    assert module.foreign_seeded_profile_ids(rows, "") == ["p1"]


def test_the_downgrade_restores_nothing(monkeypatch):
    module = _load(REVISION, "cleanup_revision")
    calls = []

    class Recorder:
        def __getattr__(self, name):
            return lambda *args, **kwargs: calls.append(name)

    monkeypatch.setattr(module, "op", Recorder())
    module.downgrade()
    assert calls == []
