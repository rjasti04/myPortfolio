import { render, screen, waitFor } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "@/App";
import { AUTH_TOKEN_KEY } from "@/api/auth";
import type { DeploymentOut } from "@/api/types";
import {
  jsonResponse,
  makeAdminUser,
  makeCatalog,
  makeDeploymentOut,
  makeDeploymentSummary,
  makeGlobalLimits,
  makeJwt,
  makeOverview,
  makePresets,
  makeResearchUser,
} from "./fixtures";

/** The draft once its hypothesis is locked, its limits are saved and nothing blocks it. */
const PREREGISTERED: Partial<DeploymentOut> = {
  current_version: { ...makeDeploymentOut().current_version, version: 1 },
  limits: makeDeploymentOut().limits,
  latest_backtest: makeDeploymentOut().latest_backtest,
  readiness: { shadow: [], activate: [] },
};

type WorkspaceStep = "config" | "prereg" | "research" | "limits" | "lifecycle";

/** Opens a blocked draft on `step`, over an API that moves the draft forward as each step is saved. */
function openDraft(step: WorkspaceStep, overrides: Partial<DeploymentOut> = {}) {
  window.localStorage.setItem(AUTH_TOKEN_KEY, makeJwt("admin-1"));

  let currentDep: DeploymentOut = makeDeploymentOut({
    stage: "draft",
    status: "draft",
    limits: null,
    latest_backtest: null,
    holdout: null,
    current_version: {
      ...makeDeploymentOut().current_version,
      version: 1,
      preregistration: null,
      preregistered_at: null,
    },
    readiness: {
      shadow: ["preregistration_missing", "backtest_missing"],
      activate: ["preregistration_missing", "backtest_missing", "limits_missing"],
    },
    ...overrides,
  });
  window.history.replaceState({}, "", `/deployments/${currentDep.id}?step=${step}`);

  const calls = { patchBodies: [] as unknown[], limitsAttempts: 0, activateAttempts: 0 };

  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = String(input);
    if (url.endsWith("/auth/me")) return jsonResponse(makeAdminUser());
    if (url.endsWith("/quant/overview")) return jsonResponse(makeOverview());
    if (url.endsWith("/quant/catalog")) return jsonResponse(makeCatalog());
    if (url.endsWith("/quant/presets")) return jsonResponse(makePresets());
    if (url.endsWith("/quant/limits")) return jsonResponse(makeGlobalLimits());
    if (url.endsWith("/quant/step-up")) return jsonResponse({ granted: true });

    if (url.endsWith(`/quant/deployments/${currentDep.id}`) && (!init?.method || init.method === "GET")) {
      return jsonResponse(currentDep);
    }
    if (url.endsWith(`/quant/deployments/${currentDep.id}`) && init?.method === "PATCH") {
      const body = JSON.parse(String(init.body ?? "{}")) as Record<string, unknown>;
      calls.patchBodies.push(body);
      if (typeof body.name === "string") {
        currentDep = { ...currentDep, name: body.name };
      }
      return jsonResponse(currentDep);
    }
    if (url.endsWith(`/quant/deployments/${currentDep.id}/limits`) && init?.method === "PUT") {
      calls.limitsAttempts += 1;
      if (calls.limitsAttempts === 1) return jsonResponse({ detail: "step_up_required" }, 403);
      const body = JSON.parse(String(init.body ?? "{}")) as NonNullable<DeploymentOut["limits"]>;
      currentDep = {
        ...currentDep,
        limits: { ...body, updated_at: "2026-12-19T16:00:00Z" },
        readiness: {
          ...currentDep.readiness,
          activate: currentDep.readiness.activate.filter((c) => c !== "limits_missing"),
        },
      };
      return jsonResponse(currentDep);
    }
    if (url.endsWith(`/quant/deployments/${currentDep.id}/preregistration`) && init?.method === "PUT") {
      const body = JSON.parse(String(init.body ?? "{}")) as Record<string, unknown>;
      currentDep = {
        ...currentDep,
        current_version: {
          ...currentDep.current_version,
          preregistration: body,
          preregistered_at: "2026-12-19T16:05:00Z",
        },
        latest_backtest: makeDeploymentOut().latest_backtest,
        readiness: { shadow: [], activate: [] },
      };
      return jsonResponse(currentDep);
    }
    if (url.endsWith("/quant/backtests") && init?.method === "POST") {
      return jsonResponse(
        {
          jobs: [
            {
              id: "job-bt-1",
              kind: "backtest",
              status: "queued",
              priority: 1,
              progress: 0,
              deployment_id: currentDep.id,
              error: null,
              result: null,
              created_at: "2026-12-19T16:06:00Z",
              started_at: null,
              finished_at: null,
            },
          ],
        },
        202,
      );
    }
    if (url.includes("/holdout") && init?.method === "POST") {
      return jsonResponse(
        {
          id: "job-ho-1",
          kind: "backtest",
          status: "queued",
          priority: 1,
          progress: 0,
          deployment_id: currentDep.id,
          error: null,
          result: null,
          created_at: "2026-12-19T16:07:00Z",
          started_at: null,
          finished_at: null,
        },
        202,
      );
    }
    if (url.endsWith(`/quant/deployments/${currentDep.id}/activate`) && init?.method === "POST") {
      calls.activateAttempts += 1;
      if (calls.activateAttempts === 1) return jsonResponse({ detail: "step_up_required" }, 403);
      currentDep = { ...currentDep, stage: "paper", status: "paper", mode: "paper" };
      return jsonResponse(currentDep);
    }
    return jsonResponse({}, 404);
  });

  render(<App basename="/" />);
  return calls;
}

