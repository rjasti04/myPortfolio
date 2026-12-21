/**
 * TypeScript wire contract mirroring `server/schemas/quant.py` and `/api/auth/me`.
 */

export type PermissionKey =
  | "owner_analytics"
  | "client_errors"
  | "visitor_ips"
  | "hunter"
  | "quant";

export interface AuthUser {
  id: string;
  email: string;
  username?: string | null;
  role: "admin" | "superuser" | "user" | string;
  permissions?: PermissionKey[];
  is_totp_enabled?: boolean;
}

export interface LoginResponse {
  requires_2fa?: boolean;
  pre_auth_token?: string;
  access_token?: string;
  refresh_token?: string;
}

export type TemplateKey =
  | "trend_ensemble"
  | "sma_timing"
  | "momentum_rotation"
  | "multi_factor"
  | "conservative_formula"
  | "residual_momentum";

export type AssetClass =
  | "equity"
  | "bond"
  | "commodity"
  | "real_estate"
  | "currency"
  | "cash"
  | "other";

export type DeploymentStage = "draft" | "backtested" | "shadow" | "paper" | "paused" | "stopped";
export type Verdict = "validated" | "unvalidated" | "rejected";
export type VerdictState = "judged" | "pending" | "not_judged" | "none";
export type RunStatus = "running" | "succeeded" | "failed";
export type JobStatus = "queued" | "running" | "succeeded" | "failed" | "cancelled";
export type JobKind =
  | "trading_cycle"
  | "ingest"
  | "backtest"
  | "sensitivity_grid"
  | "monitoring"
  | "broker_check";

export type TickerRule =
  | "list"
  | "reference"
  | "history"
  | "liquidity"
  | "fund_type"
  | "broker"
  | "asset_class";

export type ReadinessCode =
  | "invalid_status"
  | "preregistration_missing"
  | "backtest_missing"
  | "paper_trading_disabled"
  | "kill_switch_engaged"
  | "validation_pending"
  | "limits_missing"
  | "global_limits_missing"
  | "capital_unavailable"
  | "max_active_deployments";

export type TickerIssueCode =
  | "duplicate_ticker"
  | "unknown_ticker"
  | "delisted"
  | "insufficient_history"
  | "etf_too_new"
  | "etf_illiquid"
  | "leveraged_or_inverse"
  | "cash_like"
  | "alpaca_not_tradable"
  | "alpaca_not_fractionable"
  | "alpaca_unchecked"
  | "asset_class_assumed"
  | "list_not_allowed"
  | "list_too_short"
  | "list_too_long";

export interface OptionalRuleOut {
  id: string;
  param: string;
  name: string;
  summary: string;
}

export interface TemplateOut {
  key: TemplateKey;
  label: string;
  name: string;
  family: "trend" | "factor";
  universe_kind: "list" | "rule" | "rule_or_list";
  min_tickers: number;
  max_tickers: number | null;
  schedule: "daily" | "weekly" | "monthly" | "quarterly";
  warmup_sessions: number;
  defaults: Record<string, unknown>;
  params_schema: Record<string, unknown>;
  optional_rules: OptionalRuleOut[];
  edge_source: string;
  persists_because: string;
  fails_when: string;
  refuses_cash_like: boolean;
  backtest_only_short: boolean;
}

export interface PreregistrationRulesOut {
  gate_defaults: Record<string, number>;
  gate_directions: Record<string, "min" | "max">;
  hypothesis_min: number;
  hypothesis_max: number;
  max_metrics: number;
  metric_name_max: number;
  source_max: number;
}

export interface CatalogOut {
  templates: TemplateOut[];
  preregistration: PreregistrationRulesOut;
  asset_classes: AssetClass[];
}

export interface PresetOut {
  key: string;
  name: string;
  kind: "list" | "rule";
  created: string;
  description: string;
  tickers: string[];
  asset_classes: Record<string, AssetClass>;
  templates: TemplateKey[];
}

export interface PresetsOut {
  presets: PresetOut[];
}

export interface TickerIssue {
  code: TickerIssueCode;
  level: "refuse" | "warn";
  ticker?: string | null;
  message: string;
  rule?: TickerRule | null;
}

