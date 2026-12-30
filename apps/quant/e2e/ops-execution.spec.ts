import { expect, test, type Page } from "@playwright/test";

function makeFakeJwt(sub = "admin-1") {
  const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
  const payload = Buffer.from(JSON.stringify({ sub, exp: 4102444800 })).toString("base64url");
  return `${header}.${payload}.sig`;
}

function attachStrictMonitors(page: Page, allowExpectedStepUp403 = false) {
  const consoleErrors: string[] = [];
  const thirdPartyRequests: string[] = [];

  page.on("console", (msg) => {
    if (msg.type() === "error") {
      const text = msg.text();
      if (allowExpectedStepUp403 && text.includes("status of 403 (Forbidden)")) return;
      consoleErrors.push(text);
    }
  });
  page.on("pageerror", (err) => consoleErrors.push(String(err)));
  page.on("request", (req) => {
    const url = req.url();
    if (!url.startsWith("http://127.0.0.1:4173") && !url.startsWith("data:") && !url.startsWith("blob:")) {
      thirdPartyRequests.push(url);
    }
  });

  return { consoleErrors, thirdPartyRequests };
}

const PORTFOLIO_LIMITS_25 = [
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
].map(([limit_key, default_soft, default_hard, direction]) => ({
  limit_key,
  direction,
  soft: default_soft,
  hard: default_hard,
  default_soft,
  default_hard,
  is_default: true,
  updated_at: null,
}));

