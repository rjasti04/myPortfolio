import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "@/App";
import { AUTH_TOKEN_KEY } from "@/api/auth";
import { categoryForLimitKey, PORTFOLIO_LIMIT_CATEGORIES, validatePortfolioLimitRow } from "@/lib/portfolio-limits";
import {
  jsonResponse,
  makeAdminUser,
  makeAlertOut,
  makeAlertsOut,
  makeBudgetsOut,
  makeCatalog,
  makeDataHealthOut,
  makeExposureOut,
  makeFillsOut,
  makeGlobalLimits,
  makeJwt,
  makeNavOut,
  makeOrdersOut,
  makeOverview,
  makePortfolioLimitsOut,
  makeResearchUser,
  makeRiskEventsOut,
  makeTicker,
} from "./fixtures";

const drawn = vi.hoisted(() => [] as Array<Record<string, unknown>>);

// jsdom has no canvas. A test that turns one on gets the options each chart would draw.
vi.mock("@/components/charts/echarts-core", async (original) => ({
  ...(await original<typeof import("@/components/charts/echarts-core")>()),
  echarts: {
    init: () => ({
      setOption: (option: Record<string, unknown>) => void drawn.push(option),
      resize: () => {},
      dispose: () => {},
      getDataURL: () => "",
    }),
  },
}));

