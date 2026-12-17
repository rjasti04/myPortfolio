"""Request and response bodies for `/api/quant/*` (ADR-035; spec "PR 3 contract").

This module is the wire contract: `server/routes/quant_routes.py` answers in
these shapes and `frontend/js/quant/` is written against them. Every string
and list is bounded. Error bodies are FastAPI's `{"detail": ...}`; a refusal
the UI branches on carries its reason code as `detail` (`step_up_required`,
`preregistration_locked`, the readiness codes, ...). Ticker validation is the
one structured refusal: 422 with `detail = {"code": "ticker_validation_failed",
"issues": [TickerIssue, ...]}`.

Money and owner thresholds are `Decimal` on the way in, so "only tighter" is an
exact comparison against the `Numeric` columns, and plain JSON numbers on the
way out (`PlainSerializer`), so the client never parses a string.

The pre-registration body is the worker's own model
(`server/quant_worker/catalog/preregistration.py`, standard library and
Pydantic only): one definition, validated identically by the API that writes
it and the research job that reads it.
"""

from datetime import date, datetime
from decimal import Decimal
from typing import Annotated, Any, Literal, Optional, Union
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, PlainSerializer, StringConstraints, model_validator

from server.quant_worker.catalog.preregistration import Preregistration
from server.schemas.hunter import StepUpIn as StepUpIn
from server.schemas.hunter import StepUpOut as StepUpOut

# `PUT /quant/deployments/{id}/preregistration`: the worker's model, re-exported.
PreregistrationIn = Preregistration

# --- shared shapes --------------------------------------------------------------------------

TemplateKey = Literal[
    "trend_ensemble", "sma_timing", "momentum_rotation",
    "multi_factor", "conservative_formula", "residual_momentum",
]
AssetClass = Literal["equity", "bond", "commodity", "real_estate", "currency", "cash", "other"]
DeploymentStatus = Literal["draft", "backtested", "shadow", "paper", "paused", "stopped"]
# `stage` is `status` with `backtested` derived (contract A6).
DeploymentStage = DeploymentStatus
Verdict = Literal["validated", "unvalidated", "rejected"]
# What a verdict badge can say (R139): `judged` (the verdict is set), `pending` (one is coming),
# `not_judged` (none ever will: the run failed, its grid failed or never was queued, or it is a
# walk-forward or combined run), `none` (no run yet).
VerdictState = Literal["judged", "pending", "not_judged", "none"]
RunStatus = Literal["running", "succeeded", "failed"]
JobStatus = Literal["queued", "running", "succeeded", "failed", "cancelled"]
JobKind = Literal["trading_cycle", "ingest", "backtest", "sensitivity_grid", "monitoring", "broker_check"]

Name = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=80)]
Reason = Annotated[str, StringConstraints(strip_whitespace=True, max_length=500)]
# A symbol as typed; the service upper-cases it.
Ticker = Annotated[str, StringConstraints(strip_whitespace=True, pattern=r"^[A-Za-z0-9.\-]{1,16}$")]

_as_float = PlainSerializer(lambda v: None if v is None else float(v), when_used="json")

# Dollars in: > 0, cents, at most $10bn. Out: a JSON number.
Money = Annotated[Decimal, Field(gt=0, le=Decimal("10000000000"), max_digits=18, decimal_places=2), _as_float]
MoneyOut = Annotated[Decimal, _as_float]
# Owner thresholds (`Numeric(9, 6)` columns).
Fraction = Annotated[Decimal, Field(gt=0, lt=1, max_digits=9, decimal_places=6), _as_float]
Multiple = Annotated[Decimal, Field(ge=1, le=5, max_digits=9, decimal_places=6), _as_float]
FractionOut = Annotated[Decimal, _as_float]


class _In(BaseModel):
    model_config = ConfigDict(extra="forbid")


# --- catalog and presets --------------------------------------------------------------------


class OptionalRuleOut(BaseModel):
    id: str  # "X1", "X2" or "Q1"
    param: str
    name: str
    summary: str