test("drives Paper Trading charts, 25-row Risk Matrix (Step-Up), Data Explorer, and Alerts Acknowledge with zero CSP/3P errors (R21–R24)", async ({
  page,
}) => {
  const { consoleErrors, thirdPartyRequests } = attachStrictMonitors(page, true);
  let portfolioSaveCalls = 0;
  let openAlertsCount = 1;
  let alertAcked = false;

  await page.addInitScript((tok) => {
    window.localStorage.setItem("rj_access_token", tok);
  }, makeFakeJwt("admin-1"));

  await page.route("**/api/auth/me", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        id: "admin-1",
        email: "owner@rjasti.com",
        username: "rajeev",
        role: "admin",
        permissions: ["owner_analytics", "client_errors", "visitor_ips", "hunter", "quant"],
        is_totp_enabled: true,
      }),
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
          updated_at: null,
        },
        paper_trading_enabled: true,
        global_limits: {
          total_capital_cap: 100000,
          max_order_notional: 10000,
          max_daily_notional: 25000,
          max_active_deployments: 5,
          account_vol_target: 0.1,
          updated_at: "2026-12-18T10:00:00Z",
        },
        allocated_total: 25000,
        active_deployments: 1,
        deployments: [],
        equity: 102450,
        equity_date: "2026-12-18",
        traded_today: 5948,
        open_alerts: openAlertsCount,
        open_p1_alerts: openAlertsCount,
        recent_risk_events: [],
        heartbeat: {
          worker_id: "quant-worker-1",
          beat_at: "2026-12-19T15:59:30Z",
          age_seconds: 30,
          current_job_id: null,
          code_version: "a769824",
        },
        latest_snapshot: {
          id: "snap-1",
          kind: "daily",
          session_date: "2026-12-18",
          status: "passed",
          issue_count: 0,
          row_counts: { SEP: 4120 },
          issues: null,
          created_at: "2026-12-18T22:05:00Z",
        },
      }),
    }),
  );

  await page.route("**/api/quant/nav", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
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
      }),
    }),
  );

  await page.route("**/api/quant/exposure", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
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
        ],
        by_ticker: [{ permaticker: 199059, symbol: "SPY", quantity: 25.5, cost_basis: 15050.1, deployments: 1 }],
      }),
    }),
  );

  await page.route("**/api/quant/orders", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        orders: [
          {
            id: "ord-1",
            cycle_id: "cyc-1",
            client_order_id: "c-1",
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
      }),
    }),
  );

  await page.route("**/api/quant/fills", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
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
        ],
      }),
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
          max_active_deployments: 5,
          account_vol_target: 0.1,
          updated_at: "2026-12-18T10:00:00Z",
        },
        allocated_total: 25000,
        active_deployments: 1,
      }),
    }),
  );

  await page.route("**/api/quant/portfolio-limits", async (route) => {
    if (route.request().method() === "PUT") {
      portfolioSaveCalls += 1;
      if (portfolioSaveCalls === 1) {
        await route.fulfill({
          status: 403,
          contentType: "application/json",
          body: JSON.stringify({ detail: "step_up_required" }),
        });
        return;
      }
    }
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ limits: PORTFOLIO_LIMITS_25 }),
    });
  });

  await page.route("**/api/quant/step-up", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ expires_at: "2026-12-19T16:15:00Z" }),
    }),
  );

  await page.route("**/api/quant/budgets", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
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
        ],
      }),
    }),
  );

  await page.route("**/api/quant/risk-events**", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        events: [
          {
            id: "re-1",
            deployment_id: null,
            scope: "portfolio",
            kind: "ex_ante_vol_soft",
            action: "scale_down",
            detail: { vol: 0.11 },
            session_date: "2026-12-18",
            occurred_at: "2026-12-18T20:30:00Z",
            decision: "applied",
            decided_at: "2026-12-18T20:30:01Z",
          },
        ],
      }),
    }),
  );

  await page.route("**/api/quant/data/health", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        latest: {
          id: "snap-1",
          kind: "daily",
          session_date: "2026-12-18",
          status: "passed",
          issue_count: 0,
          row_counts: { SEP: 4120, SFP: 980 },
          issues: null,
          created_at: "2026-12-18T22:05:00Z",
        },
        snapshots: [
          {
            id: "snap-1",
            kind: "daily",
            session_date: "2026-12-18",
            status: "passed",
            issue_count: 0,
            row_counts: { SEP: 4120 },
            issues: null,
            created_at: "2026-12-18T22:05:00Z",
          },
        ],
        heartbeat: {
          worker_id: "quant-worker-1",
          beat_at: "2026-12-19T15:59:30Z",
          age_seconds: 30,
          current_job_id: null,
          code_version: "a769824",
        },
        instruments: { count: 6412, as_of: "2026-12-18" },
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
          gate_defaults: {},
          gate_directions: {},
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

  await page.route("**/api/quant/alerts?*", (route) => {
    const alert = {
      id: "alert-e2e-1",
      severity: "P1",
      kind: "reconciliation_mismatch",
      source: "worker",
      deployment_id: null,
      title: "Paper position drift detected",
      detail: { symbol: "SPY", delta: 1 },
      first_seen_at: "2026-12-19T14:00:00Z",
      last_seen_at: "2026-12-19T15:00:00Z",
      occurrences: 2,
      acknowledged_at: alertAcked ? "2026-12-19T17:15:00Z" : null,
      note: alertAcked ? "Reconciled after fill" : null,
    };
    const list = route.request().url().includes("state=open") ? (alertAcked ? [] : [alert]) : [alert];
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ alerts: list, open_count: openAlertsCount }),
    });
  });

  await page.route("**/api/quant/alerts/alert-e2e-1/ack", (route) => {
    alertAcked = true;
    openAlertsCount = 0;
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        id: "alert-e2e-1",
        severity: "P1",
        kind: "reconciliation_mismatch",
        source: "worker",
        deployment_id: null,
        title: "Paper position drift detected",
        detail: { symbol: "SPY", delta: 1 },
        first_seen_at: "2026-12-19T14:00:00Z",
        last_seen_at: "2026-12-19T15:00:00Z",
        occurrences: 2,
        acknowledged_at: "2026-12-19T17:15:00Z",
        note: "Reconciled after fill",
      }),
    });
  });

  // 1. Paper Trading -> live Account Equity & Drawdown canvases + Deployment NAV canvas
  await page.goto("/quant/paper");
  await expect(page.getByRole("heading", { level: 1, name: "Paper book" })).toBeVisible();
  await expect(page.locator("canvas")).toHaveCount(2);
  await page.getByRole("tab", { name: /^By strategy/ }).click();
  await expect(page.locator("canvas")).toHaveCount(1);

  // 2. Risk & Limits -> 25-row C2 Portfolio Matrix with Step-Up save
  await page.goto("/quant/risk");
  await expect(page.getByRole("heading", { level: 1, name: "Limits" })).toBeVisible();
  await page.getByRole("tab", { name: "Portfolio limits (25)" }).click();
  const grossSoft = page.getByLabel("Everything held (soft)");
  await grossSoft.fill("0.85");
  await page.getByRole("button", { name: /Save portfolio limits \(1\)/i }).click();
  await expect(page.getByRole("heading", { name: "Confirm it is you" })).toBeVisible();
  await page.getByLabel("Password").fill("owner-pw");
  await page.getByLabel("6-digit authenticator code").fill("123456");
  await page.getByRole("button", { name: "Confirm" }).click();
  await expect(page.getByText("Portfolio limits saved")).toBeVisible();

  // 3. Data & Instruments -> ?q=SPY auto-search
  await page.goto("/quant/data?q=SPY");
  await expect(page.getByRole("heading", { level: 1, name: "Data" })).toBeVisible();
  await expect(page.getByText("Tradable, in fractions too")).toBeVisible();

  // 4. Alerts -> Acknowledge decrements Open (1) -> Open (0)
  await page.goto("/quant/alerts");
  await expect(page.getByRole("button", { name: "Open 1" })).toBeVisible();
  await page.getByLabel("Note (optional)").fill("Reconciled after fill");
  await page.getByRole("button", { name: "Mark as seen: Paper position drift detected" }).click();
  await expect(page.getByRole("button", { name: "Open 0" })).toBeVisible();

  expect(consoleErrors).toEqual([]);
  expect(thirdPartyRequests).toEqual([]);
});

