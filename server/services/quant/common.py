"""Small pieces every Quant service shares: refusal codes, the clock, Decimal
helpers, the audit writer and the feature flags.

The clock, `coded`, `conflict`, `not_found` and the audit row are Hunter's
(`server/services/hunter/common.py`), reused rather than copied.
"""

from decimal import Decimal
from typing import Any, Optional

from fastapi import HTTPException, Request
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from server.config import settings
from server.models.quant import QuantDeployment, QuantDeploymentVersion
from server.services.hunter.common import (  # noqa: F401 - re-exported for the Quant services
    STEP_UP_REQUIRED,
    as_utc,
    coded,
    conflict,
    not_found,
    too_many,
    unprocessable,
    utcnow,
    write_audit,
)

# 409 / 422 reason codes (spec "PR 3 contract", route table).
NAME_TAKEN = "name_taken"
DEPLOYMENT_STOPPED = "deployment_stopped"
PRESET_NOT_FOR_TEMPLATE = "preset_not_for_template"
TICKER_VALIDATION_FAILED = "ticker_validation_failed"
# R137: a derived universe's `drop` no longer names exactly the tickers the preset is refused
# over, or the preset is not refused at all (use it as it is).
UNIVERSE_DROP_STALE = "universe_drop_stale"
PRESET_NOT_REFUSED = "preset_not_refused"
PREREGISTRATION_LOCKED = "preregistration_locked"
PREREGISTRATION_MISSING = "preregistration_missing"
INVALID_STATUS = "invalid_status"
IMMEDIATE_NEEDS_LIQUIDATE = "immediate_needs_liquidate"
ORDER_ABOVE_DAILY = "order_above_daily"
POSITION_ABOVE_CAPITAL = "position_above_capital"
ABOVE_GLOBAL_LIMIT = "above_global_limit"
LOOSER_THAN_DEFAULT = "looser_than_default"
SOFT_LOOSER_THAN_HARD = "soft_looser_than_hard"
UNKNOWN_LIMIT = "unknown_limit"
DUPLICATE_LIMIT = "duplicate_limit"
COMBINED_NEEDS_TWO = "combined_needs_two"
HOLDOUT_DONE = "holdout_done"
HOLDOUT_QUEUED = "holdout_queued"
BACKTEST_NOT_SUCCEEDED = "backtest_not_succeeded"
NOT_CURRENT_VERSION = "not_current_version"
ALREADY_ACKNOWLEDGED = "already_acknowledged"
BROKER_CHECK_NOTHING = "broker_check_nothing_to_check"
# R138 (D8): 429 once `BROKER_CHECK_PER_HOUR` broker checks were queued in the last hour, by anyone:
# every check spends the one paper account's rate budget, which the trading cycle needs.
BROKER_CHECK_RATE_LIMITED = "broker_check_rate_limited"
BROKER_CHECK_PER_HOUR = 6
OVERRIDE_REASON_REQUIRED = "override_reason_required"
# R141 (D4): the shortest written reason that activates a Rejected version.
OVERRIDE_REASON_MIN = 20
# R137: `universe_provenance.source` of a list derived from a preset without its refused tickers.
DERIVED_SOURCE = "preset_without_refused_tickers"

# A job's stored error is the worker's fixed sentence; the API shows at most this much.
ERROR_MAX = 500


def quant_enabled() -> bool:
    """Read at call time through the module, so a test (or a reload) sees the current value."""
    return bool(settings.QUANT_ENABLED)


def paper_trading_enabled() -> bool:
    return bool(settings.QUANT_PAPER_TRADING_ENABLED)


def dec(value: Any) -> Optional[Decimal]:
    """A stored Numeric (Decimal on PostgreSQL, sometimes float on SQLite) as an exact Decimal."""
    if value is None:
        return None
    if isinstance(value, Decimal):
        return value
    return Decimal(str(value))


def invalid(errors: list[dict[str, Any]]) -> HTTPException:
    """422 with Pydantic's error list (no input echoed, no URL)."""
    return HTTPException(status_code=422, detail=errors)


def pydantic_errors(exc, prefix: tuple = ()) -> list[dict[str, Any]]:
    """`ValidationError.errors()` made JSON-safe: no input, no context objects, no URL."""
    out = []
    for error in exc.errors(include_url=False, include_context=False, include_input=False):
        out.append({"type": error.get("type"), "loc": [*prefix, *error.get("loc", ())], "msg": error.get("msg")})
    return out


def audit(db: AsyncSession, user, action: str, request: Optional[Request] = None, **ids: Any) -> None:
    """One `audit_events` row, `quant.<action>`, carrying ids and kinds only - and the one text
    an action is recorded for, an activation override's written reason (R141, D4: the owner's
    own justification, at most 500 characters). The caller commits."""
    details = {key: (str(value) if value is not None and not isinstance(value, (bool, int)) else value)
               for key, value in ids.items()}
    write_audit(db, user.id, f"quant.{action}", request, details or None)


def truncate(text: Optional[str], limit: int = ERROR_MAX) -> Optional[str]:
    if text is None:
        return None
    return text if len(text) <= limit else text[: limit - 1] + "…"


async def get_deployment(db: AsyncSession, deployment_id, *, lock: bool = False) -> QuantDeployment:
    """The deployment, or 404 `not_found`. `lock` takes a row lock on PostgreSQL (ignored by SQLite)."""
    statement = select(QuantDeployment).where(QuantDeployment.id == deployment_id)
    if lock:
        statement = statement.with_for_update()
    row = (await db.execute(statement)).scalar_one_or_none()
    if row is None:
        raise not_found()
    return row


async def current_version(db: AsyncSession, deployment_id) -> QuantDeploymentVersion:
    """The highest version (contract A8): what pre-registration, backtests and the holdout target."""
    return (await db.execute(
        select(QuantDeploymentVersion)
        .where(QuantDeploymentVersion.deployment_id == deployment_id)
        .order_by(QuantDeploymentVersion.version.desc())
        .limit(1)
    )).scalar_one()
