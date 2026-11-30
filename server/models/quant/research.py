"""The worker's queue, heartbeat, data snapshots, research runs and logs.

`jobs` is the single queue the API and the scheduler feed and the worker
drains one job at a time (R6); `worker_heartbeats` is one row per worker id
(R7: the role has no DELETE, so a row-per-beat log could never be pruned);
`data_snapshots` records every ingest's validation (R15); `backtest_runs`,
`holdout_runs` and `kill_stats` are research results pinned to a snapshot
and a version; `events` is the append-only operations log.
"""

import sqlalchemy as sa
from sqlalchemy import BigInteger, Boolean, CheckConstraint, Column, Date, DateTime, Float, ForeignKey, Index, Integer, String, Text

from server.db.database import Base
from server.db.schemas import QUANT_SCHEMA
from server.db.types import JSONType
from server.models.quant._base import (
    ACTIVE_JOB_STATUSES,
    INSTRUMENT_TABLES,
    JOB_KINDS,
    JOB_STATUSES,
    KILL_ACTIONS,
    KILL_TIERS,
    RUN_STATUSES,
    SNAPSHOT_KINDS,
    SNAPSHOT_STATUSES,
    VALIDATION_VERDICTS,
    CreatedMixin,
    TimestampMixin,
    deployment_ref,
    in_list,
    quant_table,
    ref,
    user_ref,
    uuid_pk,
)

_ACTIVE = in_list("status", ACTIVE_JOB_STATUSES)


class QuantJob(TimestampMixin, Base):
    """One unit of worker work. Claimed `FOR UPDATE SKIP LOCKED` by
    `priority DESC, created_at ASC` (`JOB_PRIORITIES`)."""

    __tablename__ = "jobs"

    id = uuid_pk()
    kind = Column(String(20), nullable=False)
    priority = Column(Integer, nullable=False)
    status = Column(String(12), nullable=False, default="queued", server_default="queued")
    payload = Column(JSONType, nullable=True)
    result = Column(JSONType, nullable=True)
    error = Column(Text, nullable=True)
    # At most one queued or running job per key: the scheduler's guard
    # against queueing the same trading cycle twice.
    dedupe_key = Column(String(128), nullable=True)
    deployment_id = ref("jobs", "deployment_id", "deployments", ondelete="SET NULL")
    claimed_by = Column(String(128), nullable=True)
    claimed_at = Column(DateTime(timezone=True), nullable=True)
    started_at = Column(DateTime(timezone=True), nullable=True)
    finished_at = Column(DateTime(timezone=True), nullable=True)
    attempts = Column(Integer, nullable=False, default=0, server_default=sa.text("0"))
    # 0..1, written by long jobs (backtests, sensitivity grids).
    progress = Column(Float, nullable=True)
    # The owner who asked for it; NULL for the worker's own scheduler.
    requested_by = user_ref("jobs", "requested_by")

    __table_args__ = (
        # The claim: the next queued job by priority desc, then oldest first.
        Index(
            "ix_quant_jobs_queue",
            sa.text("priority DESC"),
            "created_at",
            postgresql_where=sa.text("status = 'queued'"),
            sqlite_where=sa.text("status = 'queued'"),
        ),
        Index(
            "uq_quant_jobs_dedupe_active",
            "dedupe_key",
            unique=True,
            postgresql_where=sa.text(f"dedupe_key IS NOT NULL AND {_ACTIVE}"),
            sqlite_where=sa.text(f"dedupe_key IS NOT NULL AND {_ACTIVE}"),
        ),
        # The UI's job list, newest first, and the retention sweep.
        Index("ix_quant_jobs_created", "created_at"),
        CheckConstraint(in_list("kind", JOB_KINDS), name="ck_quant_jobs_kind"),
        CheckConstraint(in_list("status", JOB_STATUSES), name="ck_quant_jobs_status"),
        CheckConstraint("progress IS NULL OR (progress >= 0 AND progress <= 1)", name="ck_quant_jobs_progress"),
        CheckConstraint("attempts >= 0", name="ck_quant_jobs_attempts"),
        {"schema": QUANT_SCHEMA},
    )


