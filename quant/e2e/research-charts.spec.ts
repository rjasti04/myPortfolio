import { expect, test, type Page } from "@playwright/test";

const MOCK_ADMIN = {
  id: "admin-1",
  email: "owner@rjasti.com",
  username: "rajeev",
  role: "admin",
  permissions: ["owner_analytics", "client_errors", "visitor_ips", "hunter", "quant"],
  is_totp_enabled: true,
};

function makeFakeJwt() {
  const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
  const payload = Buffer.from(JSON.stringify({ sub: "admin-1", exp: 4102444800 })).toString("base64url");
  return `${header}.${payload}.sig`;
}

function attachStrictMonitors(page: Page) {
  const consoleErrors: string[] = [];
  const thirdPartyRequests: string[] = [];

  page.on("console", (msg) => {
    if (msg.type() === "error") consoleErrors.push(msg.text());
  });
  page.on("pageerror", (err) => consoleErrors.push(String(err)));
  page.on("request", (req) => {
    const url = req.url();
    if (!url.startsWith("http://127.0.0.1:4173") && !url.startsWith("data:")) {
      thirdPartyRequests.push(url);
    }
  });

  return { consoleErrors, thirdPartyRequests };
}

function makeFullRun(id: string, name: string, sharpe: number, navEnd: number) {
  return {
    id,
    deployment_id: "11111111-1111-1111-1111-111111111111",
    deployment_name: name,
    deployment_version_id: "44444444-4444-4444-4444-444444444444",
    version: 2,
    config_hash: "abcdef1234567890",
    matches_version: true,
    status: "succeeded",
    verdict: "validated",
    sensitivity_status: "done",
    mode: "single",
    snapshot_id: "22222222-2222-2222-2222-222222222222",
    snapshot_session_date: "2026-12-18",
    start_date: "2023-01-06",
    end_date: "2024-12-27",
    template: "trend_ensemble",
    metrics: {
      sharpe,
      cagr: 0.11,
      vol: 0.095,
      sortino: 1.65,
      calmar: 0.85,
      max_dd: 0.13,
      dsr: 0.972,
      psr_zero: 0.995,
      n_trials: 4,
      turnover_annual_one_way: 1.4,
      cost_drag_bp: 17.5,
      break_even_cost_multiple: 6.4,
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
      nav: [1.0, 1.03, 1.01, 1.06, 1.15, 1.18, 1.21, navEnd],
      frictionless_nav: [1.0, 1.032, 1.014, 1.065, 1.16, 1.192, 1.225, navEnd + 0.02],
      drawdown: [0.0, 0.0, 0.019, 0.0, 0.0, 0.0, 0.0, 0.0],
    },
    gate_results: [{ name: "dsr_min", value: 0.972, threshold: 0.95, passed: true, applicable: true, note: "Passed" }],
    sensitivity: {
      status: "complete",
      template: "tsmom_multi_asset",
      seed: 42,
      n_points: 120,
      n_configs: 120,
      n_run: 120,
      joint_params: ["lookback_days"],
      default_key: "default",
      plateau: {
        plateau: true,
        plateau_oat: true,
        plateau_heatmaps: true,
        plateau_joint: true,
        joint_positive_share: 0.96,
        joint_median_r: 0.9,
        tornado: [
          {
            param: "lookback_days",
            metric: "sharpe",
            values: [101, 126, 151],
            r: [0.85, 1.0, 0.91],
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
              [0.85, 0.72, 0.44],
              [1.0, 0.89, 0.76],
              [0.91, 0.8, 0.68],
            ],
            share: 0.89,
            passed: true,
          },
        ],
      },
    },
    diagnostics: {
      return_risk: {
        cagr: 0.11,
        vol: 0.095,
        sharpe,
        sharpe_lo: sharpe - 0.08,
        sharpe_se_lo: 0.22,
        sortino: 1.65,
        calmar: 0.85,
      },
      drawdown: { max_dd: 0.13, avg_dd: 0.035, longest_underwater_sessions: 120, ulcer: 0.039, cdar95: 0.11 },
      tail: {
        var95_daily: 0.009,
        cvar95_daily: 0.013,
        var99_daily: 0.015,
        cvar99_daily: 0.02,
        skew: -0.1,
        excess_kurtosis: 1.2,
      },
      benchmark: {
        equity: { beta: 0.14, correlation: 0.19, up_capture: 0.45, down_capture: -0.12 },
        factor: { alpha: 0.07, alpha_t: 2.8, betas: { mkt: 0.14, mom: 0.3 } },
      },
      implementation: { turnover_annual_one_way: 1.4, cost_drag_bp: 17.5, break_even_cost_multiple: 6.4 },
      signal: { ic_mean: 0.06, ic_ir: 0.5, ic_t_nw: 2.5, by_asset_class: { equity: 0.06, bond: 0.04 } },
      concentration: { top5pct_months_pnl_share: 0.27, ex_top10_months_sharpe: 0.9 },
      stability: {
        rolling36_sharpe: [
          { month: "2023-01", sharpe: 1.05 },
          { month: "2023-06", sharpe: 1.18 },
          { month: "2024-01", sharpe: 1.24 },
          { month: "2024-06", sharpe },
        ],
        rolling36_positive_share: 0.95,
        subperiods: { full: { n: 500, cagr: 0.11, vol: 0.095, sharpe, max_dd: 0.13 } },
      },
      significance: { psr_zero: 0.995, dsr: 0.972, n_trials: 4, min_trl_years: 3.1 },
      bootstrap: { sharpe_p5: 0.65, sharpe_p50: sharpe, sharpe_p95: 1.7, max_dd_p50: 0.13, p_loss: 0.02 },
    },
    hindsight_selected: false,
    error: null,
    preregistration: {
      hypothesis: "Trend persistence across liquid multi-asset ETFs captures persistent regime moves.",
      metrics: ["return_risk.sharpe", "return_risk.max_drawdown"],
      gates: { heatmap_cell_r_min: 0.5 },
      max_drawdown_limit: 0.2,
    },
    holdout: null,
    created_at: "2026-12-19T12:00:00Z",
    finished_at: "2026-12-19T12:04:00Z",
  };
}

