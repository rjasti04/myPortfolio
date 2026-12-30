import { expect, test, type Page } from "@playwright/test";

const MOCK_ADMIN = {
  id: "admin-1",
  email: "owner@rjasti.com",
  username: "rajeev",
  role: "admin",
  permissions: ["owner_analytics", "client_errors", "visitor_ips", "hunter", "quant"],
  is_totp_enabled: true,
};

const MOCK_RESEARCH = {
  id: "super-1",
  email: "researcher@rjasti.com",
  username: "researcher",
  role: "superuser",
  permissions: ["quant"],
  is_totp_enabled: true,
};

const MOCK_CATALOG = {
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
      defaults: { lookback_days: 126, vol_target: 0.1, crash_guard: false },
      params_schema: {
        type: "object",
        properties: {
          lookback_days: { title: "Lookback sessions", type: "integer", minimum: 20, maximum: 252, default: 126 },
          vol_target: { title: "Target volatility", type: "number", exclusiveMinimum: 0, maximum: 0.3, default: 0.1 },
          crash_guard: { title: "Crash guard", type: "boolean", default: false },
        },
      },
      optional_rules: [
        { id: "X1", param: "crash_guard", name: "Crash guard", summary: "Halves exposure during vol spikes." },
      ],
      edge_source: "Trend persistence across liquid macro ETFs.",
      persists_because: "Institutional capital rebalances slowly.",
      fails_when: "Sharp V-shaped macro reversals occur.",
      refuses_cash_like: true,
      backtest_only_short: false,
    },
  ],
  preregistration: {
    gate_defaults: { dsr_min: 0.95, pbo_max: 0.2 },
    gate_directions: { dsr_min: "min", pbo_max: "max" },
    hypothesis_min: 20,
    hypothesis_max: 4000,
    max_metrics: 40,
    metric_name_max: 100,
    source_max: 500,
  },
  asset_classes: ["equity", "bond", "commodity", "real_estate", "currency", "cash", "other"],
};

const MOCK_PRESETS = {
  presets: [
    {
      key: "core_etf_5",
      name: "Core 5-Asset ETF Basket",
      kind: "list",
      created: "2026-01-01",
      description: "Broad US equity, long treasuries, gold, commodities, and real estate.",
      tickers: ["SPY", "TLT", "GLD", "DBC", "VNQ"],
      asset_classes: { SPY: "equity", TLT: "bond", GLD: "commodity", DBC: "commodity", VNQ: "real_estate" },
      templates: ["trend_ensemble"],
    },
  ],
};

