import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "@/App";
import { AUTH_TOKEN_KEY } from "@/api/auth";
import {
  jsonResponse,
  makeAdminUser,
  makeBacktestOut,
  makeBacktestSummary,
  makeCatalog,
  makeDataHealthOut,
  makeDeploymentSummary,
  makeJwt,
  makeOverview,
  makeTicker,
} from "./fixtures";

const XSS = "<img src=x onerror=alert(1)>";

describe("Quant AppShell, Command Palette & XSS inertness (R5, R12)", () => {
  beforeEach(() => {
    window.localStorage.clear();
    window.localStorage.setItem(AUTH_TOKEN_KEY, makeJwt());
    window.history.replaceState({}, "", "/");
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("renders hostile deployment names strictly as inert text and exposes Paper trading only badge", async () => {
    const overview = makeOverview({
      deployments: [makeDeploymentSummary({ name: XSS })],
    });

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("/auth/me")) return jsonResponse(makeAdminUser());
      if (url.endsWith("/quant/overview")) return jsonResponse(overview);
      return jsonResponse({}, 404);
    });

    const { container } = render(<App basename="/" />);

    expect(await screen.findByText(XSS)).toBeInTheDocument();
    expect(screen.getByText("Paper trading only")).toBeInTheDocument();
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("script")).toBeNull();
  });

  it("opens Command Palette via Ctrl+K, searches backtest runs and live tickers, and navigates cleanly", async () => {
    const user = userEvent.setup();
    const overview = makeOverview();
    const run = makeBacktestSummary({
      id: "99999999-aaaa-bbbb-cccc-dddddddddddd",
      deployment_name: "Multi-Asset Trend Core",
    });
    const runDetail = makeBacktestOut({
      id: run.id,
      deployment_name: run.deployment_name,
    });

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("/auth/me")) return jsonResponse(makeAdminUser());
      if (url.endsWith("/quant/overview")) return jsonResponse(overview);
      if (url.endsWith("/quant/catalog")) return jsonResponse(makeCatalog());
      if (url.endsWith("/quant/data/health")) return jsonResponse(makeDataHealthOut());
      if (url.includes("/quant/backtests?limit=")) return jsonResponse({ runs: [run] });
      if (url.endsWith(`/quant/backtests/${run.id}`)) return jsonResponse(runDetail);
      if (url.includes("/quant/tickers/search")) {
        return jsonResponse({
          query: "SPY",
          template: null,
          as_of: "2026-12-18",
          results: [makeTicker()],
        });
      }
      return jsonResponse({}, 404);
    });

    render(<App basename="/" />);
    expect(await screen.findByRole("heading", { name: "Desk Overview" })).toBeInTheDocument();

    // Open with Ctrl+K shortcut and jump to a backtest run
    await user.keyboard("{Control>}k{/Control}");
    const searchInput = await screen.findByLabelText(
      "Search commands, deployments, runs, and tickers"
    );
    await user.type(searchInput, "99999999");

    const runBtn = await screen.findByRole("button", { name: /99999999/i });
    await user.click(runBtn);
    expect(
      await screen.findByRole("heading", { level: 1, name: /Multi-Asset Trend Core · v2/i })
    ).toBeInTheDocument();

    // Re-open with button, search live ticker, and navigate to Data & Instruments
    await user.click(screen.getByRole("button", { name: "Open quick jump command palette" }));
    const tickerInput = await screen.findByLabelText(
      "Search commands, deployments, runs, and tickers"
    );
    await user.type(tickerInput, "SPY");

    expect(await screen.findByText("SPY")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /SPY/i }));
    expect(
      await screen.findByRole("heading", { level: 1, name: "Data & Instruments" })
    ).toBeInTheDocument();
  });

  it("opens Job Tracker popover and Account Menu with role badge and product links", async () => {
    const user = userEvent.setup();
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("/auth/me")) return jsonResponse(makeAdminUser());
      if (url.endsWith("/quant/overview")) return jsonResponse(makeOverview());
      return jsonResponse({}, 404);
    });

    render(<App basename="/" />);
    expect(await screen.findByRole("heading", { name: "Desk Overview" })).toBeInTheDocument();

    // Job Tracker popover
    await user.click(screen.getByRole("button", { name: /Jobs/i }));
    expect(await screen.findByText("Background jobs")).toBeInTheDocument();
    expect(
      screen.getByText(/No queued backtest or holdout jobs in this session/i)
    ).toBeInTheDocument();

    // Account Menu links
    await user.click(screen.getByRole("button", { name: /Account menu for rajeev/i }));
    expect(await screen.findByRole("menuitem", { name: /Admin Panel/i })).toHaveAttribute(
      "href",
      "/admin"
    );
    expect(screen.getByRole("menuitem", { name: /Hunter/i })).toHaveAttribute("href", "/hunter");
    expect(screen.getByRole("menuitem", { name: /Back to portfolio/i })).toHaveAttribute("href", "/");
  });
});