/** Opens a draft with a derived universe, a rejected backtest and holdouts already spent on it. */
function openRejectedDraft(step: WorkspaceStep) {
  window.localStorage.setItem(AUTH_TOKEN_KEY, makeJwt("admin-1"));

  const calls = { activatePayloads: [] as unknown[], preregPayloads: [] as unknown[] };

  let dep: DeploymentOut = makeDeploymentOut({
    id: "dep-ux-suite",
    name: "Rejected Derived Trend",
    stage: "draft",
    status: "draft",
    active_version: null,
    universe_kind: "custom",
    universe_preset: "core_etf_5",
    activation_override_required: true,
    family_holdout: {
      used_at: "2026-12-10T10:00:00Z",
      deployment_id: "sibling-dep-1",
      deployment_name: "Sibling Trend v1",
      version: 1,
      own: false,
      count: 1,
    },
    source_holdout: {
      preset: "core_etf_5",
      used_at: "2026-12-08T10:00:00Z",
      deployment_id: "source-dep-1",
      deployment_name: "Original Core Trend",
      version: 1,
      own: false,
      count: 1,
    },
    current_version: {
      ...makeDeploymentOut().current_version,
      version: 1,
      params: { lookback_days: 63, vol_target: 0.1, weighting: "inv_vol", crash_guard: false },
      changed_from_default: ["lookback_days"],
      universe_provenance: {
        preset: "core_etf_5",
        preset_created: "2026-01-01",
        dropped: [{ ticker: "DBC", code: "insufficient_history" }],
        reference_as_of: "2026-12-18",
      },
      preregistration: null,
      preregistered_at: null,
    },
    latest_backtest: {
      ...makeDeploymentOut().latest_backtest!,
      verdict: "rejected",
      verdict_state: "judged",
    },
    readiness: {
      shadow: ["preregistration_missing"],
      activate: [],
    },
  });
  window.history.replaceState({}, "", `/deployments/${dep.id}?step=${step}`);

  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = String(input);
    if (url.endsWith("/auth/me")) return jsonResponse(makeAdminUser());
    if (url.endsWith("/quant/overview")) return jsonResponse(makeOverview());
    if (url.endsWith("/quant/catalog")) return jsonResponse(makeCatalog());
    if (url.endsWith("/quant/presets")) return jsonResponse(makePresets());
    if (url.endsWith("/quant/limits")) return jsonResponse(makeGlobalLimits());
    if (url.endsWith("/quant/step-up")) return jsonResponse({ granted: true });
    if (url.endsWith(`/quant/deployments/${dep.id}`)) return jsonResponse(dep);
    if (url.endsWith(`/quant/deployments/${dep.id}/preregistration`) && init?.method === "PUT") {
      const body = JSON.parse(String(init.body ?? "{}"));
      calls.preregPayloads.push(body);
      dep = {
        ...dep,
        current_version: {
          ...dep.current_version,
          preregistration: body,
          preregistered_at: "2026-12-20T12:00:00Z",
        },
        readiness: { shadow: [], activate: [] },
      };
      return jsonResponse(dep);
    }
    if (url.endsWith(`/quant/deployments/${dep.id}/activate`) && init?.method === "POST") {
      calls.activatePayloads.push(JSON.parse(String(init.body ?? "{}")));
      dep = {
        ...dep,
        stage: "paper",
        status: "paper",
        mode: "paper",
        activation_label: "rejected",
        activation_reason: "Intentional small-allocation paper test of derived basket.",
      };
      return jsonResponse(dep);
    }
    return jsonResponse({}, 404);
  });

  render(<App basename="/" />);
  return calls;
}

