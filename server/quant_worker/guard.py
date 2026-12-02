"""The worker's start-up refusals and exit codes (R3, R5). Standard library only.

`__main__` calls `forbidden_credentials` before it imports anything that
touches the database, for every subcommand: the worker reads its own
`EnvironmentFile`, so a variable holding one of the API's credentials is a
deployment mistake (a swapped file, an `EnvironmentFile=` pointing at the
API's `.env`), not a setting. Names only are ever reported, never values.
"""

import os
import re
from typing import Mapping, Optional

# sysexits' EX_CONFIG. "Refused to start": a forbidden credential, a bad
# setting, or a database role the guard triggers do not bind. The unit sets
# `RestartPreventExitStatus=78` because a restart would only repeat it.
EXIT_FORBIDDEN_ENV = 78
# sysexits' EX_TEMPFAIL. Another worker holds the advisory lock (R5). The unit
# does restart on it: the holder may be a process that is on its way out.
EXIT_SECOND_INSTANCE = 75
# sysexits' EX_UNAVAILABLE. The connection holding the advisory lock was lost
# while running, so the lock may already be someone else's; stop, and let the
# unit restart into a fresh attempt at it.
EXIT_LOCK_LOST = 69

# Hunter's list (server/hunter_worker/config.py, ADR-028) plus the SMTP
# password (the worker sends no mail, the API's watcher does) and the API's
# OAuth client secrets.
FORBIDDEN_VARIABLES = (
    "AWS_ACCESS_KEY_ID",
    "AWS_SECRET_ACCESS_KEY",
    "AWS_SESSION_TOKEN",
    "AWS_SECURITY_TOKEN",
    # A Bedrock API key (ADR-030).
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
    "SMTP_PASSWORD",
    # Hunter's paid keyword search key (ADR-034): the API's alone.
    "HUNTER_JOB_SEARCH_API_KEY",
    # Hunter's mail OAuth client secrets: the API's alone.
    "GOOGLE_OAUTH_CLIENT_SECRET",
    "MICROSOFT_OAUTH_CLIENT_SECRET",
)
# Every Hunter KMS key id (`HUNTER_KMS_KEY_ID`, `HUNTER_PORTAL_KMS_KEY_ID`, ...).
FORBIDDEN_PATTERN = re.compile(r"^HUNTER_[A-Z0-9_]*KMS_KEY_ID$")


def forbidden_credentials(environ: Optional[Mapping[str, str]] = None) -> list[str]:
    """The names of the forbidden variables that are set (non-empty)."""
    environ = os.environ if environ is None else environ
    found = [name for name in FORBIDDEN_VARIABLES if str(environ.get(name, "")).strip()]
    found += sorted(
        name for name, value in environ.items() if FORBIDDEN_PATTERN.match(name) and str(value).strip()
    )
    return found
