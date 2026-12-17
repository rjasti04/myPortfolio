"""Each claimed job in its own process, under a memory cap (spec R117, R118).

The worker loop (`__main__.run`) claims a job and hands it to `run_in_child`, which starts a
`spawn` child - a fresh interpreter, nothing inherited but the configuration and the job - and
waits for it without blocking the loop. The child raises its own `oom_score_adj` to 1000, so a
kernel OOM kill inside the unit takes the child rather than the worker; the unit's
`OOMPolicy=continue` keeps systemd from stopping the service when it does. The child ignores
SIGTERM and SIGINT, so a stop still lets the job in flight finish, as before.

The parent reads the child's anonymous RSS (`RssAnon`: memory-mapped files do not count, they are
the page cache's to evict) every `SAMPLE_SECONDS` and kills it past its cap. Every way a child can
end is an `Outcome` for `jobs.finish`:

- the handler's result, or its error - a `JobRejected` or `JobFailed` message as is, anything
  else as its type and `JOB_FAILED_DETAIL` (the log, local to the host, keeps the redacted text);
- `MemoryCapExceeded`: the parent killed it at its cap;
- `JobProcessKilled`: a signal ended it (SIGKILL: most likely the kernel's OOM killer);
- `JobProcessExited`: it exited without a word.

Weights (R118): `HEAVY_KINDS` build a panel or rewrite the lake, so at most
`QUANT_MAX_HEAVY_JOBS` (default 1) run at once, each under `QUANT_JOB_MEMORY_MB`; `LIGHT_KINDS` run
one at a time beside them under `QUANT_LIGHT_JOB_MEMORY_MB`. An ingest never starts beside a
research job, nor a research job beside an ingest.
"""

from __future__ import annotations

import asyncio
import importlib
import logging
import multiprocessing
import pickle
import re
import signal
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Optional

logger = logging.getLogger("quant_worker")

HEAVY_KINDS = frozenset({"backtest", "sensitivity_grid", "ingest", "trading_cycle"})
LIGHT_KINDS = frozenset({"monitoring", "broker_check"})
RESEARCH_KINDS = frozenset({"backtest", "sensitivity_grid"})
SAMPLE_SECONDS = 0.5
# The largest outcome the parent reads from a child: a job's result is a small JSON summary, so
# anything near this is a fault, and reading it whole would sit outside the child's memory cap.
RESULT_MAX_BYTES = 8 * 1024 * 1024
OOM_SCORE_ADJ = 1000
# The handler each kind runs in its child: "module:function", called as `await fn(job, cfg, factory)`.
HANDLERS = {
    "ingest": "server.quant_worker.handlers:ingest",
    "backtest": "server.quant_worker.handlers:backtest",
    "sensitivity_grid": "server.quant_worker.handlers:sensitivity_grid",
    "trading_cycle": "server.quant_worker.handlers:trading_cycle",
    "monitoring": "server.quant_worker.handlers:monitoring",
    "broker_check": "server.quant_worker.handlers:broker_check",
}
# What `jobs.error` says after the exception's type, for anything but a JobRejected or JobFailed.
JOB_FAILED_DETAIL = "the job failed; the worker log has the detail"
# A handler's result with this key set to True: the handler requeued its own job (pre-emption).
YIELDED = "yielded"
# Query-string credentials an HTTP error message may echo (Nasdaq Data Link takes `api_key=`).
_QUERY_SECRET = re.compile(r"(?i)\b(api_key|apikey|key_id|secret[a-z_]*|token|password)=([^&\s'\"]+)")


def redact(message: str, secrets: tuple[str, ...] = ()) -> str:
    """Error text as it may be logged (or stored, for a JobRejected or JobFailed): no configured secret, no query credential."""
    for secret in secrets:
        if secret:
            message = message.replace(secret, "[redacted]")
    return _QUERY_SECRET.sub(r"\1=[redacted]", message)


def weight(kind: str) -> str:
    return "light" if kind in LIGHT_KINDS else "heavy"


@dataclass(frozen=True)
class ChildJob:
    """What a handler sees of its job: the claimed row's id, kind, payload and attempt."""

    id: Any
    kind: str
    payload: Optional[dict]
    attempts: int = 1
    deployment_id: Any = None


