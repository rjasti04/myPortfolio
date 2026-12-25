import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "@/App";
import { AUTH_TOKEN_KEY } from "@/api/auth";
import {
  jsonResponse,
  makeAdminUser,
  makeCatalog,
  makeDeploymentOut,
  makeGlobalLimits,
  makeJwt,
  makeOverview,
  makePresets,
  makeTicker,
} from "./fixtures";

describe("Quant 4-Step Creation Wizard (R16)", () => {
  beforeEach(() => {
    window.localStorage.clear();
    window.localStorage.setItem(AUTH_TOKEN_KEY, makeJwt("admin-1"));
    window.history.replaceState({}, "", "/new");
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("walks Template -> Params -> Custom Universe (search + validate + asset class override) -> Create and redirects to Deployment Workspace", async () => {
    const user = userEvent.setup();
    const createdDep = makeDeploymentOut({
      id: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
      name: "Custom Trend Basket",
      stage: "draft",
      status: "draft",
      universe_kind: "custom",
      universe_preset: null,
      current_version: {
        ...makeDeploymentOut().current_version,
        version: 1,
        hindsight_selected: true,
        tickers: ["SPY", "TLT", "GLD"],
        params: { lookback_days: 63, vol_target: 0.1, weighting: "inv_vol", crash_guard: true },
        changed_from_default: ["lookback_days", "crash_guard"],
        enabled_optional_rules: ["X1"],
        preregistration: null,
        preregistered_at: null,
      },
    });
    let postedBody: unknown = null;

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.endsWith("/auth/me")) return jsonResponse(makeAdminUser());
      if (url.endsWith("/quant/overview")) return jsonResponse(makeOverview());
      if (url.endsWith("/quant/catalog")) return jsonResponse(makeCatalog());
      if (url.endsWith("/quant/presets")) return jsonResponse(makePresets());
      if (url.endsWith("/quant/limits")) return jsonResponse(makeGlobalLimits());
      if (url.includes("/quant/tickers/search")) {
        return jsonResponse({
          query: "SPY",
          template: "trend_ensemble",
          as_of: "2026-12-18",
          results: [makeTicker({ ticker: "SPY" })],
        });
      }
      if (url.endsWith("/quant/tickers/validate") && init?.method === "POST") {
        return jsonResponse({
          valid: true,
          tickers: ["SPY", "TLT", "GLD"],
          asset_classes: { SPY: "equity", TLT: "bond", GLD: "other" },
          issues: [
            {
              code: "asset_class_assumed",
              level: "warn",
              ticker: "GLD",
              message: "assumed",
            },
          ],
        });
      }
      if (url.endsWith("/quant/deployments") && init?.method === "POST") {
        postedBody = JSON.parse(String(init.body ?? "{}"));
        return jsonResponse(createdDep, 201);
      }
      if (url.endsWith(`/quant/deployments/${createdDep.id}`)) {
        return jsonResponse(createdDep);
      }
      return jsonResponse({}, 404);
    });

    render(<App basename="/" />);

    // Step 1: Select T1 template; unreached future wizard steps must be disabled (R10)
    expect(await screen.findByRole("heading", { level: 1, name: "New Deployment" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /2\. Parameters/i })).toBeDisabled();
    expect(screen.getByRole("button", { name: /3\. Universe/i })).toBeDisabled();
    expect(screen.getByRole("button", { name: /4\. Review & Create/i })).toBeDisabled();
    await user.click(screen.getByRole("radio", { name: /T1 · Multi-Asset Time-Series Trend/i }));
    await user.click(screen.getByRole("button", { name: /Next: Parameters/i }));

    // Step 2: Set Name, offline trials, tweak lookback_days and toggle optional rule X1
    await user.type(screen.getByLabelText("Deployment name"), "Custom Trend Basket");
    const trialsInput = screen.getByLabelText("Offline trials");
    await user.clear(trialsInput);
    await user.type(trialsInput, "4");

    const lookbackInput = screen.getByLabelText("Lookback sessions");
    await user.clear(lookbackInput);
    await user.type(lookbackInput, "63");
    expect(screen.getByText(/Changed \(default 126\)/i)).toBeInTheDocument();

    await user.click(screen.getByRole("switch", { name: /X1 · Crash guard/i }));
    await user.click(screen.getByRole("button", { name: /Next: Universe/i }));

    // Step 3: Custom ticker list + Search + Add + Validate
    await user.click(screen.getByRole("radio", { name: /Custom ticker list/i }));
    await user.type(screen.getByLabelText("Find an instrument"), "SPY");
    await user.click(screen.getByRole("button", { name: "Search" }));
    await user.click(await screen.findByRole("button", { name: "Add SPY" }));

    const tickersBox = screen.getByLabelText(/^Tickers \(/i);
    await user.type(tickersBox, " TLT GLD");
    await user.click(screen.getByRole("button", { name: "Validate list" }));
    expect(await screen.findByText(/3 tickers validated and ready/i)).toBeInTheDocument();
    expect(screen.getByText(/Confirm assumed asset classes/i)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /Next: Review/i }));

    // Step 4: Review & Create -> redirects to Deployment Workspace
    expect(screen.getByText("Custom Trend Basket")).toBeInTheDocument();
    expect(screen.getByText(/lookback_days = 63, crash_guard = true/i)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Create deployment" }));

    expect(await screen.findByRole("heading", { level: 1, name: "Custom Trend Basket" })).toBeInTheDocument();
    // R9: Newly created deployment lands directly on ?step=prereg (Pre-Registration step)
    expect(screen.getByLabelText("Hypothesis")).toBeInTheDocument();
    expect(postedBody).toEqual({
      name: "Custom Trend Basket",
      template: "trend_ensemble",
      params: { lookback_days: 63, crash_guard: true },
      universe: {
        kind: "custom",
        tickers: ["SPY", "TLT", "GLD"],
        asset_classes: {},
      },
      offline_trials: 4,
    });
  });

  it("disables Custom ticker list for rule-only factor templates", async () => {
    const user = userEvent.setup();

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("/auth/me")) return jsonResponse(makeAdminUser());
      if (url.endsWith("/quant/overview")) return jsonResponse(makeOverview());
      if (url.endsWith("/quant/catalog")) return jsonResponse(makeCatalog());
      if (url.endsWith("/quant/presets")) return jsonResponse(makePresets());
      return jsonResponse({}, 404);
    });

    render(<App basename="/" />);

    expect(await screen.findByRole("heading", { level: 1, name: "New Deployment" })).toBeInTheDocument();
    await user.click(screen.getByRole("radio", { name: /F1 · Cross-Sectional Multi-Factor/i }));
    await user.click(screen.getByRole("button", { name: /Next: Parameters/i }));

    await user.type(screen.getByLabelText("Deployment name"), "US Liquid Factor");
    await user.click(screen.getByRole("button", { name: /Next: Universe/i }));

    expect(screen.getByRole("radio", { name: /Custom ticker list/i })).toBeDisabled();
    expect(screen.getByRole("radio", { name: /US Liquid 1000 Common Stocks/i })).toBeChecked();
  });

  it("supports suggested names, dirty Start over confirmation, preset /universe/check, broker-check queueing, derived preset recovery, and /deployments/preview duplicates (R10, R11)", async () => {
    const user = userEvent.setup();
    let brokerCalls = 0;
    let postedCreate: unknown = null;

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.endsWith("/auth/me")) return jsonResponse(makeAdminUser());
      if (url.endsWith("/quant/overview")) return jsonResponse(makeOverview());
      if (url.endsWith("/quant/catalog")) return jsonResponse(makeCatalog());
      if (url.endsWith("/quant/presets")) return jsonResponse(makePresets());
      if (url.endsWith("/quant/universe/check") && init?.method === "POST") {
        return jsonResponse({
          valid: false,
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
          refusals: [
            {
              code: "insufficient_history",
              level: "refuse",
              ticker: "DBC",
              message: "insufficient_history",
            },
          ],
          warnings: [
            {
              code: "alpaca_unchecked",
              level: "warn",
              ticker: "VNQ",
              message: "alpaca_unchecked",
            },
          ],
          derivable: {
            kind: "derived",
            preset: "core_etf_5",
            drop: ["DBC"],
            tickers: ["SPY", "TLT", "GLD", "VNQ"],
            remaining_count: 4,
          },
          reference_as_of: "2026-12-18",
        });
      }
      if (url.endsWith("/quant/tickers/broker-check") && init?.method === "POST") {
        brokerCalls += 1;
        return jsonResponse(
          {
            id: "job-broker-1",
            kind: "broker_check",
            status: "queued",
            priority: 2,
            progress: 0,
            deployment_id: null,
            error: null,
            result: null,
            created_at: "2026-12-19T16:00:00Z",
            started_at: null,
            finished_at: null,
          },
          202,
        );
      }
      if (url.endsWith("/quant/deployments/preview") && init?.method === "POST") {
        return jsonResponse({
          config_hash: "dup_hash_123456",
          duplicates: [
            {
              deployment_id: "existing-dep-1",
              name: "Existing Derived Trend",
              stage: "shadow",
              version: 2,
            },
          ],
        });
      }
      if (url.endsWith("/quant/deployments") && init?.method === "POST") {
        postedCreate = JSON.parse(String(init.body ?? "{}"));
        return jsonResponse(
          makeDeploymentOut({
            id: "dep-derived-1",
            name: "T1 Multi-Asset Time-Series Trend — Core 5-Asset ETF Basket",
          }),
          201,
        );
      }
      if (url.endsWith("/quant/deployments/dep-derived-1")) {
        return jsonResponse(
          makeDeploymentOut({
            id: "dep-derived-1",
            name: "T1 Multi-Asset Time-Series Trend — Core 5-Asset ETF Basket",
          }),
        );
      }
      return jsonResponse({}, 404);
    });

    render(<App basename="/" />);
    expect(await screen.findByRole("heading", { level: 1, name: "New Deployment" })).toBeInTheDocument();

    // Select T1, test dirty Start over confirmation -> cancel
    await user.click(screen.getByRole("radio", { name: /T1 · Multi-Asset Time-Series Trend/i }));
    await user.click(screen.getByRole("button", { name: "Start over" }));
    expect(await screen.findByRole("dialog", { name: /Discard draft and start over\?/i })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Cancel" }));

    // Step 2: Use suggested name
    await user.click(screen.getByRole("button", { name: /Next: Parameters/i }));
    await user.click(screen.getByRole("button", { name: "Use suggested name" }));
    expect(screen.getByLabelText("Deployment name")).toHaveValue(
      "T1 Multi-Asset Time-Series Trend — Core 5-Asset ETF Basket",
    );
    await user.click(screen.getByRole("button", { name: /Next: Universe/i }));

    // Step 3: /universe/check surfaces preset refusal, broker-check action, and derived fallback
    expect(await screen.findByText("Preset eligibility check")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Check at the broker" }));
    expect(brokerCalls).toBe(1);
    expect(await screen.findByText("Broker lookup queued")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /Use this preset without refused tickers/i }));
    expect(screen.getByText(/Derived \(1 dropped\)/i)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Next: Review/i }));

    // Step 4: /deployments/preview duplicate configuration warning
    expect(await screen.findByText("This exact configuration already exists")).toBeInTheDocument();
    expect(screen.getByText(/Existing Derived Trend/i)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Create deployment" }));
    expect(postedCreate).toMatchObject({
      universe: {
        kind: "derived",
        preset: "core_etf_5",
        drop: ["DBC"],
      },
    });
  });
});