class TemplateOut(BaseModel):
    key: TemplateKey
    label: str  # T1-T3, F1-F3
    name: str
    family: Literal["trend", "factor"]
    universe_kind: Literal["list", "rule", "rule_or_list"]
    min_tickers: int
    max_tickers: Optional[int]
    schedule: Literal["daily", "weekly", "monthly", "quarterly"]
    warmup_sessions: int
    defaults: dict[str, Any]
    # The parameter model's JSON Schema (`model_json_schema()`): bounds, enums, defaults.
    params_schema: dict[str, Any]
    optional_rules: list[OptionalRuleOut]
    edge_source: str
    persists_because: str
    fails_when: str
    refuses_cash_like: bool
    backtest_only_short: bool


class PreregistrationRulesOut(BaseModel):
    """What the wizard's pre-registration step may enter (catalog/preregistration.py)."""

    gate_defaults: dict[str, float]
    gate_directions: dict[str, Literal["min", "max"]]
    hypothesis_min: int
    hypothesis_max: int
    max_metrics: int
    metric_name_max: int
    source_max: int


class CatalogOut(BaseModel):
    templates: list[TemplateOut]
    preregistration: PreregistrationRulesOut
    asset_classes: list[AssetClass]


class PresetOut(BaseModel):
    key: str
    name: str
    kind: Literal["list", "rule"]
    created: date
    description: str
    tickers: list[str]  # empty for a rule preset
    asset_classes: dict[str, AssetClass]
    templates: list[TemplateKey]  # the templates it fits


class PresetsOut(BaseModel):
    presets: list[PresetOut]


# --- tickers ---------------------------------------------------------------------------------

TickerIssueCode = Literal[
    # per ticker - refuse
    "duplicate_ticker", "unknown_ticker", "delisted", "insufficient_history", "etf_too_new",
    "etf_illiquid", "leveraged_or_inverse", "cash_like", "alpaca_not_tradable",
    # per ticker - warn
    "alpaca_not_fractionable", "alpaca_unchecked", "asset_class_assumed",
    # per list - refuse
    "list_not_allowed", "list_too_short", "list_too_long",
]


# The rule family an issue belongs to (R136): what the owner reads as "dropped by the liquidity
# rule", and a stable key a client can group refusals by.
TickerRule = Literal["list", "reference", "history", "liquidity", "fund_type", "broker", "asset_class"]


class TickerIssue(BaseModel):
    code: TickerIssueCode
    level: Literal["refuse", "warn"]
    ticker: Optional[str] = None  # None for a list-level issue
    message: str
    rule: Optional[TickerRule] = None


class TickerOut(BaseModel):
    ticker: str
    permaticker: int
    table_name: Literal["SEP", "SFP"]
    kind: Literal["stock", "fund"]
    category: Optional[str]
    exchange: Optional[str]
    sector: Optional[str]
    industry: Optional[str]
    is_delisted: bool
    first_price_date: Optional[date]
    last_price_date: Optional[date]
    sessions: int
    median_dollar_volume: Optional[float]
    asset_class: AssetClass
    alpaca_tradable: Optional[bool]
    alpaca_fractionable: Optional[bool]
    # Against `template` when the search names one, else the template-independent rules.
    issues: list[TickerIssue]


class TickerSearchOut(BaseModel):
    query: str
    template: Optional[TemplateKey]
    # The session of the snapshot the reference was last refreshed from; None = never.
    as_of: Optional[date]
    results: list[TickerOut]


class TickerValidateIn(_In):
    template: TemplateKey
    tickers: list[Ticker] = Field(min_length=1, max_length=500)
    asset_classes: dict[Ticker, AssetClass] = Field(default_factory=dict, max_length=500)


class BrokerCheckIn(_In):
    """R138: the funds to look up at the broker (the Universe step sends those it warns about)."""

    tickers: list[Ticker] = Field(min_length=1, max_length=100)


class TickerValidateOut(BaseModel):
    valid: bool  # no `refuse` issue
    tickers: list[str]  # normalised (upper-case, input order)
    asset_classes: dict[str, AssetClass]  # what would be stored
    issues: list[TickerIssue]


# --- deployments -----------------------------------------------------------------------------


class PresetUniverse(_In):
    kind: Literal["preset"]
    preset: Annotated[str, StringConstraints(min_length=1, max_length=64)]


class CustomUniverse(_In):
    kind: Literal["custom"]
    tickers: list[Ticker] = Field(min_length=1, max_length=500)
    # Overrides of the curated asset class, per ticker.
    asset_classes: dict[Ticker, AssetClass] = Field(default_factory=dict, max_length=500)


