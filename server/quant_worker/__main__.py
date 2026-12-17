"""`python -m server.quant_worker [run | ingest ... | cycle ... | repair-runs]`: the worker process (R3, R5-R7).

Every subcommand first refuses to start, with exit code 78, while the
environment holds a credential `guard.py` forbids - before anything that
touches the database is imported. Then the configuration is loaded and
`DATABASE_URL` is pointed at the worker's own URL (`config.bind_orm_database_url`)
before any model is imported.

`run` (the default) is the worker loop: role check -> advisory lock ->
heartbeat thread -> per poll: scheduler tick, claim the next job a free slot
may take, run it in its own process under a memory cap (`child.py`, R117,
R118), record its outcome, and close any backtest run its job left `running`
(`runs.py`, R121: also at start and every ten minutes), and raise an alert for a job that failed
(`incidents.py`, R131). A start after an unclean stop raises one too (R130). Kinds without a handler stay queued; a handler
that has put its own job back in the queue (a pre-empted sensitivity grid,
`engine/research.py`) returns `{"yielded": True, ...}` and nothing is
recorded - the job resumes on its next claim. SIGTERM and SIGINT stop it
between jobs: nothing new is claimed, the jobs in flight finish, and the
last beat says `stopped`. While a deployment is in the paper book and paper trading is
armed (`broker.factory.make_broker`), each tick hands the scheduler the
broker's `MarketClock`, read at most every 30 minutes (half-days); a failed read
is logged by type and the scheduler falls back to the NYSE calendar.

`ingest` is the operator's one-shot ingest (backfill, daily, T-bill CSV), and
`cycle --kind {post_close,protective,rebalance} --date YYYY-MM-DD [--dry-run]`
the one-shot trading cycle (PR 4 contract Q14; the first production cycle is a
dry run, ADR-035). Both take the same lock, so stop the service first.
`repair-runs` lists the runs `runs.py` would close; `repair-runs --apply`
closes them under the same lock (R123).

Exit codes are in `guard.py`.
"""

import argparse
import asyncio
import logging
import json
import signal
import sys
from datetime import date, datetime, timedelta, timezone
from typing import Awaitable, Callable, Mapping, Optional

from server.quant_worker import VERSION, config, guard
from server.quant_worker.child import JOB_FAILED_DETAIL, YIELDED, redact  # noqa: F401 - re-exported

logger = logging.getLogger("quant_worker")

PROG = "python -m server.quant_worker"

# An in-process handler (tests): `await handler(job)` with the claimed row.
Handler = Callable[[object], Awaitable[Optional[dict]]]
# How long the run loop keeps a broker `MarketClock` before reading it again.
MARKET_CLOCK_REFRESH = timedelta(minutes=30)
# The kinds an operator may run by hand (Q14); intraday slots are the scheduler's alone.
CLI_CYCLE_KINDS = ("post_close", "protective", "rebalance")
# `cycle`'s exit codes besides 0 (it ran, whether or not it stopped at a gate) and guard's.
EXIT_CYCLE_FAILED = 1
EXIT_CYCLE_REFUSED = 2


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


def default_handlers(cfg: config.WorkerConfig, factory) -> dict[str, Handler]:
    """The production handlers (`handlers.py`) as in-process callables over `factory`. `run` starts
    each job in a child instead (`child.HANDLERS`); these serve tests and one-off debugging. Every
    handler imports its module lazily, so a kind never run never loads its code."""
    from server.quant_worker import child

    def bind(path: str) -> Handler:
        async def call(job) -> Optional[dict]:
            return await child.resolve(path)(job, cfg, factory)
        return call

    return {kind: bind(path) for kind, path in child.HANDLERS.items()}


