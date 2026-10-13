"""`python -m server.hunter_worker`: the worker process (R48).

It refuses to start, with exit code 78, while its environment holds any
credential R48 names - before it imports anything that touches the database.
SIGTERM and SIGINT stop it between jobs: the job in flight finishes or stops
through its own fencing, and the browser and the pool are closed.
"""

import asyncio
import logging
import signal
import sys

from server.hunter_worker import config


async def _amain(cfg: config.WorkerConfig) -> int:
    from server.hunter_worker import db
    from server.hunter_worker.broker_client import BrokerClient
    from server.hunter_worker.runner import Runner

    stop = asyncio.Event()
    loop = asyncio.get_running_loop()
    for signum in (signal.SIGTERM, signal.SIGINT):
        loop.add_signal_handler(signum, stop.set)
    factory = db.session_factory(cfg.database_url)
    problem = await db.confinement_problem(factory)
    if problem:
        sys.stderr.write(f"hunter-worker: refusing to start, {problem}: the database guards bind that role only\n")
        await db.dispose(factory)
        return config.EXIT_FORBIDDEN_ENV
    client = BrokerClient(cfg.broker_socket)
    runner = Runner(cfg, factory, client)
    logging.getLogger("hunter_worker").info("hunter_worker_started worker=%s", cfg.worker_id)
    try:
        await runner.run_forever(stop)
    finally:
        await runner.close()
        await client.close()
        await db.dispose(factory)
    logging.getLogger("hunter_worker").info("hunter_worker_stopped worker=%s", cfg.worker_id)
    return 0


def main() -> int:
    forbidden = config.forbidden_credentials()
    if forbidden:
        sys.stderr.write(
            "hunter-worker: refusing to start, the environment holds a credential the worker must not: "
            + ", ".join(forbidden) + "\n"
        )
        return config.EXIT_FORBIDDEN_ENV
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")
    try:
        cfg = config.load()
    except RuntimeError as exc:
        sys.stderr.write(f"hunter-worker: {exc}\n")
        return config.EXIT_FORBIDDEN_ENV
    return asyncio.run(_amain(cfg))


if __name__ == "__main__":
    sys.exit(main())