@dataclass(frozen=True)
class Outcome:
    result: Optional[dict] = None
    error: Optional[str] = None
    yielded: bool = False
    peak_mb: Optional[int] = None


def memory_cap_error(cap_mb: int, peak_mb: int) -> str:
    return (f"MemoryCapExceeded: the job's process passed its {cap_mb} MB memory cap (peak {peak_mb} MB); "
            "the worker kept running")


def killed_error(signum: int) -> str:
    likely = ", most likely out of memory" if signum == signal.SIGKILL else ""
    return f"JobProcessKilled: the job's process was killed by signal {signum}{likely}"


def exited_error(code: Optional[int]) -> str:
    return f"JobProcessExited: the job's process exited with code {code} before reporting a result"


def start_failed_error(exc: BaseException) -> str:
    return f"JobProcessFailed: the worker could not start or follow the job's process ({type(exc).__name__})"


def result_too_large_error() -> str:
    return f"JobResultTooLarge: the job's process reported more than {RESULT_MAX_BYTES // (1024 * 1024)} MB"


def result_unreadable_error(exc: BaseException) -> str:
    return f"JobResultUnreadable: the job's process sent a result that could not be read ({type(exc).__name__})"


class ResultTooLarge(Exception):
    """The child's message was longer than `RESULT_MAX_BYTES`."""


def _read_outcome(receive) -> Any:
    """The child's message, at most `RESULT_MAX_BYTES`, unpickled. `Connection.recv_bytes` refuses
    a longer one with OSError("bad message length") before reading it."""
    try:
        data = receive.recv_bytes(maxlength=RESULT_MAX_BYTES)
    except OSError as exc:
        if "bad message length" in str(exc):
            raise ResultTooLarge() from None
        raise
    return pickle.loads(data)


def anon_rss_mb(pid: int) -> Optional[int]:
    """The process's anonymous resident memory in MB, or None when /proc cannot say."""
    try:
        text = Path(f"/proc/{pid}/status").read_text()
    except OSError:
        return None
    for line in text.splitlines():
        if line.startswith("RssAnon:"):
            return int(line.split()[1]) // 1024
    return None


def resolve(path: str):
    module, _, name = path.partition(":")
    return getattr(importlib.import_module(module), name)


def classify(exc: BaseException, secrets: tuple[str, ...]) -> str:
    """`jobs.error` for an exception: never its text unless it is a JobRejected or JobFailed."""
    from server.quant_worker import jobs

    detail = str(exc) if isinstance(exc, (jobs.JobRejected, jobs.JobFailed)) else JOB_FAILED_DETAIL
    return redact(f"{type(exc).__name__}: {detail}", secrets)


class LazySessionFactory:
    """`db.session_factory(url)`, built on the first session: a child whose job never opens one
    builds no engine and opens no connection."""

    def __init__(self, url: str):
        self.url = url
        self._factory = None

    def __call__(self):
        if self._factory is None:
            from server.quant_worker import db

            self._factory = db.session_factory(self.url)
        return self._factory()

    async def dispose(self) -> None:
        if self._factory is not None:
            from server.quant_worker import db

            await db.dispose(self._factory)


async def _run_handler(job: ChildJob, cfg, handler_path: str) -> Outcome:
    handler = resolve(handler_path)
    factory = LazySessionFactory(cfg.database_url)
    try:
        result = await handler(job, cfg, factory)
    except Exception as exc:
        logger.error("quant_worker_job_failed job=%s kind=%s error=%s", job.id, job.kind,
                     redact(f"{type(exc).__name__}: {exc}", cfg.secrets))
        return Outcome(error=classify(exc, cfg.secrets))
    finally:
        await factory.dispose()
    if isinstance(result, dict) and result.get(YIELDED) is True:
        return Outcome(result=result, yielded=True)
    return Outcome(result=result)


def child_main(job: ChildJob, cfg, handler_path: str, conn) -> None:
    """The child: lower its own OOM priority, ignore stop signals, run the handler, report."""
    signal.signal(signal.SIGTERM, signal.SIG_IGN)
    signal.signal(signal.SIGINT, signal.SIG_IGN)
    try:
        Path("/proc/self/oom_score_adj").write_text(str(OOM_SCORE_ADJ))
    except OSError:
        pass  # not Linux, or not allowed: the memory cap still holds
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")
    from server.quant_worker import config

    config.bind_orm_database_url(cfg)
    try:
        outcome = asyncio.run(_run_handler(job, cfg, handler_path))
    except BaseException as exc:  # the report must go out whatever happened
        outcome = Outcome(error=classify(exc, cfg.secrets))
    conn.send(outcome)
    conn.close()