class MarketClocks:
    """The broker's `MarketClock` for the scheduler, read at most every `refresh`.

    The broker is built only when a deployment is in the paper book (R56: a shadow-only
    worker builds no HTTP client) and `make_broker` arms one (R57: None with paper trading
    off or a key missing, and then no client is constructed). A failed build or read is
    logged by type only - never its text, which could carry a key - and is never fatal:
    `get` keeps the last good clock, and the scheduler falls back to the NYSE calendar."""

    def __init__(self, cfg: config.WorkerConfig, *, make_broker=None, refresh: timedelta = MARKET_CLOCK_REFRESH):
        self._cfg = cfg
        self._make = make_broker
        self._refresh = refresh
        self._broker = None
        self._value = None
        self._read_at: Optional[datetime] = None
        self._retry_at: Optional[datetime] = None

    @property
    def armed(self) -> bool:
        """Whether this worker's configuration could build a broker at all."""
        cfg = self._cfg
        return bool(cfg.paper_trading_enabled and cfg.alpaca_key_id and cfg.alpaca_secret_key)

    def _build(self):
        make = self._make
        if make is None:
            # Lazy: the HTTP client loads only when paper trading is armed and needed.
            from server.quant_worker.broker import factory as broker_factory

            make = broker_factory.make_broker
        return make(self._cfg)

    async def get(self, factory, now: datetime):
        """The current clock, or None (no broker, or it has not answered yet)."""
        if self._broker is None:
            if not self.armed or (self._retry_at is not None and now < self._retry_at):
                return None
            from server.quant_worker import scheduler

            async with factory() as session:
                wanted = await scheduler.paper_book_running(session)
            if not wanted:
                return None
            try:
                broker = self._build()
            except Exception as exc:
                logger.error("quant_worker_broker_build_failed error=%s", type(exc).__name__)
                broker = None
            if broker is None:
                self._retry_at = now + self._refresh
                return None
            self._broker = broker
        if self._read_at is None or now - self._read_at >= self._refresh:
            self._read_at = now
            try:
                self._value = await self._broker.clock()
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                logger.error("quant_worker_market_clock_failed error=%s", type(exc).__name__)
        return self._value

    async def aclose(self) -> None:
        broker, self._broker = self._broker, None
        if broker is None:
            return
        try:
            await broker.aclose()
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            logger.error("quant_worker_broker_close_failed error=%s", type(exc).__name__)


async def _sleep(stop: asyncio.Event, seconds: float) -> None:
    try:
        await asyncio.wait_for(stop.wait(), seconds)
    except TimeoutError:
        pass


def free_kinds(kinds, running, max_heavy: int) -> tuple[str, ...]:
    """The kinds a free slot may take now (R118), in `kinds`' order: a heavy kind while fewer than
    `max_heavy` heavy jobs run, a light kind while no light job does; never an ingest beside a
    research job or another ingest (both would hold a lake's worth of memory, and two ingests
    would write the lake at once), nor a research job beside an ingest; nor a broker check beside
    a trading cycle (R138: both spend the one paper account's rate budget, and a 429 stops the
    cycle)."""
    from server.quant_worker import child

    heavy = [r.job.kind for r in running if r.weight == "heavy"]
    light = [r.job.kind for r in running if r.weight == "light"]
    out = []
    for kind in kinds:
        if child.weight(kind) == "light":
            if light:
                continue
            if kind == "broker_check" and "trading_cycle" in heavy:
                continue
        else:
            if len(heavy) >= max_heavy:
                continue
            if kind == "ingest" and any(k in child.RESEARCH_KINDS or k == "ingest" for k in heavy):
                continue
            if kind in child.RESEARCH_KINDS and "ingest" in heavy:
                continue
        out.append(kind)
    return tuple(out)


async def _deployment_of(factory, job) -> tuple[object, Optional[str]]:
    """The deployment a job is about, for the heartbeat: its own column, else a backtest's version."""
    from sqlalchemy import select

    from server.models.quant import QuantDeployment, QuantDeploymentVersion

    try:
        async with factory() as session:
            deployment_id = job.deployment_id
            version_id = (job.payload or {}).get("deployment_version_id") if isinstance(job.payload, dict) else None
            if deployment_id is None and version_id:
                deployment_id = await session.scalar(
                    select(QuantDeploymentVersion.deployment_id).where(QuantDeploymentVersion.id == version_id))
            name = None if deployment_id is None else await session.scalar(
                select(QuantDeployment.name).where(QuantDeployment.id == deployment_id))
            await session.rollback()
            return deployment_id, name
    except Exception as exc:  # best effort: the heartbeat goes without a name
        logger.warning("quant_worker_deployment_lookup_failed job=%s error=%s", job.id, type(exc).__name__)
        return None, None