test("enforces ADR-037 read-only Risk & Alerts views for research-only superuser with zero CSP/console errors (R22, R24)", async ({
  page,
}) => {
  const { consoleErrors, thirdPartyRequests } = attachStrictMonitors(page, false);

  await page.addInitScript((tok) => {
    window.localStorage.setItem("rj_access_token", tok);
  }, makeFakeJwt("super-1"));

  await page.route("**/api/auth/me", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        id: "super-1",
        email: "researcher@rjasti.com",
        username: "researcher",
        role: "superuser",
        permissions: ["quant"],
        is_totp_enabled: true,
      }),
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
          updated_at: null,
        },
        paper_trading_enabled: false,
        global_limits: null,
        allocated_total: 0,
        active_deployments: 0,
        deployments: [],
        equity: null,
        equity_date: null,
        traded_today: 0,
        open_alerts: 1,
        open_p1_alerts: 1,
        recent_risk_events: [],
        heartbeat: null,
        latest_snapshot: null,
      }),
    }),
  );
  await page.route("**/api/quant/limits", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ limits: null, allocated_total: 0, active_deployments: 0 }),
    }),
  );
  await page.route("**/api/quant/portfolio-limits", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ limits: PORTFOLIO_LIMITS_25 }),
    }),
  );
  await page.route("**/api/quant/budgets", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ account_vol_target: null, budgets: [] }),
    }),
  );
  await page.route("**/api/quant/risk-events**", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ events: [] }) }),
  );
  await page.route("**/api/quant/alerts?*", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        alerts: [
          {
            id: "a-1",
            severity: "P1",
            kind: "heartbeat_stale",
            source: "api",
            deployment_id: null,
            title: "Worker heartbeat stale",
            detail: null,
            first_seen_at: "2026-12-19T14:00:00Z",
            last_seen_at: "2026-12-19T15:00:00Z",
            occurrences: 1,
            acknowledged_at: null,
            note: null,
          },
        ],
        open_count: 1,
      }),
    }),
  );

  await page.goto("/quant/risk");
  await expect(page.getByText(/You can read them, not change them/i)).toBeVisible();
  await expect(page.getByRole("button", { name: /Save account limits/i })).toHaveCount(0);

  await page.goto("/quant/alerts");
  await expect(page.getByText(/You can read alerts\. The site owner marks them as seen/i)).toBeVisible();
  await expect(page.getByRole("button", { name: /Mark as seen/i })).toHaveCount(0);

  expect(consoleErrors).toEqual([]);
  expect(thirdPartyRequests).toEqual([]);
});
