import type {
  AlertOut,
  AlertsOut,
  AuthUser,
  BacktestOut,
  BacktestSummary,
  BudgetsOut,
  CatalogOut,
  DataHealthOut,
  DeploymentOut,
  DeploymentSummary,
  ExposureOut,
  FillsOut,
  GlobalLimitsOut,
  NavOut,
  OrdersOut,
  OverviewOut,
  PortfolioLimitsOut,
  PresetsOut,
  RiskEventOut,
  RiskEventsOut,
  TickerOut,
} from "@/api/types";

export function makeJwt(sub = "user-admin-1"): string {
  const header = btoa(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const payload = btoa(JSON.stringify({ sub, exp: 4102444800 }));
  return `${header}.${payload}.sig`;
}

export function makeAdminUser(overrides: Partial<AuthUser> = {}): AuthUser {
  return {
    id: "user-admin-1",
    email: "owner@rjasti.com",
    username: "rajeev",
    role: "admin",
    permissions: ["owner_analytics", "client_errors", "visitor_ips", "hunter", "quant"],
    is_totp_enabled: true,
    ...overrides,
  };
}

export function makeResearchUser(overrides: Partial<AuthUser> = {}): AuthUser {
  return {
    id: "user-super-1",
    email: "researcher@rjasti.com",
    username: "researcher",
    role: "superuser",
    permissions: ["quant"],
    is_totp_enabled: true,
    ...overrides,
  };
}

export function makeDeploymentSummary(
  overrides: Partial<DeploymentSummary> = {}
): DeploymentSummary {
  return {
    id: "11111111-1111-1111-1111-111111111111",
    name: "Multi-Asset Trend Core",
    template: "trend_ensemble",
    template_label: "T1",
    family: "trend",
    stage: "paper",
    mode: "paper",
    current_version: 2,
    active_version: 2,
    activation_label: "validated",
    latest_verdict: "validated",
    allocated_capital: 25000,
    hindsight_selected: false,
    updated_at: "2026-12-19T14:00:00Z",
    ...overrides,
  };
}

export function makeOverview(overrides: Partial<OverviewOut> = {}): OverviewOut {
  return {
    controls: {
      kill_switch_engaged: false,
      engaged_at: null,
      engaged_by: null,
      engaged_reason: null,
      released_at: null,
      updated_at: "2026-12-19T14:00:00Z",
    },
    paper_trading_enabled: true,
    global_limits: {
      total_capital_cap: 100000,
      max_order_notional: 10000,
      max_daily_notional: 25000,
      max_active_deployments: 6,
      account_vol_target: 0.1,
      updated_at: "2026-12-19T14:00:00Z",
    },
    allocated_total: 25000,
    active_deployments: 1,
    deployments: [makeDeploymentSummary()],
    equity: 104250.5,
    equity_date: "2026-12-18",
    traded_today: 4200,
    open_alerts: 2,
    open_p1_alerts: 1,
    recent_risk_events: [],
    heartbeat: {
      worker_id: "quant-worker-1",
      beat_at: "2026-12-19T14:55:00Z",
      age_seconds: 32,
      current_job_id: null,
      code_version: "a769824",
    },
    latest_snapshot: {
      id: "22222222-2222-2222-2222-222222222222",
      kind: "daily",
      session_date: "2026-12-18",
      status: "passed",
      issue_count: 0,
      row_counts: { sep: 12000 },
      issues: null,
      created_at: "2026-12-19T01:00:00Z",
    },
    ...overrides,
  };
}

export function makeTicker(overrides: Partial<TickerOut> = {}): TickerOut {
  return {
    ticker: "SPY",
    permaticker: 199059,
    table_name: "SFP",
    kind: "fund",
    category: "ETF",
    exchange: "NYSEARCA",
    sector: null,
    industry: null,
    is_delisted: false,
    first_price_date: "1993-01-29",
    last_price_date: "2026-12-18",
    sessions: 8530,
    median_dollar_volume: 28000000000,
    asset_class: "equity",
    alpaca_tradable: true,
    alpaca_fractionable: true,
    issues: [],
    ...overrides,
  };
}

export function makeBacktestSummary(
  overrides: Partial<BacktestSummary> = {}
): BacktestSummary {
  return {
    id: "33333333-3333-3333-3333-333333333333",
    deployment_id: "11111111-1111-1111-1111-111111111111",
    deployment_name: "Multi-Asset Trend Core",
    deployment_version_id: "44444444-4444-4444-4444-444444444444",
    version: 2,
    config_hash: "abc123def456",
    matches_version: true,
    status: "succeeded",
    verdict: "validated",
    sensitivity_status: "done",
    mode: "combined",
    snapshot_id: "22222222-2222-2222-2222-222222222222",
    snapshot_session_date: "2026-12-18",
    start_date: "2010-01-04",
    end_date: "2024-12-31",
    metrics: { sharpe: 1.18, cagr: 0.112, max_drawdown: -0.14 },
    hindsight_selected: false,
    created_at: "2026-12-19T12:00:00Z",
    finished_at: "2026-12-19T12:04:00Z",
    ...overrides,
  };
}

export function makeRiskEvent(overrides: Partial<RiskEventOut> = {}): RiskEventOut {
  return {
    id: "55555555-5555-5555-5555-555555555555",
    deployment_id: "11111111-1111-1111-1111-111111111111",
    scope: "deployment",
    kind: "vol_breach",
    action: "scale_down",
    detail: { ratio: 1.6 },
    session_date: "2026-12-18",
    occurred_at: "2026-12-19T14:30:00Z",
    decision: "applied",
    decided_at: "2026-12-19T14:30:05Z",
    ...overrides,
  };
}

export function makeCatalog(): CatalogOut {
  return {
    templates: [
      {
        key: "trend_ensemble",
        label: "T1",
        name: "Multi-Asset Time-Series Trend",
        family: "trend",
        universe_kind: "list",
        min_tickers: 3,
        max_tickers: 50,
        schedule: "daily",
        warmup_sessions: 252,
        defaults: {
          lookback_days: 126,
          vol_target: 0.1,
          weighting: "inv_vol",
          crash_guard: false,
        },
        params_schema: {
          type: "object",
          properties: {
            lookback_days: {
              title: "Lookback sessions",
              type: "integer",
              minimum: 20,
              maximum: 252,
              default: 126,
            },
            vol_target: {
              title: "Target volatility",
              type: "number",
              exclusiveMinimum: 0,
              maximum: 0.3,
              default: 0.1,
            },
            weighting: {
              title: "Weighting scheme",
              enum: ["inv_vol", "equal"],
              default: "inv_vol",
            },
            crash_guard: {
              title: "Crash guard",
              type: "boolean",
              default: false,
            },
          },
        },
        optional_rules: [
          {
            id: "X1",
            param: "crash_guard",
            name: "Crash guard",
            summary: "Halves gross exposure when realized vol doubles.",
          },
        ],
        edge_source: "Behavioral under-reaction and trend persistence across asset classes.",
        persists_because: "Institutional rebalancing flows move slowly across regimes.",
        fails_when: "Sharp V-shaped macro reversals whipsaw signals.",
        refuses_cash_like: true,
        backtest_only_short: false,
      },
      {
        key: "multi_factor",
        label: "F1",
        name: "Cross-Sectional Multi-Factor",
        family: "factor",
        universe_kind: "rule",
        min_tickers: 50,
        max_tickers: null,
        schedule: "monthly",
        warmup_sessions: 252,
        defaults: { top_n: 30 },
        params_schema: {
          type: "object",
          properties: {
            top_n: {
              title: "Holdings count",
              type: "integer",
              minimum: 10,
              maximum: 100,
              default: 30,
            },
          },
        },
        optional_rules: [],
        edge_source: "Value, momentum, and quality premia in liquid US equities.",
        persists_because: "Career risk limits arbitrage of multi-year factor drawdowns.",
        fails_when: "Narrow mega-cap momentum rallies dominate.",
        refuses_cash_like: false,
        backtest_only_short: true,
      },
    ],
    preregistration: {
      gate_defaults: {
        dsr_min: 0.95,
        pbo_max: 0.2,
      },
      gate_directions: {
        dsr_min: "min",
        pbo_max: "max",
      },
      hypothesis_min: 20,
      hypothesis_max: 4000,
      max_metrics: 40,
      metric_name_max: 100,
      source_max: 500,
    },
    asset_classes: ["equity", "bond", "commodity", "real_estate", "currency", "cash", "other"],
  };
}

export function makePresets(): PresetsOut {
  return {
    presets: [
      {
        key: "core_etf_5",
        name: "Core 5-Asset ETF Basket",
        kind: "list",
        created: "2026-01-01",
        description: "Broad US equity, long treasuries, gold, commodities, and real estate.",
        tickers: ["SPY", "TLT", "GLD", "DBC", "VNQ"],
        asset_classes: {
          SPY: "equity",
          TLT: "bond",
          GLD: "commodity",
          DBC: "commodity",
          VNQ: "real_estate",
        },
        templates: ["trend_ensemble"],
      },
      {
        key: "us_liquid_1000",
        name: "US Liquid 1000 Common Stocks",
        kind: "rule",
        created: "2026-01-01",
        description: "Point-in-time top 1,000 US common stocks by dollar volume.",
        tickers: [],
        asset_classes: {},
        templates: ["multi_factor"],
      },
    ],
  };
}

export function makeGlobalLimits(overrides: Partial<GlobalLimitsOut> = {}): GlobalLimitsOut {
  return {
    limits: {
      total_capital_cap: 100000,
      max_order_notional: 10000,
      max_daily_notional: 25000,
      max_active_deployments: 6,
      account_vol_target: 0.1,
      updated_at: "2026-12-19T14:00:00Z",
    },
    allocated_total: 25000,
    active_deployments: 1,
    ...overrides,
  };
}

export function makeDeploymentOut(overrides: Partial<DeploymentOut> = {}): DeploymentOut {
  return {
    id: "11111111-1111-1111-1111-111111111111",
    name: "Multi-Asset Trend Core",
    template: "trend_ensemble",
    template_label: "T1",
    family: "trend",
    status: "backtested",
    stage: "backtested",
    mode: "shadow",
    universe_kind: "preset",
    universe_preset: "core_etf_5",
    schedule: "daily",
    current_version: {
      id: "44444444-4444-4444-4444-444444444444",
      version: 2,
      params: { lookback_days: 126, vol_target: 0.1, weighting: "inv_vol", crash_guard: false },
      changed_from_default: [],
      enabled_optional_rules: [],
      tickers: ["SPY", "TLT", "GLD", "DBC", "VNQ"],
      universe: { kind: "preset", preset: "core_etf_5" },
      config_hash: "abcdef1234567890abcdef1234567890",
      offline_trials: 0,
      hindsight_selected: false,
      preregistration: {
        hypothesis: "Time-series trend across liquid multi-asset ETFs captures persistent macro moves.",
        metrics: ["return_risk.sharpe", "return_risk.max_drawdown"],
        gates: { dsr_min: 0.97 },
        max_drawdown_limit: 0.2,
      },
      preregistered_at: "2026-12-18T10:00:00Z",
      created_at: "2026-12-18T09:00:00Z",
    },
    active_version: null,
    limits: {
      allocated_capital: 25000,
      max_order_notional: 5000,
      max_daily_notional: 10000,
      max_position_notional: 10000,
      updated_at: "2026-12-18T11:00:00Z",
    },
    risk: {
      stop_loss_pct: 0.08,
      trailing_stop_kind: "pct",
      trailing_stop_value: 0.1,
      reentry_cooldown_sessions: 5,
      losing_stop_cooldown_sessions: 31,
      stop_check: "close",
      drawdown_ladder: true,
      active_breakdown: true,
      breakdown_multiple: 1.25,
      daily_loss_pct: 0.05,
      vol_breach_multiple: 1.5,
      is_default: true,
      updated_at: null,
    },
    budget: {
      budget_vol: null,
      cluster_override: null,
      is_default: true,
    },
    paused_at: null,
    paused_by: null,
    pause_reason: null,
    activated_at: null,
    activation_label: null,
    activation_backtest_run_id: null,
    stopped_at: null,
    stop_mode: null,
    latest_backtest: makeBacktestSummary(),
    holdout: null,
    readiness: {
      shadow: [],
      activate: [],
    },
    ramp: null,
    warnings: [],
    created_at: "2026-12-18T09:00:00Z",
    updated_at: "2026-12-19T14:00:00Z",
    ...overrides,
  };
}

export function makeBacktestOut(overrides: Partial<BacktestOut> = {}): BacktestOut {
  const base = makeBacktestSummary();
  return {
    ...base,
    template: "trend_ensemble",
    metrics: {
      sharpe: 1.18,
      cagr: 0.112,
      vol: 0.095,
      sortino: 1.72,
      calmar: 0.8,
      max_dd: 0.14,
      dsr: 0.968,
      psr_zero: 0.994,
      n_trials: 4,
      turnover_annual_one_way: 1.45,
      cost_drag_bp: 18.4,
      break_even_cost_multiple: 6.2,
      total_return: 1.85,
      final_nav: 2.85,
      n_sessions: 3770,
    },
    weekly_series: {
      dates: [
        "2023-01-06",
        "2023-01-27",
        "2023-02-24",
        "2023-03-31",
        "2023-12-29",
        "2024-01-26",
        "2024-02-23",
        "2024-12-27",
      ],
      nav: [1.0, 1.02, 1.01, 1.05, 1.14, 1.16, 1.19, 1.28],
      frictionless_nav: [1.0, 1.021, 1.012, 1.054, 1.15, 1.172, 1.204, 1.3],
      drawdown: [0.0, 0.0, 0.0098, 0.0, 0.0, 0.0, 0.0, 0.0],
    },
    gate_results: [
      {
        name: "dsr_min",
        value: 0.968,
        threshold: 0.95,
        passed: true,
        applicable: true,
        note: "Exceeds 0.95 floor across 4 trials",
      },
      {
        name: "max_drawdown_limit",
        value: 0.14,
        threshold: 0.2,
        passed: true,
        applicable: true,
        note: null,
      },
    ],
    sensitivity: {
      status: "complete",
      template: "tsmom_multi_asset",
      seed: 42,
      n_points: 120,
      n_configs: 120,
      n_run: 120,
      joint_params: ["lookback_days", "vol_target"],
      default_key: "default",
      plateau: {
        plateau: true,
        plateau_oat: true,
        plateau_heatmaps: true,
        plateau_joint: true,
        joint_positive_share: 0.97,
        joint_median_r: 0.91,
        tornado: [
          {
            param: "lookback_days",
            metric: "sharpe",
            values: [101, 113, 126, 139, 151],
            r: [0.84, 0.93, 1.0, 0.96, 0.89],
            passed: true,
          },
          {
            param: "vol_target",
            metric: "calmar",
            values: [0.08, 0.09, 0.1, 0.11, 0.12],
            r: [0.95, 0.98, 1.0, 0.99, 0.92],
            passed: true,
          },
        ],
        heatmaps: [
          {
            name: "lookback_days x cost_multiplier",
            x: "lookback_days",
            y: "cost_multiplier",
            x_values: [101, 126, 151],
            y_values: [1.0, 2.0, 3.0],
            r: [
              [0.84, 0.72, 0.42],
              [1.0, 0.88, 0.74],
              [0.89, 0.78, 0.65],
            ],
            share: 0.89,
            passed: true,
          },
        ],
      },
    },
    diagnostics: {
      return_risk: {
        cagr: 0.112,
        vol: 0.095,
        sharpe: 1.18,
        sharpe_lo: 1.09,
        sharpe_se_lo: 0.24,
        sortino: 1.72,
        calmar: 0.8,
      },
      drawdown: {
        max_dd: 0.14,
        avg_dd: 0.038,
        longest_underwater_sessions: 148,
        ulcer: 0.042,
        cdar95: 0.118,
      },
      tail: {
        var95_daily: 0.009,
        cvar95_daily: 0.013,
        var99_daily: 0.015,
        cvar99_daily: 0.021,
        var95_monthly: 0.036,
        cvar95_monthly: 0.049,
        var99_monthly: 0.058,
        cvar99_monthly: 0.071,
        skew: -0.18,
        excess_kurtosis: 1.42,
        worst_day: -0.029,
        worst_month: -0.064,
        tail_ratio: 1.16,
        monthly_vol: 0.028,
        es99_monthly_over_sigma: 2.54,
      },
      benchmark: {
        equity: { beta: 0.14, correlation: 0.19, up_capture: 0.45, down_capture: -0.12 },
        sixty_forty: { beta: 0.22, correlation: 0.24, up_capture: 0.58, down_capture: -0.05 },
        template: { information_ratio: 0.54, tracking_error: 0.112 },
        factor: {
          alpha: 0.072,
          alpha_t: 2.85,
          betas: { mkt: 0.14, smb: -0.04, hml: 0.08, mom: 0.31 },
          beta_t: { mkt: 1.8, smb: -0.4, hml: 0.9, mom: 3.4 },
        },
      },
      implementation: {
        turnover_annual_one_way: 1.45,
        cost_drag_bp: 18.4,
        break_even_cost_multiple: 6.2,
        holding_period: { mean: 42.5, median: 34.0, p90: 96.0 },
        effective_n_mean: 4.3,
        effective_n_last: 4.6,
      },
      signal: {
        ic_mean: 0.064,
        ic_ir: 0.52,
        ic_t_nw: 2.61,
        ic_decay: { "1": 0.064, "3": 0.051, "6": 0.039, "12": 0.018 },
        quintile_returns: [-0.004, 0.001, 0.005, 0.009, 0.014],
        quintile_monotonicity: 1.0,
        quintile_spread: 0.018,
        long_contribution: 0.124,
        short_contribution: 0.031,
        by_asset_class: { equity: 0.062, bond: 0.041, commodity: 0.052 },
        worst_equity_months_return: 0.019,
      },
      concentration: {
        top5pct_months_pnl_share: 0.28,
        ex_top10_months_sharpe: 0.89,
      },
      stability: {
        rolling36_sharpe: [
          { month: "2022-01", sharpe: 0.92 },
          { month: "2022-06", sharpe: 1.34 },
          { month: "2023-01", sharpe: 1.15 },
          { month: "2023-06", sharpe: 1.05 },
          { month: "2024-01", sharpe: 1.22 },
          { month: "2024-06", sharpe: 1.18 },
        ],
        rolling36_positive_share: 0.94,
        subperiods: {
          full: { n: 3770, cagr: 0.112, vol: 0.095, sharpe: 1.18, max_dd: 0.14 },
          ex_2008: { n: 3518, cagr: 0.106, vol: 0.092, sharpe: 1.14, max_dd: 0.14 },
          pre_2021: { n: 2768, cagr: 0.118, vol: 0.094, sharpe: 1.24, max_dd: 0.12 },
          post_2021: { n: 1002, cagr: 0.096, vol: 0.098, sharpe: 0.98, max_dd: 0.14 },
        },
      },
      significance: {
        psr_zero: 0.994,
        psr_haircut: 0.912,
        dsr: 0.968,
        n_trials: 4,
        trial_sharpe_variance: 0.018,
        skew: -0.18,
        kurtosis: 4.42,
        n_obs: 3770,
        expected_max_sharpe: 0.14,
        min_trl_obs: 810,
        min_trl_years: 3.2,
      },
      bootstrap: {
        sharpe_p5: 0.62,
        sharpe_p50: 1.16,
        sharpe_p95: 1.68,
        max_dd_p5: 0.08,
        max_dd_p50: 0.14,
        max_dd_p95: 0.22,
        p_loss: 0.03,
      },
    },
    error: null,
    preregistration: {
      hypothesis: "Multi-asset time-series trend persists across liquid ETFs due to slow rebalancing.",
      metrics: ["return_risk.sharpe", "return_risk.max_drawdown"],
      gates: { dsr_min: 0.96, heatmap_cell_r_min: 0.5 },
      max_drawdown_limit: 0.2,
      published_sharpe: 0.85,
      published_source: "Moskowitz, Ooi & Pedersen (2012)",
    },
    holdout: null,
    ...overrides,
  };
}

export function makeNavOut(overrides: Partial<NavOut> = {}): NavOut {
  return {
    account: [
      {
        session_date: "2026-12-15",
        equity: 100000,
        cash: 35000,
        gross_exposure: 65000,
        daily_return: 0.004,
        drawdown: 0.0,
      },
      {
        session_date: "2026-12-16",
        equity: 101200,
        cash: 34200,
        gross_exposure: 67000,
        daily_return: 0.012,
        drawdown: 0.0,
      },
      {
        session_date: "2026-12-17",
        equity: 99850,
        cash: 36000,
        gross_exposure: 63850,
        daily_return: -0.0133,
        drawdown: 0.0133,
      },
      {
        session_date: "2026-12-18",
        equity: 102450,
        cash: 33100,
        gross_exposure: 69350,
        daily_return: 0.026,
        drawdown: 0.0,
      },
    ],
    deployments: [
      {
        deployment_id: "11111111-1111-1111-1111-111111111111",
        deployment_name: "Multi-Asset Trend Core",
        points: [
          {
            session_date: "2026-12-15",
            nav: 25000,
            gross_exposure: 20000,
            daily_return: 0.003,
            drawdown: 0.0,
            risk_scale: 1.0,
            risk_budget_use: 0.78,
          },
          {
            session_date: "2026-12-18",
            nav: 25820,
            gross_exposure: 21400,
            daily_return: 0.014,
            drawdown: 0.006,
            risk_scale: 1.0,
            risk_budget_use: 0.82,
          },
        ],
      },
    ],
    ...overrides,
  };
}

export function makeExposureOut(overrides: Partial<ExposureOut> = {}): ExposureOut {
  return {
    positions: [
      {
        deployment_id: "11111111-1111-1111-1111-111111111111",
        deployment_name: "Multi-Asset Trend Core",
        permaticker: 199059,
        symbol: "SPY",
        quantity: 25.5,
        avg_cost: 590.2,
        cost_basis: 15050.1,
      },
      {
        deployment_id: "22222222-2222-2222-2222-222222222222",
        deployment_name: "Cross-Sectional Momentum",
        permaticker: 199059,
        symbol: "SPY",
        quantity: 10.0,
        avg_cost: 592.0,
        cost_basis: 5920.0,
      },
    ],
    by_ticker: [
      {
        permaticker: 199059,
        symbol: "SPY",
        quantity: 35.5,
        cost_basis: 20970.1,
        deployments: 2,
      },
    ],
    ...overrides,
  };
}

export function makeOrdersOut(overrides: Partial<OrdersOut> = {}): OrdersOut {
  return {
    orders: [
      {
        id: "ord-1",
        cycle_id: "cyc-2026-12-18",
        client_order_id: "q-20261218-spy-1",
        permaticker: 199059,
        symbol: "SPY",
        side: "buy",
        order_type: "limit",
        time_in_force: "day",
        intent: "rebalance",
        quantity: 10,
        limit_price: 595.5,
        notional: 5955,
        status: "filled",
        filled_quantity: 10,
        avg_fill_price: 594.8,
        submitted_at: "2026-12-18T20:45:00Z",
        created_at: "2026-12-18T20:44:55Z",
      },
    ],
    ...overrides,
  };
}

export function makeFillsOut(overrides: Partial<FillsOut> = {}): FillsOut {
  return {
    fills: [
      {
        id: "fill-1",
        order_id: "ord-1",
        source: "broker",
        permaticker: 199059,
        symbol: "SPY",
        side: "buy",
        quantity: 10,
        price: 594.8,
        filled_at: "2026-12-18T20:45:12Z",
        session_date: "2026-12-18",
      },
      {
        id: "fill-2",
        order_id: null,
        source: "internal_cross",
        permaticker: 199060,
        symbol: "TLT",
        side: "sell",
        quantity: 15,
        price: 92.4,
        filled_at: "2026-12-18T20:45:14Z",
        session_date: "2026-12-18",
      },
    ],
    ...overrides,
  };
}

/** Exact 25-row C2 matrix mirroring `server/quant_worker/alloc/policy.py:PORTFOLIO_LIMITS`. */
export function makePortfolioLimitsOut(): PortfolioLimitsOut {
  const specs: Array<[string, number | null, number | null, "max" | "loss"]> = [
    ["gross_exposure", 0.95, 1.0, "max"],
    ["short_gross", 0.2, 0.3, "max"],
    ["net_beta", 0.85, 1.0, "max"],
    ["equity_asset_class", 0.8, 0.9, "max"],
    ["commodities", 0.2, 0.25, "max"],
    ["single_country", 0.12, 0.15, "max"],
    ["ticker_broad_etf", 0.15, 0.2, "max"],
    ["ticker_sector_etf", 0.08, 0.1, "max"],
    ["ticker_stock", 0.025, 0.03, "max"],
    ["sector", 0.25, 0.3, "max"],
    ["top10", 0.45, 0.5, "max"],
    ["order_adv", 0.01, 0.05, "max"],
    ["position_adv", null, 0.02, "max"],
    ["ex_ante_vol", 0.1, 0.12, "max"],
    ["realised_vol_degross", null, 0.18, "max"],
    ["stress_loss", 0.2, 0.25, "max"],
    ["gap_loss", 0.12, 0.15, "max"],
    ["account_intraday_reduce_only", null, -0.04, "loss"],
    ["account_intraday_kill", null, -0.07, "loss"],
    ["account_rolling_21d", null, -0.12, "loss"],
    ["account_drawdown_75", null, -0.15, "loss"],
    ["account_drawdown_50", null, -0.2, "loss"],
    ["account_drawdown_kill", null, -0.25, "loss"],
    ["deployment_daily_loss", null, -0.05, "loss"],
    ["pairwise_correlation", null, 0.7, "max"],
  ];
  return {
    limits: specs.map(([limit_key, default_soft, default_hard, direction]) => ({
      limit_key,
      direction,
      soft: default_soft,
      hard: default_hard,
      default_soft,
      default_hard,
      is_default: true,
      updated_at: null,
    })),
  };
}

export function makeBudgetsOut(overrides: Partial<BudgetsOut> = {}): BudgetsOut {
  return {
    account_vol_target: 0.1,
    budgets: [
      {
        deployment_id: "11111111-1111-1111-1111-111111111111",
        deployment_name: "Multi-Asset Trend Core",
        stage: "paper",
        budget_vol: 0.06,
        cluster_override: "trend_core",
        is_default: false,
      },
      {
        deployment_id: "22222222-2222-2222-2222-222222222222",
        deployment_name: "Cross-Sectional Momentum",
        stage: "shadow",
        budget_vol: null,
        cluster_override: null,
        is_default: true,
      },
    ],
    ...overrides,
  };
}

export function makeRiskEventsOut(overrides: Partial<RiskEventsOut> = {}): RiskEventsOut {
  return {
    events: [
      {
        id: "re-101",
        deployment_id: "11111111-1111-1111-1111-111111111111",
        scope: "portfolio",
        kind: "ex_ante_vol_soft",
        action: "scale_down",
        detail: { current_vol: 0.112, limit: 0.1 },
        session_date: "2026-12-18",
        occurred_at: "2026-12-18T20:30:00Z",
        decision: "applied",
        decided_at: "2026-12-18T20:30:01Z",
      },
      {
        id: "re-102",
        deployment_id: null,
        scope: "account",
        kind: "reconcile_ok",
        action: null,
        detail: "Broker positions matched internal ledger",
        session_date: "2026-12-18",
        occurred_at: "2026-12-18T21:15:00Z",
        decision: null,
        decided_at: null,
      },
    ],
    ...overrides,
  };
}

export function makeDataHealthOut(overrides: Partial<DataHealthOut> = {}): DataHealthOut {
  const latest = {
    id: "snap-101",
    kind: "daily" as const,
    session_date: "2026-12-18",
    status: "passed" as const,
    issue_count: 1,
    row_counts: { SEP: 4120, SFP: 980, ACTIONS: 42 },
    issues: [{ code: "missing_volume", symbol: "XYZ", note: "1 illiquid ticker skipped" }],
    created_at: "2026-12-18T22:05:00Z",
  };
  return {
    latest,
    snapshots: [
      latest,
      {
        id: "snap-100",
        kind: "daily",
        session_date: "2026-12-17",
        status: "passed",
        issue_count: 0,
        row_counts: { SEP: 4118, SFP: 980 },
        issues: null,
        created_at: "2026-12-17T22:04:00Z",
      },
    ],
    heartbeat: {
      worker_id: "quant-worker-ec2-1",
      beat_at: "2026-12-19T15:59:30Z",
      age_seconds: 30,
      current_job_id: null,
      code_version: "a769824",
    },
    instruments: {
      count: 6412,
      as_of: "2026-12-18",
    },
    ...overrides,
  };
}

export function makeAlertOut(overrides: Partial<AlertOut> = {}): AlertOut {
  return {
    id: "alert-1",
    severity: "P1",
    kind: "reconciliation_mismatch",
    source: "worker",
    deployment_id: "11111111-1111-1111-1111-111111111111",
    title: "Paper position drift detected",
    detail: { symbol: "SPY", expected_qty: 25, broker_qty: 24 },
    first_seen_at: "2026-12-19T14:00:00Z",
    last_seen_at: "2026-12-19T15:00:00Z",
    occurrences: 2,
    acknowledged_at: null,
    note: null,
    ...overrides,
  };
}

export function makeAlertsOut(overrides: Partial<AlertsOut> = {}): AlertsOut {
  const alerts: AlertOut[] = [
    makeAlertOut(),
    makeAlertOut({
      id: "alert-2",
      severity: "P2",
      kind: "snapshot_warning",
      source: "worker",
      deployment_id: null,
      title: "Data ingest warning",
      detail: { missing: 1 },
      occurrences: 1,
    }),
  ];
  return {
    alerts,
    open_count: alerts.filter((a) => !a.acknowledged_at).length,
    ...overrides,
  };
}

export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}
