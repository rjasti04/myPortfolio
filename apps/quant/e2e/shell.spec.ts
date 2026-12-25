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

test("adapts cleanly across desktop (1440px), laptop (1280px), tablet (768px), and mobile (390px) with zero CSP or third-party requests", async ({
  page,
}) => {
  const { consoleErrors, thirdPartyRequests } = attachStrictMonitors(page);

  // Desktop 1440px — static header brand + 3-mode sidebar (default Expand on hover)
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/quant/");
  const headerBrand = page.locator("header").getByRole("link", { name: "Quant Research Desk home" });
  await expect(headerBrand).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Quant navigation" })).toBeVisible();

  // R3: Expanding the in-flow sidebar moves and resizes <main> without overlap.
  const sidebar = page.locator("aside[data-sidebar-mode]");
  const main = page.locator("#quant-main-content");
  const expectNoHorizontalOverflow = async () => {
    const { scrollWidth, clientWidth } = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    }));
    expect(scrollWidth).toBeLessThanOrEqual(clientWidth);
  };
  const expectMainAfterSidebar = async () => {
    const sidebarBox = await sidebar.boundingBox();
    const mainBox = await main.boundingBox();
    expect(sidebarBox).not.toBeNull();
    expect(mainBox).not.toBeNull();
    expect(mainBox!.x).toBeGreaterThanOrEqual(sidebarBox!.x + sidebarBox!.width - 1);
    await expectNoHorizontalOverflow();
  };

  await expect.poll(async () => (await sidebar.boundingBox())?.width).toBe(56);
  const mainBeforeHover = await main.boundingBox();
  await page.getByRole("navigation", { name: "Quant navigation" }).hover();
  await expect.poll(async () => (await sidebar.boundingBox())?.width).toBe(240);
  await expectMainAfterSidebar();
  expect((await main.boundingBox())?.x).toBeGreaterThan(mainBeforeHover!.x);

  await page.locator("header").hover();
  await expect.poll(async () => (await sidebar.boundingBox())?.width).toBe(56);
  await expectMainAfterSidebar();
  expect((await main.boundingBox())?.x).toBe(mainBeforeHover?.x);

  // Tablet landscape 1024px — desktop sidebar still expands without covering content.
  await page.setViewportSize({ width: 1024, height: 768 });
  await expect.poll(async () => (await sidebar.boundingBox())?.width).toBe(56);
  await page.getByRole("navigation", { name: "Quant navigation" }).hover();
  await expect.poll(async () => (await sidebar.boundingBox())?.width).toBe(240);
  await expectMainAfterSidebar();
  await page.locator("header").hover();
  await expect.poll(async () => (await sidebar.boundingBox())?.width).toBe(56);
  await expectMainAfterSidebar();

  // Laptop 1280px — switch between Expanded, Collapsed, and Expand on hover + verify reload persistence
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(page.getByRole("navigation", { name: "Quant navigation" })).toBeVisible();
  await page.getByRole("button", { name: "Sidebar control" }).click();
  await page.getByRole("menuitemradio", { name: "Expanded" }).click();
  await expect.poll(async () => (await sidebar.boundingBox())?.width).toBe(240);
  await expectMainAfterSidebar();
  await expect(headerBrand).toBeVisible();

  await page.getByRole("button", { name: "Sidebar control" }).click();
  await page.getByRole("menuitemradio", { name: "Collapsed" }).click();
  await expect.poll(async () => (await sidebar.boundingBox())?.width).toBe(56);
  await expectMainAfterSidebar();
  await expect(headerBrand).toBeVisible();

  await page.reload();
  await expect(headerBrand).toBeVisible();
  const storedMode = await page.evaluate(() => window.localStorage.getItem("quant_sidebar_mode"));
  expect(storedMode).toBe("collapsed");

  // Tablet portrait 768px — mobile drawer trigger shown, sidebar hidden until opened.
  await page.setViewportSize({ width: 768, height: 1024 });
  await expect(page.getByRole("button", { name: "Open navigation menu" })).toBeVisible();
  await expectNoHorizontalOverflow();
  await page.getByRole("button", { name: "Open navigation menu" }).click();
  await expect(page.getByRole("dialog", { name: "Quant" })).toBeVisible();
  await expectNoHorizontalOverflow();
  await page.getByRole("link", { name: "Deployments" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Deployments" })).toBeVisible();

  // Mobile 390px — mobile drawer navigates to Alerts
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("button", { name: "Open navigation menu" }).click();
  await expect(page.getByRole("dialog", { name: "Quant" })).toBeVisible();
  await page.getByRole("link", { name: "Alerts" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Alerts" })).toBeVisible();

  expect(consoleErrors).toEqual([]);
  expect(thirdPartyRequests).toEqual([]);
});