class DerivedUniverse(_In):
    """A list preset without the tickers it is refused over (R137): stored as a custom list,
    labelled hindsight-selected, with where it came from in `universe_provenance`. `drop`
    must name exactly the tickers the preset is refused over now, so the list created is the
    one the owner was shown."""

    kind: Literal["derived"]
    preset: Annotated[str, StringConstraints(min_length=1, max_length=64)]
    drop: list[Ticker] = Field(min_length=1, max_length=500)


Universe = Annotated[Union[PresetUniverse, CustomUniverse, DerivedUniverse], Field(discriminator="kind")]


class UniverseCheckIn(_In):
    template: TemplateKey
    universe: Universe


class DroppedTicker(BaseModel):
    """One refusal that took a ticker out of a preset (R137), with the reference's figures
    for it then: what the audit trail shows instead of a performance reason."""

    ticker: str
    code: TickerIssueCode
    rule: Optional[TickerRule]
    message: str
    median_dollar_volume: Optional[float] = None
    sessions: Optional[int] = None


class DerivableOut(BaseModel):
    """What "Use this preset without the refused tickers" would create (R137)."""

    preset: str
    preset_created: date
    drop: list[str]  # send back as `DerivedUniverse.drop`
    tickers: list[str]  # the remaining members, in the preset's order
    asset_classes: dict[str, AssetClass]
    dropped: list[DroppedTicker]
    warnings: list[TickerIssue]  # the remaining members' warnings


class UniverseCheckOut(BaseModel):
    """`POST /quant/universe/check` (R136): the universe as Create would judge it, blocking
    refusals first and warnings apart. `derivable` is set when a list preset is refused over
    named tickers only and the rest of it passes."""

    valid: bool
    kind: Literal["preset", "custom", "derived"]
    preset: Optional[str]
    hindsight_selected: bool  # what Create would label it: a preset is not, a typed or derived list is
    tickers: list[str]
    asset_classes: dict[str, AssetClass]
    refusals: list[TickerIssue]
    warnings: list[TickerIssue]
    derivable: Optional[DerivableOut] = None
    # The session of the snapshot the reference was last refreshed from; None = never.
    reference_as_of: Optional[date] = None


class DeploymentCreate(_In):
    name: Name
    template: TemplateKey
    # Validated against the template's parameter model; missing keys take the defaults.
    params: dict[str, Any] = Field(default_factory=dict, max_length=64)
    universe: Universe
    # Trials run outside the app before this version (deflated Sharpe, B1).
    offline_trials: int = Field(0, ge=0, le=100_000)


class DeploymentPatch(_In):
    """`name` changes in place; `params`, `universe` or `offline_trials` write a new
    version when the result differs (contract A8). The template never changes."""

    name: Optional[Name] = None
    params: Optional[dict[str, Any]] = Field(None, max_length=64)
    universe: Optional[Universe] = None
    offline_trials: Optional[int] = Field(None, ge=0, le=100_000)

    @model_validator(mode="after")
    def _something(self):
        if self.name is None and self.params is None and self.universe is None and self.offline_trials is None:
            raise ValueError("nothing to change")
        return self


class DollarLimitsIn(_In):
    allocated_capital: Money
    max_order_notional: Money
    max_daily_notional: Money
    max_position_notional: Money


class DollarLimitsOut(BaseModel):
    allocated_capital: MoneyOut
    max_order_notional: MoneyOut
    max_daily_notional: MoneyOut
    max_position_notional: MoneyOut
    updated_at: Optional[datetime]


