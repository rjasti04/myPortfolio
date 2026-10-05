import asyncio
from logging.config import fileConfig

from sqlalchemy import pool
from sqlalchemy.engine import Connection
from sqlalchemy.ext.asyncio import async_engine_from_config

from alembic import context

# this is the Alembic Config object, which provides
# access to the values within the .ini file in use.
config = context.config

# Interpret the config file for Python logging.
# This line sets up loggers basically.
if config.config_file_name is not None:
    fileConfig(config.config_file_name)

# add your model's MetaData object here
# for 'autogenerate' support
import os
import sys

# Ensure server is in path
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))

from dotenv import load_dotenv

from server.config.env import normalise_database_url
from server.models import Base
from server.db.schemas import include_name
target_metadata = Base.metadata

# Hunter's tables live in their own `hunter` schema (ADR-027). Without
# include_schemas autogenerate compares the default schema only and would never
# see them; with it alone it would compare every schema in the database.
# include_name narrows that to the two this project owns, offline and online.
SCHEMA_OPTIONS = {"include_schemas": True, "include_name": include_name}

# Safely load environment from .env files without shell sourcing
_repo_root = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
load_dotenv(os.path.join(_repo_root, ".env"))
load_dotenv(os.path.join(_repo_root, "server", ".env"))

# Set database URL dynamically from env
# No fallback: a migration run against a placeholder DSN is worse than one that
# refuses to start.
_database_url = os.environ.get("DATABASE_URL", "").strip()
if not _database_url:
    raise RuntimeError("DATABASE_URL must be set to run migrations")
# The same normalisation as the app's engine, so a hosted console's
# `postgresql://` URL migrates as pasted. The config parser treats `%` as
# interpolation, so a percent-encoded password is escaped to reach the engine
# intact rather than failing with "invalid interpolation syntax".
config.set_main_option("sqlalchemy.url", normalise_database_url(_database_url).replace("%", "%%"))

# other values from the config, defined by the needs of env.py,
# can be acquired:
# my_important_option = config.get_main_option("my_important_option")
# ... etc.


def run_migrations_offline() -> None:
    """Run migrations in 'offline' mode.

    This configures the context with just a URL
    and not an Engine, though an Engine is acceptable
    here as well.  By skipping the Engine creation
    we don't even need a DBAPI to be available.

    Calls to context.execute() here emit the given string to the
    script output.

    """
    url = config.get_main_option("sqlalchemy.url")
    context.configure(
        url=url,
        target_metadata=target_metadata,
        literal_binds=True,
        dialect_opts={"paramstyle": "named"},
        **SCHEMA_OPTIONS,
    )

    with context.begin_transaction():
        context.run_migrations()


def do_run_migrations(connection: Connection) -> None:
    context.configure(connection=connection, target_metadata=target_metadata, **SCHEMA_OPTIONS)

    with context.begin_transaction():
        context.run_migrations()


async def run_async_migrations() -> None:
    """In this scenario we need to create an Engine
    and associate a connection with the context.

    """

    connectable = async_engine_from_config(
        config.get_section(config.config_ini_section, {}),
        prefix="sqlalchemy.",
        poolclass=pool.NullPool,
    )

    async with connectable.connect() as connection:
        await connection.run_sync(do_run_migrations)

    await connectable.dispose()


def run_migrations_online() -> None:
    """Run migrations in 'online' mode."""

    asyncio.run(run_async_migrations())


if context.is_offline_mode():
    run_migrations_offline()
else:
    run_migrations_online()
