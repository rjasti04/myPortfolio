"""The worker's database session factory.

`DATABASE_URL` names the least-privilege `hunter_worker` role (R50), so every
statement `store.py` issues must fit its column grants. The engine is the
worker's own rather than `server.db.database.engine`: a small pool for one
job at a time, and pre-ping because a worker idles between jobs.
"""

from typing import Callable, Optional

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from server.hunter_worker import config


def session_factory(url: str) -> Callable[[], AsyncSession]:
    engine = create_async_engine(url, echo=False, pool_size=2, max_overflow=1, pool_pre_ping=True)
    return async_sessionmaker(bind=engine, class_=AsyncSession, expire_on_commit=False)


async def confinement_problem(factory) -> Optional[str]:
    """Why this connection is not the confined worker role, or None.

    Every guard trigger starts `IF current_user <> 'hunter_worker' THEN RETURN NEW`, and the column grants
    are the role's own: started with the API's `DATABASE_URL` (a swapped `EnvironmentFile`), the worker
    would hold the API's privileges and none of the guards would fire. A membership would let the role
    `SET ROLE` out of them. PostgreSQL only: SQLite has neither roles nor this attack."""
    async with factory() as db:
        if db.get_bind().dialect.name != "postgresql":
            return None
        user = await db.scalar(text("SELECT current_user"))
        if user != config.DB_ROLE:
            return f"the database user is {user!r}, not {config.DB_ROLE!r}"
        memberships = await db.scalar(text(
            "SELECT count(*) FROM pg_auth_members m JOIN pg_roles r ON r.oid = m.member WHERE r.rolname = current_user"
        ))
        if memberships:
            return f"{config.DB_ROLE!r} is a member of another role, which it could SET ROLE to"
    return None


async def dispose(factory) -> None:
    bind = getattr(factory, "kw", {}).get("bind")
    if bind is not None:
        await bind.dispose()