class RiskThresholdsIn(_In):
    """§10, mirroring the `deployment_risk` columns. None switches a rule off."""

    stop_loss_pct: Optional[Fraction] = None
    trailing_stop_kind: Optional[Literal["pct", "atr"]] = None
    # A fraction for `pct`; k (× ATR(20)) for `atr`.
    trailing_stop_value: Optional[Annotated[Decimal, Field(gt=0, le=10, max_digits=9, decimal_places=6), _as_float]] = None
    reentry_cooldown_sessions: int = Field(5, ge=0, le=63)
    losing_stop_cooldown_sessions: int = Field(31, ge=0, le=63)
    stop_check: Literal["close", "intraday"] = "close"
    drawdown_ladder: bool = True
    active_breakdown: bool = True
    breakdown_multiple: Optional[Multiple] = Decimal("1.25")
    daily_loss_pct: Optional[Fraction] = Decimal("0.05")  # a positive magnitude (R82)
    vol_breach_multiple: Optional[Multiple] = Decimal("1.5")

    @model_validator(mode="after")
    def _trailing(self):
        if (self.trailing_stop_kind is None) != (self.trailing_stop_value is None):
            raise ValueError("trailing_stop_kind and trailing_stop_value are set together or not at all")
        if self.trailing_stop_kind == "pct" and self.trailing_stop_value is not None and self.trailing_stop_value >= 1:
            raise ValueError("a percentage trailing stop must be below 1")
        return self


class RiskThresholdsOut(RiskThresholdsIn):
    model_config = ConfigDict(extra="ignore")

    is_default: bool  # no stored row: these are the §10 defaults
    updated_at: Optional[datetime] = None


class RiskBudgetOut(BaseModel):
    budget_vol: Optional[FractionOut]
    cluster_override: Optional[str]
    is_default: bool  # no override: the worker's equal-per-cluster budget


class VersionOut(BaseModel):
    id: UUID
    version: int
    params: dict[str, Any]  # every default applied
    changed_from_default: list[str]
    enabled_optional_rules: list[str]
    tickers: list[str]
    universe: dict[str, Any]
    config_hash: str
    offline_trials: int
    hindsight_selected: bool
    preregistration: Optional[dict[str, Any]]
    preregistered_at: Optional[datetime]
    created_at: datetime
    # Where a derived list came from (R137): the preset, its frozen date and each ticker dropped
    # with the rule that dropped it. None for a preset or a typed list. Outside the config hash.
    universe_provenance: Optional[dict[str, Any]] = None


class BacktestSummary(BaseModel):
    id: UUID
    deployment_id: UUID
    deployment_name: str
    deployment_version_id: UUID
    version: int
    config_hash: str
    # False for a combined run (stored under the combined hash).
    matches_version: bool
    status: RunStatus
    verdict: Optional[Verdict]
    # `pending` until the grid starts, then `in_progress`, then `done`; `failed` when the grid's
    # job failed (R122); `none` for a run no grid follows (failed, walk-forward or combined, or a
    # single run with no grid job at all, R139).
    sensitivity_status: Literal["pending", "in_progress", "done", "failed", "none"]
    # Read off the finished run's diagnostics (the table keeps no mode column); None while
    # running or when none were stored.
    mode: Optional[Literal["single", "walk_forward", "combined"]] = None
    # Whether a verdict is set, coming or never coming, and why not (R139).
    verdict_state: VerdictState = "pending"
    verdict_note: Optional[str] = None
    snapshot_id: UUID
    snapshot_session_date: Optional[date]
    start_date: Optional[date]
    end_date: Optional[date]
    metrics: Optional[dict[str, Any]]  # the headline numbers (contract "Backtest JSON")
    hindsight_selected: bool
    created_at: datetime
    finished_at: Optional[datetime]


class HoldoutOut(BaseModel):
    id: UUID
    deployment_version_id: UUID
    backtest_run_id: Optional[UUID]
    snapshot_id: UUID
    holdout_start: date
    holdout_end: date
    metrics: Optional[dict[str, Any]]
    passed: Optional[bool]
    created_at: datetime


ReadinessCode = Literal[
    "invalid_status", "preregistration_missing", "backtest_missing", "paper_trading_disabled",
    "kill_switch_engaged", "validation_pending", "limits_missing", "global_limits_missing",
    "capital_unavailable", "max_active_deployments",
]


class FamilyHoldoutOut(BaseModel):
    """R141: the one-time holdout this version's trial family has used - the first, by when it
    ran - so every view in the family says "Holdout used on <date> by <deployment>". `count`
    is every holdout in the family; `own` when it was this very version's."""

    used_at: datetime
    deployment_id: UUID
    deployment_name: str
    version: int
    count: int
    own: bool


class SourceHoldoutOut(FamilyHoldoutOut):
    """R137 (D10 b): the same notice for the preset a derived list came from (`preset`, its key).
    Display only: the derived list keeps its own trial family and its own holdout."""

    preset: str