describe("Quant PR 4 Paper Trading, Risk & Limits, Data & Instruments, and Alerts (R21–R24)", () => {
  beforeEach(() => {
    window.localStorage.clear();
    window.localStorage.setItem(AUTH_TOKEN_KEY, makeJwt("admin-1"));
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("enforces exact directional, tightening-only, and soft-vs-hard rules across all 25 C2 limits (R22)", () => {
    const all25 = makePortfolioLimitsOut().limits;
    expect(all25).toHaveLength(25);

    const validCategories = new Set(PORTFOLIO_LIMIT_CATEGORIES.map((c) => c.id));
    for (const row of all25) {
      expect(validCategories.has(categoryForLimitKey(row.limit_key))).toBe(true);
    }

    const gross = all25.find((r) => r.limit_key === "gross_exposure")!;
    // Tightening max limit down passes
    expect(validatePortfolioLimitRow(gross, "0.85", "0.95").error).toBeNull();
    // Zero refused on max
    expect(validatePortfolioLimitRow(gross, "0", "0.95").error).toMatch(/must be above 0/i);
    // Looser than baseline default refused
    expect(validatePortfolioLimitRow(gross, "0.95", "1.10").error).toMatch(/cannot be looser than 1\./i);
    // Soft looser than hard refused on max
    expect(validatePortfolioLimitRow(gross, "0.95", "0.90").error).toMatch(/the soft limit must be stricter/i);
    // Clearing required baseline default refused
    expect(validatePortfolioLimitRow(gross, "", "1.00").error).toMatch(/cannot be switched off/i);

    const intradayKill = all25.find((r) => r.limit_key === "account_intraday_kill")!;
    // Blank soft allowed when default_soft is null; tightened hard closer to zero passes
    expect(validatePortfolioLimitRow(intradayKill, "", "-0.05").error).toBeNull();
    // Optional tightened soft closer to zero than hard passes
    expect(validatePortfolioLimitRow(intradayKill, "-0.03", "-0.05").error).toBeNull();
    // Zero or positive refused on loss trigger
    expect(validatePortfolioLimitRow(intradayKill, "", "0").error).toMatch(/must be below 0/i);
    expect(validatePortfolioLimitRow(intradayKill, "", "0.05").error).toMatch(/must be below 0/i);
    // Looser than baseline default (-0.07) refused
    expect(validatePortfolioLimitRow(intradayKill, "", "-0.09").error).toMatch(/cannot be looser than -0\.07\./i);
    // Soft looser than hard on loss (-0.06 < -0.05) refused
    expect(validatePortfolioLimitRow(intradayKill, "-0.06", "-0.05").error).toMatch(/the soft limit must be stricter/i);
  });

  it("renders Paper Trading account equity/drawdown, netted exposure, positions, orders, fills, and deployment NAV (R21)", async () => {
    const user = userEvent.setup();
    window.history.replaceState({}, "", "/paper");

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("/auth/me")) return jsonResponse(makeAdminUser());
      if (url.endsWith("/quant/overview")) return jsonResponse(makeOverview());
      if (url.endsWith("/quant/nav")) return jsonResponse(makeNavOut());
      if (url.endsWith("/quant/exposure")) return jsonResponse(makeExposureOut());
      if (url.endsWith("/quant/orders")) return jsonResponse(makeOrdersOut());
      if (url.endsWith("/quant/fills")) return jsonResponse(makeFillsOut());
      return jsonResponse({}, 404);
    });

    render(<App basename="/" />);

    expect(await screen.findByRole("heading", { level: 1, name: "Paper book" })).toBeInTheDocument();
    expect(screen.getByText(/No real money is involved/i)).toBeInTheDocument();
    expect(screen.getAllByText("$102,450").length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText("Account value and cash", { selector: "figcaption" })).toBeInTheDocument();
    expect(screen.getByText("Drawdown", { selector: "figcaption" })).toBeInTheDocument();

    await user.click(screen.getByRole("tab", { name: /^Holdings/ }));
    expect(screen.getByText("What the account holds")).toBeInTheDocument();
    expect(screen.getByText("Which strategy owns what")).toBeInTheDocument();
    expect(screen.getAllByText("SPY").length).toBeGreaterThanOrEqual(2);
    // R4: Numeric cells configured with meta.align === "right" apply .q-num and text-right
    const costCell = screen.getAllByText("$15,050.10")[0]!.closest("td");
    expect(costCell).toHaveClass("q-num", "text-right");

    await user.click(screen.getByRole("tab", { name: /^Orders/ }));
    expect(screen.getByText("Rebalance")).toBeInTheDocument();
    expect(screen.getAllByText("Filled").length).toBeGreaterThanOrEqual(2);

    await user.click(screen.getByRole("tab", { name: /^Fills/ }));
    expect(screen.getByText("Alpaca paper")).toBeInTheDocument();
    expect(screen.getByText("Another strategy")).toBeInTheDocument();
    expect(screen.getByText(/Slippage is not shown/i)).toBeInTheDocument();

    await user.click(screen.getByRole("tab", { name: /^By strategy/ }));
    expect(screen.getByText("Multi-Asset Trend Core", { selector: "figcaption" })).toBeInTheDocument();
  });

  it("gives account value its own axis and still charts and tables cash (R12)", async () => {
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({} as never);
    drawn.length = 0;
    const nav = makeNavOut();
    window.history.replaceState({}, "", "/paper");
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("/auth/me")) return jsonResponse(makeAdminUser());
      if (url.endsWith("/quant/overview")) return jsonResponse(makeOverview());
      if (url.endsWith("/quant/nav")) return jsonResponse(nav);
      if (url.endsWith("/quant/exposure")) return jsonResponse(makeExposureOut());
      if (url.endsWith("/quant/orders")) return jsonResponse(makeOrdersOut());
      if (url.endsWith("/quant/fills")) return jsonResponse(makeFillsOut());
      return jsonResponse({}, 404);
    });

    render(<App basename="/" />);
    const figure = (await screen.findByText("Account value and cash", { selector: "figcaption" })).closest("figure")!;

    type Line = { name: string; yAxisIndex: number; data: unknown[] };
    const option = drawn.find((o) => (o.series as Line[]).some((line) => line.name === "Cash"))!;
    const [value, cash] = option.series as Line[];
    expect(option.series).toHaveLength(2);
    expect(option.yAxis).toHaveLength(2);
    expect(option.grid).toHaveLength(2);
    expect(value!.yAxisIndex).not.toBe(cash!.yAxisIndex);
    expect(value!.data).toEqual(nav.account.map((point) => point.equity));
    expect(cash!.data).toEqual(nav.account.map((point) => point.cash));

    const table = within(figure).getByRole("table", { hidden: true });
    expect(within(table).getByRole("columnheader", { name: "Cash", hidden: true })).toBeInTheDocument();
    expect(within(table).getAllByRole("row", { hidden: true })).toHaveLength(nav.account.length + 1);
  });

  it("validates and saves Account Limits, 25-row C2 Portfolio Matrix, Budgets (with Step-Up), and shows Risk Events (R22)", async () => {
    const user = userEvent.setup();
    window.history.replaceState({}, "", "/risk");

    let portfolioAttempts = 0;
    const savedPortfolioPayloads: unknown[] = [];
    const savedBudgetPayloads: unknown[] = [];
    const portfolioState = makePortfolioLimitsOut();
    const budgetsState = makeBudgetsOut();

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.endsWith("/auth/me")) return jsonResponse(makeAdminUser());
      if (url.endsWith("/quant/overview")) return jsonResponse(makeOverview());
      if (url.endsWith("/quant/limits") && (!init?.method || init.method === "GET")) {
        return jsonResponse(makeGlobalLimits());
      }
      if (url.endsWith("/quant/portfolio-limits") && (!init?.method || init.method === "GET")) {
        return jsonResponse(portfolioState);
      }
      if (url.endsWith("/quant/portfolio-limits") && init?.method === "PUT") {
        portfolioAttempts += 1;
        const body = JSON.parse(String(init.body));
        savedPortfolioPayloads.push(body);
        if (portfolioAttempts === 1) {
          return jsonResponse({ detail: "step_up_required" }, 403);
        }
        return jsonResponse(portfolioState);
      }
      if (url.endsWith("/quant/step-up") && init?.method === "POST") {
        return jsonResponse({ expires_at: "2026-12-19T16:15:00Z" });
      }
      if (url.endsWith("/quant/budgets") && (!init?.method || init.method === "GET")) {
        return jsonResponse(budgetsState);
      }
      if (url.endsWith("/quant/budgets") && init?.method === "PUT") {
        savedBudgetPayloads.push(JSON.parse(String(init.body)));
        return jsonResponse(budgetsState);
      }
      if (url.includes("/quant/risk-events")) return jsonResponse(makeRiskEventsOut());
      return jsonResponse({}, 404);
    });

    render(<App basename="/" />);

    expect(await screen.findByRole("heading", { level: 1, name: "Limits" })).toBeInTheDocument();

    // 1. Account Limits client guard (max_order > max_daily)
    const orderInput = screen.getByLabelText("Largest single order ($)");
    await user.clear(orderInput);
    await user.type(orderInput, "999999");
    await user.click(screen.getByRole("button", { name: "Save account limits" }));
    expect(
      await screen.findByText(/The largest single order cannot be above the most to trade in a day/i),
    ).toBeInTheDocument();

    // 2. 25-row C2 Portfolio Matrix: catch directional error, then tighten + Step-Up save
    await user.click(screen.getByRole("tab", { name: "Portfolio limits (25)" }));
    const grossSoft = screen.getByLabelText("Everything held (soft)");
    await user.clear(grossSoft);
    await user.type(grossSoft, "1.25");
    await user.click(screen.getByRole("button", { name: /Save portfolio limits/i }));
    expect(await screen.findAllByText(/cannot be looser than/i)).not.toHaveLength(0);

    await user.clear(grossSoft);
    await user.type(grossSoft, "0.85");
    await user.click(screen.getByRole("button", { name: /Save portfolio limits \(1\)/i }));

    // Step-Up prompt fires on 403 step_up_required and retries once
    expect(await screen.findByRole("heading", { name: "Confirm it is you" })).toBeInTheDocument();
    await user.type(screen.getByLabelText("Password"), "owner-pw");
    await user.type(screen.getByLabelText("6-digit authenticator code"), "123456");
    await user.click(screen.getByRole("button", { name: "Confirm" }));

    await waitFor(() => expect(portfolioAttempts).toBe(2));
    expect(savedPortfolioPayloads[1]).toEqual({
      limits: [{ limit_key: "gross_exposure", soft: 0.85, hard: 1.0 }],
    });

    // 3. Risk Budgets tab
    await user.click(screen.getByRole("tab", { name: "Risk budgets (2)" }));
    const trendVol = screen.getByLabelText("Yearly volatility", {
      selector: "#budget-vol-11111111-1111-1111-1111-111111111111",
    });
    await user.clear(trendVol);
    await user.type(trendVol, "0.05");
    await user.click(screen.getByRole("button", { name: "Save risk budgets" }));
    await waitFor(() => expect(savedBudgetPayloads).toHaveLength(1));
    expect(savedBudgetPayloads[0]).toEqual({
      budgets: [
        {
          deployment_id: "11111111-1111-1111-1111-111111111111",
          budget_vol: 0.05,
          cluster_override: "trend_core",
        },
      ],
    });

    // 4. Risk Events 200-row ledger tab -> R16 resolves deployment_id to deployment name
    await user.click(screen.getByRole("tab", { name: "What was hit (2)" }));
    expect(screen.getByText("Ex ante volatility soft")).toBeInTheDocument();
    expect(screen.getByText("Multi-Asset Trend Core")).toBeInTheDocument();
    expect(screen.getByText("Broker positions matched internal ledger")).toBeInTheDocument();
  });

  it("keeps Risk & Limits and Alerts strictly read-only for ADR-037 research superusers (R22, R24)", async () => {
    window.localStorage.setItem(AUTH_TOKEN_KEY, makeJwt("super-1"));
    window.history.replaceState({}, "", "/risk");

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("/auth/me")) return jsonResponse(makeResearchUser());
      if (url.endsWith("/quant/overview")) return jsonResponse(makeOverview());
      if (url.endsWith("/quant/limits")) return jsonResponse(makeGlobalLimits());
      if (url.endsWith("/quant/portfolio-limits")) return jsonResponse(makePortfolioLimitsOut());
      if (url.endsWith("/quant/budgets")) return jsonResponse(makeBudgetsOut());
      if (url.includes("/quant/risk-events")) return jsonResponse(makeRiskEventsOut());
      if (url.includes("/quant/alerts")) return jsonResponse(makeAlertsOut());
      return jsonResponse({}, 404);
    });

    const user = userEvent.setup();
    render(<App basename="/" />);

    expect(await screen.findByText(/You can read them, not change them/i)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Save account limits/i })).not.toBeInTheDocument();
    expect(screen.getByText("Money all strategies may use")).toBeInTheDocument();
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /open alerts/i }));
    expect(await screen.findByText(/You can read alerts\. The site owner marks them as seen/i)).toBeInTheDocument();
    expect(screen.getByText("Paper position drift detected")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Mark as seen/i })).not.toBeInTheDocument();
  });

  it("renders Data & Instruments telemetry, snapshot issues, and live Instrument Reference Explorer via ?q= (R23)", async () => {
    const user = userEvent.setup();
    window.history.replaceState({}, "", "/data?q=SPY");

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("/auth/me")) return jsonResponse(makeAdminUser());
      if (url.endsWith("/quant/overview")) return jsonResponse(makeOverview());
      if (url.endsWith("/quant/data/health")) {
        const base = makeDataHealthOut();
        return jsonResponse({
          ...base,
          latest: {
            ...base.latest!,
            tickers: { "991234": "EWJ" },
            issues: [{ code: "stale_price", permaticker: 991234, count: 2 }],
          },
        });
      }
      if (url.endsWith("/quant/catalog")) return jsonResponse(makeCatalog());
      if (url.includes("/quant/tickers/search")) {
        return jsonResponse({
          query: "SPY",
          template: null,
          as_of: "2026-12-18",
          results: [
            makeTicker({
              ticker: "SPY",
              issues: [
                {
                  code: "cash_like",
                  level: "warn",
                  ticker: "SPY",
                  message: "Cash-like instrument warning",
                },
              ],
            }),
          ],
        });
      }
      return jsonResponse({}, 404);
    });

    render(<App basename="/" />);

    expect(await screen.findByRole("heading", { level: 1, name: "Data" })).toBeInTheDocument();
    expect(screen.getByText("quant-worker-ec2-1")).toBeInTheDocument();
    expect(screen.getByText("6,412")).toBeInTheDocument();
    expect(screen.getByText("Problems found (1)")).toBeInTheDocument();
    // R16: SnapshotOut.issues resolves permaticker 991234 via SnapshotOut.tickers to "EWJ"
    await user.click(screen.getByText("Problems found (1)"));
    expect(screen.getByRole("button", { name: "EWJ" })).toBeInTheDocument();

    // Auto-populated ?q=SPY query resolves and renders Sharadar/Alpaca telemetry
    expect(await screen.findByText("Tradable, in fractions too")).toBeInTheDocument();
    expect(screen.getByText(/Take care:/)).toBeInTheDocument();

    // Clearing search reveals R16 1-click starter ticker chips after 250ms debounce
    const searchBox = screen.getByLabelText("Ticker");
    await user.clear(searchBox);
    expect(await screen.findByRole("button", { name: "SPY" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "QQQ" })).toBeInTheDocument();

    // Client query pattern check prevents sending illegal characters
    await user.type(searchBox, "BAD QUERY!");
    expect(screen.getByText(/Use only letters, digits, dots and hyphens/i)).toBeInTheDocument();
  });

  it("filters Open/All and P1–P3 alerts, keeps XSS details inert, and decrements live count on Admin Acknowledge (R24)", async () => {
    const user = userEvent.setup();
    window.history.replaceState({}, "", "/alerts");

    const xssTitle = 'Drift <script>alert("xss")</script>';
    let openAlerts = [
      makeAlertOut({ id: "alert-p1", severity: "P1", title: xssTitle }),
      makeAlertOut({ id: "alert-p2", severity: "P2", title: "Ingest delay" }),
    ];
    const ackPayloads: unknown[] = [];

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.endsWith("/auth/me")) return jsonResponse(makeAdminUser());
      if (url.endsWith("/quant/overview")) {
        return jsonResponse(
          makeOverview({
            open_alerts: openAlerts.filter((a) => !a.acknowledged_at).length,
            open_p1_alerts: openAlerts.filter((a) => !a.acknowledged_at && a.severity === "P1").length,
          }),
        );
      }
      if (url.includes("/quant/alerts?state=open")) {
        const list = openAlerts.filter((a) => !a.acknowledged_at);
        return jsonResponse({ alerts: list, open_count: list.length });
      }
      if (url.includes("/quant/alerts?state=all")) {
        return jsonResponse({
          alerts: openAlerts,
          open_count: openAlerts.filter((a) => !a.acknowledged_at).length,
        });
      }
      if (url.endsWith("/quant/alerts/alert-p1/ack") && init?.method === "POST") {
        const body = JSON.parse(String(init.body));
        ackPayloads.push(body);
        const updated = {
          ...openAlerts[0]!,
          acknowledged_at: "2026-12-19T17:10:00Z",
          note: body.note ?? null,
        };
        openAlerts = [updated, openAlerts[1]!];
        return jsonResponse(updated);
      }
      return jsonResponse({}, 404);
    });

    const { container } = render(<App basename="/" />);

    expect(await screen.findByText(xssTitle)).toBeInTheDocument();
    expect(container.querySelector("script")).toBeNull();
    expect(screen.getByRole("button", { name: "Open 2" })).toBeInTheDocument();

    // Filter to P1 only
    await user.click(screen.getByRole("button", { name: "Act now (P1)" }));
    expect(screen.getByText(xssTitle)).toBeInTheDocument();
    expect(screen.queryByText("Ingest delay")).not.toBeInTheDocument();

    // Acknowledge P1 alert with note -> live count drops from 2 -> 1
    await user.type(screen.getByLabelText("Note (optional)"), "Verified broker fill.");
    await user.click(screen.getByRole("button", { name: `Mark as seen: ${xssTitle}` }));

    await waitFor(() => expect(screen.getByRole("button", { name: "Open 1" })).toBeInTheDocument());
    expect(ackPayloads).toEqual([{ note: "Verified broker fill." }]);

    // Switch to All -> acknowledged note is displayed cleanly
    await user.click(screen.getByRole("button", { name: "All" }));
    expect(await screen.findByText(/Verified broker fill\./)).toBeInTheDocument();
  });
});