/** Answers the Step-Up dialog with the owner's password and a 6-digit `code`. */
async function confirmStepUp(user: UserEvent, code: string) {
  expect(await screen.findByRole("heading", { name: "Confirm it is you" })).toBeInTheDocument();
  await user.type(screen.getByLabelText("Password"), "owner-pw");
  await user.type(screen.getByLabelText("6-digit authenticator code"), code);
  await user.click(screen.getByRole("button", { name: "Confirm" }));
}

describe("Quant Deployments Table & Workspace Lifecycle Rail (R15)", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("filters deployments by stage and navigates to Deployment Workspace", async () => {
    const user = userEvent.setup();
    window.localStorage.setItem(AUTH_TOKEN_KEY, makeJwt("admin-1"));
    window.history.replaceState({}, "", "/deployments");

    const depPaper = makeDeploymentSummary({
      id: "11111111-1111-1111-1111-111111111111",
      name: "Paper Trend Core",
      stage: "paper",
    });
    const depDraft = makeDeploymentSummary({
      id: "22222222-2222-2222-2222-222222222222",
      name: "Draft Factor Idea",
      stage: "draft",
      allocated_capital: null,
    });
    const detail = makeDeploymentOut({
      id: depPaper.id,
      name: depPaper.name,
      stage: "paper",
      status: "paper",
    });

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("/auth/me")) return jsonResponse(makeAdminUser());
      if (url.endsWith("/quant/overview")) return jsonResponse(makeOverview());
      if (url.endsWith("/quant/deployments")) {
        return jsonResponse({ deployments: [depPaper, depDraft] });
      }
      if (url.endsWith(`/quant/deployments/${depPaper.id}`)) return jsonResponse(detail);
      if (url.endsWith("/quant/catalog")) return jsonResponse(makeCatalog());
      if (url.endsWith("/quant/presets")) return jsonResponse(makePresets());
      return jsonResponse({}, 404);
    });

    render(<App basename="/" />);

    expect(await screen.findByText("Paper Trend Core")).toBeInTheDocument();
    expect(screen.getByText("Draft Factor Idea")).toBeInTheDocument();

    // Filter to Draft stage only
    await user.click(screen.getByRole("button", { name: /^Draft/i }));
    expect(screen.queryByText("Paper Trend Core")).not.toBeInTheDocument();
    expect(screen.getByText("Draft Factor Idea")).toBeInTheDocument();

    // Back to All and open Paper Trend Core workspace
    await user.click(screen.getByRole("button", { name: /^All/i }));
    await user.click(screen.getByRole("button", { name: "Open Paper Trend Core" }));
    expect(await screen.findByRole("heading", { level: 1, name: "Paper Trend Core" })).toBeInTheDocument();
  });

  it("renames a deployment in place via PATCH and lists its readiness blockers", async () => {
    const user = userEvent.setup();
    const calls = openDraft("config");

    expect(await screen.findByRole("heading", { level: 1, name: "Multi-Asset Trend Core" })).toBeInTheDocument();
    // Persistent Readiness blockers rendered as human sentences
    expect(
      screen.getAllByText(/Pre-register the hypothesis and gates for the current version first/i).length,
    ).toBeGreaterThan(0);

    const nameInput = screen.getByLabelText("Deployment name");
    await user.clear(nameInput);
    await user.type(nameInput, "Trend Core Renamed");
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    expect(await screen.findByRole("heading", { level: 1, name: "Trend Core Renamed" })).toBeInTheDocument();
    expect(calls.patchBodies).toEqual([{ name: "Trend Core Renamed" }]);

    // Blocked: Activate and Shadow must be disabled (A11)
    await user.click(screen.getByRole("button", { name: /Lifecycle & Activation/i }));
    expect(screen.getByRole("button", { name: "Start in shadow" })).toBeDisabled();
    expect(screen.getByRole("button", { name: /Activate on paper/i })).toBeDisabled();
  });

  it("checks dollar limits in the form, then saves them through a Step-Up grant", async () => {
    const user = userEvent.setup();
    const calls = openDraft("limits");

    await user.type(await screen.findByLabelText("Allocated capital ($)"), "25000");
    await user.type(screen.getByLabelText("Max per order ($)"), "15000");
    await user.type(screen.getByLabelText("Max traded per day ($)"), "10000");
    await user.type(screen.getByLabelText("Max per position ($)"), "10000");
    await user.click(screen.getByRole("button", { name: "Save dollar limits" }));
    expect(await screen.findByText(/The per-order cap cannot be above the daily cap/i)).toBeInTheDocument();

    await user.clear(screen.getByLabelText("Max per order ($)"));
    await user.type(screen.getByLabelText("Max per order ($)"), "5000");
    await user.click(screen.getByRole("button", { name: "Save dollar limits" }));

    await confirmStepUp(user, "123456");
    await waitFor(() => expect(calls.limitsAttempts).toBe(2));
  });

  it("locks Pre-registration after a write-once confirmation, which unlocks activation", async () => {
    const user = userEvent.setup();
    openDraft("prereg");

    await user.type(
      await screen.findByLabelText("Hypothesis"),
      "Time-series momentum across diversified ETFs persists due to slow institutional capital flows.",
    );
    await user.type(screen.getByLabelText("Max drawdown limit (required)"), "0.2");
    await user.click(screen.getByRole("button", { name: /Pre-register v1/i }));
    expect(await screen.findByRole("dialog", { name: /Pre-register v1\?/i })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Pre-register" }));
    expect(await screen.findByText(/Pre-registration locked \(write-once\)/i)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /Lifecycle & Activation/i }));
    const activateBtn = screen.getByRole("button", { name: /Activate on paper/i });
    expect(activateBtn).toBeEnabled();
  });

  it("queues a single backtest and the one-time holdout into the job tracker", async () => {
    const user = userEvent.setup();
    openDraft("research", PREREGISTERED);

    await user.click(await screen.findByRole("button", { name: /Run backtest/i }));
    expect(await screen.findByText(/Backtest queued/i)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Run one-time holdout" }));
    expect(await screen.findByRole("dialog", { name: /Run one-time holdout/i })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Run holdout once" }));
    expect(await screen.findByText(/One-time holdout queued/i)).toBeInTheDocument();
  });

  it("activates a ready deployment on paper through a Step-Up grant", async () => {
    const user = userEvent.setup();
    const calls = openDraft("lifecycle", { ...PREREGISTERED, name: "Trend Core Renamed" });

    const activateBtn = await screen.findByRole("button", { name: /Activate on paper/i });
    expect(activateBtn).toBeEnabled();
    await user.click(activateBtn);

    await confirmStepUp(user, "654321");

    await waitFor(() => expect(calls.activateAttempts).toBe(2));
    expect(await screen.findByText(/Trend Core Renamed is active on paper/i)).toBeInTheDocument();
  });

  it("enforces ADR-037 research-only boundaries on Limits/Risk and paused Lifecycle actions", async () => {
    const user = userEvent.setup();
    window.localStorage.setItem(AUTH_TOKEN_KEY, makeJwt("super-1"));

    const pausedDep = makeDeploymentOut({
      stage: "paused",
      status: "paused",
      paused_at: "2026-12-19T12:00:00Z",
      paused_by: "owner",
      pause_reason: "Quarterly review",
    });
    window.history.replaceState({}, "", `/deployments/${pausedDep.id}?step=limits`);

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("/auth/me")) return jsonResponse(makeResearchUser());
      if (url.endsWith("/quant/overview")) return jsonResponse(makeOverview());
      if (url.endsWith(`/quant/deployments/${pausedDep.id}`)) return jsonResponse(pausedDep);
      if (url.endsWith("/quant/catalog")) return jsonResponse(makeCatalog());
      if (url.endsWith("/quant/presets")) return jsonResponse(makePresets());
      return jsonResponse({}, 404);
    });

    render(<App basename="/" />);

    expect(await screen.findByText(/Owner-managed controls \(ADR-037\)/i)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Save dollar limits" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Save risk thresholds" })).not.toBeInTheDocument();

    // Paused deployment must hide Start in shadow AND owner controls for ADR-037 research user
    await user.click(screen.getByRole("button", { name: /Lifecycle & Activation/i }));
    expect(await screen.findByText(/Owner-managed resume \(ADR-037\)/i)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Start in shadow" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Activate on paper/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Stop and hold/i })).not.toBeInTheDocument();
  });

  it("resets Limits and Pre-registration draft form state when navigating between deployments", async () => {
    const user = userEvent.setup();
    window.localStorage.setItem(AUTH_TOKEN_KEY, makeJwt("admin-1"));

    const depA = makeDeploymentOut({
      id: "11111111-1111-1111-1111-111111111111",
      name: "Deployment Alpha",
      limits: {
        allocated_capital: 25000,
        max_order_notional: 5000,
        max_daily_notional: 10000,
        max_position_notional: 10000,
        updated_at: "2026-12-18T11:00:00Z",
      },
      current_version: {
        ...makeDeploymentOut().current_version,
        id: "ver-a",
        preregistration: null,
        preregistered_at: null,
      },
    });
    const depB = makeDeploymentOut({
      id: "22222222-2222-2222-2222-222222222222",
      name: "Deployment Beta",
      limits: {
        allocated_capital: 40000,
        max_order_notional: 8000,
        max_daily_notional: 15000,
        max_position_notional: 20000,
        updated_at: "2026-12-19T11:00:00Z",
      },
      current_version: {
        ...makeDeploymentOut().current_version,
        id: "ver-b",
        preregistration: null,
        preregistered_at: null,
      },
    });
    const overview = makeOverview({
      deployments: [
        makeDeploymentSummary({ id: depA.id, name: depA.name }),
        makeDeploymentSummary({ id: depB.id, name: depB.name }),
      ],
    });
    window.history.replaceState({}, "", `/deployments/${depA.id}?step=limits`);

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("/auth/me")) return jsonResponse(makeAdminUser());
      if (url.endsWith("/quant/overview")) return jsonResponse(overview);
      if (url.endsWith(`/quant/deployments/${depA.id}`)) return jsonResponse(depA);
      if (url.endsWith(`/quant/deployments/${depB.id}`)) return jsonResponse(depB);
      if (url.endsWith("/quant/catalog")) return jsonResponse(makeCatalog());
      if (url.endsWith("/quant/presets")) return jsonResponse(makePresets());
      if (url.endsWith("/quant/limits")) return jsonResponse(makeGlobalLimits());
      return jsonResponse({}, 404);
    });

    render(<App basename="/" />);

    expect(await screen.findByRole("heading", { level: 1, name: "Deployment Alpha" })).toBeInTheDocument();
    expect(screen.getByLabelText("Allocated capital ($)")).toHaveValue("25000");

    // Draft an unsaved hypothesis on Deployment Alpha
    await user.click(screen.getByRole("button", { name: /Pre-Registration/i }));
    await user.type(screen.getByLabelText("Hypothesis"), "Unsaved Alpha hypothesis draft");

    // Jump directly to Deployment Beta via Command Palette
    await user.keyboard("{Control>}k{/Control}");
    await user.click(await screen.findByRole("option", { name: /Deployment Beta/i }));
    expect(await screen.findByRole("heading", { level: 1, name: "Deployment Beta" })).toBeInTheDocument();

    // Beta must have empty Pre-registration draft (no Alpha leakage) and its own Limits ($40,000)
    await user.click(screen.getByRole("button", { name: /Pre-Registration/i }));
    expect(screen.getByLabelText("Hypothesis")).toHaveValue("");

    await user.click(screen.getByRole("button", { name: /Limits & Risk/i }));
    expect(screen.getByLabelText("Allocated capital ($)")).toHaveValue("40000");
  });

  it("unwraps real worker nested holdout.metrics.summary without printing [object Object] (R15)", async () => {
    window.localStorage.setItem(AUTH_TOKEN_KEY, makeJwt("admin-1"));
    const depWithHoldout = makeDeploymentOut({
      id: "dep-holdout-nested",
      name: "Holdout Nested Check",
      holdout: {
        id: "holdout-nested-1",
        deployment_version_id: "ver-1",
        backtest_run_id: "run-1",
        snapshot_id: "snap-1",
        holdout_start: "2024-01-02",
        holdout_end: "2025-12-31",
        passed: true,
        metrics: {
          summary: { sharpe: 1.24, cagr: 0.125, max_dd: 0.072 },
          weekly_series: { dates: ["2024-01-05"], nav: [1.0] },
          significance: { dsr: 0.85 },
          drawdown: { max_dd: 0.072 },
          benchmarks: { spy: 0.09 },
          walkforward: { splits: 4 },
          trials: { n_trials: 3 },
        },
        created_at: "2026-12-19T16:30:00Z",
      },
    });
    window.history.replaceState({}, "", `/deployments/${depWithHoldout.id}?step=research`);

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("/auth/me")) return jsonResponse(makeAdminUser());
      if (url.endsWith("/quant/overview")) return jsonResponse(makeOverview());
      if (url.endsWith(`/quant/deployments/${depWithHoldout.id}`)) {
        return jsonResponse(depWithHoldout);
      }
      if (url.endsWith("/quant/catalog")) return jsonResponse(makeCatalog());
      if (url.endsWith("/quant/presets")) return jsonResponse(makePresets());
      if (url.endsWith("/quant/limits")) return jsonResponse(makeGlobalLimits());
      return jsonResponse({}, 404);
    });

    render(<App basename="/" />);

    expect(await screen.findByText("Holdout passed")).toBeInTheDocument();
    // Both formatted latest_backtest Sharpe (1.18) and nested holdout Sharpe (1.24) render cleanly
    expect(screen.getByText("1.18")).toBeInTheDocument();
    expect(screen.getByText("1.24")).toBeInTheDocument();
    expect(screen.getByText("+12.50%")).toBeInTheDocument();
    expect(screen.getByText("7.20%")).toBeInTheDocument();
    expect(document.body.textContent).not.toContain("[object Object]");
  });

  it("shows universe provenance (R11), resets a parameter (R15) and warns before leaving a dirty step (R9)", async () => {
    const user = userEvent.setup();
    openRejectedDraft("config");

    expect(await screen.findByRole("heading", { level: 1, name: "Rejected Derived Trend" })).toBeInTheDocument();

    // R11: Derived universe_provenance banner renders on Configuration step
    expect(screen.getByText(/Derived universe provenance \(preset core_etf_5\)/i)).toBeInTheDocument();

    // R15: Reset modified Lookback sessions back to template default -> marks form dirty
    await user.click(screen.getByRole("button", { name: "Reset Lookback sessions to default" }));
    expect(screen.getByLabelText("Lookback sessions")).toHaveValue("126");

    // R9: Clicking actionable ReadinessList "Pre-register" button while configDirty opens ConfirmDialog
    await user.click(screen.getByRole("button", { name: "Pre-register" }));
    expect(await screen.findByRole("dialog", { name: "Discard unsaved edits?" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Discard & switch" }));
    expect(await screen.findByLabelText("Hypothesis")).toBeInTheDocument();
  });

  it("pre-registers the metrics chosen in the B2 chip picker (R5)", async () => {
    const user = userEvent.setup();
    const calls = openRejectedDraft("prereg");

    // R5: PreregistrationView defaults to return_risk.sharpe and drawdown.max_dd (not return_risk.max_drawdown)
    expect(await screen.findByText("drawdown.max_dd")).toBeInTheDocument();
    expect(screen.queryByText("return_risk.max_drawdown")).not.toBeInTheDocument();

    // Search and add a B2 metric chip ("ulcer" -> drawdown.ulcer)
    await user.type(screen.getByPlaceholderText(/Search diagnostic metrics/i), "ulcer");
    await user.click(screen.getByRole("button", { name: /Ulcer index/i }));
    expect(screen.getByText("drawdown.ulcer")).toBeInTheDocument();

    await user.type(
      screen.getByLabelText("Hypothesis"),
      "Derived ETF trend basket maintains positive crisis convexity despite shorter commodity history.",
    );
    await user.type(screen.getByLabelText("Max drawdown limit (required)"), "0.2");
    await user.click(screen.getByRole("button", { name: /Pre-register v1/i }));
    await user.click(screen.getByRole("button", { name: /^Pre-register$/ }));
    expect(calls.preregPayloads[0]).toMatchObject({
      metrics: ["return_risk.sharpe", "drawdown.max_dd", "drawdown.ulcer"],
    });
  });

  it("renders the family and source holdout notices (R12)", async () => {
    openRejectedDraft("research");

    expect(await screen.findByText("Trial-family holdout already spent")).toBeInTheDocument();
    expect(screen.getByText(/Source preset \(core_etf_5\) holdout note/i)).toBeInTheDocument();
  });

  it("auto-fills the caps from capital (R15) and discards a dirty limits edit (R9)", async () => {
    const user = userEvent.setup();
    openRejectedDraft("limits");

    expect(await screen.findByText(/Trend template exit guidance/i)).toBeInTheDocument();
    const allocInput = screen.getByLabelText("Allocated capital ($)");
    await user.clear(allocInput);
    await user.type(allocInput, "20000");
    await user.click(screen.getByRole("button", { name: "Auto-fill caps from capital" }));
    expect(screen.getByLabelText("Max per order ($)")).toHaveValue("2000");
    // Discard dirty limits edit when moving to Lifecycle & Activation
    await user.click(screen.getByRole("button", { name: /Lifecycle & Activation/i }));
    await user.click(await screen.findByRole("button", { name: "Discard & switch" }));
    expect(await screen.findByRole("button", { name: /Activate on paper/i })).toBeInTheDocument();
  });

  it("hides Stop on a draft (R9) and requires an override_reason to activate a rejected backtest (R12)", async () => {
    const user = userEvent.setup();
    const calls = openRejectedDraft("lifecycle");

    expect(await screen.findByRole("button", { name: /Activate on paper/i })).toBeInTheDocument();
    // R9: Draft deployment hides Stop and liquidate / Liquidate now buttons
    expect(screen.queryByRole("button", { name: /Stop and liquidate/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Liquidate now/i })).not.toBeInTheDocument();

    // R12: Activating rejected backtest enforces 20–500 char override_reason before Step-Up
    await user.click(screen.getByRole("button", { name: /Activate on paper/i }));
    expect(await screen.findByText(/Write a 20 to 500 character override reason/i)).toBeInTheDocument();

    await user.type(
      screen.getByLabelText(/Rejected backtest override rationale/i),
      "Intentional small-allocation paper test of derived basket.",
    );
    await user.click(screen.getByRole("button", { name: /Activate on paper/i }));
    expect(calls.activatePayloads[0]).toEqual({
      override_reason: "Intentional small-allocation paper test of derived basket.",
    });
    expect(await screen.findByText(/Activated with rejected-verdict override/i)).toBeInTheDocument();
  });

  it("auto-resumes on the next incomplete Launchpad stage when ?step= is omitted", async () => {
    window.localStorage.setItem(AUTH_TOKEN_KEY, makeJwt("admin-1"));
    const dep = makeDeploymentOut({
      id: "dep-auto-resume",
      name: "Auto Resume Trend",
      stage: "backtested",
      status: "backtested",
      limits: null,
      readiness: { shadow: [], activate: ["limits_missing"] },
    });
    window.history.replaceState({}, "", `/deployments/${dep.id}`);

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("/auth/me")) return jsonResponse(makeAdminUser());
      if (url.endsWith("/quant/overview")) return jsonResponse(makeOverview());
      if (url.endsWith(`/quant/deployments/${dep.id}`)) return jsonResponse(dep);
      if (url.endsWith("/quant/catalog")) return jsonResponse(makeCatalog());
      if (url.endsWith("/quant/presets")) return jsonResponse(makePresets());
      if (url.endsWith("/quant/limits")) return jsonResponse(makeGlobalLimits());
      return jsonResponse({}, 404);
    });

    render(<App basename="/" />);
    expect(await screen.findByRole("heading", { level: 1, name: "Auto Resume Trend" })).toBeInTheDocument();
    // Pre-reg and backtest are complete, limits are missing -> auto-lands on Limits & Risk
    expect(await screen.findByLabelText("Allocated capital ($)")).toBeInTheDocument();
  });

  it("preserves unsaved Risk Threshold edits when saving Dollar Limits independently", async () => {
    const user = userEvent.setup();
    openDraft("limits");

    const allocInput = await screen.findByLabelText("Allocated capital ($)");
    await user.type(allocInput, "25000");
    await user.type(screen.getByLabelText("Max per order ($)"), "5000");
    await user.type(screen.getByLabelText("Max traded per day ($)"), "10000");
    await user.type(screen.getByLabelText("Max per position ($)"), "10000");

    // Edit Risk Thresholds before saving Dollar Limits
    const stopLossInput = screen.getByLabelText(/Fraction of entry price/i);
    await user.clear(stopLossInput);
    await user.type(stopLossInput, "0.12");

    await user.click(screen.getByRole("button", { name: "Save dollar limits" }));
    await confirmStepUp(user, "123456");
    expect(await screen.findByText("Dollar limits saved")).toBeInTheDocument();

    // Unsaved risk threshold edit AND dirty-navigation guard must survive the independent limits save
    expect(screen.getByLabelText(/Fraction of entry price/i)).toHaveValue("0.12");
    await user.click(screen.getByRole("button", { name: /Lifecycle & Activation/i }));
    expect(await screen.findByRole("dialog", { name: /Discard unsaved edits/i })).toBeInTheDocument();
  });

  it("splits Account-wide blockers with safe ?returnTo= round-trip to Risk & Limits", async () => {
    const user = userEvent.setup();
    window.localStorage.setItem(AUTH_TOKEN_KEY, makeJwt("admin-1"));
    const dep = makeDeploymentOut({
      id: "dep-global-blocked",
      name: "Global Blocked Strategy",
      stage: "backtested",
      status: "backtested",
      readiness: { shadow: [], activate: ["global_limits_missing"] },
    });
    window.history.replaceState({}, "", `/deployments/${dep.id}?step=lifecycle`);

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("/auth/me")) return jsonResponse(makeAdminUser());
      if (url.endsWith("/quant/overview")) return jsonResponse(makeOverview({ global_limits: null }));
      if (url.endsWith(`/quant/deployments/${dep.id}`)) return jsonResponse(dep);
      if (url.endsWith("/quant/catalog")) return jsonResponse(makeCatalog());
      if (url.endsWith("/quant/presets")) return jsonResponse(makePresets());
      if (url.endsWith("/quant/limits")) {
        return jsonResponse({ limits: null, allocated_total: 0, active_deployments: 0 });
      }
      if (url.endsWith("/quant/portfolio-limits")) return jsonResponse({ limits: [] });
      if (url.endsWith("/quant/budgets")) return jsonResponse({ budgets: [], account_vol_target: 0.1 });
      if (url.includes("/quant/risk-events")) return jsonResponse({ events: [] });
      return jsonResponse({}, 404);
    });

    render(<App basename="/" />);
    expect(await screen.findByText("Account-wide")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Risk & Limits/i }));
    expect(await screen.findByRole("heading", { level: 1, name: "Risk & Limits" })).toBeInTheDocument();
    const backLink = screen.getByRole("link", { name: /Return to Global Blocked Strategy/i });
    expect(backLink).toHaveAttribute("href", "/deployments/dep-global-blocked?step=lifecycle");
  });
});