def _stop(process) -> None:
    """Kill and reap the child if it was started; a no-op for one that never was."""
    if process.pid is None:
        return
    try:
        process.kill()
        process.join()
    except (OSError, ValueError):
        pass  # already gone


@dataclass
class Running:
    """A job in flight, as the heartbeat reports it (`jobs.WorkerStatus`)."""

    job: ChildJob
    started_at: Any
    cap_mb: int
    weight: str = "heavy"
    deployment_id: Any = None
    deployment_name: Optional[str] = None
    pid: Optional[int] = None
    peak_mb: int = 0


async def run_in_child(job: ChildJob, cfg, *, cap_mb: int, handler_path: Optional[str] = None,
                       running: Optional[Running] = None, sample_seconds: float = SAMPLE_SECONDS) -> Outcome:
    """Run `job` in a spawned child and wait for its outcome without blocking the loop."""
    ctx = multiprocessing.get_context("spawn")
    receive, send = ctx.Pipe(duplex=False)
    process = ctx.Process(target=child_main, args=(job, cfg, handler_path or HANDLERS[job.kind], send),
                          name=f"quant-job-{job.kind}", daemon=False)
    peak, outcome = 0, None
    try:
        starting = asyncio.ensure_future(asyncio.to_thread(process.start))
        try:
            await asyncio.shield(starting)
        except asyncio.CancelledError:
            # Let the start finish so the child it made can be killed (below), not left running.
            await asyncio.gather(starting, return_exceptions=True)
            raise
        except Exception as exc:  # EAGAIN or ENOMEM under pressure, TasksMax: the job fails, the worker runs on
            logger.error("quant_worker_job_start_failed job=%s kind=%s error=%s", job.id, job.kind, type(exc).__name__)
            _stop(process)
            return Outcome(error=start_failed_error(exc))
        finally:
            send.close()
        if running is not None:
            running.pid = process.pid
        while True:
            if receive.poll():
                try:
                    outcome = await asyncio.to_thread(_read_outcome, receive)
                except EOFError:
                    outcome = None
                except ResultTooLarge:
                    _stop(process)
                    logger.error("quant_worker_job_result_too_large job=%s kind=%s max_bytes=%d", job.id, job.kind,
                                 RESULT_MAX_BYTES)
                    return Outcome(error=result_too_large_error(), peak_mb=peak or None)
                except Exception as exc:  # a broken pipe, or an outcome that does not unpickle
                    _stop(process)
                    logger.error("quant_worker_job_result_unread job=%s kind=%s error=%s", job.id, job.kind,
                                 type(exc).__name__)
                    return Outcome(error=result_unreadable_error(exc), peak_mb=peak or None)
                break
            if not process.is_alive():
                if receive.poll():
                    continue
                break
            rss = anon_rss_mb(process.pid)
            if rss is not None:
                peak = max(peak, rss)
                if running is not None:
                    running.peak_mb = peak
                if rss > cap_mb:
                    process.kill()
                    await asyncio.to_thread(process.join)
                    logger.error("quant_worker_job_memory_cap job=%s kind=%s cap_mb=%d peak_mb=%d",
                                 job.id, job.kind, cap_mb, peak)
                    return Outcome(error=memory_cap_error(cap_mb, peak), peak_mb=peak)
            await asyncio.sleep(sample_seconds)
        await asyncio.to_thread(process.join)
    except asyncio.CancelledError:
        _stop(process)
        raise
    finally:
        receive.close()
    if isinstance(outcome, Outcome):
        return Outcome(result=outcome.result, error=outcome.error, yielded=outcome.yielded, peak_mb=peak or None)
    code = process.exitcode
    if code is not None and code < 0:
        logger.error("quant_worker_job_killed job=%s kind=%s signal=%d peak_mb=%d", job.id, job.kind, -code, peak)
        return Outcome(error=killed_error(-code), peak_mb=peak or None)
    logger.error("quant_worker_job_exited job=%s kind=%s code=%s", job.id, job.kind, code)
    return Outcome(error=exited_error(code), peak_mb=peak or None)