async def _in_process(cfg, handler: Handler, job):
    """A test's handler, run in this process with the same outcome rules as a child."""
    from server.quant_worker import child

    try:
        result = await handler(job)
    except Exception as exc:
        logger.error("quant_worker_job_failed job=%s kind=%s error=%s", job.id, job.kind,
                     redact(f"{type(exc).__name__}: {exc}", cfg.secrets))
        return child.Outcome(error=child.classify(exc, cfg.secrets))
    if isinstance(result, dict) and result.get(YIELDED) is True:
        return child.Outcome(result=result, yielded=True)
    return child.Outcome(result=result)


async def _execute(cfg, factory, job, status, clock, *, handler: Optional[Handler] = None,
                   handler_path: Optional[str] = None) -> None:
    """Run one claimed job - in a child (production) or in process (a test's `handler`) - and
    record its outcome."""
    from server.quant_worker import child, jobs

    weight = child.weight(job.kind)
    cap = cfg.job_memory_mb if weight == "heavy" else cfg.light_job_memory_mb
    spec = child.ChildJob(id=job.id, kind=job.kind, payload=job.payload, attempts=job.attempts or 1,
                          deployment_id=job.deployment_id)
    deployment_id, name = await _deployment_of(factory, job)
    running = child.Running(job=spec, started_at=clock(), cap_mb=cap, weight=weight, deployment_id=deployment_id,
                            deployment_name=name)
    status.start(running)
    logger.info("quant_worker_job_started job=%s kind=%s weight=%s cap_mb=%d", job.id, job.kind, weight, cap)
    try:
        if handler is not None:
            outcome = await _in_process(cfg, handler, job)
        else:
            outcome = await child.run_in_child(spec, cfg, cap_mb=cap, handler_path=handler_path, running=running)
    except Exception as exc:  # whatever went wrong, the job is finished and alerted, never left running
        logger.error("quant_worker_job_process_failed job=%s kind=%s error=%s", job.id, job.kind, type(exc).__name__)
        outcome = child.Outcome(error=child.start_failed_error(exc))
    finally:
        status.finish(running)
    if outcome.yielded and outcome.error is None:
        # The handler put the job back in the queue itself, finished work saved: nothing to record.
        logger.info("quant_worker_job_yielded job=%s kind=%s", job.id, job.kind)
        return
    error = outcome.error
    try:
        async with factory() as session:
            await jobs.finish(session, job, result=outcome.result, error=outcome.error, now=clock())
    except Exception as exc:
        # Most likely a result that is not JSON. Record the failure rather than
        # leave the job running; if even that fails, the next start fails it.
        logger.error("quant_worker_job_finish_failed job=%s error=%s", job.id, type(exc).__name__)
        error = f"the result could not be stored ({type(exc).__name__})"
        try:
            async with factory() as session:
                await jobs.finish(session, job, error=error, now=clock())
        except Exception as again:
            logger.error("quant_worker_job_finish_failed job=%s error=%s", job.id, type(again).__name__)
    else:
        logger.info("quant_worker_job_finished job=%s kind=%s status=%s peak_mb=%s", job.id, job.kind, job.status,
                    outcome.peak_mb)
    if error is not None:
        from server.quant_worker import incidents

        await incidents.job_failed(factory, job_id=job.id, kind=job.kind, error=error, deployment_id=deployment_id,
                                   deployment_name=name, attempts=job.attempts, now=clock())  # R131
    # A job whose process died never closed its runs; close them from its record now (R121).
    await close_orphaned_runs(factory, clock)


async def close_orphaned_runs(factory, clock: Callable[[], datetime]) -> list:
    """`runs.close_orphaned_runs`, best effort: a failure is logged and the next sweep retries."""
    from server.quant_worker import runs

    try:
        async with factory() as session:
            closed = await runs.close_orphaned_runs(session, now=clock())
    except Exception as exc:
        logger.error("quant_worker_orphaned_runs_failed error=%s", type(exc).__name__)
        return []
    for row in closed:
        logger.warning("quant_worker_orphaned_run_closed run=%s closes=%s job=%s job_status=%s", row.run_id, row.what,
                       row.job_id, row.job_status)
    return closed