class Readiness(BaseModel):
    shadow: list[ReadinessCode]  # empty = `/shadow` would succeed
    activate: list[ReadinessCode]  # empty = `/activate` would succeed (given a step-up)


class RampOut(BaseModel):
    fraction: float  # of the risk budget: 0.25, 0.5, 0.75, 1.0
    started_on: date
    last_step_on: Optional[date]


class DuplicateOut(BaseModel):
    """A deployment version that already has this configuration's hash (item 4, R128)."""

    deployment_id: UUID
    name: str
    version: int
    stage: DeploymentStage  # that deployment's, as `DeploymentOut.stage`


class DeploymentPreviewOut(BaseModel):
    """`POST /quant/deployments/preview`: what Create would store, written nowhere (R128)."""

    config_hash: str
    duplicates: list[DuplicateOut] = Field(default_factory=list)


class DeploymentOut(BaseModel):
    id: UUID
    name: str
    template: TemplateKey
    template_label: str
    family: Literal["trend", "factor"]
    status: DeploymentStatus  # as stored
    stage: DeploymentStage
    mode: Literal["shadow", "paper"]
    universe_kind: Literal["preset", "custom"]
    universe_preset: Optional[str]
    schedule: str
    current_version: VersionOut
    active_version: Optional[int]
    limits: Optional[DollarLimitsOut]
    risk: RiskThresholdsOut
    budget: RiskBudgetOut
    paused_at: Optional[datetime]
    paused_by: Optional[Literal["owner", "worker"]]
    pause_reason: Optional[str]
    activated_at: Optional[datetime]
    activation_label: Optional[Verdict]
    activation_backtest_run_id: Optional[UUID]
    # R141 (D4): the override's written reason, when the run activation rested on was Rejected.
    activation_reason: Optional[str] = None
    # Activating now rests on a Rejected run, so `/activate` needs `override_reason`.
    activation_override_required: bool = False
    stopped_at: Optional[datetime]
    stop_mode: Optional[Literal["hold", "liquidate"]]
    latest_backtest: Optional[BacktestSummary]  # the current version's newest run
    holdout: Optional[HoldoutOut]  # the current version's one-time run
    family_holdout: Optional[FamilyHoldoutOut] = None  # R141: the holdout its family has used
    # R137 (D10 b): a derived list's source preset family's first holdout; display only.
    source_holdout: Optional[SourceHoldoutOut] = None
    readiness: Readiness
    ramp: Optional[RampOut]
    # Ticker warnings from this request's validation (create and PATCH only).
    warnings: list[TickerIssue] = Field(default_factory=list)
    # Other deployments' versions with the same config hash (create only, R128).
    duplicates: list[DuplicateOut] = Field(default_factory=list)
    created_at: datetime
    updated_at: datetime


class DeploymentSummary(BaseModel):
    id: UUID
    name: str
    template: TemplateKey
    template_label: str
    family: Literal["trend", "factor"]
    stage: DeploymentStage
    mode: Literal["shadow", "paper"]
    current_version: int
    active_version: Optional[int]
    activation_label: Optional[Verdict]
    latest_verdict: Optional[Verdict]
    # The latest run's `verdict_state` and `verdict_note`; `none` before any run (R139).
    verdict_state: VerdictState = "none"
    verdict_note: Optional[str] = None
    allocated_capital: Optional[MoneyOut]
    hindsight_selected: bool
    updated_at: datetime


class DeploymentsOut(BaseModel):
    deployments: list[DeploymentSummary]


class PauseIn(_In):
    reason: Optional[Reason] = None


class ActivateIn(_In):
    # R141 (D4): required - 20 to 500 characters once trimmed - when the run activation rests
    # on is `rejected`; ignored, and not stored, otherwise.
    override_reason: Optional[Reason] = None


class StopIn(_In):
    mode: Literal["hold", "liquidate"]
    # Liquidate now, outside the dollar caps (step-up); only with `liquidate`.
    immediate: bool = False


# --- account-wide limits, budgets, kill switch -------------------------------------------------


