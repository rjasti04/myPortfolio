"""The worker's database session factory.

`DATABASE_URL` names the least-privilege `hunter_worker` role (R50), so every
statement `store.py` issues must fit its column grants. The engine is the
worker's own rather than `server.db.database.engine`: a small pool for one
job at a time, and pre-ping because a worker idles between jobs.
"""

from typing import Callable

from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine


def session_factory(url: str) -> Callable[[], AsyncSession]:
    engine = create_async_engine(url, echo=False, pool_size=2, max_overflow=1, pool_pre_ping=True)
    return async_sessionmaker(bind=engine, class_=AsyncSession, expire_on_commit=False)


async def dispose(factory) -> None:
    bind = getattr(factory, "kw", {}).get("bind")
    if bind is not None:
        await bind.dispose()
