"""`python -m server.quant_worker [run | ingest ...]`: the worker process (R3, R5-R7).

Every subcommand first refuses to start, with exit code 78, while the
environment holds a credential `guard.py` forbids - before anything that
touches the database is imported. Then the configuration is loaded and
`DATABASE_URL` is pointed at the worker's own URL (`config.bind_orm_database_url`)
before any model is imported.

`run` (the default) is the worker loop: role check -> advisory lock ->
heartbeat task -> per poll: scheduler tick, claim the next job among the kinds
with a handler, run it, record it. Kinds without a handler stay queued; a
handler that has put its own job back in the queue (a pre-empted sensitivity
grid, `engine/research.py`) returns `{"yielded": True, ...}` and nothing is
recorded - the job resumes on its next claim. SIGTERM and SIGINT stop it
between jobs. `ingest` is the operator's one-shot ingest
(backfill, daily, T-bill CSV); it takes the same lock, so stop the service first.

Exit codes are in `guard.py`.
"""

import argparse
import asyncio
import logging
import re
import signal
import sys
from datetime import datetime, timezone
from typing import Awaitable, Callable, Mapping, Optional

from server.quant_worker import VERSION, config, guard

logger = logging.getLogger("quant_worker")

PROG = "python -m server.quant_worker"
# Query-string credentials an HTTP error message may echo (Nasdaq Data Link takes `api_key=`).
_QUERY_SECRET = re.compile(r"(?i)\b(api_key|apikey|key_id|secret[a-z_]*|token|password)=([^&\s'\"]+)")

Handler = Callable[[object], Awaitable[Optional[dict]]]
# What `jobs.error` says after the exception's type, for anything but a JobRejected.
JOB_FAILED_DETAIL = "the job failed; the worker log has the detail"
# A handler's result with this key set to True: the handler requeued its own job (pre-emption).
YIELDED = "yielded"


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


def redact(message: str, secrets: tuple[str, ...] = ()) -> str:
    """Error text as it may be logged (or stored, for a JobRejected): no configured secret, no query credential."""
    for secret in secrets:
        if secret:
            message = message.replace(secret, "[redacted]")
    return _QUERY_SECRET.sub(r"\1=[redacted]", message)


def default_handlers(cfg: config.WorkerConfig, factory) -> dict[str, Handler]:
    """The job kinds this build can run: `ingest` (PR 1), `backtest` and `sensitivity_grid`
    (PR 2). `trading_cycle` and `monitoring` have no handler until PR 4, so they stay queued."""

    async def ingest_job(job) -> Optional[dict]:
        # Lazy: the data layer (and Polars with it) loads only when a job needs it.
        from server.quant_worker.data import ingest

        return await ingest.run_job(
            job.payload or {}, data_dir=cfg.data_dir, api_key=cfg.nasdaq_api_key, session_factory=factory,
            code_version=VERSION,
        )

    async def backtest_job(job) -> Optional[dict]:
        # Lazy, like the data layer: the engine loads only when a research job runs.
        from server.quant_worker.engine import research

        return await research.run_backtest_job(
            job.payload or {}, data_dir=cfg.data_dir, session_factory=factory, code_version=VERSION, job_id=job.id,
        )

    async def sensitivity_job(job) -> Optional[dict]:
        from server.quant_worker.engine import research

        return await research.run_sensitivity_job(
            job.payload or {}, data_dir=cfg.data_dir, session_factory=factory, job_id=job.id,
        )

    return {"ingest": ingest_job, "backtest": backtest_job, "sensitivity_grid": sensitivity_job}


async def _sleep(stop: asyncio.Event, seconds: float) -> None:
    try:
        await asyncio.wait_for(stop.wait(), seconds)
    except TimeoutError:
        pass


