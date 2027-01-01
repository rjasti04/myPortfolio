import { expect, test, type Page } from "@playwright/test";

const MOCK_ADMIN = {
  id: "admin-1",
  email: "owner@rjasti.com",
  username: "rajeev",
  role: "admin",
  permissions: ["owner_analytics", "client_errors", "visitor_ips", "hunter", "quant"],
  is_totp_enabled: true,
};

const MOCK_RESEARCHER = {
  id: "super-1",
  email: "research@rjasti.com",
  username: "researcher",
  role: "superuser",
  permissions: ["quant"],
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
  open_alerts: 1,
  open_p1_alerts: 0,
  recent_risk_events: [],
  heartbeat: {
    worker_id: "quant-worker-1",
    beat_at: "2026-12-19T14:55:00Z",
    age_seconds: 25,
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

function makeFakeJwt(sub = "admin-1") {
  const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
  const payload = Buffer.from(JSON.stringify({ sub, exp: 4102444800 })).toString("base64url");
  return `${header}.${payload}.sig`;
}

function attachNetworkAndErrorGuards(page: Page) {
  const errors: string[] = [];
  const thirdParty: string[] = [];
  page.on("console", (msg) => {
    if (msg.type() === "error") errors.push(msg.text());
  });
  page.on("pageerror", (err) => errors.push(err.message));
  page.on("request", (req) => {
    const url = new URL(req.url());
    if (url.hostname !== "127.0.0.1" && url.hostname !== "localhost") {
      thirdParty.push(req.url());
    }
  });
  return { errors, thirdParty };
}

const board = (page: Page) => page.getByRole("region", { name: "From an idea to paper trading, calling at" });

for (const theme of ["dark", "light"]) {
  test(`the sign-in page fits every width, the board beside the form from 1100px, in ${theme} (R16)`, async ({
    page,
  }) => {
    const { errors, thirdParty } = attachNetworkAndErrorGuards(page);
    await page.addInitScript((name) => window.localStorage.setItem("quant_theme", name), theme);
    await page.goto("/quant/");
    await expect(page.locator("html")).toHaveAttribute("data-quant-theme", theme);
    const form = page.locator("form");
    for (const width of [320, 390, 768, 1024, 1100, 1440]) {
      await page.setViewportSize({ width, height: 844 });
      await expect(page.getByText("Paper trading only")).toBeInViewport({ ratio: 1 });
      await expect(page.getByRole("link", { name: "Back to rjasti.com" })).toHaveCount(1);
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
        `${width}px`,
      ).toBeLessThanOrEqual(0);
      // Nothing on the board is cut off or runs into the next column.
      expect(
        await board(page)
          .locator("li > span")
          .evaluateAll((cells) =>
            cells.filter((cell) => cell.scrollWidth > cell.clientWidth).map((c) => c.textContent),
          ),
        `${width}px`,
      ).toEqual([]);
      const [boardBox, formBox] = [await board(page).boundingBox(), await form.boundingBox()];
      if (!boardBox || !formBox) throw new Error("the board and the form are both on the page");
      if (width >= 1100) expect(boardBox.x + boardBox.width).toBeLessThanOrEqual(formBox.x);
      else expect(formBox.y + formBox.height).toBeLessThanOrEqual(boardBox.y);
    }
    expect(errors).toEqual([]);
    expect(thirdParty).toEqual([]);
  });
}

test("completes Password + 2FA login with zero CSP/console errors and zero third-party requests", async ({ page }) => {
  const { errors, thirdParty } = attachNetworkAndErrorGuards(page);

  await page.route("**/api/auth/login", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ requires_2fa: true, pre_auth_token: "pre-tok" }),
    }),
  );
  await page.route("**/api/auth/2fa/verify", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ access_token: makeFakeJwt(), refresh_token: "ref-1" }),
    }),
  );
  await page.route("**/api/auth/me", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(MOCK_ADMIN),
    }),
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
      body: JSON.stringify(MOCK_OVERVIEW),
    }),
  );

  await page.goto("/quant/");
  await expect(page.getByRole("heading", { name: "Sign in to Quant" })).toBeVisible();
  // R1: no masthead yet, but the departure board, the paper plate and the theme toggle
  await expect(page.locator("header")).toHaveCount(0);
  await expect(board(page)).toBeVisible();
  await expect(page.getByText("Paper trading only")).toBeVisible();
  await expect(page.getByRole("button", { name: /Theme:/i })).toBeVisible();

  await page.getByLabel("Email or username").fill("owner@rjasti.com");
  await page.getByLabel("Password").fill("test-password");
  await page.getByRole("button", { name: "Sign in" }).click();

  await expect(page.getByRole("heading", { name: "One more check" })).toBeVisible();
  await page.getByLabel("Authenticator or recovery code").fill("123456");
  await page.getByRole("button", { name: "Check the code" }).click();

  await expect(page.getByRole("heading", { level: 1, name: /waiting for you/i })).toBeVisible();
  await expect(page.getByText("Multi-Asset Trend Core")).toBeVisible();
  expect(errors).toEqual([]);
  expect(thirdParty).toEqual([]);
});

test("renders neutral unavailable gate on 404 (QUANT_ENABLED=false)", async ({ page }) => {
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
      status: 404,
      contentType: "application/json",
      body: JSON.stringify({ detail: "not_found" }),
    }),
  );

  await page.goto("/quant/");
  await expect(page.getByRole("heading", { name: "Quant is not available" })).toBeVisible();
  await expect(page.locator("header")).toHaveCount(0);
  await expect(board(page)).toBeVisible();
  await expect(page.getByRole("heading", { level: 1, name: /waiting for you/i })).toHaveCount(0);
});

test("shows ADR-037 Research access banner for Quant superuser", async ({ page }) => {
  await page.addInitScript((tok) => {
    window.localStorage.setItem("rj_access_token", tok);
  }, makeFakeJwt("super-1"));

  await page.route("**/api/auth/me", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(MOCK_RESEARCHER),
    }),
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
      body: JSON.stringify(MOCK_OVERVIEW),
    }),
  );

  await page.goto("/quant/");
  await expect(page.getByText("You have research access")).toBeVisible();
});