class GlobalLimitsIn(_In):
    total_capital_cap: Money
    max_order_notional: Money
    max_daily_notional: Money
    max_active_deployments: int = Field(ge=1, le=50)
    account_vol_target: Annotated[Decimal, Field(gt=0, le=Decimal("0.25"), max_digits=9, decimal_places=6), _as_float] = Decimal("0.10")


class GlobalLimitsRow(BaseModel):
    total_capital_cap: MoneyOut
    max_order_notional: MoneyOut
    max_daily_notional: MoneyOut
    max_active_deployments: int
    account_vol_target: FractionOut
    updated_at: Optional[datetime]


class GlobalLimitsOut(BaseModel):
    limits: Optional[GlobalLimitsRow]  # None until first set
    allocated_total: MoneyOut  # Σ allocated_capital over paper and paused deployments
    active_deployments: int  # paper and paused


PortfolioLimitKey = Literal[
    "gross_exposure", "short_gross", "net_beta", "equity_asset_class", "commodities",
    "single_country", "ticker_broad_etf", "ticker_sector_etf", "ticker_stock", "sector",
    "top10", "order_adv", "position_adv", "ex_ante_vol", "realised_vol_degross",
    "stress_loss", "gap_loss",
    "account_intraday_reduce_only", "account_intraday_kill", "account_rolling_21d",
    "account_drawdown_75", "account_drawdown_50", "account_drawdown_kill",
    "deployment_daily_loss", "pairwise_correlation",
]
# A `max` limit is a positive upper bound; a `loss` trigger is a negative return,
# and tighter is nearer zero (contract A5).
_Signed = Annotated[Decimal, Field(ge=-1, le=5, max_digits=9, decimal_places=6), _as_float]


class PortfolioLimitIn(_In):
    limit_key: PortfolioLimitKey
    soft: Optional[_Signed] = None
    hard: Optional[_Signed] = None


class PortfolioLimitsIn(_In):
    limits: list[PortfolioLimitIn] = Field(min_length=1, max_length=25)


class PortfolioLimitOut(BaseModel):
    limit_key: PortfolioLimitKey
    direction: Literal["max", "loss"]
    soft: Optional[FractionOut]
    hard: Optional[FractionOut]
    default_soft: Optional[float]  # the C2 value: the loosest allowed (A10)
    default_hard: Optional[float]
    is_default: bool
    updated_at: Optional[datetime]


class PortfolioLimitsOut(BaseModel):
    limits: list[PortfolioLimitOut]  # all 25 keys, C2 order


class BudgetIn(_In):
    deployment_id: UUID
    budget_vol: Optional[Annotated[Decimal, Field(gt=0, le=Decimal("0.25"), max_digits=9, decimal_places=6), _as_float]] = None
    cluster_override: Optional[Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=64)]] = None


class BudgetsIn(_In):
    budgets: list[BudgetIn] = Field(min_length=1, max_length=50)


class BudgetOut(BaseModel):
    deployment_id: UUID
    deployment_name: str
    stage: DeploymentStage
    budget_vol: Optional[FractionOut]
    cluster_override: Optional[str]
    is_default: bool


class BudgetsOut(BaseModel):
    account_vol_target: Optional[float]
    budgets: list[BudgetOut]  # every deployment not stopped


class KillSwitchIn(_In):
    engaged: bool  # False releases it, which needs a step-up
    reason: Optional[Reason] = None


class ControlsOut(BaseModel):
    kill_switch_engaged: bool
    engaged_at: Optional[datetime]
    engaged_by: Optional[Literal["owner", "worker"]]
    engaged_reason: Optional[str]
    released_at: Optional[datetime]
    updated_at: Optional[datetime]


# --- research --------------------------------------------------------------------------------


class BacktestRequest(_In):
    deployment_ids: list[UUID] = Field(min_length=1, max_length=10)
    # `holdout` has its own route; the sensitivity grid follows every `single` run.
    mode: Literal["single", "walk_forward", "combined"] = "single"

    @model_validator(mode="after")
    def _distinct(self):
        if len(set(self.deployment_ids)) != len(self.deployment_ids):
            raise ValueError("deployment_ids must be distinct")
        return self


