"""The daily cycle's ledger (intent §11, Appendix C3): targets, netted orders
and their per-deployment shares, fills and their allocation, the
per-deployment sub-ledgers, risk state, risk events, alerts and daily NAVs.

Instruments are keyed on `permaticker` (R9), never the reusable symbol; the
symbol is carried for display and for the broker. Orders are journalled
before they are sent, under a deterministic `client_order_id` (CB4).
"""

import sqlalchemy as sa
from sqlalchemy import BigInteger, CheckConstraint, Column, Date, DateTime, Float, Index, Integer, String, Text

from server.db.database import Base
from server.db.schemas import QUANT_SCHEMA
from server.db.types import JSONType
from server.models.quant._base import (
    ALERT_SEVERITIES,
    ALERT_SOURCES,
    FILL_SOURCES,
    MONEY,
    ORDER_INTENTS,
    ORDER_SIDES,
    ORDER_STATUSES,
    ORDER_TYPES,
    PRICE,
    QUANTITY,
    RISK_DECISIONS,
    RISK_SCOPES,
    TIME_IN_FORCE,
    CreatedMixin,
    TimestampMixin,
    deployment_ref,
    in_list,
    ref,
    user_ref,
    uuid_pk,
)


class QuantTargetPortfolio(CreatedMixin, Base):
    """One deployment's target weights for one cycle (Appendix A)."""

    __tablename__ = "target_portfolios"

    id = uuid_pk()
    deployment_id = deployment_ref("target_portfolios")
    deployment_version_id = ref(
        "target_portfolios", "deployment_version_id", "deployment_versions", ondelete="CASCADE", nullable=False
    )
    snapshot_id = ref("target_portfolios", "snapshot_id", "data_snapshots", nullable=False)
    cycle_id = Column(String(64), nullable=False)
    session_date = Column(Date, nullable=False)
    # permaticker -> weight, before and after the risk layer (§11 step 3).
    weights = Column(JSONType, nullable=False)
    risk_scale = Column(Float, nullable=True)
    diagnostics = Column(JSONType, nullable=True)

    __table_args__ = (
        sa.UniqueConstraint("deployment_id", "cycle_id", name="uq_quant_target_portfolios_deployment_cycle"),
        {"schema": QUANT_SCHEMA},
    )


class QuantOrder(TimestampMixin, Base):
    """One netted order per symbol per cycle, journalled before submit."""

    __tablename__ = "orders"

    id = uuid_pk()
    cycle_id = Column(String(64), nullable=False)
    client_order_id = Column(String(64), nullable=False)
    broker_order_id = Column(String(64), nullable=True)
    permaticker = Column(BigInteger, nullable=False)
    symbol = Column(String(16), nullable=False)
    side = Column(String(4), nullable=False)
    order_type = Column(String(8), nullable=False)
    time_in_force = Column(String(4), nullable=False, default="day", server_default="day")
    intent = Column(String(16), nullable=False)
    quantity = Column(QUANTITY, nullable=False)
    limit_price = Column(PRICE, nullable=True)
    notional = Column(MONEY, nullable=True)
    status = Column(String(18), nullable=False, default="journalled", server_default="journalled")
    filled_quantity = Column(QUANTITY, nullable=False, default=0, server_default=sa.text("0"))
    avg_fill_price = Column(PRICE, nullable=True)
    submitted_at = Column(DateTime(timezone=True), nullable=True)
    last_checked_at = Column(DateTime(timezone=True), nullable=True)
    lookup_attempts = Column(Integer, nullable=False, default=0, server_default=sa.text("0"))
    broker_status_raw = Column(String(32), nullable=True)
    reject_reason = Column(String(500), nullable=True)

    __table_args__ = (
        sa.UniqueConstraint("client_order_id", name="uq_quant_orders_client_order_id"),
        Index(
            "uq_quant_orders_broker_order_id",
            "broker_order_id",
            unique=True,
            postgresql_where=sa.text("broker_order_id IS NOT NULL"),
            sqlite_where=sa.text("broker_order_id IS NOT NULL"),
        ),
        Index("ix_quant_orders_cycle", "cycle_id"),
        Index("ix_quant_orders_instrument", "permaticker", "created_at"),
        CheckConstraint(in_list("side", ORDER_SIDES), name="ck_quant_orders_side"),
        CheckConstraint(in_list("order_type", ORDER_TYPES), name="ck_quant_orders_order_type"),
        CheckConstraint(in_list("time_in_force", TIME_IN_FORCE), name="ck_quant_orders_time_in_force"),
        CheckConstraint(in_list("intent", ORDER_INTENTS), name="ck_quant_orders_intent"),
        CheckConstraint(in_list("status", ORDER_STATUSES), name="ck_quant_orders_status"),
        CheckConstraint("quantity > 0 AND filled_quantity >= 0", name="ck_quant_orders_quantity"),
        CheckConstraint(
            "order_type <> 'limit' OR limit_price IS NOT NULL", name="ck_quant_orders_limit_price"
        ),
        {"schema": QUANT_SCHEMA},
    )


