import { expect, test, type Page } from "@playwright/test";

const MOCK_ADMIN = {
  id: "admin-1",
  email: "owner@rjasti.com",
  username: "rajeev",
  role: "admin",
  permissions: ["owner_analytics", "client_errors", "visitor_ips", "hunter", "quant"],
  is_totp_enabled: true,
};

const MOCK_OVERVIEW = {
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
  deployments: [
    {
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
    },
  ],
  equity: 104250.5,
  equity_date: "2026-12-18",
  traded_today: 4200,
  open_alerts: 2,
  open_p1_alerts: 1,
  recent_risk_events: [],
  heartbeat: {
    worker_id: "quant-worker-1",
    beat_at: "2026-12-19T14:55:00Z",
    age_seconds: 20,
    current_job_id: null,
    code_version: "a769824",
  },
  latest_snapshot: {
    id: "22222222-2222-2222-2222-222222222222",
    kind: "daily",
    session_date: "2026-12-18",
    status: "passed",
    issue_count: 0,
    row_counts: null,
    issues: null,
    created_at: "2026-12-19T01:00:00Z",
  },
};

const MOCK_BACKTESTS = {
  runs: [
    {
      id: "99999999-aaaa-bbbb-cccc-dddddddddddd",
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
      metrics: { sharpe: 1.18 },
      hindsight_selected: false,
      created_at: "2026-12-19T12:00:00Z",
      finished_at: "2026-12-19T12:04:00Z",
    },
  ],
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
  page.on("pageerror", (err) => {
    consoleErrors.push(String(err));
  });
  page.on("request", (req) => {
    const url = req.url();
    if (!url.startsWith("http://127.0.0.1:4173") && !url.startsWith("data:")) {
      thirdPartyRequests.push(url);
    }
  });

  return { consoleErrors, thirdPartyRequests };
}

test.beforeEach(async ({ page }) => {
  await page.addInitScript((tok) => {
    window.localStorage.setItem("rj_access_token", tok);
  }, makeFakeJwt());

  await page.route("**/api/auth/me", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(MOCK_ADMIN),
    }),
  );
  await page.route("**/api/quant/overview", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(MOCK_OVERVIEW),
    }),
  );
  await page.route("**/api/quant/deployments", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ deployments: MOCK_OVERVIEW.deployments }),
    }),
  );
  await page.route("**/api/quant/backtests?*", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(MOCK_BACKTESTS),
    }),
  );
  await page.route("**/api/quant/backtests/99999999-aaaa-bbbb-cccc-dddddddddddd", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ...MOCK_BACKTESTS.runs[0],
        template: "trend_ensemble",
        weekly_series: null,
        diagnostics: null,
        sensitivity: null,
        gate_results: [],
        error: null,
        preregistration: null,
        holdout: null,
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
  await page.route("**/api/quant/alerts?*", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ alerts: [], open_count: 0 }),
    }),
  );
  await page.route("**/api/quant/data/health", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        latest: {
          id: "snap-e2e-1",
          kind: "daily",
          session_date: "2026-12-18",
          status: "passed",
          issue_count: 0,
          row_counts: { SEP: 4120, SFP: 980 },
          issues: null,
          created_at: "2026-12-18T22:05:00Z",
        },
        snapshots: [],
        heartbeat: MOCK_OVERVIEW.heartbeat,
        instruments: { count: 6412, as_of: "2026-12-18" },
      }),
    }),
  );
  await page.route("**/api/quant/tickers/search**", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        query: "SPY",
        template: null,
        as_of: "2026-12-18",
        results: [
          {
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
          },
        ],
      }),
    }),
  );
});

test("persists independent dark/light theme across reload without portfolio coupling", async ({ page }) => {
  const { consoleErrors, thirdPartyRequests } = attachStrictMonitors(page);

  await page.goto("/quant/");
  await expect(page.locator("html")).toHaveAttribute("data-quant-theme", "dark");

  await page.getByRole("button", { name: /Theme: dark/i }).click();
  await expect(page.locator("html")).toHaveAttribute("data-quant-theme", "light");

  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-quant-theme", "light");
  await expect(page.locator("body")).not.toHaveClass(/dark-theme/);

  expect(consoleErrors).toEqual([]);
  expect(thirdPartyRequests).toEqual([]);
});

