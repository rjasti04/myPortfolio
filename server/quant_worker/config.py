"""The worker's configuration: the variables in `READS` and nothing else.

Read from the worker's own `EnvironmentFile` (`/etc/quant-worker/worker.env`,
0600), never the API's `.env`. Secrets - the database URL (it carries the
role's password), the vendor key and the broker keys - are `repr=False`, so a
logged or printed config never shows them.
"""

import os
import socket
from dataclasses import dataclass, field
from datetime import time
from decimal import Decimal, InvalidOperation
from pathlib import Path
from typing import Mapping, MutableMapping, Optional

from server.config.env import flag_value, normalise_database_url

# The variables the worker reads (R4). The isolation test holds this list.
READS = (
    "QUANT_DATABASE_URL",
    "QUANT_DATA_DIR",
    "QUANT_WORKER_ID",
    "QUANT_WORKER_POLL_SECONDS",
    "QUANT_HEARTBEAT_SECONDS",
    "QUANT_INGEST_AT",
    "NASDAQ_DATA_LINK_API_KEY",
    # PR 4 (paper trading): parsed and validated now, used by nothing yet.
    "QUANT_ALPACA_KEY_ID",
    "QUANT_ALPACA_SECRET_KEY",
    "QUANT_PAPER_TRADING_ENABLED",
    "QUANT_MAX_ORDER_NOTIONAL",
    "QUANT_MAX_DAILY_NOTIONAL",
    "QUANT_MAX_GROSS",
    # R117, R118: each job's process and how many heavy ones run at once.
    "QUANT_JOB_MEMORY_MB",
    "QUANT_LIGHT_JOB_MEMORY_MB",
    "QUANT_MAX_HEAVY_JOBS",
)
# The one variable the worker writes (`bind_orm_database_url`).
ORM_DATABASE_URL = "DATABASE_URL"

DEFAULT_DATA_DIR = "/var/lib/quant"
DEFAULT_POLL_SECONDS = 15
# R119: the beat has its own thread now; 60 s left a minute-long gap on the console.
DEFAULT_HEARTBEAT_SECONDS = 15
# R117: the anonymous memory a heavy job's process may hold (backtest, grid, ingest, trading
# cycle) and a light one's (monitoring). With one of each, both caps plus the worker itself stay
# under the unit's MemoryMax=2G.
DEFAULT_JOB_MEMORY_MB = 1536
DEFAULT_LIGHT_JOB_MEMORY_MB = 256
DEFAULT_MAX_HEAVY_JOBS = 1
# Local time in America/New_York after which a weekday's daily ingest is queued.
# 20:00 is after SEP/SFP (about 17:30) and DAILY (about 19:00) publish, and is
# `data.calendar.VENDOR_READY_TIME`, from which the day's session is expected.
DEFAULT_INGEST_AT = time(20, 0)
# `worker_heartbeats.worker_id` and `jobs.claimed_by` are String(128).
WORKER_ID_MAX = 128


@dataclass(frozen=True)
class WorkerConfig:
    database_url: str = field(repr=False)
    data_dir: Path = Path(DEFAULT_DATA_DIR)
    worker_id: str = "quant-worker"
    poll_seconds: float = DEFAULT_POLL_SECONDS
    heartbeat_seconds: float = DEFAULT_HEARTBEAT_SECONDS
    ingest_at: time = DEFAULT_INGEST_AT
    nasdaq_api_key: Optional[str] = field(default=None, repr=False)
    alpaca_key_id: Optional[str] = field(default=None, repr=False)
    alpaca_secret_key: Optional[str] = field(default=None, repr=False)
    paper_trading_enabled: bool = False
    max_order_notional: Optional[Decimal] = None
    max_daily_notional: Optional[Decimal] = None
    max_gross: Optional[Decimal] = None
    job_memory_mb: int = DEFAULT_JOB_MEMORY_MB
    light_job_memory_mb: int = DEFAULT_LIGHT_JOB_MEMORY_MB
    max_heavy_jobs: int = DEFAULT_MAX_HEAVY_JOBS

    @property
    def secrets(self) -> tuple[str, ...]:
        """Every secret value held, for scrubbing error text before it is stored or logged."""
        values = (self.database_url, self.nasdaq_api_key, self.alpaca_key_id, self.alpaca_secret_key)
        return tuple(value for value in values if value)


def _text(environ: Mapping[str, str], name: str) -> Optional[str]:
    return (environ.get(name) or "").strip() or None