async def repair_runs(factory, *, apply: bool, lock=None) -> tuple[int, list[dict]]:
    """`repair-runs` (R123): what R121 would close, as dicts; with `apply`, close them in one
    transaction under `lock` (the worker's advisory lock: the service must be stopped). Returns
    (exit code, rows)."""
    from server.quant_worker import runs

    if not apply:
        async with factory() as session:
            found = await runs.find_orphaned_runs(session)
            await session.rollback()
        return 0, [row.as_dict() for row in found]
    if lock is None or not await lock.acquire():
        return guard.EXIT_SECOND_INSTANCE, []
    try:
        async with factory() as session:
            closed = await runs.close_orphaned_runs(session)
        return 0, [row.as_dict() for row in closed]
    finally:
        await lock.release()


async def _wait(stop: asyncio.Event, wake: asyncio.Event, seconds: float) -> None:
    """Sleep until the poll interval passes, a stop is asked for or a slot frees up."""
    waiters = [asyncio.ensure_future(stop.wait()), asyncio.ensure_future(wake.wait())]
    try:
        await asyncio.wait(waiters, timeout=seconds, return_when=asyncio.FIRST_COMPLETED)
    finally:
        for waiter in waiters:
            waiter.cancel()
        await asyncio.gather(*waiters, return_exceptions=True)


async def run(
    cfg: config.WorkerConfig,
    factory,
    *,
    lock,
    handlers: Optional[Mapping[str, Handler]] = None,
    child_handlers: Optional[Mapping[str, str]] = None,
    clock: Callable[[], datetime] = _utcnow,
    stop: Optional[asyncio.Event] = None,
    market_clocks: Optional[MarketClocks] = None,
    heartbeat_factory: Optional[Callable[[], object]] = None,
) -> int:
    """The worker loop; returns the exit code. `lock` is any object with async
    `acquire() -> bool`, `alive() -> bool` and `release()` (`db.AdvisoryLock` in production).
    Jobs run in child processes with `child.HANDLERS` (or `child_handlers`, "module:function"
    per kind); `handlers` runs a test's callables in this process instead. `heartbeat_factory`
    builds the heartbeat thread's session factory on that thread (R119); without it the beat
    is a task on this loop. `market_clocks` defaults to a `MarketClocks` over this configuration."""
    from server.quant_worker import child, db, jobs, runs, scheduler

    stop = stop or asyncio.Event()
    paths = dict(child.HANDLERS if child_handlers is None else child_handlers)
    kinds = tuple(handlers) if handlers is not None else tuple(paths)
    market_clocks = MarketClocks(cfg) if market_clocks is None else market_clocks

    problem = await db.confinement_problem(factory)
    if problem:
        sys.stderr.write(f"quant-worker: refusing to start, {problem}: the database guards bind that role only\n")
        return guard.EXIT_FORBIDDEN_ENV
    if not await lock.acquire():
        logger.error("quant_worker_second_instance worker=%s", cfg.worker_id)
        sys.stderr.write("quant-worker: another worker holds the advisory lock; refusing to start a second one\n")
        await db.raise_second_instance_alert(factory, cfg.worker_id, now=clock())
        return guard.EXIT_SECOND_INSTANCE

    heartbeat_task = beater = None
    status = jobs.WorkerStatus()
    tasks: dict[asyncio.Task, object] = {}
    clean = False  # only a stop that ran its course writes the `stopped` phase
    try:
        from server.quant_worker import incidents

        previous = await incidents.previous_run(factory)  # before the orphans are failed and the first beat
        async with factory() as session:
            orphans = await jobs.fail_orphans(session, now=clock())
        if orphans:
            logger.warning("quant_worker_orphans_failed count=%d", orphans)
        await close_orphaned_runs(factory, clock)  # R121: their runs too
        await incidents.after_restart(factory, previous, worker_id=cfg.worker_id, now=clock())  # R130, R131
        heartbeat = jobs.Heartbeat(
            factory, cfg.worker_id, started_at=clock(), status=status, clock=clock, interval=cfg.heartbeat_seconds,
        )
        # The first beat lands before any work does; the thread (or task) keeps it fresh.
        await heartbeat.beat()
        if heartbeat_factory is not None:
            beater = jobs.HeartbeatThread(heartbeat, heartbeat_factory, db.dispose)
            beater.start()
        else:
            heartbeat_task = asyncio.create_task(heartbeat.run(stop), name="quant-worker-heartbeat")
        logger.info("quant_worker_started worker=%s version=%s kinds=%s max_heavy=%d", cfg.worker_id, VERSION,
                    ",".join(kinds), cfg.max_heavy_jobs)

        wake = asyncio.Event()
        next_sweep = clock() + timedelta(seconds=runs.SWEEP_SECONDS)
        while not stop.is_set():
            # The lock's connection is checked before every claim: if it dropped,
            # PostgreSQL released the lock and another worker may hold it now.
            if not await lock.alive():
                logger.error("quant_worker_lock_lost worker=%s", cfg.worker_id)
                sys.stderr.write("quant-worker: the advisory lock's connection was lost; stopping\n")
                for task in tasks:
                    task.cancel()  # kills its child; the next worker's start fails the job
                return guard.EXIT_LOCK_LOST
            if clock() >= next_sweep:
                await close_orphaned_runs(factory, clock)
                next_sweep = clock() + timedelta(seconds=runs.SWEEP_SECONDS)
            job = None
            wanted = free_kinds(kinds, list(tasks.values()), cfg.max_heavy_jobs)
            try:
                market = await market_clocks.get(factory, clock())
                async with factory() as session:
                    await scheduler.tick(session, now=clock(), ingest_at=cfg.ingest_at, market=market)
                if wanted:
                    async with factory() as session:
                        job = await jobs.claim_next(session, cfg.worker_id, kinds=wanted, now=clock())
            except Exception as exc:  # the database is away; try again next poll
                logger.error("quant_worker_poll_failed error=%s", type(exc).__name__)
            if job is None:
                wake.clear()
                await _wait(stop, wake, cfg.poll_seconds)
                continue
            task = asyncio.create_task(
                _execute(cfg, factory, job, status, clock,
                         handler=None if handlers is None else handlers[job.kind],
                         handler_path=None if handlers is not None else paths[job.kind]),
                name=f"quant-job-{job.id}")
            tasks[task] = child.Running(job=job, started_at=clock(), cap_mb=0, weight=child.weight(job.kind))
            task.add_done_callback(lambda done: (tasks.pop(done, None), wake.set()))
        if tasks:
            logger.info("quant_worker_stopping_after_jobs count=%d", len(tasks))
            await asyncio.gather(*list(tasks), return_exceptions=True)
        logger.info("quant_worker_stopped worker=%s", cfg.worker_id)
        clean = True
        return 0
    finally:
        stop.set()
        if tasks:
            await asyncio.gather(*list(tasks), return_exceptions=True)
        status.stopped = clean
        if heartbeat_task is not None:
            heartbeat_task.cancel()
            await asyncio.gather(heartbeat_task, return_exceptions=True)
            if status.stopped:
                try:
                    await heartbeat.beat()
                except Exception as exc:
                    logger.error("quant_worker_heartbeat_failed error=%s", type(exc).__name__)
        if beater is not None:
            await asyncio.to_thread(beater.stop)  # its last beat carries the `stopped` phase
        await market_clocks.aclose()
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
        return await run(cfg, factory, lock=db.AdvisoryLock(db.engine_of(factory)), stop=stop,
                         heartbeat_factory=lambda: db.session_factory(cfg.database_url))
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


