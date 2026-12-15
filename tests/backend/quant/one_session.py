"""`OneSessionAtATime`: worker-loop tests' session factory over a shared SQLite connection.

The loop records a job's outcome in the job's own task while the loop polls in another, and an
in-memory database is one connection every session shares: one task's ROLLBACK lands between the
other's flushed UPDATE and its COMMIT, and the write is lost (`serial_discovery_polls` in
tests/backend/conftest.py). PostgreSQL gives each session its own connection, so a
`TEST_DATABASE_URL` run keeps the real concurrency.
"""

import asyncio
import os
from contextlib import asynccontextmanager

# The suite's default database: one in-memory connection every session shares.
SHARED_CONNECTION = os.getenv("TEST_DATABASE_URL", "sqlite").startswith("sqlite")


class OneSessionAtATime:
    """Sessions from one task at a time. A task may nest sessions; another task waits for the
    outermost to close."""

    def __init__(self, made):
        self._made = made
        self._lock = asyncio.Lock()
        self._owner = None
        self._depth = 0

    @asynccontextmanager
    async def __call__(self):
        me = asyncio.current_task()
        if self._owner is not me:
            await self._lock.acquire()
            self._owner = me
        self._depth += 1
        try:
            async with self._made() as session:
                yield session
        finally:
            self._depth -= 1
            if self._depth == 0:
                self._owner = None
                self._lock.release()
