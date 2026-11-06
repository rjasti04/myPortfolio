from typing import AsyncGenerator
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine, async_sessionmaker
from sqlalchemy.orm import declarative_base
from server.config.env import database_url

# No fallback DSN: one meant a deployment with DATABASE_URL unset started
# cleanly and pointed at a database that does not exist. Read from config.env
# rather than config.settings so importing the ORM does not also demand the
# Bedrock and JWT configuration - alembic needs this module and none of that.
# A hosted console's `postgresql://` URL is accepted as pasted (config.env).
DATABASE_URL = database_url()
# pre_ping: a connection Postgres or a proxy dropped while it sat in the pool
# (a restart, a failover, an idle timeout) used to fail its next request with a
# 500 before the pool noticed. recycle retires connections before the usual
# server-side idle limits. The Hunter worker's engine already pings.
engine = create_async_engine(DATABASE_URL, echo=False, pool_pre_ping=True, pool_recycle=1800)
AsyncSessionLocal = async_sessionmaker(
    bind=engine,
    class_=AsyncSession,
    expire_on_commit=False,
)

Base = declarative_base()

async def get_db() -> AsyncGenerator[AsyncSession, None]:
    async with AsyncSessionLocal() as session:
        try:
            yield session
        finally:
            await session.close()