class QuantOrderAllocation(CreatedMixin, Base):
    """One deployment's signed share of a netted order (A +10, B -4 -> +6)."""

    __tablename__ = "order_allocations"

    order_id = ref("order_allocations", "order_id", "orders", ondelete="CASCADE", nullable=False, primary_key=True)
    deployment_id = deployment_ref("order_allocations", primary_key=True)
    quantity = Column(QUANTITY, nullable=False)

    __table_args__ = (
        Index("ix_quant_order_allocations_deployment", "deployment_id"),
        {"schema": QUANT_SCHEMA},
    )


class QuantFill(CreatedMixin, Base):
    """One execution: a broker fill, or an internal cross at the official close
    (no order, `source = 'internal_cross'`)."""

    __tablename__ = "fills"

    id = uuid_pk()
    order_id = ref("fills", "order_id", "orders", ondelete="CASCADE")
    # The broker's activity id; NULL for an internal cross.
    broker_fill_id = Column(String(64), nullable=True)
    source = Column(String(16), nullable=False)
    permaticker = Column(BigInteger, nullable=False)
    symbol = Column(String(16), nullable=False)
    side = Column(String(4), nullable=False)
    quantity = Column(QUANTITY, nullable=False)
    price = Column(PRICE, nullable=False)
    filled_at = Column(DateTime(timezone=True), nullable=False)
    session_date = Column(Date, nullable=False)

    __table_args__ = (
        Index(
            "uq_quant_fills_broker_fill_id",
            "broker_fill_id",
            unique=True,
            postgresql_where=sa.text("broker_fill_id IS NOT NULL"),
            sqlite_where=sa.text("broker_fill_id IS NOT NULL"),
        ),
        Index("ix_quant_fills_order", "order_id"),
        Index("ix_quant_fills_session", "session_date"),
        CheckConstraint(in_list("source", FILL_SOURCES), name="ck_quant_fills_source"),
        CheckConstraint(in_list("side", ORDER_SIDES), name="ck_quant_fills_side"),
        CheckConstraint("quantity > 0 AND price > 0", name="ck_quant_fills_positive"),
        CheckConstraint(
            "(source = 'broker') = (order_id IS NOT NULL)", name="ck_quant_fills_order_for_broker"
        ),
        {"schema": QUANT_SCHEMA},
    )


class QuantFillAllocation(CreatedMixin, Base):
    """A fill split pro rata to each deployment's intent (§11 step 7)."""

    __tablename__ = "fill_allocations"

    fill_id = ref("fill_allocations", "fill_id", "fills", ondelete="CASCADE", nullable=False, primary_key=True)
    deployment_id = deployment_ref("fill_allocations", primary_key=True)
    quantity = Column(QUANTITY, nullable=False)
    price = Column(PRICE, nullable=False)

    __table_args__ = (
        Index("ix_quant_fill_allocations_deployment", "deployment_id"),
        {"schema": QUANT_SCHEMA},
    )


class QuantVirtualPosition(TimestampMixin, Base):
    """A deployment's sub-ledger holding of one instrument. A closed position
    stays at quantity 0 (the worker has no DELETE)."""

    __tablename__ = "virtual_positions"

    deployment_id = deployment_ref("virtual_positions", primary_key=True)
    permaticker = Column(BigInteger, primary_key=True, autoincrement=False)
    symbol = Column(String(16), nullable=False)
    quantity = Column(QUANTITY, nullable=False, default=0, server_default=sa.text("0"))
    avg_cost = Column(PRICE, nullable=True)
    cost_basis = Column(MONEY, nullable=False, default=0, server_default=sa.text("0"))

    __table_args__ = ({"schema": QUANT_SCHEMA},)


class QuantPositionRiskState(TimestampMixin, Base):
    """Per-position stop state (§10), split-scaled by reconciliation (§11 step 8)."""

    __tablename__ = "position_risk_state"

    deployment_id = deployment_ref("position_risk_state", primary_key=True)
    permaticker = Column(BigInteger, primary_key=True, autoincrement=False)
    entry_price = Column(PRICE, nullable=True)
    high_water_price = Column(PRICE, nullable=True)
    stop_price = Column(PRICE, nullable=True)
    trailing_stop_price = Column(PRICE, nullable=True)
    entered_on = Column(Date, nullable=True)
    last_stop_on = Column(Date, nullable=True)
    cooldown_until = Column(Date, nullable=True)
    # Cumulative split factor applied since entry.
    split_factor = Column(sa.Numeric(20, 10), nullable=False, default=1, server_default=sa.text("1"))

    __table_args__ = ({"schema": QUANT_SCHEMA},)


