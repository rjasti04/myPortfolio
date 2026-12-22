import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "@/App";
import { AUTH_TOKEN_KEY } from "@/api/auth";
import {
  B2_SECTIONS,
  computeMonthlyAnnualReturns,
  extractHoldoutSummaryMetrics,
  extractSensitivityPlateau,
  normalizeRunsForComparison,
} from "@/lib/analytics";
import { getValidationPollInterval } from "@/pages/ValidationPage";
import {
  jsonResponse,
  makeAdminUser,
  makeBacktestOut,
  makeBacktestSummary,
  makeCatalog,
  makeDeploymentSummary,
  makeJwt,
  makeOverview,
} from "./fixtures";

describe("Quant PR 3 Research, ECharts Tables, Backtests, Validation Tearsheet & Compare (R17–R20)", () => {
  beforeEach(() => {
    window.localStorage.clear();
    window.localStorage.setItem(AUTH_TOKEN_KEY, makeJwt("admin-1"));
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("computes deterministic monthly/annual returns and base-100 multi-run normalization (R17, R20)", () => {
    const monthly = computeMonthlyAnnualReturns(
      ["2023-01-06", "2023-01-27", "2023-02-24", "2024-01-26"],
      [1.0, 1.05, 1.155, 1.2705],
    );
    expect(monthly).toHaveLength(2);
    expect(monthly[0]?.year).toBe(2023);
    expect(monthly[0]?.months[0]).toBeCloseTo(0.05, 6);
    expect(monthly[0]?.months[1]).toBeCloseTo(0.1, 6);
    expect(monthly[0]?.annual).toBeCloseTo(0.155, 6);
    expect(monthly[1]?.months[0]).toBeCloseTo(0.1, 6);

    const runA = makeBacktestOut({
      id: "run-a",
      deployment_name: "Alpha",
      weekly_series: { dates: ["2024-01-05", "2024-01-12"], nav: [2.0, 2.2] },
    });
    const runB = makeBacktestOut({
      id: "run-b",
      deployment_name: "Beta",
      weekly_series: { dates: ["2024-01-12", "2024-01-19"], nav: [1.0, 1.2] },
    });
    const aligned = normalizeRunsForComparison([runA, runB]);
    expect(aligned.dates).toEqual(["2024-01-05", "2024-01-12", "2024-01-19"]);
    expect(aligned.runs[0]?.values[0]).toBeCloseTo(100, 6);
    expect(aligned.runs[0]?.values[1]).toBeCloseTo(110, 6);
    expect(aligned.runs[0]?.values[2]).toBeNull();
    expect(aligned.runs[1]?.values[0]).toBeNull();
    expect(aligned.runs[1]?.values[1]).toBeCloseTo(100, 6);
    expect(aligned.runs[1]?.values[2]).toBeCloseTo(120, 6);
  });

  it("queues Single and Combined backtests into persistent JobTracker and opens Compare from history (R18)", async () => {
    const user = userEvent.setup();
    window.history.replaceState({}, "", "/backtests");

    const dep1 = makeDeploymentSummary({ id: "dep-1", name: "Trend Core" });
    const dep2 = makeDeploymentSummary({ id: "dep-2", name: "Factor Core" });
    const depDraft = makeDeploymentSummary({
      id: "dep-draft",
      name: "Unpreregistered Draft",
      stage: "draft",
      latest_verdict: null,
      verdict_state: "none",
      allocated_capital: null,
    });
    const run1 = makeBacktestSummary({ id: "run-1", deployment_name: "Trend Core", mode: "single" });
    const run2 = makeBacktestSummary({
      id: "run-2",
      deployment_name: "Factor Core",
      mode: "walk_forward",
      verdict: null,
      verdict_state: "not_judged",
      sensitivity_status: "none",
    });

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.endsWith("/auth/me")) return jsonResponse(makeAdminUser());
      if (url.endsWith("/quant/overview")) return jsonResponse(makeOverview());
      if (url.endsWith("/quant/deployments")) {
        return jsonResponse({ deployments: [dep1, dep2, depDraft] });
      }
      if (url.includes("/quant/backtests?limit=")) return jsonResponse({ runs: [run1, run2] });
      if (url.endsWith("/quant/backtests/run-1"))
        return jsonResponse(makeBacktestOut({ id: "run-1", deployment_name: "Trend Core" }));
      if (url.endsWith("/quant/backtests/run-2"))
        return jsonResponse(makeBacktestOut({ id: "run-2", deployment_name: "Factor Core" }));
      if (url.endsWith("/quant/backtests") && init?.method === "POST") {
        return jsonResponse(
          {
            jobs: [
              {
                id: "job-bt-99",
                kind: "backtest",
                status: "queued",
                priority: 1,
                progress: 0,
                deployment_id: dep1.id,
                error: null,
                result: null,
                created_at: "2026-12-19T16:00:00Z",
                started_at: null,
                finished_at: null,
              },
            ],
          },
          202,
        );
      }
      return jsonResponse({}, 404);
    });

    render(<App basename="/" />);

    expect(await screen.findByRole("heading", { level: 1, name: "Backtests" })).toBeInTheDocument();
    expect(screen.getByText("Not judged")).toBeInTheDocument();
    // R14: Un-preregistered draft deployment shows direct Pre-register link
    expect(screen.getByRole("link", { name: /Pre-register/i })).toHaveAttribute(
      "href",
      "/deployments/dep-draft?step=prereg",
    );

    // Selecting 0 deployments shows validation error
    await user.click(screen.getByRole("button", { name: "Queue backtest" }));
    expect(await screen.findByText(/Choose at least one deployment/i)).toBeInTheDocument();

    // Select Trend Core and queue Single backtest -> enters persistent JobTracker
    await user.click(screen.getByRole("checkbox", { name: /Trend Core.*T1/i }));
    await user.click(screen.getByRole("button", { name: "Queue backtest" }));
    expect(await screen.findByText(/Queued 1 backtest job/i)).toBeInTheDocument();
    expect(screen.getByText(/Single · Trend Core/i)).toBeInTheDocument();

    // Select 1 run -> R14 contextual compare bar shows 1-selected hint, then 2nd run enables Compare
    await user.click(screen.getByLabelText(/Select Trend Core v2 for comparison/i));
    expect(screen.getByText(/1 of 2–4 runs selected/i)).toBeInTheDocument();
    await user.click(screen.getByLabelText(/Select Factor Core v2 for comparison/i));
    await user.click(screen.getAllByRole("button", { name: /Compare selected \(2\)/i })[0]!);
    expect(await screen.findByRole("heading", { level: 1, name: "Compare Runs" })).toBeInTheDocument();
  });

  it("renders all 5 Validation Tearsheet tabs, ECharts data-table fallbacks, 60+ B2 diagnostics filter, and one-time Holdout (R17, R19)", async () => {
    const user = userEvent.setup();
    const run = makeBacktestOut({
      id: "run-full-1",
      deployment_name: "Multi-Asset Trend <script>alert(1)</script>",
      data_quality: {
        flagged: true,
        reasons: [
          {
            code: "unexplained_moves",
            dataset: "SEP",
            count: 3,
            rows: 1000,
            share: 0.003,
            threshold: 0.001,
          },
        ],
      },
      snapshot: {
        id: "22222222-2222-2222-2222-222222222222",
        kind: "daily",
        session_date: "2026-12-18",
        status: "passed",
        warnings: [{ code: "corporate_action_gap", dataset: "SEP", count: 1 }],
      },
      family_holdout: {
        used_at: "2026-12-10T10:00:00Z",
        deployment_id: "11111111-1111-1111-1111-111111111111",
        deployment_name: "Multi-Asset Trend",
        version: 1,
        own: false,
        count: 1,
      },
      gate_results: [
        ...makeBacktestOut().gate_results!,
        {
          name: "max_dd_max",
          value: 0.24,
          threshold: 0.2,
          passed: false,
          applicable: true,
          note: "Exceeded 20% ceiling",
        },
      ],
    });
    window.history.replaceState({}, "", `/validation/${run.id}`);

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.endsWith("/auth/me")) return jsonResponse(makeAdminUser());
      if (url.endsWith("/quant/overview")) return jsonResponse(makeOverview());
      if (url.endsWith("/quant/catalog")) return jsonResponse(makeCatalog());
      if (url.includes("/quant/backtests?limit=")) return jsonResponse({ runs: [run] });
      if (url.endsWith(`/quant/backtests/${run.id}`)) return jsonResponse(run);
      if (url.endsWith(`/quant/backtests/${run.id}/holdout`) && init?.method === "POST") {
        return jsonResponse(
          {
            id: "job-holdout-7",
            kind: "backtest",
            status: "queued",
            priority: 1,
            progress: 0,
            deployment_id: run.deployment_id,
            error: null,
            result: null,
            created_at: "2026-12-19T16:10:00Z",
            started_at: null,
            finished_at: null,
          },
          202,
        );
      }
      return jsonResponse({}, 404);
    });

    const { container } = render(<App basename="/" />);

    // Tab 1: Summary & Gates (+ XSS inertness)
    expect(
      await screen.findByRole("heading", {
        level: 1,
        name: /Multi-Asset Trend <script>alert\(1\)<\/script>/i,
      }),
    ).toBeInTheDocument();
    expect(container.querySelector("script")).toBeNull();
    // R13: Direct Deployment workspace link, data_quality + snapshot warnings, and Failed-only gate filter
    expect(screen.getByRole("link", { name: /Deployment workspace/i })).toHaveAttribute(
      "href",
      `/deployments/${encodeURIComponent(run.deployment_id)}`,
    );
    expect(screen.getByText(/Snapshot data-quality caveat/i)).toBeInTheDocument();
    expect(screen.getByText(/Unexplained moves/i)).toBeInTheDocument();
    expect(screen.getByText(/Corporate action gap \(SEP: 1\)/i)).toBeInTheDocument();
    expect(screen.getByText("Trial-family holdout already spent")).toBeInTheDocument();
    expect(screen.getByText("Exceeds 0.95 floor across 4 trials")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /Failed only \(1\)/i }));
    expect(screen.getByText("Exceeded 20% ceiling")).toBeInTheDocument();
    expect(screen.queryByText("Exceeds 0.95 floor across 4 trials")).not.toBeInTheDocument();

    // Tab 2: Performance & Curves -> Equity, Drawdown, Monthly Returns, Rolling 36m Sharpe + <details> tables + PNG buttons
    await user.click(screen.getByRole("tab", { name: /Performance & Curves/i }));
    expect(window.location.search).toContain("tab=curves");
    expect(screen.getByText("Equity Curve (Net vs Frictionless NAV)")).toBeInTheDocument();
    expect(screen.getByText("Underwater Drawdown")).toBeInTheDocument();
    expect(screen.getByText("Monthly & Annual Returns (%)")).toBeInTheDocument();
    expect(screen.getByText("Rolling 36-Month Sharpe")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Export Equity Curve/i })).toBeInTheDocument();
    expect(screen.getByText(/Data table: Equity Curve/i)).toBeInTheDocument();

    // Tab 3: Robustness & Sensitivity -> Unwraps real nested `run.sensitivity.plateau` payload (R15 cleaned labels)
    await user.click(screen.getByRole("tab", { name: /Robustness & Sensitivity/i }));
    expect(screen.getByText("Parameter plateau summary")).toBeInTheDocument();
    expect(screen.getByText("97%")).toBeInTheDocument();
    expect(screen.getByText("0.91")).toBeInTheDocument();
    expect(screen.getByText("Sensitivity Tornado (Ratio to Default)")).toBeInTheDocument();
    expect(screen.getByText("Heatmap: Lookback days × Cost multiplier")).toBeInTheDocument();

    // Tab 4: Analytical Diagnostics -> Structured sections (incl. significance.skew/kurtosis), Subperiods, Factor Betas, IC Decay, Quintiles, Filter
    await user.click(screen.getByRole("tab", { name: /Analytical Diagnostics/i }));
    expect(screen.getByText("Return & Risk")).toBeInTheDocument();
    expect(screen.getByText("Tail Risk & Distribution")).toBeInTheDocument();
    expect(screen.getByText("Return skewness (PSR/DSR)")).toBeInTheDocument();
    expect(screen.getByText("Return kurtosis (PSR/DSR)")).toBeInTheDocument();
    expect(screen.getByText("Stationary Block Bootstrap")).toBeInTheDocument();
    expect(screen.getByText("Regime Subperiods")).toBeInTheDocument();
    expect(screen.getByText("Factor Regression Betas")).toBeInTheDocument();
    expect(screen.getByText("Return Attribution by Asset Class")).toBeInTheDocument();
    expect(screen.getByText("Signal IC Decay (1–12 Months)")).toBeInTheDocument();
    expect(screen.getByText("Signal Quintile Returns (Q1 → Q5)")).toBeInTheDocument();

    await user.type(screen.getByLabelText("Filter analytical diagnostics"), "ulcer");
    expect(screen.getByText("Ulcer index")).toBeInTheDocument();
    expect(screen.queryByText("Stationary Block Bootstrap")).not.toBeInTheDocument();

    // Tab 5: Pre-Reg & Holdout -> ConfirmDialog -> queues holdout into JobTracker
    await user.click(screen.getByRole("tab", { name: /Pre-Reg & Holdout/i }));
    expect(screen.getByText(/Moskowitz, Ooi & Pedersen \(2012\)/i)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Run one-time holdout" }));
    expect(await screen.findByRole("dialog", { name: /Run one-time holdout/i })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Run holdout once" }));
    expect(await screen.findByText(/One-time holdout queued/i)).toBeInTheDocument();
  });

  it("shows live sensitivity grid progress when sensitivity_status is in_progress (R19)", async () => {
    const pendingRun = makeBacktestOut({
      id: "run-sens-pending",
      verdict: null,
      sensitivity_status: "in_progress",
      sensitivity: { done: 42, total: 120 },
    });
    window.history.replaceState({}, "", `/validation/${pendingRun.id}`);

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("/auth/me")) return jsonResponse(makeAdminUser());
      if (url.endsWith("/quant/overview")) return jsonResponse(makeOverview());
      if (url.endsWith("/quant/catalog")) return jsonResponse(makeCatalog());
      if (url.includes("/quant/backtests?limit=")) return jsonResponse({ runs: [pendingRun] });
      if (url.endsWith(`/quant/backtests/${pendingRun.id}`)) return jsonResponse(pendingRun);
      return jsonResponse({}, 404);
    });

    render(<App basename="/" />);

    expect(await screen.findByText(/Sensitivity grid running: 42 of 120 configurations complete/i)).toBeInTheDocument();

    // Polling runs at 3s only when healthy + unsettled, and halts immediately on query error.
    expect(getValidationPollInterval("success", null, pendingRun)).toBe(3000);
    expect(getValidationPollInterval("error", new Error("429"), pendingRun)).toBe(false);
    expect(getValidationPollInterval("success", new Error("transient"), pendingRun)).toBe(false);
    expect(getValidationPollInterval("success", null, makeBacktestOut({ sensitivity_status: "done" }))).toBe(false);
  });

  it("compares 2 selected runs with normalized equity overlay, numeric deltas, and CSV export (R20)", async () => {
    const user = userEvent.setup();
    const createUrlSpy = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:compare-csv");
    const revokeUrlSpy = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    const anchorClickSpy = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});

    const run1 = makeBacktestOut({
      id: "run-cmp-1",
      deployment_name: "Trend Alpha",
      metrics: { ...makeBacktestOut().metrics, sharpe: 1.1, max_dd: 0.16 },
    });
    const run2 = makeBacktestOut({
      id: "run-cmp-2",
      deployment_name: "Trend Beta",
      metrics: { ...makeBacktestOut().metrics, sharpe: 1.35, max_dd: 0.11 },
    });
    window.history.replaceState({}, "", "/compare?runs=run-cmp-1,run-cmp-2");

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("/auth/me")) return jsonResponse(makeAdminUser());
      if (url.endsWith("/quant/overview")) return jsonResponse(makeOverview());
      if (url.includes("/quant/backtests?limit=")) return jsonResponse({ runs: [run1, run2] });
      if (url.endsWith("/quant/backtests/run-cmp-1")) return jsonResponse(run1);
      if (url.endsWith("/quant/backtests/run-cmp-2")) return jsonResponse(run2);
      return jsonResponse({}, 404);
    });

    render(<App basename="/" />);

    expect(await screen.findByText("Normalized Equity Comparison (Base = 100)")).toBeInTheDocument();
    expect(screen.getByText("(+0.25)")).toBeInTheDocument();
    // R14: Run header links directly to tearsheet and lower max_dd (-5.00%) is marked Improved vs Run #1
    expect(screen.getByRole("link", { name: /#2 Trend Beta v2/i })).toHaveAttribute("href", "/validation/run-cmp-2");
    const ddDelta = screen.getByText("(−5.00%)").closest("span[title]");
    expect(ddDelta).toHaveAttribute("title", "Improved vs Run #1");

    await user.click(screen.getByRole("button", { name: "Export diff CSV" }));
    await waitFor(() => expect(createUrlSpy).toHaveBeenCalledTimes(1));
    expect(anchorClickSpy).toHaveBeenCalledTimes(1);
    expect(revokeUrlSpy).toHaveBeenCalledWith("blob:compare-csv");

    anchorClickSpy.mockRestore();
    createUrlSpy.mockRestore();
    revokeUrlSpy.mockRestore();
  });

  it("maintains 78/78 B2_KEYS parity and unwraps real nested worker holdout & sensitivity payloads (R19)", async () => {
    const user = userEvent.setup();

    // Verify all 78 server/quant_worker/engine/metrics.py:B2_KEYS are represented across B2_SECTIONS + structured widgets
    const structuredB2Paths = new Set([
      "benchmark.factor.betas",
      "implementation.holding_period",
      "signal.ic_decay",
      "signal.by_asset_class",
      "stability.rolling36_sharpe",
      "stability.subperiods",
    ]);
    const coveredPaths = new Set<string>(structuredB2Paths);
    for (const section of B2_SECTIONS) {
      for (const field of section.fields) {
        coveredPaths.add(field.path);
      }
    }
    const serverB2Keys = [
      "return_risk.cagr",
      "return_risk.vol",
      "return_risk.sharpe",
      "return_risk.sharpe_lo",
      "return_risk.sharpe_se_lo",
      "return_risk.sortino",
      "return_risk.calmar",
      "drawdown.max_dd",
      "drawdown.avg_dd",
      "drawdown.longest_underwater_sessions",
      "drawdown.ulcer",
      "drawdown.cdar95",
      "tail.var95_daily",
      "tail.cvar95_daily",
      "tail.var99_daily",
      "tail.cvar99_daily",
      "tail.var95_monthly",
      "tail.cvar95_monthly",
      "tail.var99_monthly",
      "tail.cvar99_monthly",
      "tail.skew",
      "tail.excess_kurtosis",
      "tail.worst_day",
      "tail.worst_month",
      "tail.tail_ratio",
      "tail.monthly_vol",
      "tail.es99_monthly_over_sigma",
      "benchmark.equity.beta",
      "benchmark.equity.correlation",
      "benchmark.equity.up_capture",
      "benchmark.equity.down_capture",
      "benchmark.sixty_forty.beta",
      "benchmark.sixty_forty.correlation",
      "benchmark.sixty_forty.up_capture",
      "benchmark.sixty_forty.down_capture",
      "benchmark.template.information_ratio",
      "benchmark.template.tracking_error",
      "benchmark.factor.alpha",
      "benchmark.factor.alpha_t",
      "benchmark.factor.betas",
      "implementation.turnover_annual_one_way",
      "implementation.cost_drag_bp",
      "implementation.break_even_cost_multiple",
      "implementation.holding_period",
      "implementation.effective_n_mean",
      "signal.ic_mean",
      "signal.ic_ir",
      "signal.ic_t_nw",
      "signal.ic_decay",
      "signal.quintile_monotonicity",
      "signal.quintile_spread",
      "signal.long_contribution",
      "signal.short_contribution",
      "signal.by_asset_class",
      "signal.worst_equity_months_return",
      "concentration.top5pct_months_pnl_share",
      "concentration.ex_top10_months_sharpe",
      "stability.rolling36_sharpe",
      "stability.rolling36_positive_share",
      "stability.subperiods",
      "significance.psr_zero",
      "significance.psr_haircut",
      "significance.dsr",
      "significance.n_trials",
      "significance.trial_sharpe_variance",
      "significance.skew",
      "significance.kurtosis",
      "significance.n_obs",
      "significance.expected_max_sharpe",
      "significance.min_trl_obs",
      "significance.min_trl_years",
      "bootstrap.sharpe_p5",
      "bootstrap.sharpe_p50",
      "bootstrap.sharpe_p95",
      "bootstrap.max_dd_p5",
      "bootstrap.max_dd_p50",
      "bootstrap.max_dd_p95",
      "bootstrap.p_loss",
    ];
    expect(serverB2Keys).toHaveLength(78);
    expect(serverB2Keys.filter((k) => !coveredPaths.has(k))).toEqual([]);

    // Unwrapping helpers handle nested worker payloads, diagnostics fallback, and flat payloads
    expect(
      extractSensitivityPlateau({ status: "complete", plateau: { plateau: true, joint_positive_share: 0.92 } }, null)
        ?.joint_positive_share,
    ).toBe(0.92);
    expect(
      extractSensitivityPlateau(null, { sensitivity: { plateau: false, joint_median_r: 0.61 } })?.joint_median_r,
    ).toBe(0.61);
    expect(
      extractHoldoutSummaryMetrics({
        summary: { sharpe: 1.12, cagr: 0.114, max_dd: 0.085 },
        weekly_series: { dates: ["2024-01-05"], nav: [1.0] },
      })?.sharpe,
    ).toBe(1.12);

    // ValidationPage Tab 5 renders real nested worker holdout.metrics.summary without [object Object]
    const runWithHoldout = makeBacktestOut({
      id: "run-with-holdout",
      holdout: {
        id: "holdout-1",
        deployment_version_id: "ver-1",
        backtest_run_id: "run-with-holdout",
        snapshot_id: "snap-1",
        holdout_start: "2024-01-02",
        holdout_end: "2025-12-31",
        passed: true,
        metrics: {
          summary: { sharpe: 1.12, cagr: 0.114, max_dd: 0.085 },
          weekly_series: { dates: ["2024-01-05"], nav: [1.0] },
          drawdown: { max_dd: 0.085 },
          significance: { dsr: 0.91 },
          pass_rule: "net excess Sharpe > 0 and max DD within the limit",
        },
        created_at: "2026-12-19T17:00:00Z",
      },
    });
    window.history.replaceState({}, "", `/validation/${runWithHoldout.id}`);

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("/auth/me")) return jsonResponse(makeAdminUser());
      if (url.endsWith("/quant/overview")) return jsonResponse(makeOverview());
      if (url.endsWith("/quant/catalog")) return jsonResponse(makeCatalog());
      if (url.includes("/quant/backtests?limit=")) return jsonResponse({ runs: [runWithHoldout] });
      if (url.endsWith(`/quant/backtests/${runWithHoldout.id}`)) return jsonResponse(runWithHoldout);
      return jsonResponse({}, 404);
    });

    render(<App basename="/" />);
    await user.click(await screen.findByRole("tab", { name: /Pre-Reg & Holdout/i }));
    // R13: Both Holdout summary and Committed metrics vs. achieved results table render 1.12 cleanly
    expect(screen.getByText(/Committed metrics vs\. achieved results/i)).toBeInTheDocument();
    expect(screen.getAllByText("1.12").length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText("+11.40%")).toBeInTheDocument();
    expect(screen.getAllByText("8.50%").length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText(/net excess Sharpe > 0/i)).toBeInTheDocument();
    expect(document.body.textContent).not.toContain("[object Object]");
  });
});