function makeFakeJwt(sub = "admin-1") {
  const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
  const payload = Buffer.from(JSON.stringify({ sub, exp: 4102444800 })).toString("base64url");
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

function makeDeploymentOut(overrides: Record<string, unknown> = {}) {
  return {
    id: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
    name: "Multi-Asset Trend E2E",
    template: "trend_ensemble",
    template_label: "T1",
    family: "trend",
    status: "draft",
    stage: "draft",
    mode: "shadow",
    universe_kind: "preset",
    universe_preset: "core_etf_5",
    schedule: "daily",
    current_version: {
      id: "44444444-4444-4444-4444-444444444444",
      version: 1,
      params: { lookback_days: 90, vol_target: 0.1, crash_guard: false },
      changed_from_default: ["lookback_days"],
      enabled_optional_rules: [],
      tickers: ["SPY", "TLT", "GLD", "DBC", "VNQ"],
      universe: { kind: "preset", preset: "core_etf_5" },
      config_hash: "abcdef1234567890",
      offline_trials: 2,
      hindsight_selected: false,
      preregistration: null as Record<string, unknown> | null,
      preregistered_at: null as string | null,
      created_at: "2026-12-19T14:00:00Z",
    },
    active_version: null,
    limits: null,
    risk: {
      stop_loss_pct: 0.08,
      trailing_stop_kind: null,
      trailing_stop_value: null,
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
    budget: { budget_vol: null, cluster_override: null, is_default: true },
    paused_at: null,
    paused_by: null,
    pause_reason: null,
    activated_at: null,
    activation_label: null,
    activation_backtest_run_id: null,
    stopped_at: null,
    stop_mode: null,
    latest_backtest: null,
    holdout: null,
    readiness: {
      shadow: ["preregistration_missing", "backtest_missing"],
      activate: ["preregistration_missing", "backtest_missing", "limits_missing"],
    },
    ramp: null,
    warnings: [],
    created_at: "2026-12-19T14:00:00Z",
    updated_at: "2026-12-19T14:00:00Z",
    ...overrides,
  };
}

test("completes Overview Kill Switch engage + Step-Up release and 4-step Wizard -> Workspace PATCH + Pre-registration (R14, R15, R16)", async ({
  page,
}) => {
  const { consoleErrors, thirdPartyRequests } = attachStrictMonitors(page);

  let killEngaged = false;
  let releaseAttempts = 0;
  let dep = makeDeploymentOut();

  await page.addInitScript((tok) => {
    window.localStorage.setItem("rj_access_token", tok);
  }, makeFakeJwt("admin-1"));

  await page.route("**/api/auth/me", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(MOCK_ADMIN) }),
  );
  await page.route("**/api/quant/nav", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ account: [], deployments: [] }),
    }),
  );
  await page.route("**/api/quant/alerts?*", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ alerts: [], open_count: 0 }),
    }),
  );
  await page.route("**/api/quant/overview", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        controls: {
          kill_switch_engaged: killEngaged,
          engaged_at: killEngaged ? "2026-12-19T15:00:00Z" : null,
          engaged_by: killEngaged ? "owner" : null,
          engaged_reason: killEngaged ? "E2E drill" : null,
          released_at: null,
          updated_at: "2026-12-19T15:00:00Z",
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
        allocated_total: 0,
        active_deployments: 0,
        deployments: [],
        equity: 100000,
        equity_date: "2026-12-18",
        traded_today: 0,
        open_alerts: 0,
        open_p1_alerts: 0,
        recent_risk_events: [],
        heartbeat: {
          worker_id: "quant-worker-1",
          beat_at: "2026-12-19T14:55:00Z",
          age_seconds: 12,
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
      }),
    }),
  );
  await page.route("**/api/quant/step-up", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ granted: true }) }),
  );
  await page.route("**/api/quant/kill-switch", async (route) => {
    const body = route.request().postDataJSON() as { engaged: boolean };
    if (body.engaged) {
      killEngaged = true;
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ kill_switch_engaged: true, engaged_at: "2026-12-19T15:00:00Z" }),
      });
      return;
    }
    releaseAttempts += 1;
    if (releaseAttempts === 1) {
      await route.fulfill({
        status: 403,
        contentType: "application/json",
        body: JSON.stringify({ detail: "step_up_required" }),
      });
      return;
    }
    killEngaged = false;
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ kill_switch_engaged: false, released_at: "2026-12-19T15:01:00Z" }),
    });
  });
  await page.route("**/api/quant/catalog", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(MOCK_CATALOG) }),
  );
  await page.route("**/api/quant/presets", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(MOCK_PRESETS) }),
  );
  await page.route("**/api/quant/universe/check", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        valid: true,
        kind: "preset",
        preset: "core_etf_5",
        tickers: ["SPY", "TLT", "GLD", "DBC", "VNQ"],
        asset_classes: {
          SPY: "equity",
          TLT: "bond",
          GLD: "commodity",
          DBC: "commodity",
          VNQ: "real_estate",
        },
        refusals: [],
        warnings: [],
        derivable: null,
        reference_as_of: "2026-12-18",
      }),
    }),
  );
  await page.route("**/api/quant/deployments/preview", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ config_hash: "abcdef1234567890", duplicates: [] }),
    }),
  );
  await page.route("**/api/quant/limits", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        limits: {
          total_capital_cap: 100000,
          max_order_notional: 10000,
          max_daily_notional: 25000,
          max_active_deployments: 6,
          account_vol_target: 0.1,
          updated_at: "2026-12-19T14:00:00Z",
        },
        allocated_total: 0,
        active_deployments: 0,
      }),
    }),
  );
  await page.route("**/api/quant/deployments", async (route) => {
    if (route.request().method() === "POST") {
      await route.fulfill({ status: 201, contentType: "application/json", body: JSON.stringify(dep) });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ deployments: [] }),
    });
  });
  await page.route(`**/api/quant/deployments/${dep.id}`, async (route) => {
    if (route.request().method() === "PATCH") {
      const body = route.request().postDataJSON() as { name?: string };
      if (body.name) dep = { ...dep, name: body.name };
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(dep) });
      return;
    }
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(dep) });
  });
  await page.route(`**/api/quant/deployments/${dep.id}/preregistration`, async (route) => {
    const body = route.request().postDataJSON() as Record<string, unknown>;
    dep = {
      ...dep,
      current_version: {
        ...dep.current_version,
        preregistration: body,
        preregistered_at: "2026-12-19T15:05:00Z",
      },
    };
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(dep) });
  });

  // 1. Overview Kill Switch engage -> confirm -> Step-Up release
  await page.goto("/quant/");
  await expect(page.getByRole("heading", { level: 1, name: /waiting for you/i })).toBeVisible();
  await page.getByRole("button", { name: "Stop all trading" }).click();
  const stopDialog = page.getByRole("dialog", { name: "Stop all trading?" });
  await expect(stopDialog).toBeVisible();
  await stopDialog.getByLabel("Reason (optional)").fill("E2E drill");
  await stopDialog.getByRole("button", { name: "Stop all trading" }).click();
  await expect(page.getByText("On, no new orders")).toBeVisible();

  await page.getByRole("button", { name: "Allow trading again" }).click();
  await expect(page.getByRole("heading", { name: "Confirm it is you" })).toBeVisible();
  await page.getByLabel("Password").fill("owner-pw");
  await page.getByLabel("6-digit authenticator code").fill("654321");
  await page.getByRole("button", { name: "Confirm" }).click();
  await expect(page.getByText("Off, trading allowed")).toBeVisible();

  // 2. 4-Step Creation Wizard -> redirects into Deployment Workspace
  await page.locator("header").getByRole("button", { name: "New strategy" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "New strategy" })).toBeVisible();
  await page.getByRole("radio", { name: /Multi-Asset Time-Series Trend/i }).click();
  await page.getByRole("button", { name: "Next: tickers" }).click();
  await page.getByRole("button", { name: "Next: name and settings" }).click();

  await page.getByLabel("Strategy name").fill("Multi-Asset Trend E2E");
  await page.getByLabel("Lookback sessions").fill("90");
  await page.getByRole("button", { name: "Next: review" }).click();
  await page.getByRole("button", { name: "Create strategy" }).click();

  await expect(page.getByRole("heading", { level: 1, name: "Multi-Asset Trend E2E" })).toBeVisible();
  // R9: Newly created deployment lands directly on ?step=prereg
  await expect(page).toHaveURL(/step=prereg/);
  await expect(page.getByLabel("Hypothesis")).toBeVisible();

  // 3. In-place PATCH rename + Pre-registration lock
  await page
    .getByRole("navigation", { name: "Steps to paper" })
    .getByRole("button", { name: /^Set up/ })
    .click();
  await page.getByLabel("Strategy name").fill("Multi-Asset Trend Final");
  await page.getByRole("button", { name: "Save the new name" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Multi-Asset Trend Final" })).toBeVisible();

  await page
    .getByRole("navigation", { name: "Steps to paper" })
    .getByRole("button", { name: /^Write it down/ })
    .click();
  await page
    .getByLabel("Hypothesis")
    .fill("Macro trend persistence across diversified multi-asset ETFs captures regime moves.");
  await page.getByLabel("Deepest fall you accept").fill("0.2");
  await page.getByRole("button", { name: "Lock it for version 1" }).click();
  await page.getByRole("button", { name: "Lock it", exact: true }).click();
  await expect(page.getByText(/Nobody can change it, so the test stays honest/i)).toBeVisible();

  // Exclude only Chromium's built-in 403 network log caused by the intentional
  // `403 step_up_required` probe that triggers the Step-Up modal; CSP/runtime errors fail.
  const unexpectedConsoleErrors = consoleErrors.filter((msg) => !msg.includes("status of 403 (Forbidden)"));
  expect(unexpectedConsoleErrors).toEqual([]);
  expect(thirdPartyRequests).toEqual([]);
});

test("enforces ADR-037 read-only Kill Switch for research-only superuser with zero CSP errors (R14)", async ({
  page,
}) => {
  const { consoleErrors, thirdPartyRequests } = attachStrictMonitors(page);

  await page.addInitScript((tok) => {
    window.localStorage.setItem("rj_access_token", tok);
  }, makeFakeJwt("super-1"));

  await page.route("**/api/auth/me", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(MOCK_RESEARCH) }),
  );
  await page.route("**/api/quant/nav", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ account: [], deployments: [] }),
    }),
  );
  await page.route("**/api/quant/alerts?*", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ alerts: [], open_count: 0 }),
    }),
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
          updated_at: "2026-12-19T14:00:00Z",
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

  await page.goto("/quant/");
  await expect(page.getByRole("heading", { level: 1, name: /waiting for you/i })).toBeVisible();
  await expect(page.getByText("Off, trading allowed")).toBeVisible();
  await expect(page.getByRole("button", { name: "Stop all trading" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Allow trading again" })).toHaveCount(0);

  expect(consoleErrors).toEqual([]);
  expect(thirdPartyRequests).toEqual([]);
});
