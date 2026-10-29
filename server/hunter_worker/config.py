"""The worker's configuration: R48's variables and nothing else.

The worker reads its own `EnvironmentFile` (never the API's `.env`), so a
variable that holds a credential is a deployment mistake, not a setting.
`forbidden_credentials` names them, and `__main__` refuses to start with exit
code 78 while any is present - restarting would only repeat it, which is why
the unit sets `RestartPreventExitStatus=78`.
"""

import os
import re
import socket
from dataclasses import dataclass
from typing import Mapping, Optional

from server.config.env import database_url
from server.hunter_worker.portal_consent import parse_hashes

EXIT_FORBIDDEN_ENV = 78
# The role the database guard triggers bind (`current_user = 'hunter_worker'`, migration r1a2b3c4d5e6): connected
# as anyone else, they are inert, so the worker refuses to run (`db.confinement_problem`).
DB_ROLE = "hunter_worker"

# Any of these in the worker's environment means a credential the browser
# process could leak. Names only are ever reported, never values.
FORBIDDEN_VARIABLES = (
    "AWS_ACCESS_KEY_ID",
    "AWS_SECRET_ACCESS_KEY",
    "AWS_SESSION_TOKEN",
    "AWS_SECURITY_TOKEN",
    # A Bedrock API key (ADR-030); the API never sets it, so its presence is a leak.
    "AWS_BEARER_TOKEN_BEDROCK",
    "AWS_PROFILE",
    "AWS_CONTAINER_CREDENTIALS_RELATIVE_URI",
    "AWS_CONTAINER_CREDENTIALS_FULL_URI",
    "AWS_CONTAINER_AUTHORIZATION_TOKEN",
    "AWS_CONTAINER_AUTHORIZATION_TOKEN_FILE",
    "AWS_WEB_IDENTITY_TOKEN_FILE",
    "AWS_ROLE_ARN",
    "AWS_SHARED_CREDENTIALS_FILE",
    "AWS_CONFIG_FILE",
    "JWT_SECRET",
    # The paid keyword search's RapidAPI key (spec 2026-10-28, R36): the API's
    # alone; nothing the browser does needs it.
    "HUNTER_JOB_SEARCH_API_KEY",
)
FORBIDDEN_PATTERN = re.compile(r"^HUNTER_[A-Z0-9_]*KMS_KEY_ID$")

DEFAULT_BROKER_SOCKET = "/run/hunter-broker/broker.sock"
DEFAULT_POLL_SECONDS = 15
DEFAULT_LEASE_SECONDS = 90
DEFAULT_CODE_WAIT_SECONDS = 240
DEFAULT_CONSENT_MAX_AGE_DAYS = 30
DEFAULT_MAX_ATTEMPTS = 3
# R74: a fixed interval between two Candidate Home checks, no jitter.
DEFAULT_PORTAL_STATUS_INTERVAL_HOURS = 12
DEFAULT_SHUTDOWN_GRACE_SECONDS = 60
# The most a stopping worker waits for a clicked job's result: grace and the broker call that records it must
# fit inside the unit's TimeoutStopSec=120 (runner.STOP_BUDGET_SECONDS). A larger setting is lowered to this.
MAX_SHUTDOWN_GRACE_SECONDS = 60

# The variables the worker reads (R48). The isolation test holds this list.
READS = (
    "DATABASE_URL",
    "HUNTER_BROKER_SOCKET",
    "HUNTER_WORKER_ID",
    "HUNTER_WORKER_POLL_SECONDS",
    "HUNTER_LEASE_SECONDS",
    "HUNTER_CODE_WAIT_SECONDS",
    "HUNTER_CONSENT_MAX_AGE_DAYS",
    "HUNTER_MAX_ATTEMPTS",
    "HUNTER_PORTAL_AUTOMATION_ENABLED",
    "HUNTER_BROWSER_EXECUTABLE",
    # Workday (S22): the operator's reviewed consent texts and the status interval.
    "HUNTER_PORTAL_CONSENT_SHA256",
    "HUNTER_PORTAL_STATUS_INTERVAL_HOURS",
    # How long a job whose click is journaled may take to record its result
    # after SIGTERM (the unit's TimeoutStopSec leaves room for it).
    "HUNTER_SHUTDOWN_GRACE_SECONDS",
)