test("supports Command Palette search for backtest runs and tickers with zero errors", async ({ page }) => {
  const { consoleErrors, thirdPartyRequests } = attachStrictMonitors(page);

  await page.goto("/quant/");
  await expect(page.getByRole("heading", { name: "Desk Overview" })).toBeVisible();

  await page.keyboard.press("Control+k");
  const paletteInput = page.getByRole("combobox", {
    name: "Search commands, deployments, runs, and tickers",
  });
  await paletteInput.fill("99999999");
  await expect(page.getByRole("option", { name: /99999999/i })).toBeVisible();
  // R7: Navigate directly with keyboard Enter without clicking
  await paletteInput.press("Enter");
  await expect(page.getByRole("heading", { level: 1, name: /Multi-Asset Trend Core · v2/i })).toBeVisible();

  await page.getByRole("button", { name: "Open quick jump command palette" }).click();
  const tickerInput = page.getByRole("combobox", {
    name: "Search commands, deployments, runs, and tickers",
  });
  await tickerInput.fill("SPY");
  await expect(page.getByRole("option", { name: /SPY/i })).toBeVisible();
  await page.getByRole("option", { name: /SPY/i }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Data & Instruments" })).toBeVisible();

  expect(consoleErrors).toEqual([]);
  expect(thirdPartyRequests).toEqual([]);
});

test("adapts cleanly across desktop (1440px), laptop (1280px), tablet (1024px & 768px), and mobile (390px) with zero CSP or third-party requests", async ({
  page,
}) => {
  const { consoleErrors, thirdPartyRequests } = attachStrictMonitors(page);

  const expectNoHorizontalOverflow = async () => {
    const { scrollWidth, clientWidth } = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    }));
    expect(scrollWidth).toBeLessThanOrEqual(clientWidth);
  };

  // Desktop 1440px — full-width 2-Tier Top Pipeline Masthead with zero sidebar
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/quant/");
  const headerBrand = page.locator("header").getByRole("link", { name: "Quant Research Desk home" });
  await expect(headerBrand).toBeVisible();
  await expect(page.locator("aside[data-sidebar-mode]")).toHaveCount(0);
  await expect(page.getByRole("navigation", { name: "Quant navigation" })).toBeVisible();
  await expect(page.locator("header").getByRole("button", { name: /New strategy/i })).toBeVisible();
  await expectNoHorizontalOverflow();

  // Laptop 1280px — pipeline navigation stays visible with zero overflow
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(headerBrand).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Quant navigation" })).toBeVisible();
  await expectNoHorizontalOverflow();

  // Tablet landscape 1024px — desktop pipeline masthead stays readable without overflow
  await page.setViewportSize({ width: 1024, height: 768 });
  await expect(headerBrand).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Quant navigation" })).toBeVisible();
  await expectNoHorizontalOverflow();

  // Tablet portrait 768px — mobile drawer trigger shown, desktop nav collapsed into drawer
  await page.setViewportSize({ width: 768, height: 1024 });
  await expect(page.getByRole("button", { name: "Open navigation menu" })).toBeVisible();
  await expectNoHorizontalOverflow();
  await page.getByRole("button", { name: "Open navigation menu" }).click();
  const tabletDrawer = page.getByRole("dialog", { name: "Quant" });
  await expect(tabletDrawer).toBeVisible();
  await expectNoHorizontalOverflow();
  await tabletDrawer.getByRole("link", { name: /Strategies/i }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Deployments" })).toBeVisible();

  // Mobile 390px — mobile drawer navigates to Data & Alerts, paired view opens Alerts
  await page.setViewportSize({ width: 390, height: 844 });
  await expectNoHorizontalOverflow();
  await page.getByRole("button", { name: "Open navigation menu" }).click();
  const mobileDrawer = page.getByRole("dialog", { name: "Quant" });
  await expect(mobileDrawer).toBeVisible();
  await mobileDrawer.getByRole("link", { name: /Data & Alerts/i }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Data & Instruments" })).toBeVisible();
  await page
    .getByRole("navigation", { name: "Operations views" })
    .getByRole("link", { name: /Alerts/i })
    .click();
  await expect(page.getByRole("heading", { level: 1, name: "Alerts" })).toBeVisible();
  await expectNoHorizontalOverflow();

  expect(consoleErrors).toEqual([]);
  expect(thirdPartyRequests).toEqual([]);
});
