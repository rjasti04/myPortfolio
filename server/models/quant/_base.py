"""Shared column shapes and CHECK value lists for the `quant` schema (ADR-035).

Every Quant table lives in `QUANT_SCHEMA`. Names are written out in full -
`uq_quant_<table>_...`, `ix_quant_<table>_...`, `ck_quant_...`, `fk_quant_...` -
because index names are per-schema in PostgreSQL but global in SQLite, where
the test suite maps the schema onto the main database (`schema_translate_map`).

No serial or bigserial keys: every table is keyed by a UUID or a natural
composite key, so the `quant_worker` role needs no sequence grant
(`server/db/quant_worker_grants.py`).

Numeric conventions: money is `Numeric(18, 2)`, share quantities
`Numeric(20, 8)` (fractional shares), prices `Numeric(18, 6)`. Owner-set
thresholds are `Numeric(9, 6)` so "only tighter" is an exact comparison;
computed statistics (returns, volatilities, correlations) are `Float`.
"""

import uuid

import sqlalchemy as sa
from sqlalchemy import Column, DateTime, ForeignKey, func

from server.db.schemas import QUANT_SCHEMA

# The values every CHECK spells out. Kept here so the worker, the API's
# Pydantic schemas and the constraints read one list.
TEMPLATES = (
    "trend_ensemble", "sma_timing", "momentum_rotation",
    "multi_factor", "conservative_formula", "residual_momentum",
)
# draft -> backtested -> (shadow) -> paper <-> paused -> stopped (intent §8).
DEPLOYMENT_STATUSES = ("draft", "backtested", "shadow", "paper", "paused", "stopped")
DEPLOYMENT_MODES = ("shadow", "paper")
# The only status the worker may move a deployment to, and only from these.
WORKER_PAUSE_STATUS = "paused"
WORKER_PAUSABLE_STATUSES = ("shadow", "paper")
UNIVERSE_KINDS = ("preset", "custom")
# `stopped (hold | liquidate)`.
STOP_MODES = ("hold", "liquidate")
# Who engaged the kill switch or paused a deployment. Only the owner releases.
ACTORS = ("owner", "worker")

JOB_KINDS = ("trading_cycle", "ingest", "backtest", "sensitivity_grid", "monitoring", "broker_check")
JOB_STATUSES = ("queued", "running", "succeeded", "failed", "cancelled")
# Claimed by `priority DESC, created_at ASC` (R6): the trading cycle pre-empts
# everything, sensitivity grids run last. Stored on the row so the claim is one
# index scan; the worker and the API both stamp it from this map. A broker check
# (R138), which a research user can queue, yields the one light slot to monitoring.
JOB_PRIORITIES = {
    "trading_cycle": 100,
    "ingest": 80,
    "monitoring": 60,
    "broker_check": 50,
    "backtest": 40,
    "sensitivity_grid": 20,
}
ACTIVE_JOB_STATUSES = ("queued", "running")

SNAPSHOT_KINDS = ("backfill", "daily", "tbill")
# The Sharadar listings `instruments` holds: equities (SEP) and funds (SFP).
INSTRUMENT_TABLES = ("SEP", "SFP")
SNAPSHOT_STATUSES = ("passed", "failed")

RUN_STATUSES = ("running", "succeeded", "failed")
# Intent §7: all gates pass -> validated; one failure -> unvalidated; more -> rejected.
VALIDATION_VERDICTS = ("validated", "unvalidated", "rejected")

ORDER_SIDES = ("buy", "sell")
ORDER_TYPES = ("market", "limit")
# Day orders only: nothing outlives a dead worker past the close (C3, CB10).
TIME_IN_FORCE = ("day",)
ORDER_INTENTS = ("rebalance", "protective_exit", "liquidation")
# `journalled` is written before the broker sees anything (journal-before-submit);
# `submit_unknown` is a submit with no acknowledgement, looked up by
# `client_order_id` and never blindly retried (C3, CB5).
ORDER_STATUSES = (
    "journalled", "submitted", "submit_unknown", "partially_filled", "filled",
    "cancelled", "rejected", "expired",
)
FILL_SOURCES = ("broker", "internal_cross")

