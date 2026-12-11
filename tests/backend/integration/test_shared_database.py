"""The suite's in-memory database outlives its engine's one connection.

SQLAlchemy invalidates - closes - a connection when a query is cancelled in
flight, and SQLite drops an in-memory database with its last connection. The
test engine has a single connection (StaticPool, tests/backend/conftest.py), so
until the conftest anchored the database one cancelled query cost the xdist
worker its schema, and every later test on it failed with "no such table"
(spec 2026-12-11-claude-setup-audit-fixes R42).
"""
import asyncio

import pytest
from sqlalchemy import event, text

# Long enough to still be running when it is cancelled, on any machine. The
# cancelled task waits for it all the same: closing the connection queues
# behind the statement in aiosqlite's thread.
SLOW = (
    "WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c WHERE x < 2000000) "
    "SELECT count(*) FROM c"
)


@pytest.mark.asyncio
async def test_a_cancelled_query_keeps_the_schema(db_session):
    engine = db_session.bind
    # The listener runs on the event loop's thread (SQLAlchemy's greenlet), so it
    # may set an asyncio.Event directly.
    started = asyncio.Event()
    invalidated = []

    def on_execute(conn, cursor, statement, parameters, context, executemany):
        if statement == SLOW:
            started.set()

    def on_invalidate(dbapi_connection, record, exception):
        invalidated.append(exception)

    async def slow():
        async with engine.connect() as conn:
            await conn.execute(text(SLOW))

    event.listen(engine.sync_engine, "before_cursor_execute", on_execute)
    event.listen(engine.sync_engine.pool, "invalidate", on_invalidate)
    try:
        task = asyncio.create_task(slow())
        await asyncio.wait_for(started.wait(), timeout=30)
        await asyncio.sleep(0.01)
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task
    finally:
        event.remove(engine.sync_engine, "before_cursor_execute", on_execute)
        event.remove(engine.sync_engine.pool, "invalidate", on_invalidate)

    assert invalidated, "the cancel did not invalidate the connection, so this proved nothing"
    async with engine.connect() as conn:
        tables = (await conn.execute(text(
            "SELECT count(*) FROM sqlite_master WHERE type = 'table' AND name = 'users'"))).scalar()
    assert tables == 1, "the cancelled query took the schema with it"
