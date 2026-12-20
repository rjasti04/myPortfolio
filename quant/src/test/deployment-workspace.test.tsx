import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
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
    expect(
      await screen.findByRole("heading", { level: 1, name: "Paper Trend Core" })
    ).toBeInTheDocument();
  });

  it("supports in-place PATCH rename/versioning, Step-Up limits, write-once Pre-registration, backtest & holdout queuing, and readiness-gated Lifecycle actions", async () => {
    const user = userEvent.setup();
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
    });
    window.history.replaceState({}, "", `/deployments/${currentDep.id}`);

    const patchBodies: unknown[] = [];
    let limitsAttempts = 0;
    let activateAttempts = 0;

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
        patchBodies.push(body);
        if (typeof body.name === "string") {
          currentDep = { ...currentDep, name: body.name };
        }
        return jsonResponse(currentDep);
      }
      if (url.endsWith(`/quant/deployments/${currentDep.id}/limits`) && init?.method === "PUT") {
        limitsAttempts += 1;
        if (limitsAttempts === 1) return jsonResponse({ detail: "step_up_required" }, 403);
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
          202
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
          202
        );
      }
      if (url.endsWith(`/quant/deployments/${currentDep.id}/activate`) && init?.method === "POST") {
        activateAttempts += 1;
        if (activateAttempts === 1) return jsonResponse({ detail: "step_up_required" }, 403);
        currentDep = { ...currentDep, stage: "paper", status: "paper", mode: "paper" };
        return jsonResponse(currentDep);
      }
      return jsonResponse({}, 404);
    });

    render(<App basename="/" />);

    expect(
      await screen.findByRole("heading", { level: 1, name: "Multi-Asset Trend Core" })
    ).toBeInTheDocument();
    // Persistent Readiness blockers rendered as human sentences
    expect(
      screen.getAllByText(/Pre-register the hypothesis and gates for the current version first/i)
        .length
    ).toBeGreaterThan(0);

    // 1. In-place rename via PATCH
    const nameInput = screen.getByLabelText("Deployment name");
    await user.clear(nameInput);
    await user.type(nameInput, "Trend Core Renamed");
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    expect(
      await screen.findByRole("heading", { level: 1, name: "Trend Core Renamed" })
    ).toBeInTheDocument();
    expect(patchBodies).toEqual([{ name: "Trend Core Renamed" }]);

    // 2. Check Lifecycle step while blocked -> Activate & Shadow must be disabled (A11)
    await user.click(screen.getByRole("button", { name: /Lifecycle & Activation/i }));
    expect(screen.getByRole("button", { name: "Start in shadow" })).toBeDisabled();
    expect(screen.getByRole("button", { name: /Activate on paper/i })).toBeDisabled();

    // 3. Limits & Risk with client check + Step-Up grant
    await user.click(screen.getByRole("button", { name: /Limits & Risk/i }));
    await user.type(screen.getByLabelText("Allocated capital ($)"), "25000");
    await user.type(screen.getByLabelText("Max per order ($)"), "15000");
    await user.type(screen.getByLabelText("Max traded per day ($)"), "10000");
    await user.type(screen.getByLabelText("Max per position ($)"), "10000");
    await user.click(screen.getByRole("button", { name: "Save dollar limits" }));
    expect(
      await screen.findByText(/The per-order cap cannot be above the daily cap/i)
    ).toBeInTheDocument();

    await user.clear(screen.getByLabelText("Max per order ($)"));
    await user.type(screen.getByLabelText("Max per order ($)"), "5000");
    await user.click(screen.getByRole("button", { name: "Save dollar limits" }));

    expect(await screen.findByRole("heading", { name: "Confirm it is you" })).toBeInTheDocument();
    await user.type(screen.getByLabelText("Password"), "owner-pw");
    await user.type(screen.getByLabelText("6-digit authenticator code"), "123456");
    await user.click(screen.getByRole("button", { name: "Confirm" }));
    await waitFor(() => expect(limitsAttempts).toBe(2));

    // 4. Write-once Pre-registration with ConfirmDialog
    await user.click(screen.getByRole("button", { name: /Pre-Registration/i }));
    await user.type(
      screen.getByLabelText("Hypothesis"),
      "Time-series momentum across diversified ETFs persists due to slow institutional capital flows."
    );
    await user.type(screen.getByLabelText("Max drawdown limit (required)"), "0.2");
    await user.click(screen.getByRole("button", { name: /Pre-register v1/i }));
    expect(await screen.findByRole("dialog", { name: /Pre-register v1\?/i })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Pre-register" }));
    expect(await screen.findByText(/Pre-registration locked \(write-once\)/i)).toBeInTheDocument();

    // 5. Research tab: Queue single backtest + Run one-time holdout into JobTracker
    await user.click(screen.getByRole("button", { name: /Backtest & Holdout/i }));
    await user.click(screen.getByRole("button", { name: /Run backtest/i }));
    expect(await screen.findByText(/Backtest queued/i)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Run one-time holdout" }));
    expect(await screen.findByRole("dialog", { name: /Run one-time holdout/i })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Run holdout once" }));
    expect(await screen.findByText(/One-time holdout queued/i)).toBeInTheDocument();

    // 6. Lifecycle tab: Activate on paper now unlocked -> triggers Step-Up -> Paper stage
    await user.click(screen.getByRole("button", { name: /Lifecycle & Activation/i }));
    const activateBtn = screen.getByRole("button", { name: /Activate on paper/i });
    expect(activateBtn).toBeEnabled();
    await user.click(activateBtn);

    expect(await screen.findByRole("heading", { name: "Confirm it is you" })).toBeInTheDocument();
    await user.type(screen.getByLabelText("Password"), "owner-pw");
    await user.type(screen.getByLabelText("6-digit authenticator code"), "654321");
    await user.click(screen.getByRole("button", { name: "Confirm" }));

    await waitFor(() => expect(activateAttempts).toBe(2));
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

    expect(
      await screen.findByRole("heading", { level: 1, name: "Deployment Alpha" })
    ).toBeInTheDocument();
    expect(screen.getByLabelText("Allocated capital ($)")).toHaveValue("25000");

    // Draft an unsaved hypothesis on Deployment Alpha
    await user.click(screen.getByRole("button", { name: /Pre-Registration/i }));
    await user.type(screen.getByLabelText("Hypothesis"), "Unsaved Alpha hypothesis draft");

    // Jump directly to Deployment Beta via Command Palette
    await user.keyboard("{Control>}k{/Control}");
    await user.click(await screen.findByRole("button", { name: /Deployment Beta/i }));
    expect(
      await screen.findByRole("heading", { level: 1, name: "Deployment Beta" })
    ).toBeInTheDocument();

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
          summary: { sharpe: 1.18, cagr: 0.125, max_dd: 0.072 },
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
    expect(screen.getByText("1.18")).toBeInTheDocument();
    expect(screen.getByText("+12.50%")).toBeInTheDocument();
    expect(screen.getByText("7.20%")).toBeInTheDocument();
    expect(document.body.textContent).not.toContain("[object Object]");
  });
});