export interface TickerOut {
  ticker: string;
  permaticker: number;
  table_name: "SEP" | "SFP";
  kind: "stock" | "fund";
  category: string | null;
  exchange: string | null;
  sector: string | null;
  industry: string | null;
  is_delisted: boolean;
  first_price_date: string | null;
  last_price_date: string | null;
  sessions: number;
  median_dollar_volume: number | null;
  asset_class: AssetClass;
  alpaca_tradable: boolean | null;
  alpaca_fractionable: boolean | null;
  issues: TickerIssue[];
}

export interface TickerSearchOut {
  query: string;
  template: TemplateKey | null;
  as_of: string | null;
  results: TickerOut[];
}

export interface TickerValidateOut {
  valid: boolean;
  tickers: string[];
  asset_classes: Record<string, AssetClass>;
  issues: TickerIssue[];
}

export interface BrokerCheckIn {
  tickers: string[];
}

export interface DroppedTickerOut {
  ticker: string;
  code: TickerIssueCode;
  rule?: TickerRule | null;
  message: string;
  median_dollar_volume?: number | null;
  sessions?: number | null;
}

export interface DerivableOut {
  preset: string;
  preset_created: string;
  drop: string[];
  tickers: string[];
  asset_classes: Record<string, AssetClass>;
  dropped: DroppedTickerOut[];
  warnings: TickerIssue[];
}

export interface UniverseCheckOut {
  valid: boolean;
  kind: "preset" | "custom" | "derived";
  preset: string | null;
  hindsight_selected: boolean;
  tickers: string[];
  asset_classes: Record<string, AssetClass>;
  refusals: TickerIssue[];
  warnings: TickerIssue[];
  derivable?: DerivableOut | null;
  reference_as_of?: string | null;
}

export interface DollarLimitsOut {
  allocated_capital: number;
  max_order_notional: number;
  max_daily_notional: number;
  max_position_notional: number;
  updated_at: string | null;
}

export interface RiskThresholdsOut {
  stop_loss_pct: number | null;
  trailing_stop_kind: "pct" | "atr" | null;
  trailing_stop_value: number | null;
  reentry_cooldown_sessions: number;
  losing_stop_cooldown_sessions: number;
  stop_check: "close" | "intraday";
  drawdown_ladder: boolean;
  active_breakdown: boolean;
  breakdown_multiple: number | null;
  daily_loss_pct: number | null;
  vol_breach_multiple: number | null;
  is_default: boolean;
  updated_at: string | null;
}

export interface RiskBudgetOut {
  budget_vol: number | null;
  cluster_override: string | null;
  is_default: boolean;
}

export interface VersionOut {
  id: string;
  version: number;
  params: Record<string, unknown>;
  changed_from_default: string[];
  enabled_optional_rules: string[];
  tickers: string[];
  universe: Record<string, unknown>;
  config_hash: string;
  offline_trials: number;
  hindsight_selected: boolean;
  preregistration: Record<string, unknown> | null;
  preregistered_at: string | null;
  created_at: string;
  universe_provenance?: Record<string, unknown> | null;
}

export interface BacktestSummary {
  id: string;
  deployment_id: string;
  deployment_name: string;
  deployment_version_id: string;
  version: number;
  config_hash: string;
  matches_version: boolean;
  status: RunStatus;
  verdict: Verdict | null;
  sensitivity_status: "pending" | "in_progress" | "done" | "failed" | "none";
  mode?: "single" | "walk_forward" | "combined" | null;
  verdict_state?: VerdictState;
  verdict_note?: string | null;
  snapshot_id: string;
  snapshot_session_date: string | null;
  start_date: string | null;
  end_date: string | null;
  metrics: Record<string, unknown> | null;
  hindsight_selected: boolean;
  created_at: string;
  finished_at: string | null;
}

export interface HoldoutOut {
  id: string;
  deployment_version_id: string;
  backtest_run_id: string | null;
  snapshot_id: string;
  holdout_start: string;
  holdout_end: string;
  metrics: Record<string, unknown> | null;
  passed: boolean | null;
  created_at: string;
}

export interface Readiness {
  shadow: ReadinessCode[];
  activate: ReadinessCode[];
}

export interface RampOut {
  fraction: number;
  started_on: string;
  last_step_on: string | null;
}

