"""DATABASE_URL is accepted the way hosted Postgres consoles hand it out.

Supabase's dashboard gives `postgresql://` (or the older `postgres://`), which
SQLAlchemy maps to a sync driver this project does not install, and a pasted
URL may carry libpq's `sslmode`, which asyncpg rejects. A password with special
characters arrives percent-encoded, and the `%` used to crash Alembic's config
parser before the engine was ever built.
"""

import os
import subprocess
import sys
from pathlib import Path

import pytest

from server.config.env import normalise_database_url

ROOT = Path(__file__).resolve().parents[3]
SESSION_POOLER = "postgres.abcdefghijkl:p%40ss%3Aw%2Frd%25@aws-0-us-east-1.pooler.supabase.com:5432/postgres"


@pytest.mark.parametrize("scheme", ["postgres", "postgresql"])
def test_a_consoles_url_gets_the_async_driver(scheme):
    assert normalise_database_url(f"{scheme}://{SESSION_POOLER}") == f"postgresql+asyncpg://{SESSION_POOLER}"


@pytest.mark.parametrize("query, expected", [
    ("?sslmode=require", "?ssl=require"),
    ("?application_name=rj&sslmode=verify-full", "?application_name=rj&ssl=verify-full"),
    ("?ssl=require", "?ssl=require"),
])
def test_libpq_sslmode_becomes_asyncpgs_ssl(query, expected):
    url = normalise_database_url(f"postgresql://{SESSION_POOLER}{query}")
    assert url == f"postgresql+asyncpg://{SESSION_POOLER}{expected}"


@pytest.mark.parametrize("url", [
    "postgresql+asyncpg://postgres:postgres@localhost:5432/rjwebapp",
    "postgresql+asyncpg://u:p@h/db?ssl=require",
    "sqlite+aiosqlite:///:memory:",
    "sqlite+aiosqlite:///./sslmode=x.db",
    "postgresql+psycopg://u:p@h/db?sslmode=require",
])
def test_anything_else_passes_through(url):
    assert normalise_database_url(url) == url


def test_a_percent_encoded_password_is_kept_byte_for_byte():
    assert "p%40ss%3Aw%2Frd%25" in normalise_database_url(f"postgresql://{SESSION_POOLER}")


def test_alembic_takes_a_url_with_a_percent_sign(tmp_path):
    """`env.py` escapes `%` for the config parser. Unescaped, any URL-encoded
    password failed with "invalid interpolation syntax" before connecting."""
    database = tmp_path / "rj%25test.db"
    env = {**os.environ, "DATABASE_URL": f"sqlite+aiosqlite:///{database}", "PYTHONPATH": str(ROOT)}
    result = subprocess.run(
        [sys.executable, "-m", "alembic", "current"],
        cwd=ROOT / "server", env=env, capture_output=True, text=True, timeout=120,
    )
    assert result.returncode == 0, result.stderr
    assert "interpolation" not in result.stderr


def test_the_api_engine_pings_and_recycles_pooled_connections():
    """A connection Postgres or a proxy dropped while pooled used to fail its next
    request with a 500 before the pool noticed."""
    from server.db.database import engine

    assert engine.pool._pre_ping is True
    assert engine.pool._recycle == 1800