def _int(environ: Mapping[str, str], name: str, default: int, minimum: int = 1) -> int:
    raw = _text(environ, name)
    if raw is None:
        return default
    try:
        value = int(raw)
    except ValueError as exc:
        raise RuntimeError(f"{name} must be an integer") from exc
    if value < minimum:
        raise RuntimeError(f"{name} must be at least {minimum}")
    return value


def _flag(environ: Mapping[str, str], name: str) -> bool:
    return flag_value(environ.get(name))  # the API's own reading (R101): only `true` is on


def _clock_time(environ: Mapping[str, str], name: str, default: time) -> time:
    raw = _text(environ, name)
    if raw is None:
        return default
    try:
        hours, minutes = raw.split(":")
        return time(int(hours), int(minutes))
    except ValueError as exc:
        raise RuntimeError(f"{name} must be HH:MM (24-hour, America/New_York)") from exc


def _ceiling(environ: Mapping[str, str], name: str) -> Optional[Decimal]:
    """A dollar ceiling: unset, or a positive finite number."""
    raw = _text(environ, name)
    if raw is None:
        return None
    try:
        value = Decimal(raw)
    except InvalidOperation as exc:
        raise RuntimeError(f"{name} must be a number") from exc
    if not value.is_finite() or value <= 0:
        raise RuntimeError(f"{name} must be a positive number")
    return value


def load(environ: Optional[Mapping[str, str]] = None) -> WorkerConfig:
    """The configuration, validated. Raises RuntimeError naming the bad variable, never its value."""
    environ = os.environ if environ is None else environ
    raw_url = _text(environ, "QUANT_DATABASE_URL")
    if raw_url is None:
        raise RuntimeError("QUANT_DATABASE_URL must be set")
    worker_id = _text(environ, "QUANT_WORKER_ID") or f"quant-worker@{socket.gethostname()}"
    return WorkerConfig(
        database_url=normalise_database_url(raw_url),
        data_dir=Path(_text(environ, "QUANT_DATA_DIR") or DEFAULT_DATA_DIR),
        worker_id=worker_id[:WORKER_ID_MAX],
        poll_seconds=_int(environ, "QUANT_WORKER_POLL_SECONDS", DEFAULT_POLL_SECONDS),
        heartbeat_seconds=_int(environ, "QUANT_HEARTBEAT_SECONDS", DEFAULT_HEARTBEAT_SECONDS, minimum=5),
        ingest_at=_clock_time(environ, "QUANT_INGEST_AT", DEFAULT_INGEST_AT),
        nasdaq_api_key=_text(environ, "NASDAQ_DATA_LINK_API_KEY"),
        alpaca_key_id=_text(environ, "QUANT_ALPACA_KEY_ID"),
        alpaca_secret_key=_text(environ, "QUANT_ALPACA_SECRET_KEY"),
        paper_trading_enabled=_flag(environ, "QUANT_PAPER_TRADING_ENABLED"),
        max_order_notional=_ceiling(environ, "QUANT_MAX_ORDER_NOTIONAL"),
        max_daily_notional=_ceiling(environ, "QUANT_MAX_DAILY_NOTIONAL"),
        max_gross=_ceiling(environ, "QUANT_MAX_GROSS"),
        job_memory_mb=_int(environ, "QUANT_JOB_MEMORY_MB", DEFAULT_JOB_MEMORY_MB, minimum=64),
        light_job_memory_mb=_int(environ, "QUANT_LIGHT_JOB_MEMORY_MB", DEFAULT_LIGHT_JOB_MEMORY_MB, minimum=64),
        max_heavy_jobs=_int(environ, "QUANT_MAX_HEAVY_JOBS", DEFAULT_MAX_HEAVY_JOBS),
    )


def bind_orm_database_url(cfg: WorkerConfig, environ: Optional[MutableMapping[str, str]] = None) -> None:
    """Point `DATABASE_URL` at the worker's own database URL before any model is imported.

    `server/db/database.py` reads `DATABASE_URL` at import and builds an engine
    from it; every model imports that module for `Base`. The worker never uses
    that engine (`db.session_factory` builds its own), but the import fails
    without the variable, and whatever it names must not be the API's
    full-privilege URL. So it is overwritten - not defaulted - with the
    `quant_worker` URL, whatever the environment held.
    """
    environ = os.environ if environ is None else environ
    environ[ORM_DATABASE_URL] = cfg.database_url