export interface FamilyHoldoutOut {
  used_at: string;
  deployment_id: string;
  deployment_name: string;
  version: number;
  count: number;
  own: boolean;
}

export interface SourceHoldoutOut extends FamilyHoldoutOut {
  preset: string;
}

export interface DuplicateOut {
  deployment_id: string;
  name: string;
  version: number;
  stage: DeploymentStage;
}

export interface DeploymentPreviewOut {
  config_hash: string;
  duplicates: DuplicateOut[];
}

export interface DeploymentSummary {
  id: string;
  name: string;
  template: TemplateKey;
  template_label: string;
  family: "trend" | "factor";
  stage: DeploymentStage;
  mode: "shadow" | "paper";
  current_version: number;
  active_version: number | null;
  activation_label: Verdict | null;
  latest_verdict: Verdict | null;
  verdict_state?: VerdictState;
  verdict_note?: string | null;
  allocated_capital: number | null;
  hindsight_selected: boolean;
  updated_at: string;
}

export interface DeploymentOut {
  id: string;
  name: string;
  template: TemplateKey;
  template_label: string;
  family: "trend" | "factor";
  status: DeploymentStage;
  stage: DeploymentStage;
  mode: "shadow" | "paper";
  universe_kind: "preset" | "custom";
  universe_preset: string | null;
  schedule: string;
  current_version: VersionOut;
  active_version: number | null;
  limits: DollarLimitsOut | null;
  risk: RiskThresholdsOut;
  budget: RiskBudgetOut;
  paused_at: string | null;
  paused_by: "owner" | "worker" | null;
  pause_reason: string | null;
  activated_at: string | null;
  activation_label: Verdict | null;
  activation_backtest_run_id: string | null;
  activation_reason?: string | null;
  activation_override_required?: boolean;
  stopped_at: string | null;
  stop_mode: "hold" | "liquidate" | null;
  latest_backtest: BacktestSummary | null;
  holdout: HoldoutOut | null;
  family_holdout?: FamilyHoldoutOut | null;
  source_holdout?: SourceHoldoutOut | null;
  readiness: Readiness;
  ramp: RampOut | null;
  warnings: TickerIssue[];
  duplicates?: DuplicateOut[];
  created_at: string;
  updated_at: string;
}

export interface DeploymentsOut {
  deployments: DeploymentSummary[];
}

export interface ControlsOut {
  kill_switch_engaged: boolean;
  engaged_at: string | null;
  engaged_by: "owner" | "worker" | null;
  engaged_reason: string | null;
  released_at: string | null;
  updated_at: string | null;
}

export interface GlobalLimitsRow {
  total_capital_cap: number;
  max_order_notional: number;
  max_daily_notional: number;
  max_active_deployments: number;
  account_vol_target: number;
  updated_at: string | null;
}

export interface GlobalLimitsOut {
  limits: GlobalLimitsRow | null;
  allocated_total: number;
  active_deployments: number;
}

export interface PortfolioLimitOut {
  limit_key: string;
  direction: "max" | "loss";
  soft: number | null;
  hard: number | null;
  default_soft: number | null;
  default_hard: number | null;
  is_default: boolean;
  updated_at: string | null;
}

export interface PortfolioLimitsOut {
  limits: PortfolioLimitOut[];
}

export interface BudgetOut {
  deployment_id: string;
  deployment_name: string;
  stage: DeploymentStage;
  budget_vol: number | null;
  cluster_override: string | null;
  is_default: boolean;
}

export interface BudgetsOut {
  account_vol_target: number | null;
  budgets: BudgetOut[];
}

export interface JobOut {
  id: string;
  kind: JobKind;
  status: JobStatus;
  priority: number;
  progress: number | null;
  deployment_id: string | null;
  error: string | null;
  result: Record<string, unknown> | null;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
}

export interface JobsOut {
  jobs: JobOut[];
}

export interface SnapshotWarningOut {
  code: string;
  dataset?: string | null;
  count: number;
}

export interface RunSnapshotOut {
  id: string;
  kind: string;
  status: string;
  session_date: string;
  warnings: SnapshotWarningOut[];
}