class JobOut(BaseModel):
    id: UUID
    kind: JobKind
    status: JobStatus
    priority: int
    progress: Optional[float]
    deployment_id: Optional[UUID]
    # The worker's fixed refusal sentence or a short error; never a traceback.
    error: Optional[str]
    # The worker's result, passed through (`engine/research.py`): a `backtest` job
    # gives `{"mode", "backtest_run_ids": [...], "snapshot_id", "config_hash",
    # "n_trials", "sensitivity_job_id"}`, its holdout `{"mode": "holdout",
    # "holdout_run_id", "snapshot_id", ...}`, a `sensitivity_grid` job
    # `{"backtest_run_id", "verdict", ...}`, a `broker_check` job `{"symbols",
    # "checked", "tradable", "fractionable", "unknown", "rows"}`.
    result: Optional[dict[str, Any]]
    created_at: datetime
    started_at: Optional[datetime]
    finished_at: Optional[datetime]


class JobsOut(BaseModel):
    jobs: list[JobOut]


class SnapshotWarning(BaseModel):
    code: str
    dataset: Optional[str] = None
    count: int


class RunSnapshotOut(BaseModel):
    """The data snapshot a run read (R140), shown beside its verdict: which data, how it was
    judged, and the warnings it passed with. Blocking issues are not listed: a run reads only a
    passed snapshot."""

    id: UUID
    kind: str
    status: str
    session_date: date
    warnings: list[SnapshotWarning]


class DataQualityReason(BaseModel):
    """One measure over its threshold: `count` of the dataset's `rows` (`share` = count / rows)."""

    code: Literal["unexplained_moves", "unresolved_ticker_rows"]
    dataset: str
    count: int
    rows: int
    share: float
    threshold: float


class DataQualityOut(BaseModel):
    """R140 (the owner's D3): a stock (`factor`-family) verdict read on a snapshot whose
    unexplained price moves or unresolved ticker rows pass a share of its rows is flagged.
    Display only - no verdict, gate or readiness rule reads it."""

    flagged: bool
    reasons: list[DataQualityReason]


class BacktestOut(BacktestSummary):
    template: TemplateKey
    weekly_series: Optional[dict[str, Any]]
    diagnostics: Optional[dict[str, Any]]
    sensitivity: Optional[dict[str, Any]]
    gate_results: Optional[list[dict[str, Any]]]
    error: Optional[str]
    preregistration: Optional[dict[str, Any]]
    holdout: Optional[HoldoutOut]
    snapshot: Optional[RunSnapshotOut] = None
    family_holdout: Optional[FamilyHoldoutOut] = None  # R141, for the run's version
    source_holdout: Optional[SourceHoldoutOut] = None  # R137 (D10 b), for the run's version
    data_quality: Optional[DataQualityOut] = None  # R140 (D3): a factor-family run's only


class BacktestsOut(BaseModel):
    runs: list[BacktestSummary]  # newest first


# --- monitoring (the ledgers fill in PR 4) ------------------------------------------------------


class RunningJobOut(BaseModel):
    """R149: a job the worker reported running at its last beat (`worker_heartbeat.state.jobs`)."""

    id: UUID
    kind: JobKind
    deployment_id: Optional[UUID] = None
    # None for a job about no one deployment: an ingest, monitoring, a broker check, a combined run.
    # The `deployments.name` column's width: a longer value is not a name, and the entry is skipped.
    deployment_name: Optional[str] = Field(None, max_length=120)
    started_at: Optional[datetime] = None


class HeartbeatOut(BaseModel):
    worker_id: str
    beat_at: datetime
    age_seconds: float
    current_job_id: Optional[UUID]
    code_version: Optional[str]
    # R149: heavy jobs first, then by start; an entry the API cannot read is left out.
    running: list[RunningJobOut] = []


class SnapshotOut(BaseModel):
    id: UUID
    kind: Literal["backfill", "daily", "tbill"]
    session_date: date
    status: Literal["passed", "failed"]
    issue_count: int
    row_counts: Optional[dict[str, Any]]
    issues: Optional[Any]
    created_at: datetime
    # R148: the ticker `instruments` lists for each permaticker that opens an issue example (the
    # worker writes examples keyed on permaticker), keyed by the permaticker as text. Filled on the
    # latest snapshot only - the one whose issues the page prints; empty in the history list.
    tickers: dict[str, str] = {}


class InstrumentsStatus(BaseModel):
    count: int
    as_of: Optional[date]


