"""The autopilot loop: Hunter Phase 2's scheduler (R62).

The `hunter-autopilot` lifespan task, started only when `HUNTER_WORKER_ENABLED`
and skipped under TESTING. Each pass will reap expired leases (R59), sweep
lapsed consent (R61), tailor queued applications in the background, auto-
approve what qualifies (R63), promote verified Workday applications and apply
exact portal suggestions (R74). Until S16 fills it in, a pass does nothing.
"""

import asyncio
from typing import Callable, Optional

import structlog

from server.config import settings

logger = structlog.get_logger(__name__)


async def run_pass(session_factory: Callable) -> None:
    """One autopilot pass. Each step is isolated per user and per step (R62)."""
    return None


async def run_autopilot(session_factory: Optional[Callable] = None) -> None:
    """Started from the lifespan; skipped under TESTING."""
    from server.db.database import AsyncSessionLocal

    factory = session_factory or AsyncSessionLocal
    while True:
        try:
            await run_pass(factory)
        except Exception as exc:  # noqa: BLE001 - one bad pass must not end the loop
            logger.error("hunter_autopilot_pass_failed", error=type(exc).__name__)
        await asyncio.sleep(settings.HUNTER_AUTOPILOT_INTERVAL_SECONDS)