def forbidden_credentials(environ: Optional[Mapping[str, str]] = None) -> list[str]:
    """The names of the forbidden variables that are set (non-empty)."""
    environ = os.environ if environ is None else environ
    found = [name for name in FORBIDDEN_VARIABLES if environ.get(name, "").strip()]
    found += sorted(
        name for name, value in environ.items() if FORBIDDEN_PATTERN.match(name) and str(value).strip()
    )
    return found


def _int(environ: Mapping[str, str], name: str, default: int, minimum: int = 1) -> int:
    raw = (environ.get(name) or "").strip()
    if not raw:
        return default
    try:
        value = int(raw)
    except ValueError as exc:
        raise RuntimeError(f"{name} must be an integer") from exc
    if value < minimum:
        raise RuntimeError(f"{name} must be at least {minimum}")
    return value


def _flag(environ: Mapping[str, str], name: str) -> bool:
    return (environ.get(name) or "").strip().lower() in ("1", "true", "yes", "on")


@dataclass(frozen=True)
class WorkerConfig:
    database_url: str
    broker_socket: str = DEFAULT_BROKER_SOCKET
    worker_id: str = "hunter-worker"
    poll_seconds: int = DEFAULT_POLL_SECONDS
    lease_seconds: int = DEFAULT_LEASE_SECONDS
    code_wait_seconds: int = DEFAULT_CODE_WAIT_SECONDS
    consent_max_age_days: int = DEFAULT_CONSENT_MAX_AGE_DAYS
    max_attempts: int = DEFAULT_MAX_ATTEMPTS
    portal_automation_enabled: bool = False
    browser_executable: Optional[str] = None
    portal_consent_sha256: frozenset = frozenset()
    portal_status_interval_hours: int = DEFAULT_PORTAL_STATUS_INTERVAL_HOURS
    shutdown_grace_seconds: int = DEFAULT_SHUTDOWN_GRACE_SECONDS


def load(environ: Optional[Mapping[str, str]] = None) -> WorkerConfig:
    environ = os.environ if environ is None else environ
    if environ is os.environ:
        url = database_url()
    else:
        from server.config.env import normalise_database_url

        raw = (environ.get("DATABASE_URL") or "").strip()
        if not raw:
            raise RuntimeError("DATABASE_URL must be set")
        url = normalise_database_url(raw)
    worker_id = (environ.get("HUNTER_WORKER_ID") or "").strip() or f"hunter-worker@{socket.gethostname()}"
    return WorkerConfig(
        database_url=url,
        broker_socket=(environ.get("HUNTER_BROKER_SOCKET") or "").strip() or DEFAULT_BROKER_SOCKET,
        worker_id=worker_id[:64],
        poll_seconds=_int(environ, "HUNTER_WORKER_POLL_SECONDS", DEFAULT_POLL_SECONDS),
        # A lease under 30 s cannot leave the 20 s the click path needs (R58).
        lease_seconds=_int(environ, "HUNTER_LEASE_SECONDS", DEFAULT_LEASE_SECONDS, minimum=30),
        code_wait_seconds=_int(environ, "HUNTER_CODE_WAIT_SECONDS", DEFAULT_CODE_WAIT_SECONDS),
        # The same two values the API's autopilot reads (R61, R58), so the
        # worker's claim and retry agree with the API's sweep and reaper.
        consent_max_age_days=_int(environ, "HUNTER_CONSENT_MAX_AGE_DAYS", DEFAULT_CONSENT_MAX_AGE_DAYS),
        max_attempts=_int(environ, "HUNTER_MAX_ATTEMPTS", DEFAULT_MAX_ATTEMPTS),
        portal_automation_enabled=_flag(environ, "HUNTER_PORTAL_AUTOMATION_ENABLED"),
        browser_executable=(environ.get("HUNTER_BROWSER_EXECUTABLE") or "").strip() or None,
        portal_consent_sha256=parse_hashes(environ.get("HUNTER_PORTAL_CONSENT_SHA256")),
        portal_status_interval_hours=_int(
            environ, "HUNTER_PORTAL_STATUS_INTERVAL_HOURS", DEFAULT_PORTAL_STATUS_INTERVAL_HOURS
        ),
        shutdown_grace_seconds=min(
            _int(environ, "HUNTER_SHUTDOWN_GRACE_SECONDS", DEFAULT_SHUTDOWN_GRACE_SECONDS), MAX_SHUTDOWN_GRACE_SECONDS
        ),
    )
