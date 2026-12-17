"""Handlers the R117 tests run in a real child process (`child.run_in_child`), by import path.

Each is `await handler(job, cfg, factory)`; none touches the database, so the parent's test
database need not be reachable from the child.
"""

import asyncio
import os
import signal


from server.quant_worker import jobs


async def echo(job, cfg, factory):
    return {"echo": job.payload, "kind": job.kind, "pid": os.getpid()}


async def refuse(job, cfg, factory):
    raise jobs.JobRejected("the payload names no deployment")


async def crash(job, cfg, factory):
    raise RuntimeError(f"vendor said no to {cfg.nasdaq_api_key}")


async def yielded(job, cfg, factory):
    return {"yielded": True, "points": 3}


async def allocate(job, cfg, factory):
    """Hold `payload["mb"]` MB of touched memory long enough for the parent to see it."""
    held = bytearray(b"\x01") * (int(job.payload["mb"]) * 1024 * 1024)
    await asyncio.sleep(float(job.payload.get("hold", 10)))
    return {"held": len(held)}


async def die(job, cfg, factory):
    os.kill(os.getpid(), signal.SIGKILL)
    await asyncio.sleep(5)


async def baseline(job, cfg, factory):
    """The child's own anonymous memory, with what every production child imports loaded."""
    from server.quant_worker import child, db  # noqa: F401

    return {"anon_mb": child.anon_rss_mb(os.getpid())}


async def oversized(job, cfg, factory):
    """A result far larger than any job's summary (the parent reads at most `RESULT_MAX_BYTES`)."""
    return {"blob": "x" * (int(job.payload["mb"]) * 1024 * 1024)}
