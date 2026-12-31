import { render, screen, waitFor, within } from "@testing-library/react";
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
  makeDeploymentOut,
  makeDeploymentSummary,
  makeGlobalLimits,
  makeJwt,
  makeOverview,
  makePresets,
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
    // The logo is a drawing beside the word, and the link keeps its own name.
    const home = screen.getByRole("link", { name: "Quant home" });
    expect(home).toHaveTextContent(/^Quant$/);
    expect(home.querySelector("svg")).toHaveAttribute("aria-hidden", "true");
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
    expect(await screen.findByRole("heading", { level: 1, name: /waiting for you/i })).toBeInTheDocument();

    // Open with Ctrl+K shortcut and jump to a backtest run via keyboard ArrowDown/Enter (R7)
    await user.keyboard("{Control>}k{/Control}");
    const searchInput = await screen.findByRole("combobox", {
      name: "Search pages, strategies, runs and tickers",
    });
    await user.type(searchInput, "99999999");

    const runOpt = await screen.findByRole("option", { name: /99999999/i });
    expect(runOpt).toHaveAttribute("aria-selected", "true");
    await user.keyboard("{Enter}");
    expect(
      await screen.findByRole("heading", { level: 1, name: "Multi-Asset Trend Core, version 2" }),
    ).toBeInTheDocument();

    // Re-open with button, search live ticker, use ArrowDown/ArrowUp, and navigate to Data
    await user.click(screen.getByRole("button", { name: "Open quick jump command palette" }));
    const tickerInput = await screen.findByRole("combobox", {
      name: "Search pages, strategies, runs and tickers",
    });
    await user.type(tickerInput, "SPY");

    expect(await screen.findByText("SPY")).toBeInTheDocument();
    await user.keyboard("{ArrowDown}{ArrowUp}");
    await user.click(screen.getByRole("option", { name: /SPY/i }));
    expect(await screen.findByRole("heading", { level: 1, name: "Data" })).toBeInTheDocument();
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
    expect(await screen.findByRole("heading", { level: 1, name: /waiting for you/i })).toBeInTheDocument();

    // Job Tracker popover
    await user.click(screen.getByRole("button", { name: /Jobs/i }));
    expect(await screen.findByText("Background jobs")).toBeInTheDocument();
    expect(screen.getByText(/Tests you start show up here/i)).toBeInTheDocument();

    // Account Menu links
    await user.click(screen.getByRole("button", { name: /Account menu for rajeev/i }));
    expect(await screen.findByRole("menuitem", { name: /Admin Panel/i })).toHaveAttribute("href", "/admin");
    expect(screen.getByRole("menuitem", { name: /Hunter/i })).toHaveAttribute("href", "/hunter");
    expect(screen.getByRole("menuitem", { name: /Back to portfolio/i })).toHaveAttribute("href", "/");
  });

  it("renders the masthead with six links, New strategy and the alert count, without a desktop sidebar", async () => {
    const overview = makeOverview({ open_alerts: 3, open_p1_alerts: 1 });
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("/auth/me")) return jsonResponse(makeAdminUser());
      if (url.endsWith("/quant/overview")) return jsonResponse(overview);
      return jsonResponse({}, 404);
    });

    const { container } = render(<App basename="/" />);
    expect(await screen.findByRole("heading", { level: 1, name: /waiting for you/i })).toBeInTheDocument();

    const header = container.querySelector("header")!;
    expect(header).not.toBeNull();
    expect(container.querySelector("aside[data-sidebar-mode]")).toBeNull();
    expect(within(header).getByRole("link", { name: "Quant home" })).toBeInTheDocument();
    expect(within(header).getByRole("button", { name: /3 open alerts/i })).toBeInTheDocument();
    expect(within(header).getByRole("button", { name: /New strategy/i })).toBeInTheDocument();

    const nav = within(header).getByRole("navigation", { name: "Quant navigation" });
    expect(within(nav).getByRole("link", { name: "Overview" })).toHaveAttribute("href", "/");
    expect(within(nav).getByRole("link", { name: "Strategies" })).toHaveAttribute("href", "/deployments");
    expect(within(nav).getByRole("link", { name: "Results" })).toHaveAttribute("href", "/backtests");
    expect(within(nav).getByRole("link", { name: "Paper book" })).toHaveAttribute("href", "/paper");
    expect(within(nav).getByRole("link", { name: "Limits" })).toHaveAttribute("href", "/risk");
    expect(within(nav).getByRole("link", { name: "Data and alerts" })).toHaveAttribute("href", "/data");
  });

  it("hydrates running jobs from heartbeat.running, routes settled holdout jobs to ?step=research, fires completion toast, and closes Jobs popover (R8)", async () => {
    const user = userEvent.setup();
    const dep = makeDeploymentOut();
    let jobSettled = false;

    const makeMockOverview = () =>
      makeOverview({
        heartbeat: {
          ...makeOverview().heartbeat!,
          running: jobSettled
            ? []
            : [
                {
                  id: "job-ho-live-1",
                  kind: "backtest",
                  deployment_id: dep.id,
                  deployment_name: dep.name,
                  started_at: "2026-12-19T14:54:00Z",
                },
              ],
        },
      });

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("/auth/me")) return jsonResponse(makeAdminUser());
      if (url.endsWith("/quant/overview")) return jsonResponse(makeMockOverview());
      if (url.endsWith("/quant/jobs/job-ho-live-1")) {
        return jsonResponse({
          id: "job-ho-live-1",
          kind: "backtest",
          status: jobSettled ? "succeeded" : "running",
          priority: 1,
          progress: jobSettled ? 1 : 0.5,
          deployment_id: dep.id,
          error: null,
          result: jobSettled ? { holdout_id: "holdout-uuid-99", passed: true } : null,
          created_at: "2026-12-19T14:53:50Z",
          started_at: "2026-12-19T14:54:00Z",
          finished_at: jobSettled ? "2026-12-19T14:55:00Z" : null,
        });
      }
      if (url.endsWith(`/quant/deployments/${dep.id}`)) return jsonResponse(dep);
      if (url.endsWith("/quant/catalog")) return jsonResponse(makeCatalog());
      if (url.endsWith("/quant/presets")) return jsonResponse(makePresets());
      if (url.endsWith("/quant/limits")) return jsonResponse(makeGlobalLimits());
      return jsonResponse({}, 404);
    });

    render(<App basename="/" />);
    expect(await screen.findByRole("heading", { level: 1, name: /waiting for you/i })).toBeInTheDocument();

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Background jobs (1 active)" })).toBeInTheDocument();
    });

    jobSettled = true;
    expect(await screen.findByText(/finished/i, {}, { timeout: 4500 })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Background jobs (0 active)" }));
    const viewBtn = await screen.findByRole("button", { name: /See the holdout/i });
    await user.click(viewBtn);

    await waitFor(() => {
      expect(screen.queryByText("Background jobs")).not.toBeInTheDocument();
    });
    expect(window.location.search).toContain("step=research");
    expect(await screen.findByRole("heading", { name: "Test on past data" })).toBeInTheDocument();
  }, 10000);
});
