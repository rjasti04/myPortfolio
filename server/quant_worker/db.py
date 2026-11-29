"""The worker's engine, its role check, its single-instance lock and its alerts.

`QUANT_DATABASE_URL` names the least-privilege `quant_worker` role (R2), so
every statement here and in `jobs.py` fits its column grants
(`server/db/quant_worker_grants.py`). The engine is the worker's own rather
than `server.db.database.engine`: a small pool, and pre-ping because the
worker idles between jobs.
"""

import asyncio
import logging
import os
import socket
from datetime import datetime, timezone
from typing import Callable, Optional

from sqlalchemy import func, text
from sqlalchemy.dialects import postgresql, sqlite
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncEngine, AsyncSession, async_sessionmaker, create_async_engine

from server.db import quant_worker_grants as grants
from server.models.quant import QuantAlert

logger = logging.getLogger("quant_worker")

# One connection for the advisory lock (held for the process lifetime), one for
# the heartbeat task and one for the job in flight; one spare for a burst.
POOL_SIZE = 3
LOCK_STATEMENT_TIMEOUT_SECONDS = 10.0

# Every incident the worker raises is keyed under this prefix, which the API's
# watcher never uses; the alert guard trigger enforces it for `quant_worker`.
WORKER_INCIDENT_PREFIX = "worker:"
SECOND_INSTANCE_INCIDENT = WORKER_INCIDENT_PREFIX + "second_instance"


def session_factory(url: str) -> Callable[[], AsyncSession]:
    engine = create_async_engine(url, echo=False, pool_size=POOL_SIZE, max_overflow=1, pool_pre_ping=True)
    return async_sessionmaker(bind=engine, class_=AsyncSession, expire_on_commit=False)


def engine_of(factory) -> Optional[AsyncEngine]:
    return getattr(factory, "kw", {}).get("bind")


async def dispose(factory) -> None:
    bind = engine_of(factory)
    if bind is not None:
        await bind.dispose()


# What the role must not hold, as the labels a refusal names: an attribute
# that lifts it past grants or triggers, or a CREATE that would let it shadow
# what a guard function calls. Schemas are matched by OID among those that
# exist, so a database not yet migrated does not make the check itself fail.
# PostgreSQL 15+ grants no CREATE on `public` to PUBLIC; an older default
# would be refused here, as it should be.
_PRIVILEGE_PROBLEMS = text(
    "SELECT array_remove(ARRAY["
    "  CASE WHEN r.rolsuper THEN 'SUPERUSER' END,"
    "  CASE WHEN r.rolbypassrls THEN 'BYPASSRLS' END,"
    "  CASE WHEN r.rolcreaterole THEN 'CREATEROLE' END,"
    "  CASE WHEN r.rolcreatedb THEN 'CREATEDB' END,"
    "  CASE WHEN r.rolreplication THEN 'REPLICATION' END,"
    "  CASE WHEN has_database_privilege(current_user, current_database(), 'CREATE')"
    "       THEN 'CREATE on the database' END"
    "] || ARRAY("
    "  SELECT 'CREATE on schema ' || n.nspname::text FROM pg_namespace n"
    f" WHERE n.nspname IN ('{grants.SCHEMA}', 'public') AND has_schema_privilege(current_user, n.oid, 'CREATE')"
    "  ORDER BY n.nspname"
    "), NULL::text) FROM pg_roles r WHERE r.rolname = current_user"
)


async def confinement_problem(factory) -> Optional[str]:
    """Why this connection is not the confined worker role, or None.

    The guard triggers start `IF current_user <> 'quant_worker' THEN RETURN`, and
    the column grants are the role's own: started with the API's URL, the worker
    would hold the API's privileges and no guard would fire. A membership would
    let the role `SET ROLE` out of them; SUPERUSER or BYPASSRLS would lift it
    past them; CREATEROLE, CREATEDB or REPLICATION are powers it has no use for;
    and CREATE on `quant`, `public` or the database would let it shadow what a
    guard function calls. PostgreSQL only: SQLite has no roles."""
    async with factory() as db:
        if db.get_bind().dialect.name != "postgresql":
            return None
        user = await db.scalar(text("SELECT current_user"))
        if user != grants.ROLE:
            return f"the database user is {user!r}, not {grants.ROLE!r}"
        memberships = await db.scalar(text(
            "SELECT count(*) FROM pg_auth_members m JOIN pg_roles r ON r.oid = m.member WHERE r.rolname = current_user"
        ))
        if memberships:
            return f"{grants.ROLE!r} is a member of another role, which it could SET ROLE to"
        problems = await db.scalar(_PRIVILEGE_PROBLEMS)
        if problems:
            return f"{grants.ROLE!r} holds {', '.join(problems)}, more than the confined worker may"
    return None


