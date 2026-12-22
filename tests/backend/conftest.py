import os
os.environ.setdefault("TESTING", "true")
os.environ.setdefault("DATABASE_URL", "sqlite+aiosqlite:///:memory:")
os.environ.setdefault("AWS_REGION", "us-east-1")
os.environ.setdefault("DEFAULT_MODEL_ID", "dummy-model-id")
# JWT_SECRET is required at import time and must clear the length floor; this
# throwaway value is for the test process only.
os.environ.setdefault("JWT_SECRET", "test-only-jwt-secret-not-for-any-real-deployment")
# No test may reach GeoJS; the geoip tests switch lookups on with a mock transport.
os.environ.setdefault("IP_GEOLOCATION_ENABLED", "false")

from httpx import AsyncClient, ASGITransport
from sqlalchemy.ext.asyncio import create_async_engine, async_sessionmaker, AsyncSession
from sqlalchemy import UUID, text
from sqlalchemy.ext.compiler import compiles
from sqlalchemy.pool import NullPool, StaticPool

from server.main import app
import os
from server.auth import security
from server.db.database import Base, get_db
from server.db.schemas import HUNTER_SCHEMA, QUANT_SCHEMA

# bcrypt at cost 4 (its floor) for the test process only: at the production cost
# of 12 every registration, login and reuse check burned ~250 ms of CPU, which is
# what pinned the 2-vCPU CI runner. get_password_hash reads the module global at
# call time, so the lazily built timing-equalisation hash follows it too.
# Production is untouched - test_bcrypt_test_cost.py asserts security.py still
# assigns 12. Hashes stored at cost 12 still verify: bcrypt reads cost from the hash.
security.BCRYPT_ROUNDS = 4

DATABASE_URL = os.getenv("TEST_DATABASE_URL", "sqlite+aiosqlite:///:memory:?cache=shared")
IS_SQLITE = DATABASE_URL.startswith("sqlite")


@compiles(UUID, "sqlite")
def _uuid_as_text_on_sqlite(type_, compiler, **kw):
    """Keep a UUID whose characters read as a number from becoming a float.

    SQLite gives a column declared `UUID` NUMERIC affinity, so an id that is all
    digits, or digits around one `e`, was stored as a REAL and failed when it was
    read back. This is the type SQLAlchemy gives its portable `Uuid` there.
    PostgreSQL's DDL is unchanged (test_sqlite_uuid_columns.py).
    """
    return "CHAR(32)"


if IS_SQLITE:
    # SQLite has no schemas, so Hunter's `hunter.*` and Quant's `quant.*`
    # tables are mapped onto the main database - DDL and queries alike. Table
    # and index names are unique across all three schemas for exactly this
    # reason (test_hunter_schema.py, tests/backend/quant/test_quant_models.py).
    # The PostgreSQL path below keeps the real schemas.
    engine = create_async_engine(
        DATABASE_URL,
        echo=False,
        connect_args={"check_same_thread": False},
        poolclass=StaticPool
    ).execution_options(schema_translate_map={HUNTER_SCHEMA: None, QUANT_SCHEMA: None})
else:
    engine = create_async_engine(DATABASE_URL, echo=False, poolclass=NullPool)

TestingSessionLocal = async_sessionmaker(
    bind=engine,
    class_=AsyncSession,
    expire_on_commit=False,
)

async def override_get_db():
    async with TestingSessionLocal() as session:
        try:
            yield session
        finally:
            await session.close()

app.dependency_overrides[get_db] = override_get_db

import pytest_asyncio

@pytest_asyncio.fixture(scope="session")
async def setup_db():
    async with engine.begin() as conn:
        if not IS_SQLITE:
            await conn.execute(text(f"CREATE SCHEMA IF NOT EXISTS {HUNTER_SCHEMA}"))
            await conn.execute(text(f"CREATE SCHEMA IF NOT EXISTS {QUANT_SCHEMA}"))
        await conn.run_sync(Base.metadata.drop_all)
        await conn.run_sync(Base.metadata.create_all)
    yield
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.drop_all)

@pytest_asyncio.fixture(scope="session")
async def async_client(setup_db):
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        yield client


@pytest_asyncio.fixture
async def db_session(setup_db):
    async with TestingSessionLocal() as session:
        yield session


# --- email verification -----------------------------------------------------
# Registration now issues a verification link and login refuses an unconfirmed
# address. The mail helper is patched once here to record the token rather than
# open an SMTP connection; tests redeem it through the real endpoint using
# tests.backend.helpers.register_verified_account.

import pytest
from server.services import auth_service
from tests.backend import helpers


@pytest.fixture(autouse=True)
def capture_verification_email(monkeypatch):
    monkeypatch.setattr(
        auth_service, "send_email_verification_email", helpers.capture_verification_email
    )
    yield helpers.SENT_VERIFICATION_TOKENS


# --- discovery polls on the shared SQLite connection -------------------------


@pytest.fixture(autouse=True)
def serial_discovery_polls(monkeypatch):
    """One discovery poll at a time under SQLite. Returns the real bound.

    The in-memory database is a single connection (`StaticPool`, above) that
    every session shares, so sessions in tasks running at once share one
    transaction: a task closing its session issues a ROLLBACK between another
    task's flushed UPDATE and its COMMIT, and that COMMIT then commits nothing.
    `discovery.run_pass` is the one place the services run sessions at once
    (`POLL_CONCURRENCY`), and a board whose `last_polled_at` was lost that way
    is polled again by the next pass - how
    `test_directory_sweep_rate_and_promotion` failed in CI and never locally.
    PostgreSQL gives each session its own connection, so production and a
    `TEST_DATABASE_URL` run keep the real bound.
    `test_pass_polls_concurrently_with_bound` puts it back for itself.
    """
    from server.services.hunter import discovery

    bound = discovery.POLL_CONCURRENCY
    if IS_SQLITE:
        monkeypatch.setattr(discovery, "POLL_CONCURRENCY", 1)
    return bound