class DataHealthOut(BaseModel):
    latest: Optional[SnapshotOut]
    snapshots: list[SnapshotOut]  # newest 20
    heartbeat: Optional[HeartbeatOut]
    instruments: InstrumentsStatus


class RiskEventOut(BaseModel):
    id: UUID
    deployment_id: Optional[UUID]
    scope: str
    kind: str
    action: Optional[str]
    detail: Optional[Any]
    session_date: Optional[date]
    occurred_at: datetime
    decision: Optional[Literal["applied", "dismissed"]]
    decided_at: Optional[datetime]


class RiskEventsOut(BaseModel):
    events: list[RiskEventOut]  # newest first


class AlertOut(BaseModel):
    id: UUID
    severity: Literal["P1", "P2", "P3"]
    kind: str
    source: Literal["worker", "api"]
    deployment_id: Optional[UUID]
    title: str
    detail: Optional[Any]
    first_seen_at: datetime
    last_seen_at: datetime
    occurrences: int
    acknowledged_at: Optional[datetime]
    note: Optional[str]


class AlertsOut(BaseModel):
    alerts: list[AlertOut]
    open_count: int


class AlertAckIn(_In):
    note: Optional[Annotated[str, StringConstraints(strip_whitespace=True, max_length=1000)]] = None


class OverviewOut(BaseModel):
    controls: ControlsOut
    paper_trading_enabled: bool
    global_limits: Optional[GlobalLimitsRow]
    allocated_total: MoneyOut
    active_deployments: int
    deployments: list[DeploymentSummary]
    equity: Optional[MoneyOut]  # the latest `account_nav_daily`
    equity_date: Optional[date]
    traded_today: MoneyOut  # Σ fill notional for today's session
    open_alerts: int
    open_p1_alerts: int
    recent_risk_events: list[RiskEventOut]  # newest 5
    heartbeat: Optional[HeartbeatOut]
    latest_snapshot: Optional[SnapshotOut]


class PositionOut(BaseModel):
    deployment_id: UUID
    deployment_name: str
    permaticker: int
    symbol: str
    quantity: float
    avg_cost: Optional[float]
    cost_basis: float


class TickerExposureOut(BaseModel):
    permaticker: int
    symbol: str
    quantity: float
    cost_basis: float
    deployments: int


class ExposureOut(BaseModel):
    positions: list[PositionOut]  # non-zero sub-ledger holdings
    by_ticker: list[TickerExposureOut]  # netted across deployments, largest cost basis first


class OrderOut(BaseModel):
    id: UUID
    cycle_id: str
    client_order_id: str
    permaticker: int
    symbol: str
    side: Literal["buy", "sell"]
    order_type: Literal["market", "limit"]
    time_in_force: Literal["day"]
    intent: Literal["rebalance", "protective_exit", "liquidation"]
    quantity: float
    limit_price: Optional[float]
    notional: Optional[float]
    status: str
    filled_quantity: float
    avg_fill_price: Optional[float]
    submitted_at: Optional[datetime]
    created_at: datetime


class OrdersOut(BaseModel):
    orders: list[OrderOut]  # newest first, at most 200


class FillOut(BaseModel):
    id: UUID
    order_id: Optional[UUID]
    source: Literal["broker", "internal_cross"]
    permaticker: int
    symbol: str
    side: Literal["buy", "sell"]
    quantity: float
    price: float
    filled_at: datetime
    session_date: date


class FillsOut(BaseModel):
    fills: list[FillOut]  # newest first, at most 200


class AccountNavPoint(BaseModel):
    session_date: date
    equity: float
    cash: float
    gross_exposure: float
    daily_return: Optional[float]
    drawdown: Optional[float]


class DeploymentNavPoint(BaseModel):
    session_date: date
    nav: float
    gross_exposure: float
    daily_return: Optional[float]
    drawdown: Optional[float]
    risk_scale: Optional[float]
    risk_budget_use: Optional[float]


class DeploymentNavSeries(BaseModel):
    deployment_id: UUID
    deployment_name: str
    points: list[DeploymentNavPoint]


class NavOut(BaseModel):
    account: list[AccountNavPoint]  # oldest first, the last 756 sessions at most
    deployments: list[DeploymentNavSeries]