async def _cycle(cfg: config.WorkerConfig, args: argparse.Namespace) -> int:
    """`cycle`: one trading cycle, run once under the advisory lock (Q14)."""
    from server.quant_worker import db, jobs

    if _refuse_non_postgres(cfg.database_url):
        return guard.EXIT_FORBIDDEN_ENV
    factory = db.session_factory(cfg.database_url)
    try:
        problem = await db.confinement_problem(factory)
        if problem:
            sys.stderr.write(f"quant-worker: refusing to start, {problem}: the database guards bind that role only\n")
            return guard.EXIT_FORBIDDEN_ENV
        # One cycle at a time: the running worker holds this lock and runs its own.
        lock = db.AdvisoryLock(db.engine_of(factory))
        if not await lock.acquire():
            sys.stderr.write("quant-worker: the worker is running (it holds the advisory lock); stop quant-worker first\n")
            return guard.EXIT_SECOND_INSTANCE
        try:
            from server.quant_worker.cycle import runner

            payload = {"kind": args.kind, "session_date": args.date.isoformat(), "dry_run": bool(args.dry_run)}
            try:
                result = await runner.run_cycle_job(
                    payload, cfg=cfg, session_factory=factory, code_version=VERSION, job_id=None,
                )
            except jobs.JobRejected as exc:
                sys.stderr.write(f"quant-worker: the cycle was refused: {exc}\n")
                return EXIT_CYCLE_REFUSED
            except Exception as exc:
                logger.error("quant_worker_cycle_failed error=%s", redact(f"{type(exc).__name__}: {exc}", cfg.secrets))
                sys.stderr.write(f"quant-worker: the cycle failed ({type(exc).__name__}); the log has the detail\n")
                return EXIT_CYCLE_FAILED
            print(json.dumps(cycle_summary(payload, result), default=str))
            return 0
        finally:
            await lock.release()
    finally:
        await db.dispose(factory)