class QuantWorkerHeartbeat(Base):
    """One row per worker id, upserted every minute (R7)."""

    __tablename__ = "worker_heartbeats"

    worker_id = Column(String(128), primary_key=True)
    beat_at = Column(DateTime(timezone=True), nullable=False)
    started_at = Column(DateTime(timezone=True), nullable=False)
    pid = Column(Integer, nullable=True)
    code_version = Column(String(64), nullable=True)
    current_job_id = Column(
        sa.UUID(as_uuid=True),
        ForeignKey(f"{quant_table('jobs')}.id", ondelete="SET NULL", name="fk_quant_worker_heartbeats_current_job_id"),
        nullable=True,
    )
    state = Column(JSONType, nullable=True)

    __table_args__ = ({"schema": QUANT_SCHEMA},)


class QuantDataSnapshot(CreatedMixin, Base):
    """One ingest's validation result (R15). A `failed` latest snapshot blocks
    signals and trading; every backtest is pinned to a `passed` one."""

    __tablename__ = "data_snapshots"

    id = uuid_pk()
    kind = Column(String(10), nullable=False)
    # The last market session the snapshot covers.
    session_date = Column(Date, nullable=False)
    status = Column(String(8), nullable=False)
    checksum = Column(sa.CHAR(64), nullable=False)
    row_counts = Column(JSONType, nullable=True)
    issues = Column(JSONType, nullable=True)
    # Against `previous_snapshot_id`: vendor corrections and count changes.
    diff = Column(JSONType, nullable=True)
    previous_snapshot_id = ref("data_snapshots", "previous_snapshot_id", "data_snapshots", ondelete="SET NULL")
    code_version = Column(String(64), nullable=True)

    __table_args__ = (
        # "The latest snapshot": by session, then by write time.
        Index("ix_quant_data_snapshots_session", "session_date", "created_at"),
        CheckConstraint(in_list("kind", SNAPSHOT_KINDS), name="ck_quant_data_snapshots_kind"),
        CheckConstraint(in_list("status", SNAPSHOT_STATUSES), name="ck_quant_data_snapshots_status"),
        CheckConstraint("length(checksum) = 64", name="ck_quant_data_snapshots_checksum"),
        {"schema": QUANT_SCHEMA},
    )


class QuantInstrument(TimestampMixin, Base):
    """One listing the API validates tickers against (R46, R80; PR 3 contract A1).

    The API cannot read the Parquet lake (R4), so the worker copies the facts
    the §8 rules need out of each passed snapshot: upserted, never deleted, so
    a delisted listing stays and reads as delisted. The Alpaca columns stay
    NULL until PR 4's broker client checks them.
    """

    __tablename__ = "instruments"

    permaticker = Column(BigInteger, primary_key=True, autoincrement=False)
    ticker = Column(String(16), nullable=False)
    table_name = Column(String(3), nullable=False)
    category = Column(String(64), nullable=True)
    exchange = Column(String(16), nullable=True)
    sector = Column(String(64), nullable=True)
    industry = Column(String(128), nullable=True)
    is_delisted = Column(Boolean, nullable=False, default=False, server_default=sa.false())
    first_price_date = Column(Date, nullable=True)
    last_price_date = Column(Date, nullable=True)
    # Calendar sessions from the first bar to the last (warm-up and ETF inception).
    sessions = Column(Integer, nullable=False, default=0, server_default=sa.text("0"))
    # 63-session median close x volume to the snapshot's last session.
    median_dollar_volume = Column(Float, nullable=True)
    snapshot_id = ref("instruments", "snapshot_id", "data_snapshots", nullable=False)
    alpaca_tradable = Column(Boolean, nullable=True)
    alpaca_fractionable = Column(Boolean, nullable=True)
    alpaca_checked_at = Column(DateTime(timezone=True), nullable=True)

    __table_args__ = (
        # The ticker search: a symbol prefix, case-folded by the caller.
        Index("ix_quant_instruments_ticker", "ticker"),
        CheckConstraint(in_list("table_name", INSTRUMENT_TABLES), name="ck_quant_instruments_table_name"),
        CheckConstraint("sessions >= 0", name="ck_quant_instruments_sessions"),
        {"schema": QUANT_SCHEMA},
    )