TRAILING_STOP_KINDS = ("pct", "atr")
STOP_CHECKS = ("close", "intraday")

CAPITAL_MOVEMENT_KINDS = ("allocation", "reallocation", "withdrawal", "correction")

RISK_SCOPES = ("position", "deployment", "account", "portfolio", "operational", "allocation")
# The owner's answer to a proposal (a re-allocation, R61). Never the worker's.
RISK_DECISIONS = ("applied", "dismissed")

ALERT_SEVERITIES = ("P1", "P2", "P3")
ALERT_SOURCES = ("worker", "api")

# Appendix A7's four tiers, and the action each finding calls for.
KILL_TIERS = ("implementation", "mechanism", "envelope", "cusum")
KILL_ACTIONS = ("none", "review", "pause", "halve", "stop")

# One row per C2 limit in `portfolio_risk_limits` (soft warns and blocks new
# risk, hard blocks and de-risks). Env ceilings cap every number; the owner
# can only tighten (enforced by the API, PR 3).
PORTFOLIO_LIMIT_KEYS = (
    "gross_exposure", "short_gross", "net_beta", "equity_asset_class", "commodities",
    "single_country", "ticker_broad_etf", "ticker_sector_etf", "ticker_stock", "sector",
    "top10", "order_adv", "position_adv", "ex_ante_vol", "realised_vol_degross",
    "stress_loss", "gap_loss",
    # C2's drawdown and volatility triggers.
    "account_intraday_reduce_only", "account_intraday_kill", "account_rolling_21d",
    "account_drawdown_75", "account_drawdown_50", "account_drawdown_kill",
    "deployment_daily_loss", "pairwise_correlation",
)

MONEY = sa.Numeric(18, 2)
QUANTITY = sa.Numeric(20, 8)
PRICE = sa.Numeric(18, 6)
FRACTION = sa.Numeric(9, 6)


def in_list(column: str, values) -> str:
    """`column IN ('a', 'b')` for a CHECK. Values are module constants, never input."""
    quoted = ", ".join(f"'{value}'" for value in values)
    return f"{column} IN ({quoted})"


def quant_table(name: str) -> str:
    """`quant.<name>`, the target string a ForeignKey needs across schemas."""
    return f"{QUANT_SCHEMA}.{name}"


def uuid_pk() -> Column:
    return Column(sa.UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)


def ref(table: str, column: str, target: str, *, ondelete=None, nullable: bool = True, primary_key: bool = False) -> Column:
    """`<column>` -> `quant.<target>.id`, named `fk_quant_<table>_<column>`."""
    return Column(
        sa.UUID(as_uuid=True),
        ForeignKey(f"{quant_table(target)}.id", ondelete=ondelete, name=f"fk_quant_{table}_{column}"),
        nullable=nullable,
        primary_key=primary_key,
    )


def deployment_ref(table: str, *, nullable: bool = False, primary_key: bool = False) -> Column:
    """`deployment_id` -> `quant.deployments`. Deleting the deployment deletes the row."""
    return ref(table, "deployment_id", "deployments", ondelete="CASCADE", nullable=nullable, primary_key=primary_key)


def user_ref(table: str, column: str) -> Column:
    """An owner action's author -> `public.users`, nulled when the account goes.

    The `quant_worker` role holds no INSERT or UPDATE on any of these columns
    (`server/db/quant_worker_grants.py`; `test_quant_grants.py` holds every one
    of them to that) - it can read them, through a table-level SELECT, and
    never write them. A foreign key check runs as the referenced table's owner,
    so the role needs no privilege on `public` either.
    """
    return Column(
        sa.UUID(as_uuid=True),
        ForeignKey("users.id", ondelete="SET NULL", name=f"fk_quant_{table}_{column}"),
        nullable=True,
    )


class TimestampMixin:
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    updated_at = Column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now(), nullable=False
    )


class CreatedMixin:
    """Append-only rows: written once, never updated."""

    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)