async def _repair_runs(cfg: config.WorkerConfig, args: argparse.Namespace) -> int:
    """`repair-runs [--apply]`: list the runs R121 closes; `--apply` closes them (R123)."""
    from server.quant_worker import db

    if _refuse_non_postgres(cfg.database_url):
        return guard.EXIT_FORBIDDEN_ENV
    factory = db.session_factory(cfg.database_url)
    try:
        problem = await db.confinement_problem(factory)
        if problem:
            sys.stderr.write(f"quant-worker: refusing to start, {problem}: the database guards bind that role only\n")
            return guard.EXIT_FORBIDDEN_ENV
        lock = db.AdvisoryLock(db.engine_of(factory)) if args.apply else None
        code, rows = await repair_runs(factory, apply=bool(args.apply), lock=lock)
        if code == guard.EXIT_SECOND_INSTANCE:
            sys.stderr.write("quant-worker: the worker is running (it holds the advisory lock) and closes these "
                             "itself at start and every ten minutes; stop quant-worker first to apply by hand\n")
            return code
        for row in rows:
            print(json.dumps(row))
        print(json.dumps({"applied": bool(args.apply), "count": len(rows)}))
        return code
    finally:
        await db.dispose(factory)


def cycle_summary(payload: dict, result) -> dict:
    """What `cycle` prints: the cycle id, the dry-run flag and the result's scalar fields
    (lists and mappings - orders, per-deployment detail - stay in the journal and the log).
    The flag is the result's when it has one: the runner may force a dry run (Q14)."""
    dry_run = result.get("dry_run", payload["dry_run"]) if isinstance(result, dict) else payload["dry_run"]
    summary = {"cycle_id": f"{payload['kind']}:{payload['session_date']}", "dry_run": dry_run}
    if isinstance(result, dict):
        for key, value in result.items():
            if isinstance(value, (str, int, float, bool)) or value is None:
                summary.setdefault(str(key), value)
    return summary


def _session_date(value: str) -> date:
    try:
        return date.fromisoformat(value)
    except ValueError:
        raise argparse.ArgumentTypeError("expected a date as YYYY-MM-DD") from None


def _parse(argv: list[str]) -> argparse.Namespace:
    parser = argparse.ArgumentParser(prog=PROG, description="Quant's research and paper-trading worker.")
    commands = parser.add_subparsers(dest="command")
    commands.add_parser("run", help="the worker loop (the default)")
    ingest_parser = commands.add_parser("ingest", help="a one-shot data ingest; stop the service first")
    if argv[:1] == ["ingest"]:
        # Lazy: only this subcommand needs the data layer.
        from server.quant_worker.data import ingest

        ingest.configure_parser(ingest_parser)
    cycle_parser = commands.add_parser("cycle", help="one trading cycle; stop the service first")
    cycle_parser.add_argument("--kind", required=True, choices=CLI_CYCLE_KINDS)
    cycle_parser.add_argument("--date", required=True, type=_session_date, metavar="YYYY-MM-DD",
                              help="the session the cycle is for")
    cycle_parser.add_argument("--dry-run", action="store_true",
                              help="read the paper account, send nothing (the first production cycle)")
    repair_parser = commands.add_parser(
        "repair-runs", help="list backtest runs left running by a job that ended (R123); --apply closes them")
    repair_parser.add_argument("--apply", action="store_true",
                               help="close them, under the advisory lock (stop the service first)")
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
    if args.command == "cycle":
        return asyncio.run(_cycle(cfg, args))
    if args.command == "repair-runs":
        return asyncio.run(_repair_runs(cfg, args))
    return asyncio.run(_amain(cfg))


if __name__ == "__main__":
    sys.exit(main())
