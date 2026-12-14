"""Environment readers with no import side effects.

Kept separate from `settings` so a module needing one variable does not import
the whole configuration surface. `db/database.py` reads DATABASE_URL from here
for exactly that reason: importing settings pulled in AWS_REGION,
DEFAULT_MODEL_ID and JWT_SECRET, which made `alembic upgrade head` refuse to run
without Bedrock and JWT configuration it has no use for - and the deploy runs
alembic over SSH, without the service's environment.
"""


import os
import re
from typing import Optional


def flag_value(raw: Optional[str]) -> bool:
    """The one reading of a boolean environment flag, shared by the API and the Quant
    worker so the two can never disagree on one value: `true` in any case, surrounding
    whitespace ignored, is on; anything else (`1`, `yes`, `on`, empty, unset) is off."""
    return (raw or "").strip().lower() == "true"


def required_env(name: str) -> str:
    value = os.getenv(name, "").strip()
    if not value:
        raise RuntimeError(f"{name} must be set")
    return value


def normalise_database_url(url: str) -> str:
    """A Postgres URL in the form the async engine needs.

    Hosted consoles - Supabase's among them - hand out `postgres://` or
    `postgresql://`, which SQLAlchemy maps to a sync driver this project does
    not install, and libpq's `sslmode`, which asyncpg rejects in favour of
    `ssl`. Both are rewritten; anything else - an explicit `+asyncpg` or other
    driver, sqlite, a percent-encoded password - passes through untouched.
    """
    scheme, sep, rest = url.partition("://")
    if sep and scheme in ("postgres", "postgresql"):
        url = f"postgresql+asyncpg://{rest}"
    if url.startswith("postgresql+asyncpg://"):
        url = re.sub(r"([?&])sslmode=", r"\1ssl=", url)
    return url


def database_url() -> str:
    """DATABASE_URL, required and normalised for the async engine."""
    return normalise_database_url(required_env("DATABASE_URL"))


def env_int(name: str, default: int) -> int:
    raw = os.getenv(name, str(default))
    try:
        value = int(raw)
    except (TypeError, ValueError) as exc:
        raise RuntimeError(f"{name} must be an integer") from exc
    if value <= 0:
        raise RuntimeError(f"{name} must be greater than zero")
    return value