export interface DataQualityReasonOut {
  code: "unexplained_moves" | "unresolved_ticker_rows";
  dataset: string;
  count: number;
  rows: number;
  share: number;
  threshold: number;
}

export interface DataQualityOut {
  flagged: boolean;
  reasons: DataQualityReasonOut[];
}

export interface BacktestOut extends BacktestSummary {
  template: TemplateKey;
  weekly_series: {
    dates?: string[];
    nav?: number[];
    frictionless_nav?: number[];
    drawdown?: number[];
  } | null;
  diagnostics: Record<string, unknown> | null;
  sensitivity: Record<string, unknown> | null;
  gate_results: Array<{
    name?: string;
    value?: unknown;
    threshold?: unknown;
    passed?: boolean | null;
    applicable?: boolean;
    note?: string | null;
  }> | null;
  error: string | null;
  preregistration: Record<string, unknown> | null;
  holdout: HoldoutOut | null;
  snapshot?: RunSnapshotOut | null;
  family_holdout?: FamilyHoldoutOut | null;
  source_holdout?: SourceHoldoutOut | null;
  data_quality?: DataQualityOut | null;
}

export interface BacktestsOut {
  runs: BacktestSummary[];
}

export interface RunningJobOut {
  id: string;
  kind: JobKind;
  deployment_id?: string | null;
  deployment_name?: string | null;
  started_at?: string | null;
}

export interface HeartbeatOut {
  worker_id: string;
  beat_at: string;
  age_seconds: number;
  current_job_id: string | null;
  code_version: string | null;
  running?: RunningJobOut[];
}

export interface SnapshotOut {
  id: string;
  kind: "backfill" | "daily" | "tbill";
  session_date: string;
  status: "passed" | "failed";
  issue_count: number;
  row_counts: Record<string, unknown> | null;
  issues: unknown;
  created_at: string;
  tickers?: Record<string, string>;
}

export interface DataHealthOut {
  latest: SnapshotOut | null;
  snapshots: SnapshotOut[];
  heartbeat: HeartbeatOut | null;
  instruments: { count: number; as_of: string | null };
}

export interface RiskEventOut {
  id: string;
  deployment_id: string | null;
  scope: string;
  kind: string;
  action: string | null;
  detail: unknown;
  session_date: string | null;
  occurred_at: string;
  decision: "applied" | "dismissed" | null;
  decided_at: string | null;
}

export interface RiskEventsOut {
  events: RiskEventOut[];
}

export interface AlertOut {
  id: string;
  severity: "P1" | "P2" | "P3";
  kind: string;
  source: "worker" | "api";
  deployment_id: string | null;
  title: string;
  detail: unknown;
  first_seen_at: string;
  last_seen_at: string;
  occurrences: number;
  acknowledged_at: string | null;
  note: string | null;
}

export interface AlertsOut {
  alerts: AlertOut[];
  open_count: number;
}

export interface OverviewOut {
  controls: ControlsOut;
  paper_trading_enabled: boolean;
  global_limits: GlobalLimitsRow | null;
  allocated_total: number;
  active_deployments: number;
  deployments: DeploymentSummary[];
  equity: number | null;
  equity_date: string | null;
  traded_today: number;
  open_alerts: number;
  open_p1_alerts: number;
  recent_risk_events: RiskEventOut[];
  heartbeat: HeartbeatOut | null;
  latest_snapshot: SnapshotOut | null;
}

export interface PositionOut {
  deployment_id: string;
  deployment_name: string;
  permaticker: number;
  symbol: string;
  quantity: number;
  avg_cost: number | null;
  cost_basis: number;
}

export interface TickerExposureOut {
  permaticker: number;
  symbol: string;
  quantity: number;
  cost_basis: number;
  deployments: number;
}

export interface ExposureOut {
  positions: PositionOut[];
  by_ticker: TickerExposureOut[];
}

export interface OrderOut {
  id: string;
  cycle_id: string;
  client_order_id: string;
  permaticker: number;
  symbol: string;
  side: "buy" | "sell";
  order_type: "market" | "limit";
  time_in_force: "day";
  intent: "rebalance" | "protective_exit" | "liquidation";
  quantity: number;
  limit_price: number | null;
  notional: number | null;
  status: string;
  filled_quantity: number;
  avg_fill_price: number | null;
  submitted_at: string | null;
  created_at: string;
}

