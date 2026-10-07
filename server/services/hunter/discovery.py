"""Board polling: Hunter Phase 2's discovery loop (R77).

The `hunter-discovery` lifespan task, skipped under TESTING. Each pass will
lease the due Greenhouse, Lever and Ashby boards the users' searches name, poll
them with a conditional GET through `fetch.py`'s guard, and turn new postings
into applications. Until S21 fills it in, a pass does nothing.
"""

import asyncio
from typing import Callable, Optional

import structlog

from server.config import settings

logger = structlog.get_logger(__name__)


async def run_pass(session_factory: Callable) -> None:
    """One discovery pass over the boards that are due."""
    return None


async def run_discovery(session_factory: Optional[Callable] = None) -> None:
    """Started from the lifespan; skipped under TESTING."""
    from server.db.database import AsyncSessionLocal

    factory = session_factory or AsyncSessionLocal
    while True:
        try:
            await run_pass(factory)
        except Exception as exc:  # noqa: BLE001 - one bad pass must not end the loop
            logger.error("hunter_discovery_pass_failed", error=type(exc).__name__)
        await asyncio.sleep(settings.HUNTER_DISCOVERY_INTERVAL_SECONDS)