class QuantBacktestRun(TimestampMixin, Base):
    """One backtest of one version on one snapshot (metrics, weekly series,
    validation verdict - intent §7, B1-B3)."""

    __tablename__ = "backtest_runs"

    id = uuid_pk()
    deployment_version_id = ref(
        "backtest_runs", "deployment_version_id", "deployment_versions", ondelete="CASCADE", nullable=False
    )
    snapshot_id = ref("backtest_runs", "snapshot_id", "data_snapshots", nullable=False)
    job_id = ref("backtest_runs", "job_id", "jobs", ondelete="SET NULL")
    # The hash actually run: the version's, or a sensitivity-grid variant's.
    config_hash = Column(sa.CHAR(64), nullable=False)
    status = Column(String(10), nullable=False, default="running", server_default="running")
    start_date = Column(Date, nullable=True)
    end_date = Column(Date, nullable=True)
    metrics = Column(JSONType, nullable=True)
    weekly_series = Column(JSONType, nullable=True)
    diagnostics = Column(JSONType, nullable=True)
    sensitivity = Column(JSONType, nullable=True)
    gate_results = Column(JSONType, nullable=True)
    verdict = Column(String(12), nullable=True)
    error = Column(Text, nullable=True)
    code_version = Column(String(64), nullable=True)
    finished_at = Column(DateTime(timezone=True), nullable=True)

    __table_args__ = (
        Index("ix_quant_backtest_runs_version", "deployment_version_id", "created_at"),
        Index("ix_quant_backtest_runs_config_hash", "config_hash"),
        CheckConstraint(in_list("status", RUN_STATUSES), name="ck_quant_backtest_runs_status"),
        CheckConstraint(
            "verdict IS NULL OR " + in_list("verdict", VALIDATION_VERDICTS), name="ck_quant_backtest_runs_verdict"
        ),
        {"schema": QUANT_SCHEMA},
    )


class QuantHoldoutRun(CreatedMixin, Base):
    """The version's one-time run on the locked last-3-years holdout (§7).

    One per version (unique), written once when it finishes: the worker has
    INSERT and no UPDATE, so a result cannot be re-rolled.
    """

    __tablename__ = "holdout_runs"

    id = uuid_pk()
    deployment_version_id = ref(
        "holdout_runs", "deployment_version_id", "deployment_versions", ondelete="CASCADE", nullable=False
    )
    backtest_run_id = ref("holdout_runs", "backtest_run_id", "backtest_runs", ondelete="SET NULL")
    snapshot_id = ref("holdout_runs", "snapshot_id", "data_snapshots", nullable=False)
    holdout_start = Column(Date, nullable=False)
    holdout_end = Column(Date, nullable=False)
    metrics = Column(JSONType, nullable=True)
    passed = Column(sa.Boolean, nullable=True)
    code_version = Column(String(64), nullable=True)

    __table_args__ = (
        sa.UniqueConstraint("deployment_version_id", name="uq_quant_holdout_runs_version"),
        CheckConstraint("holdout_end >= holdout_start", name="ck_quant_holdout_runs_window"),
        {"schema": QUANT_SCHEMA},
    )


class QuantKillStat(CreatedMixin, Base):
    """One monthly kill-criteria statistic for a version (Appendix A7)."""

    __tablename__ = "kill_stats"

    id = uuid_pk()
    deployment_version_id = ref(
        "kill_stats", "deployment_version_id", "deployment_versions", ondelete="CASCADE", nullable=False
    )
    as_of = Column(Date, nullable=False)
    tier = Column(String(16), nullable=False)
    statistic = Column(String(64), nullable=False)
    value = Column(Float, nullable=True)
    band = Column(JSONType, nullable=True)
    action = Column(String(8), nullable=False, default="none", server_default="none")
    detail = Column(JSONType, nullable=True)

    __table_args__ = (
        sa.UniqueConstraint(
            "deployment_version_id", "as_of", "statistic", name="uq_quant_kill_stats_version_as_of_statistic"
        ),
        CheckConstraint(in_list("tier", KILL_TIERS), name="ck_quant_kill_stats_tier"),
        CheckConstraint(in_list("action", KILL_ACTIONS), name="ck_quant_kill_stats_action"),
        {"schema": QUANT_SCHEMA},
    )


class QuantEvent(CreatedMixin, Base):
    """The append-only operations log: cycle steps, reconciliations, freezes."""

    __tablename__ = "events"

    id = uuid_pk()
    occurred_at = Column(DateTime(timezone=True), nullable=False, server_default=sa.func.now())
    kind = Column(String(64), nullable=False)
    deployment_id = deployment_ref("events", nullable=True)
    job_id = ref("events", "job_id", "jobs", ondelete="SET NULL")
    cycle_id = Column(String(64), nullable=True)
    code_version = Column(String(64), nullable=True)
    payload = Column(JSONType, nullable=True)

    __table_args__ = (
        Index("ix_quant_events_occurred", "occurred_at"),
        Index("ix_quant_events_deployment", "deployment_id", "occurred_at"),
        {"schema": QUANT_SCHEMA},
    )