export interface OrdersOut {
  orders: OrderOut[];
}

export interface FillOut {
  id: string;
  order_id: string | null;
  source: "broker" | "internal_cross";
  permaticker: number;
  symbol: string;
  side: "buy" | "sell";
  quantity: number;
  price: number;
  filled_at: string;
  session_date: string;
}

export interface FillsOut {
  fills: FillOut[];
}

export interface AccountNavPoint {
  session_date: string;
  equity: number;
  cash: number;
  gross_exposure: number;
  daily_return: number | null;
  drawdown: number | null;
}

export interface DeploymentNavPoint {
  session_date: string;
  nav: number;
  gross_exposure: number;
  daily_return: number | null;
  drawdown: number | null;
  risk_scale: number | null;
  risk_budget_use: number | null;
}

export interface DeploymentNavSeries {
  deployment_id: string;
  deployment_name: string;
  points: DeploymentNavPoint[];
}

export interface NavOut {
  account: AccountNavPoint[];
  deployments: DeploymentNavSeries[];
}

// --- PR 2 write request payloads (mirroring server/schemas/quant.py) ---

export interface PresetUniverseIn {
  kind: "preset";
  preset: string;
}

export interface CustomUniverseIn {
  kind: "custom";
  tickers: string[];
  asset_classes: Record<string, AssetClass>;
}

export interface DerivedUniverseIn {
  kind: "derived";
  preset: string;
  drop: string[];
}

export type UniverseIn = PresetUniverseIn | CustomUniverseIn | DerivedUniverseIn;

export interface UniverseCheckIn {
  template: TemplateKey;
  universe: UniverseIn;
}

export interface ActivateIn {
  override_reason?: string;
}

export interface DeploymentCreateIn {
  name: string;
  template: TemplateKey;
  params: Record<string, unknown>;
  universe: UniverseIn;
  offline_trials: number;
}

export interface DeploymentPatchIn {
  name?: string;
  params?: Record<string, unknown>;
  universe?: UniverseIn;
  offline_trials?: number;
}

export interface DollarLimitsIn {
  allocated_capital: number;
  max_order_notional: number;
  max_daily_notional: number;
  max_position_notional: number;
}

export interface RiskThresholdsIn {
  stop_loss_pct: number | null;
  trailing_stop_kind: "pct" | "atr" | null;
  trailing_stop_value: number | null;
  reentry_cooldown_sessions: number;
  losing_stop_cooldown_sessions: number;
  stop_check: "close" | "intraday";
  drawdown_ladder: boolean;
  active_breakdown: boolean;
  breakdown_multiple: number | null;
  daily_loss_pct: number | null;
  vol_breach_multiple: number | null;
}

export interface BudgetIn {
  deployment_id: string;
  budget_vol: number | null;
  cluster_override: string | null;
}

export interface BudgetsIn {
  budgets: BudgetIn[];
}

export interface PreregistrationIn {
  hypothesis: string;
  metrics: string[];
  gates: Record<string, number>;
  max_drawdown_limit: number;
  published_sharpe?: number;
  published_source?: string;
}

export interface KillSwitchIn {
  engaged: boolean;
  reason?: string;
}

export interface PauseIn {
  reason?: string;
}

export interface StopIn {
  mode: "hold" | "liquidate";
  immediate?: boolean;
}

export interface BacktestRequestIn {
  deployment_ids: string[];
  mode: "single" | "walk_forward" | "combined";
}

export interface TickerValidateIn {
  template: TemplateKey;
  tickers: string[];
  asset_classes: Record<string, AssetClass>;
}

// --- PR 4 write request payloads (mirroring server/schemas/quant.py) ---

export interface GlobalLimitsIn {
  total_capital_cap: number;
  max_order_notional: number;
  max_daily_notional: number;
  max_active_deployments: number;
  account_vol_target: number;
}

export interface PortfolioLimitIn {
  limit_key: string;
  soft: number | null;
  hard: number | null;
}

export interface PortfolioLimitsIn {
  limits: PortfolioLimitIn[];
}

export interface AlertAckIn {
  note?: string;
}