test("renders live Canvas ECharts across Validation 5-tab tearsheet and Compare Runs with zero CSP or third-party errors (R17–R20)", async ({
  page,
}) => {
  const { consoleErrors, thirdPartyRequests } = attachStrictMonitors(page);
  const run1 = makeFullRun("run-e2e-1", "Trend Alpha", 1.18, 1.29);
  const run2 = makeFullRun("run-e2e-2", "Trend Beta", 1.42, 1.38);

  await page.addInitScript((tok) => {
    window.localStorage.setItem("rj_access_token", tok);
  }, makeFakeJwt());

  await page.route("**/api/auth/me", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(MOCK_ADMIN) }),
  );
  await page.route("**/api/quant/overview", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        controls: {
          kill_switch_engaged: false,
          engaged_at: null,
          engaged_by: null,
          engaged_reason: null,
          released_at: null,
          updated_at: null,
        },
        paper_trading_enabled: true,
        global_limits: null,
        allocated_total: 0,
        active_deployments: 0,
        deployments: [],
        equity: null,
        equity_date: null,
        traded_today: 0,
        open_alerts: 0,
        open_p1_alerts: 0,
        recent_risk_events: [],
        heartbeat: null,
        latest_snapshot: null,
      }),
    }),
  );
  await page.route("**/api/quant/catalog", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        templates: [],
        preregistration: {
          gate_defaults: { heatmap_cell_r_min: 0.5 },
          gate_directions: { heatmap_cell_r_min: "min" },
          hypothesis_min: 20,
          hypothesis_max: 4000,
          max_metrics: 40,
          metric_name_max: 100,
          source_max: 500,
        },
        asset_classes: ["equity"],
      }),
    }),
  );
  await page.route("**/api/quant/deployments", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        deployments: [
          {
            id: "11111111-1111-1111-1111-111111111111",
            name: "Trend Alpha",
            template: "trend_ensemble",
            template_label: "T1",
            family: "trend",
            stage: "backtested",
            mode: "shadow",
            current_version: 2,
            active_version: null,
            activation_label: null,
            latest_verdict: "validated",
            allocated_capital: 25000,
            hindsight_selected: false,
            updated_at: "2026-12-19T14:00:00Z",
          },
        ],
      }),
    }),
  );
  await page.route("**/api/quant/backtests?*", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ runs: [run1, run2] }),
    }),
  );
  await page.route("**/api/quant/backtests/run-e2e-1", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(run1) }),
  );
  await page.route("**/api/quant/backtests/run-e2e-2", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(run2) }),
  );

  // 1. Backtests history -> open Validation Tearsheet
  await page.goto("/quant/backtests");
  await expect(page.getByRole("heading", { level: 1, name: "Backtests" })).toBeVisible();
  await page.getByRole("button", { name: /Open report for Trend Alpha/i }).click();
  await expect(page.getByRole("heading", { level: 1, name: /Trend Alpha · v2/i })).toBeVisible();
  await expect(page.getByRole("link", { name: /Deployment workspace/i })).toBeVisible();

  // 2. Performance & Curves -> verify 4 live ECharts Canvas elements render cleanly in dark AND light mode
  await page.getByRole("tab", { name: /Performance & Curves/i }).click();
  await expect(page).toHaveURL(/tab=curves/);
  const performanceCharts = page.locator("figure [role=img][aria-labelledby]");
  await expect(performanceCharts).toHaveCount(4);
  for (const chart of await performanceCharts.all()) {
    await expect(chart.locator("canvas").first()).toBeVisible();
  }
  const firstCanvasBox = await performanceCharts.first().locator("canvas").first().boundingBox();
  expect(firstCanvasBox?.width ?? 0).toBeGreaterThan(200);
  expect(firstCanvasBox?.height ?? 0).toBeGreaterThan(100);

  // Toggle theme while ECharts are mounted to verify zero CSP errors on re-render
  await page.getByRole("button", { name: /Theme: dark/i }).click();
  await expect(page.locator("html")).toHaveAttribute("data-quant-theme", "light");
  await expect(performanceCharts).toHaveCount(4);
  for (const chart of await performanceCharts.all()) {
    await expect(chart.locator("canvas").first()).toBeVisible();
  }

  // 3. Robustness & Sensitivity -> Tornado + 2D Heatmap Canvas charts from real nested `sensitivity.plateau`
  await page.getByRole("tab", { name: /Robustness & Sensitivity/i }).click();
  await expect(page.getByText("96%")).toBeVisible();
  await expect(page.getByText("Sensitivity Tornado (Ratio to Default)", { exact: true })).toBeVisible();
  const sensitivityCharts = page.locator("figure [role=img][aria-labelledby]");
  await expect(sensitivityCharts).toHaveCount(2);
  for (const chart of await sensitivityCharts.all()) {
    await expect(chart.locator("canvas").first()).toBeVisible();
  }

  // 4. Analytical Diagnostics -> structured cards + filter
  await page.getByRole("tab", { name: /Analytical Diagnostics/i }).click();
  await expect(page.getByText("Return & Risk")).toBeVisible();
  await expect(page.getByText("Regime Subperiods")).toBeVisible();
  await page.getByLabel("Filter analytical diagnostics").fill("ulcer");
  await expect(page.getByText("Ulcer index")).toBeVisible();

  // 5. Compare Runs -> normalized overlay Canvas + numeric deltas
  await page.goto("/quant/compare?runs=run-e2e-1,run-e2e-2");
  await expect(page.getByText("Normalized Equity Comparison (Base = 100)", { exact: true })).toBeVisible();
  const compareCharts = page.locator("figure [role=img][aria-labelledby]");
  await expect(compareCharts).toHaveCount(1);
  await expect(compareCharts.first().locator("canvas").first()).toBeVisible();
  await expect(page.getByText("(+0.24)").first()).toBeVisible();

  expect(consoleErrors).toEqual([]);
  expect(thirdPartyRequests).toEqual([]);
});