class AdvisoryLock:
    """`pg_try_advisory_lock(ADVISORY_LOCK_KEY)` on a dedicated connection (R5).

    Session-level, so it is held for as long as that connection lives and is
    released by PostgreSQL the moment it dies - which is why `alive` is polled:
    a lost connection means another worker may already hold the lock. Each
    statement is committed straight away so the connection never sits idle in a
    transaction, where `idle_in_transaction_session_timeout` would kill it (and
    the lock with it).

    Tests inject any object with the same three coroutines.
    """

    def __init__(self, engine: AsyncEngine, key: int = grants.ADVISORY_LOCK_KEY):
        self._engine = engine
        self._key = key
        self._conn: Optional[AsyncConnection] = None

    async def acquire(self) -> bool:
        conn = await self._engine.connect()
        try:
            got = await asyncio.wait_for(
                conn.scalar(text("SELECT pg_try_advisory_lock(CAST(:key AS bigint))"), {"key": self._key}),
                LOCK_STATEMENT_TIMEOUT_SECONDS,
            )
            await conn.commit()
        except BaseException:
            await conn.close()
            raise
        if not got:
            await conn.close()
            return False
        self._conn = conn
        return True

    async def alive(self) -> bool:
        """Whether the lock's connection is up and still holds the lock."""
        if self._conn is None:
            return False
        try:
            held = await asyncio.wait_for(
                self._conn.scalar(text(
                    "SELECT EXISTS (SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND granted"
                    " AND pid = pg_backend_pid())"
                )),
                LOCK_STATEMENT_TIMEOUT_SECONDS,
            )
            await self._conn.commit()
        except Exception as exc:  # a dropped connection, a timeout: the lock is gone either way
            logger.error("quant_worker_lock_check_failed error=%s", type(exc).__name__)
            return False
        return bool(held)

    async def release(self) -> None:
        conn, self._conn = self._conn, None
        if conn is None:
            return
        try:
            await asyncio.wait_for(
                conn.execute(text("SELECT pg_advisory_unlock(CAST(:key AS bigint))"), {"key": self._key}),
                LOCK_STATEMENT_TIMEOUT_SECONDS,
            )
            await conn.commit()
        except Exception as exc:  # closing the connection releases it anyway
            logger.warning("quant_worker_lock_release_failed error=%s", type(exc).__name__)
        finally:
            try:
                await conn.close()
            except Exception:
                await conn.invalidate()


def dialect_insert(session: AsyncSession):
    """`INSERT ... ON CONFLICT` for the session's dialect: PostgreSQL in production, SQLite in the tests."""
    dialect = session.get_bind().dialect.name
    if dialect == "postgresql":
        return postgresql.insert
    if dialect == "sqlite":
        return sqlite.insert
    raise RuntimeError(f"unsupported database dialect {dialect!r}")


async def raise_alert(
    session: AsyncSession,
    *,
    incident_key: str,
    severity: str,
    kind: str,
    title: str,
    detail: Optional[dict] = None,
    now: Optional[datetime] = None,
) -> None:
    """Open an incident, or bump the open one with this key, and commit.

    Only `ALERT_INSERT_COLUMNS` and `ALERT_UPDATE_COLUMNS` are written: the
    email bookkeeping is the API's watcher's and the acknowledgement is the
    owner's. `created_at`, `updated_at` and `email_count` take their server
    defaults; `id` and `occurrences` their Python ones.
    """
    # The alert guard (revision c5d6e7f8a9b0) refuses any other key for this role;
    # failing here names the mistake instead of a permission error.
    if not incident_key.startswith(WORKER_INCIDENT_PREFIX):
        raise ValueError(f"a worker incident key must start with {WORKER_INCIDENT_PREFIX!r}")
    now = now or datetime.now(timezone.utc)
    table = QuantAlert.__table__
    insert = dialect_insert(session)(table).values(
        incident_key=incident_key, severity=severity, kind=kind, source="worker", title=title[:200],
        detail=detail, first_seen_at=now, last_seen_at=now,
    )
    statement = insert.on_conflict_do_update(
        index_elements=[table.c.incident_key],
        index_where=table.c.acknowledged_at.is_(None),
        set_={
            "detail": insert.excluded.detail,
            "last_seen_at": insert.excluded.last_seen_at,
            "occurrences": table.c.occurrences + 1,
            "updated_at": func.now(),
        },
    )
    await session.execute(statement)
    await session.commit()


async def raise_second_instance_alert(factory, worker_id: str, *, now: Optional[datetime] = None) -> None:
    """Best effort: the P1 for "a second worker tried to start" (Appendix C3). Never raises
    (cancellation aside); the refusal and its exit code stand whether or not this lands."""
    try:
        async with factory() as session:
            await raise_alert(
                session,
                incident_key=SECOND_INSTANCE_INCIDENT,
                severity="P1",
                kind="worker_second_instance",
                title="A second Quant worker tried to start and was refused",
                detail={"worker_id": worker_id, "host": socket.gethostname(), "pid": os.getpid()},
                now=now,
            )
    except Exception as exc:
        logger.error("quant_worker_alert_failed incident=%s error=%s", SECOND_INSTANCE_INCIDENT, type(exc).__name__)