class QuantRiskEvent(CreatedMixin, Base):
    """A threshold, trigger or breaker that fired, and what it did - or, for
    `scope = 'allocation'`, a re-allocation the worker proposes and the owner
    decides (R61). The decision columns are the owner's: the worker's INSERT
    grant does not name them."""

    __tablename__ = "risk_events"

    id = uuid_pk()
    deployment_id = deployment_ref("risk_events", nullable=True)
    scope = Column(String(12), nullable=False)
    kind = Column(String(64), nullable=False)
    action = Column(String(64), nullable=True)
    detail = Column(JSONType, nullable=True)
    cycle_id = Column(String(64), nullable=True)
    session_date = Column(Date, nullable=True)
    occurred_at = Column(DateTime(timezone=True), nullable=False, server_default=sa.func.now())
    decision = Column(String(10), nullable=True)
    decided_at = Column(DateTime(timezone=True), nullable=True)
    decided_by = user_ref("risk_events", "decided_by")

    __table_args__ = (
        Index("ix_quant_risk_events_occurred", "occurred_at"),
        Index("ix_quant_risk_events_deployment", "deployment_id", "occurred_at"),
        CheckConstraint(in_list("scope", RISK_SCOPES), name="ck_quant_risk_events_scope"),
        CheckConstraint(
            "decision IS NULL OR " + in_list("decision", RISK_DECISIONS), name="ck_quant_risk_events_decision"
        ),
        CheckConstraint("(decision IS NULL) = (decided_at IS NULL)", name="ck_quant_risk_events_decided"),
        {"schema": QUANT_SCHEMA},
    )


class QuantAlert(TimestampMixin, Base):
    """An incident for the owner (§11 Alerts). De-duplicated by `incident_key`
    while unacknowledged; only the owner acknowledges, only the API emails."""

    __tablename__ = "alerts"

    id = uuid_pk()
    incident_key = Column(String(128), nullable=False)
    severity = Column(String(2), nullable=False)
    kind = Column(String(64), nullable=False)
    source = Column(String(8), nullable=False)
    deployment_id = deployment_ref("alerts", nullable=True)
    title = Column(String(200), nullable=False)
    detail = Column(JSONType, nullable=True)
    first_seen_at = Column(DateTime(timezone=True), nullable=False, server_default=sa.func.now())
    last_seen_at = Column(DateTime(timezone=True), nullable=False, server_default=sa.func.now())
    occurrences = Column(Integer, nullable=False, default=1, server_default=sa.text("1"))
    last_emailed_at = Column(DateTime(timezone=True), nullable=True)
    # Server default only: a Python-side default would put the column in the
    # worker's ORM INSERT, which its column-limited grant refuses.
    email_count = Column(Integer, nullable=False, server_default=sa.text("0"))
    acknowledged_at = Column(DateTime(timezone=True), nullable=True)
    acknowledged_by = user_ref("alerts", "acknowledged_by")
    note = Column(Text, nullable=True)

    __table_args__ = (
        Index(
            "uq_quant_alerts_open_incident",
            "incident_key",
            unique=True,
            postgresql_where=sa.text("acknowledged_at IS NULL"),
            sqlite_where=sa.text("acknowledged_at IS NULL"),
        ),
        Index("ix_quant_alerts_created", "created_at"),
        CheckConstraint(in_list("severity", ALERT_SEVERITIES), name="ck_quant_alerts_severity"),
        CheckConstraint(in_list("source", ALERT_SOURCES), name="ck_quant_alerts_source"),
        CheckConstraint("occurrences >= 1 AND email_count >= 0", name="ck_quant_alerts_counts"),
        {"schema": QUANT_SCHEMA},
    )


class QuantDeploymentNavDaily(TimestampMixin, Base):
    """A deployment's sub-ledger at the close: NAV, exposure and risk use."""

    __tablename__ = "deployment_nav_daily"

    deployment_id = deployment_ref("deployment_nav_daily", primary_key=True)
    session_date = Column(Date, primary_key=True)
    nav = Column(MONEY, nullable=False)
    cash = Column(MONEY, nullable=False)
    gross_exposure = Column(MONEY, nullable=False)
    daily_return = Column(Float, nullable=True)
    drawdown = Column(Float, nullable=True)
    ex_ante_vol = Column(Float, nullable=True)
    # `min(1, budget_vol / ex-ante vol)` times the ladder and account multipliers.
    risk_scale = Column(Float, nullable=True)
    risk_budget_use = Column(Float, nullable=True)
    detail = Column(JSONType, nullable=True)

    __table_args__ = ({"schema": QUANT_SCHEMA},)


class QuantAccountNavDaily(TimestampMixin, Base):
    """The whole paper account at the close, and the broker's own figure."""

    __tablename__ = "account_nav_daily"

    session_date = Column(Date, primary_key=True)
    equity = Column(MONEY, nullable=False)
    cash = Column(MONEY, nullable=False)
    gross_exposure = Column(MONEY, nullable=False)
    broker_equity = Column(MONEY, nullable=True)
    daily_return = Column(Float, nullable=True)
    drawdown = Column(Float, nullable=True)
    realised_vol_20d = Column(Float, nullable=True)
    detail = Column(JSONType, nullable=True)

    __table_args__ = ({"schema": QUANT_SCHEMA},)
