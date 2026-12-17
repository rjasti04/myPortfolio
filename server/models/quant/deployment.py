"""Deployments and everything the owner sets on them (intent §8-§10, C1-C2).

A deployment is a template plus an immutable version (params, tickers,
universe), dollar limits, risk thresholds and a risk budget. Limits,
thresholds and budgets change in place; params and tickers never do - an edit
is a new `deployment_versions` row with its own pre-registration and backtest.

Everything here except `deployments`' pause columns and `controls`' engage
columns is the owner's: the worker reads it and cannot write it
(`server/db/quant_worker_grants.py`, R2).
"""

import sqlalchemy as sa
from sqlalchemy import Boolean, CheckConstraint, Column, Date, DateTime, Index, Integer, SmallInteger, String, Text

from server.db.database import Base
from server.db.schemas import QUANT_SCHEMA
from server.db.types import JSONType
from server.models.quant._base import (
    ACTORS,
    CAPITAL_MOVEMENT_KINDS,
    DEPLOYMENT_MODES,
    DEPLOYMENT_STATUSES,
    FRACTION,
    MONEY,
    PORTFOLIO_LIMIT_KEYS,
    STOP_CHECKS,
    STOP_MODES,
    TEMPLATES,
    TRAILING_STOP_KINDS,
    UNIVERSE_KINDS,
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


class QuantDeployment(TimestampMixin, Base):
    """One running (or runnable) strategy. Several run at once (§8)."""

    __tablename__ = "deployments"

    id = uuid_pk()
    template = Column(String(32), nullable=False)
    name = Column(String(120), nullable=False)
    status = Column(String(16), nullable=False, default="draft", server_default="draft")
    mode = Column(String(8), nullable=False, default="shadow", server_default="shadow")
    universe_kind = Column(String(8), nullable=False)
    # A preset's registry key; NULL for a custom (hindsight-selected) list.
    universe_preset = Column(String(64), nullable=True)
    # The template's rebalance schedule (e.g. `monthly`); validated by the API
    # against the template, so no CHECK here.
    schedule = Column(String(32), nullable=False)
    # The version that runs. Composite with `id`, so it can only name one of
    # this deployment's own versions.
    active_version = Column(Integer, nullable=True)
    # The worker's per-deployment state (ramp stage, last cycle, freezes).
    state = Column(JSONType, nullable=True)
    paused_at = Column(DateTime(timezone=True), nullable=True)
    paused_by = Column(String(8), nullable=True)
    pause_reason = Column(String(500), nullable=True)
    activated_at = Column(DateTime(timezone=True), nullable=True)
    # The validation verdict of the run the last paper activation rested on (R49,
    # PR 3 contract A3): shown, not gated. The owner's - not in the worker's grant.
    activation_label = Column(String(12), nullable=True)
    # R141 (the owner's D4): the written reason an activation on a `rejected` run needs, 20 to
    # 500 characters; NULL for every activation that needed none. Like the label, the owner's.
    activation_reason = Column(String(500), nullable=True)
    # backtest_runs -> deployment_versions -> deployments closes a cycle, so,
    # like `fk_quant_deployments_active_version`, it is added by ALTER after
    # both tables exist (`use_alter`): `create_all` and `drop_all` can order them.
    activation_backtest_run_id = Column(
        sa.UUID(as_uuid=True),
        sa.ForeignKey(
            f"{quant_table('backtest_runs')}.id",
            ondelete="SET NULL",
            name="fk_quant_deployments_activation_backtest_run_id",
            use_alter=True,
        ),
        nullable=True,
    )
    stopped_at = Column(DateTime(timezone=True), nullable=True)
    stop_mode = Column(String(12), nullable=True)
    created_by = user_ref("deployments", "created_by")

    __table_args__ = (
        sa.UniqueConstraint("name", name="uq_quant_deployments_name"),
        # The cycle's "every deployment that trades" scan.
        Index("ix_quant_deployments_status", "status"),
        sa.ForeignKeyConstraint(
            ["id", "active_version"],
            [f"{quant_table('deployment_versions')}.deployment_id", f"{quant_table('deployment_versions')}.version"],
            name="fk_quant_deployments_active_version",
            use_alter=True,
        ),
        CheckConstraint(in_list("template", TEMPLATES), name="ck_quant_deployments_template"),
        CheckConstraint(in_list("status", DEPLOYMENT_STATUSES), name="ck_quant_deployments_status"),
        CheckConstraint(in_list("mode", DEPLOYMENT_MODES), name="ck_quant_deployments_mode"),
        CheckConstraint(in_list("universe_kind", UNIVERSE_KINDS), name="ck_quant_deployments_universe_kind"),
        CheckConstraint(
            "paused_by IS NULL OR " + in_list("paused_by", ACTORS), name="ck_quant_deployments_paused_by"
        ),
        CheckConstraint(
            "stop_mode IS NULL OR " + in_list("stop_mode", STOP_MODES), name="ck_quant_deployments_stop_mode"
        ),
        CheckConstraint(
            "activation_label IS NULL OR " + in_list("activation_label", VALIDATION_VERDICTS),
            name="ck_quant_deployments_activation_label",
        ),
        {"schema": QUANT_SCHEMA},
    )


class QuantDeploymentVersion(CreatedMixin, Base):
    """Immutable params, tickers and universe (trigger-enforced for every role).

    `preregistration` (hypothesis, metrics, pass/fail thresholds) is write-once:
    NULL until set, then frozen, by trigger, for the API as much as the worker.
    """

    __tablename__ = "deployment_versions"

    id = uuid_pk()
    deployment_id = deployment_ref("deployment_versions")
    version = Column(Integer, nullable=False)
    params = Column(JSONType, nullable=False)
    tickers = Column(JSONType, nullable=False)
    universe = Column(JSONType, nullable=False)
    # sha256 hex of the canonical (template, params, tickers, universe).
    config_hash = Column(sa.CHAR(64), nullable=False)
    # Trials run before this version was registered (deflated Sharpe, B1).
    offline_trials = Column(Integer, nullable=False, default=0, server_default=sa.text("0"))
    hindsight_selected = Column(Boolean, nullable=False, default=False, server_default=sa.false())
    preregistration = Column(JSONType, nullable=True)
    preregistered_at = Column(DateTime(timezone=True), nullable=True)
    # Where a list derived from a preset came from (R137): the preset, its frozen date and each
    # ticker dropped with the rule that dropped it. NULL for a preset or a typed list. Outside
    # the config hash; immutable like the tickers it explains (revision b1c2d3e4f5a7).
    universe_provenance = Column(JSONType, nullable=True)
    created_by = user_ref("deployment_versions", "created_by")

    __table_args__ = (
        sa.UniqueConstraint("deployment_id", "version", name="uq_quant_deployment_versions_deployment_version"),
        # "A backtest of the exact config hash" (activation, §8).
        Index("ix_quant_deployment_versions_config_hash", "config_hash"),
        CheckConstraint("version >= 1", name="ck_quant_deployment_versions_version"),
        CheckConstraint("offline_trials >= 0", name="ck_quant_deployment_versions_offline_trials"),
        CheckConstraint("length(config_hash) = 64", name="ck_quant_deployment_versions_config_hash"),
        CheckConstraint(
            "(preregistration IS NULL) = (preregistered_at IS NULL)",
            name="ck_quant_deployment_versions_preregistered",
        ),
        {"schema": QUANT_SCHEMA},
    )


class QuantDeploymentLimits(TimestampMixin, Base):
    """The owner's per-deployment dollar limits (§9, first layer)."""

    __tablename__ = "deployment_limits"

    deployment_id = deployment_ref("deployment_limits", primary_key=True)
    allocated_capital = Column(MONEY, nullable=False)
    max_order_notional = Column(MONEY, nullable=False)
    max_daily_notional = Column(MONEY, nullable=False)
    max_position_notional = Column(MONEY, nullable=False)
    updated_by = user_ref("deployment_limits", "updated_by")

    __table_args__ = (
        CheckConstraint(
            "allocated_capital >= 0 AND max_order_notional >= 0 AND max_daily_notional >= 0"
            " AND max_position_notional >= 0",
            name="ck_quant_deployment_limits_non_negative",
        ),
        {"schema": QUANT_SCHEMA},
    )


class QuantDeploymentRisk(TimestampMixin, Base):
    """The owner's per-deployment risk thresholds (§10). NULL = off."""

    __tablename__ = "deployment_risk"

    deployment_id = deployment_ref("deployment_risk", primary_key=True)
    stop_loss_pct = Column(FRACTION, nullable=True)
    trailing_stop_kind = Column(String(4), nullable=True)
    trailing_stop_value = Column(FRACTION, nullable=True)
    reentry_cooldown_sessions = Column(SmallInteger, nullable=False, default=5, server_default=sa.text("5"))
    # Wash-sale cool-down after a losing stop in a taxable account.
    losing_stop_cooldown_sessions = Column(SmallInteger, nullable=False, default=31, server_default=sa.text("31"))
    stop_check = Column(String(8), nullable=False, default="close", server_default="close")
    drawdown_ladder = Column(Boolean, nullable=False, default=True, server_default=sa.true())
    active_breakdown = Column(Boolean, nullable=False, default=True, server_default=sa.true())
    breakdown_multiple = Column(FRACTION, nullable=True, default=1.25, server_default=sa.text("1.25"))
    # A positive magnitude, as `alloc.thresholds.Thresholds` reads it (R82).
    daily_loss_pct = Column(FRACTION, nullable=True, default=0.05, server_default=sa.text("0.05"))
    vol_breach_multiple = Column(FRACTION, nullable=True, default=1.5, server_default=sa.text("1.5"))
    updated_by = user_ref("deployment_risk", "updated_by")

    __table_args__ = (
        CheckConstraint(
            "trailing_stop_kind IS NULL OR " + in_list("trailing_stop_kind", TRAILING_STOP_KINDS),
            name="ck_quant_deployment_risk_trailing_stop_kind",
        ),
        CheckConstraint(in_list("stop_check", STOP_CHECKS), name="ck_quant_deployment_risk_stop_check"),
        CheckConstraint(
            "(trailing_stop_kind IS NULL) = (trailing_stop_value IS NULL)",
            name="ck_quant_deployment_risk_trailing_stop",
        ),
        CheckConstraint(
            "reentry_cooldown_sessions >= 0 AND losing_stop_cooldown_sessions >= 0",
            name="ck_quant_deployment_risk_cooldowns",
        ),
        {"schema": QUANT_SCHEMA},
    )


class QuantGlobalLimits(TimestampMixin, Base):
    """The owner's account-wide dollar limits (§9, second layer). One row."""

    __tablename__ = "global_limits"

    id = Column(SmallInteger, primary_key=True, default=1, autoincrement=False)
    total_capital_cap = Column(MONEY, nullable=False)
    max_order_notional = Column(MONEY, nullable=False)
    max_daily_notional = Column(MONEY, nullable=False)
    max_active_deployments = Column(SmallInteger, nullable=False)
    # C1: budgets are vol contributions against this account target.
    account_vol_target = Column(FRACTION, nullable=False, default=0.10, server_default=sa.text("0.10"))
    updated_by = user_ref("global_limits", "updated_by")

    __table_args__ = (
        CheckConstraint("id = 1", name="ck_quant_global_limits_singleton"),
        CheckConstraint(
            "total_capital_cap >= 0 AND max_order_notional >= 0 AND max_daily_notional >= 0"
            " AND max_active_deployments >= 0 AND account_vol_target > 0",
            name="ck_quant_global_limits_non_negative",
        ),
        {"schema": QUANT_SCHEMA},
    )


class QuantPortfolioRiskLimit(TimestampMixin, Base):
    """One C2 limit: soft warns and blocks new risk, hard blocks and de-risks."""

    __tablename__ = "portfolio_risk_limits"

    limit_key = Column(String(40), primary_key=True)
    soft = Column(FRACTION, nullable=True)
    hard = Column(FRACTION, nullable=True)
    enabled = Column(Boolean, nullable=False, default=True, server_default=sa.true())
    updated_by = user_ref("portfolio_risk_limits", "updated_by")

    __table_args__ = (
        CheckConstraint(in_list("limit_key", PORTFOLIO_LIMIT_KEYS), name="ck_quant_portfolio_risk_limits_key"),
        {"schema": QUANT_SCHEMA},
    )


class QuantRiskBudget(TimestampMixin, Base):
    """The owner's override of a deployment's risk budget (C1). Scale-down only.

    No row: the equal-per-cluster default the worker computes. The daily
    `min(1, budget_vol / ex-ante vol)` scaling is the worker's and lands in
    `deployment_nav_daily`, not here.
    """

    __tablename__ = "risk_budgets"

    deployment_id = deployment_ref("risk_budgets", primary_key=True)
    budget_vol = Column(FRACTION, nullable=True)
    cluster_override = Column(String(64), nullable=True)
    updated_by = user_ref("risk_budgets", "updated_by")

    __table_args__ = (
        CheckConstraint("budget_vol IS NULL OR budget_vol > 0", name="ck_quant_risk_budgets_budget_vol"),
        {"schema": QUANT_SCHEMA},
    )


class QuantControls(Base):
    """The kill switch (CB11). One row, seeded by the revision.

    The worker may engage it, never release it, and never touch the release
    columns (grant + trigger, R2/R66). `api_paper_armed` is the API's half of the
    paper-trading gate (R95): written by the API at start-up as `QUANT_ENABLED and
    QUANT_PAPER_TRADING_ENABLED`, read by the worker before every cycle and order,
    and outside the worker's UPDATE grant. False until the API has written it.
    """

    __tablename__ = "controls"

    id = Column(SmallInteger, primary_key=True, default=1, autoincrement=False)
    kill_switch_engaged = Column(Boolean, nullable=False, default=False, server_default=sa.false())
    engaged_at = Column(DateTime(timezone=True), nullable=True)
    engaged_by = Column(String(8), nullable=True)
    engaged_reason = Column(String(500), nullable=True)
    released_at = Column(DateTime(timezone=True), nullable=True)
    released_by = user_ref("controls", "released_by")
    api_paper_armed = Column(Boolean, nullable=False, default=False, server_default=sa.false())
    api_armed_at = Column(DateTime(timezone=True), nullable=True)
    updated_at = Column(
        DateTime(timezone=True), server_default=sa.func.now(), onupdate=sa.func.now(), nullable=False
    )

    __table_args__ = (
        CheckConstraint("id = 1", name="ck_quant_controls_singleton"),
        CheckConstraint("engaged_by IS NULL OR " + in_list("engaged_by", ACTORS), name="ck_quant_controls_engaged_by"),
        {"schema": QUANT_SCHEMA},
    )


class QuantCapitalMovement(CreatedMixin, Base):
    """A signed move of capital into or out of a deployment's sub-ledger (C1).

    The owner's alone: the worker proposes a re-allocation as a `risk_events`
    row and the API applies it on confirmation (R61 amendment), naming the
    proposal in `risk_event_id`. A re-allocation is two rows sharing `group_id`.
    """

    __tablename__ = "capital_movements"

    id = uuid_pk()
    deployment_id = deployment_ref("capital_movements")
    kind = Column(String(16), nullable=False)
    amount = Column(MONEY, nullable=False)
    group_id = Column(sa.UUID(as_uuid=True), nullable=True)
    risk_event_id = ref("capital_movements", "risk_event_id", "risk_events", ondelete="SET NULL")
    effective_date = Column(Date, nullable=False)
    reason = Column(Text, nullable=True)
    created_by = user_ref("capital_movements", "created_by")

    __table_args__ = (
        Index("ix_quant_capital_movements_deployment", "deployment_id", "effective_date"),
        CheckConstraint(in_list("kind", CAPITAL_MOVEMENT_KINDS), name="ck_quant_capital_movements_kind"),
        CheckConstraint("amount <> 0", name="ck_quant_capital_movements_amount"),
        {"schema": QUANT_SCHEMA},
    )