async def _execute(cfg, factory, handler: Handler, job, status, clock) -> None:
    from server.quant_worker import jobs

    status.start(job)
    result, error = None, None
    logger.info("quant_worker_job_started job=%s kind=%s", job.id, job.kind)
    try:
        result = await handler(job)
    except Exception as exc:
        # `jobs.error` is served to the admin: the exception's type and a fixed
        # sentence, never its text (a path, a line of a vendor file), except a
        # JobRejected's, which is a fixed sentence by contract. The log, local
        # to the host, keeps the redacted text.
        logger.error("quant_worker_job_failed job=%s kind=%s error=%s", job.id, job.kind,
                     redact(f"{type(exc).__name__}: {exc}", cfg.secrets))
        detail = str(exc) if isinstance(exc, jobs.JobRejected) else JOB_FAILED_DETAIL
        error = redact(f"{type(exc).__name__}: {detail}", cfg.secrets)
    finally:
        status.clear()
    if error is None and isinstance(result, dict) and result.get(YIELDED) is True:
        # The handler put the job back in the queue itself, finished work saved: nothing to record.
        logger.info("quant_worker_job_yielded job=%s kind=%s", job.id, job.kind)
        return
    try:
        async with factory() as session:
            await jobs.finish(session, job, result=result, error=error, now=clock())
    except Exception as exc:
        # Most likely a result that is not JSON. Record the failure rather than
        # leave the job running; if even that fails, the next start fails it.
        logger.error("quant_worker_job_finish_failed job=%s error=%s", job.id, type(exc).__name__)
        try:
            async with factory() as session:
                await jobs.finish(session, job, error=f"the result could not be stored ({type(exc).__name__})",
                                  now=clock())
        except Exception as again:
            logger.error("quant_worker_job_finish_failed job=%s error=%s", job.id, type(again).__name__)
    else:
        logger.info("quant_worker_job_finished job=%s kind=%s status=%s", job.id, job.kind, job.status)


async def run(
    cfg: config.WorkerConfig,
    factory,
    *,
    lock,
    handlers: Optional[Mapping[str, Handler]] = None,
    clock: Callable[[], datetime] = _utcnow,
    stop: Optional[asyncio.Event] = None,
) -> int:
    """The worker loop; returns the exit code. `lock` is any object with async
    `acquire() -> bool`, `alive() -> bool` and `release()` (`db.AdvisoryLock` in production)."""
    from server.quant_worker import db, jobs, scheduler

    stop = stop or asyncio.Event()
    handlers = default_handlers(cfg, factory) if handlers is None else dict(handlers)

    problem = await db.confinement_problem(factory)
    if problem:
        sys.stderr.write(f"quant-worker: refusing to start, {problem}: the database guards bind that role only\n")
        return guard.EXIT_FORBIDDEN_ENV
    if not await lock.acquire():
        logger.error("quant_worker_second_instance worker=%s", cfg.worker_id)
        sys.stderr.write("quant-worker: another worker holds the advisory lock; refusing to start a second one\n")
        await db.raise_second_instance_alert(factory, cfg.worker_id, now=clock())
        return guard.EXIT_SECOND_INSTANCE

    heartbeat_task = None
    try:
        async with factory() as session:
            orphans = await jobs.fail_orphans(session, now=clock())
        if orphans:
            logger.warning("quant_worker_orphans_failed count=%d", orphans)
        status = jobs.WorkerStatus()
        heartbeat = jobs.Heartbeat(
            factory, cfg.worker_id, started_at=clock(), status=status, clock=clock, interval=cfg.heartbeat_seconds,
        )
        # The first beat lands before any work does; the task keeps it fresh.
        await heartbeat.beat()
        heartbeat_task = asyncio.create_task(heartbeat.run(stop), name="quant-worker-heartbeat")
        logger.info("quant_worker_started worker=%s version=%s kinds=%s", cfg.worker_id, VERSION, ",".join(handlers))

        while not stop.is_set():
            # The lock's connection is checked before every claim: if it dropped,
            # PostgreSQL released the lock and another worker may hold it now.
            if not await lock.alive():
                logger.error("quant_worker_lock_lost worker=%s", cfg.worker_id)
                sys.stderr.write("quant-worker: the advisory lock's connection was lost; stopping\n")
                return guard.EXIT_LOCK_LOST
            job = None
            try:
                async with factory() as session:
                    await scheduler.tick(session, now=clock(), ingest_at=cfg.ingest_at)
                if handlers:
                    async with factory() as session:
                        job = await jobs.claim_next(session, cfg.worker_id, kinds=tuple(handlers), now=clock())
            except Exception as exc:  # the database is away; try again next poll
                logger.error("quant_worker_poll_failed error=%s", type(exc).__name__)
            if job is None:
                await _sleep(stop, cfg.poll_seconds)
                continue
            await _execute(cfg, factory, handlers[job.kind], job, status, clock)
        logger.info("quant_worker_stopped worker=%s", cfg.worker_id)
        return 0
    finally:
        stop.set()
        if heartbeat_task is not None:
            heartbeat_task.cancel()
            await asyncio.gather(heartbeat_task, return_exceptions=True)
        await lock.release()


