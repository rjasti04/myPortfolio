"""The secrets broker the browser worker talks to (R51, R52).

The `hunter-broker` lifespan task, started only when `HUNTER_BROKER_SOCKET` is
set and skipped under TESTING. It will serve a Unix stream socket, accept only
the worker's uid (`SO_PEERCRED`), speak `broker_protocol`'s frames and answer
the closed set of operations in `broker_protocol.OPS`, each bound to a live
lease. Until S17 fills it in, it serves nothing and the worker is reported
offline.
"""

import asyncio
from typing import Any, Callable, Optional

import structlog

logger = structlog.get_logger(__name__)


def worker_status() -> dict[str, Any]:
    """The worker's liveness as the last `ping` recorded it (`GET
    /automation/status`). Nothing pings yet, so it is offline."""
    return {"online": False, "last_ping_at": None}


async def serve(session_factory: Optional[Callable] = None) -> None:
    """Started from the lifespan when `HUNTER_BROKER_SOCKET` is set."""
    logger.info("hunter_broker_not_implemented")
    # Park until the lifespan cancels the task; the real server blocks on the
    # socket instead.
    await asyncio.Event().wait()