def _refuse_non_postgres(url: str) -> bool:
    from sqlalchemy.engine import make_url

    if make_url(url).get_backend_name() == "postgresql":
        return False
    sys.stderr.write("quant-worker: QUANT_DATABASE_URL must name a PostgreSQL database (the lock is an advisory lock)\n")
    return True


async def _amain(cfg: config.WorkerConfig) -> int:
    from server.quant_worker import db

    if _refuse_non_postgres(cfg.database_url):
        return guard.EXIT_FORBIDDEN_ENV
    factory = db.session_factory(cfg.database_url)
    try:
        stop = asyncio.Event()
        loop = asyncio.get_running_loop()
        for signum in (signal.SIGTERM, signal.SIGINT):
            loop.add_signal_handler(signum, stop.set)
        return await run(cfg, factory, lock=db.AdvisoryLock(db.engine_of(factory)), stop=stop)
    finally:
        await db.dispose(factory)


async def _ingest(cfg: config.WorkerConfig, args: argparse.Namespace) -> int:
    from server.quant_worker import db
    from server.quant_worker.data import ingest

    if _refuse_non_postgres(cfg.database_url):
        return guard.EXIT_FORBIDDEN_ENV
    factory = db.session_factory(cfg.database_url)
    try:
        problem = await db.confinement_problem(factory)
        if problem:
            sys.stderr.write(f"quant-worker: refusing to start, {problem}: the database guards bind that role only\n")
            return guard.EXIT_FORBIDDEN_ENV
        # One writer to the data directory and the snapshots at a time: the running
        # worker holds this lock, so a manual ingest waits for the service to stop.
        lock = db.AdvisoryLock(db.engine_of(factory))
        if not await lock.acquire():
            sys.stderr.write("quant-worker: the worker is running (it holds the advisory lock); stop quant-worker first\n")
            return guard.EXIT_SECOND_INSTANCE
        try:
            return await ingest.run_from_args(
                args, data_dir=cfg.data_dir, api_key=cfg.nasdaq_api_key, session_factory=factory,
                code_version=VERSION,
            )
        finally:
            await lock.release()
    finally:
        await db.dispose(factory)


def _parse(argv: list[str]) -> argparse.Namespace:
    parser = argparse.ArgumentParser(prog=PROG, description="Quant's research and paper-trading worker.")
    commands = parser.add_subparsers(dest="command")
    commands.add_parser("run", help="the worker loop (the default)")
    ingest_parser = commands.add_parser("ingest", help="a one-shot data ingest; stop the service first")
    if argv[:1] == ["ingest"]:
        # Lazy: only this subcommand needs the data layer.
        from server.quant_worker.data import ingest

        ingest.configure_parser(ingest_parser)
    return parser.parse_args(argv)


def main(argv: Optional[list[str]] = None) -> int:
    argv = sys.argv[1:] if argv is None else list(argv)
    forbidden = guard.forbidden_credentials()
    if forbidden:
        sys.stderr.write(
            "quant-worker: refusing to start, the environment holds a credential the worker must not: "
            + ", ".join(forbidden) + "\n"
        )
        return guard.EXIT_FORBIDDEN_ENV
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")
    try:
        cfg = config.load()
    except RuntimeError as exc:
        sys.stderr.write(f"quant-worker: {exc}\n")
        return guard.EXIT_FORBIDDEN_ENV
    config.bind_orm_database_url(cfg)
    args = _parse(argv)
    if args.command == "ingest":
        return asyncio.run(_ingest(cfg, args))
    return asyncio.run(_amain(cfg))


if __name__ == "__main__":
    sys.exit(main())
