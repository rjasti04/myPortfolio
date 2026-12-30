import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "@/App";
import { AUTH_TOKEN_KEY } from "@/api/auth";
import {
  jsonResponse,
  makeAdminUser,
  makeAlertsOut,
  makeCatalog,
  makeDeploymentSummary,
  makeJwt,
  makeNavOut,
  makeExposureOut,
  makeOrdersOut,
  makeFillsOut,
  makeOverview,
  makePresets,
  makeResearchUser,
  makeRiskEvent,
} from "./fixtures";

describe("Quant Desk Overview & Kill Switch (R14)", () => {
  beforeEach(() => {
    window.localStorage.clear();
    window.history.replaceState({}, "", "/");
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("shows account figures, the strategy board and risk events, and lets the admin stop trading and allow it again after a step-up", async () => {
    const user = userEvent.setup();
    window.localStorage.setItem(AUTH_TOKEN_KEY, makeJwt("admin-1"));

    let killEngaged = false;
    let killReason: string | null = null;
    let releaseAttempts = 0;

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.endsWith("/auth/me")) return jsonResponse(makeAdminUser());
      if (url.endsWith("/quant/overview")) {
        return jsonResponse(
          makeOverview({
            equity: null,
            equity_date: null,
            controls: {
              kill_switch_engaged: killEngaged,
              engaged_at: killEngaged ? "2026-12-19T15:00:00Z" : null,
              engaged_by: killEngaged ? "owner" : null,
              engaged_reason: killReason,
              released_at: null,
              updated_at: "2026-12-19T15:00:00Z",
            },
            deployments: [
              makeDeploymentSummary({ name: "Trend Core Alpha" }),
              makeDeploymentSummary({
                id: "22222222-2222-2222-2222-222222222222",
                name: "Untested Draft Strategy",
                stage: "draft",
                latest_verdict: null,
                verdict_state: "none",
                allocated_capital: null,
              }),
            ],
            recent_risk_events: [makeRiskEvent()],
          }),
        );
      }
      if (url.endsWith("/quant/step-up")) {
        return jsonResponse({ granted: true });
      }
      if (url.endsWith("/quant/kill-switch") && init?.method === "POST") {
        const body = JSON.parse(String(init.body ?? "{}")) as {
          engaged: boolean;
          reason?: string;
        };
        if (body.engaged) {
          killEngaged = true;
          killReason = body.reason ?? null;
          return jsonResponse({
            kill_switch_engaged: true,
            engaged_at: "2026-12-19T15:00:00Z",
            engaged_by: "owner",
            engaged_reason: killReason,
            released_at: null,
            updated_at: "2026-12-19T15:00:00Z",
          });
        }
        releaseAttempts += 1;
        if (releaseAttempts === 1) {
          return jsonResponse({ detail: "step_up_required" }, 403);
        }
        killEngaged = false;
        killReason = null;
        return jsonResponse({
          kill_switch_engaged: false,
          engaged_at: null,
          engaged_by: null,
          engaged_reason: null,
          released_at: "2026-12-19T15:05:00Z",
          updated_at: "2026-12-19T15:05:00Z",
        });
      }
      return jsonResponse({}, 404);
    });

    render(<App basename="/" />);

    expect(await screen.findByRole("heading", { level: 1, name: /waiting for you/i })).toBeInTheDocument();
    // Null equity renders em-dash rather than inventing zero
    expect(screen.getByText("No paper sessions yet")).toBeInTheDocument();
    // R16: The strategy name appears on the board and on the recent risk event
    expect(screen.getAllByText("Trend Core Alpha").length).toBeGreaterThanOrEqual(2);
    // R6: An untested draft says what to do next, not that a verdict is pending
    expect(screen.getByText("Write down what you expect, then run its first test.")).toBeInTheDocument();
    expect(screen.getByText(/The strategy's volatility limit/i)).toBeInTheDocument();
    expect(screen.getByText("Off, trading allowed")).toBeInTheDocument();

    // Stop all trading: a dialog confirms it and takes an optional reason
    await user.click(screen.getByRole("button", { name: "Stop all trading" }));
    const dialog = await screen.findByRole("dialog", { name: "Stop all trading?" });
    await user.type(within(dialog).getByLabelText("Reason (optional)"), "Vol spike check");
    expect(killEngaged).toBe(false);
    await user.click(within(dialog).getByRole("button", { name: "Stop all trading" }));

    expect(await screen.findByText("On, no new orders")).toBeInTheDocument();
    expect(screen.getByText(/Vol spike check/)).toBeInTheDocument();

    // Release kill switch requires Step-Up re-authentication
    await user.click(screen.getByRole("button", { name: "Allow trading again" }));
    expect(await screen.findByRole("heading", { name: "Confirm it is you" })).toBeInTheDocument();
    await user.type(screen.getByLabelText("Password"), "owner-pw");
    await user.type(screen.getByLabelText("6-digit authenticator code"), "654321");
    await user.click(screen.getByRole("button", { name: "Confirm" }));

    await waitFor(() => {
      expect(screen.getByText("Off, trading allowed")).toBeInTheDocument();
    });
    expect(releaseAttempts).toBe(2);
  });

  it("renders kill switch strictly read-only for ADR-037 research-only superusers", async () => {
    window.localStorage.setItem(AUTH_TOKEN_KEY, makeJwt("super-1"));

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("/auth/me")) return jsonResponse(makeResearchUser());
      if (url.endsWith("/quant/overview")) return jsonResponse(makeOverview());
      return jsonResponse({}, 404);
    });

    render(<App basename="/" />);

    expect(await screen.findByRole("heading", { level: 1, name: /waiting for you/i })).toBeInTheDocument();
    expect(screen.getByText("Off, trading allowed")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Stop all trading" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Allow trading again" })).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Reason (optional)")).not.toBeInTheDocument();
  });

  it("navigates to target drill-down screens when clicking KPI cards (R16)", async () => {
    const user = userEvent.setup();
    window.localStorage.setItem(AUTH_TOKEN_KEY, makeJwt("admin-1"));

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("/auth/me")) return jsonResponse(makeAdminUser());
      if (url.endsWith("/quant/overview")) return jsonResponse(makeOverview());
      if (url.endsWith("/quant/nav")) return jsonResponse(makeNavOut());
      if (url.endsWith("/quant/exposure")) return jsonResponse(makeExposureOut());
      if (url.endsWith("/quant/orders")) return jsonResponse(makeOrdersOut());
      if (url.endsWith("/quant/fills")) return jsonResponse(makeFillsOut());
      if (url.includes("/quant/alerts")) return jsonResponse(makeAlertsOut());
      if (url.endsWith("/quant/catalog")) return jsonResponse(makeCatalog());
      if (url.endsWith("/quant/presets")) return jsonResponse(makePresets());
      return jsonResponse({}, 404);
    });

    render(<App basename="/" />);
    expect(await screen.findByRole("heading", { level: 1, name: /waiting for you/i })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /Paper account/ }));
    expect(await screen.findByRole("heading", { level: 1, name: "Paper book" })).toBeInTheDocument();
  });

  it("leads with the exact count and gives each waiting strategy its whole instruction and one way to the step that clears it (R5)", async () => {
    window.localStorage.setItem(AUTH_TOKEN_KEY, makeJwt("admin-1"));
    const funded = "33333333-3333-3333-3333-333333333333";
    const draft = "44444444-4444-4444-4444-444444444444";
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("/auth/me")) return jsonResponse(makeAdminUser());
      if (url.endsWith("/quant/nav")) return jsonResponse(makeNavOut());
      if (url.includes("/quant/alerts")) return jsonResponse({ alerts: [] });
      if (url.endsWith("/quant/overview")) {
        return jsonResponse(
          makeOverview({
            deployments: [
              makeDeploymentSummary({ name: "Already Running", stage: "paper" }),
              makeDeploymentSummary({
                id: funded,
                name: "Needs Money",
                stage: "backtested",
                active_version: null,
                latest_verdict: "validated",
                verdict_state: "judged",
                allocated_capital: null,
              }),
              makeDeploymentSummary({
                id: draft,
                name: "Fresh Draft",
                stage: "draft",
                active_version: null,
                latest_verdict: null,
                verdict_state: "none",
                allocated_capital: null,
              }),
            ],
          }),
        );
      }
      return jsonResponse({}, 404);
    });

    render(<App basename="/" />);
    expect(
      await screen.findByRole("heading", { level: 1, name: "2 strategies are waiting for you" }),
    ).toBeInTheDocument();

    for (const [name, instruction, action, href] of [
      [
        "Needs Money",
        "Tested. Set its money limits before it can run on paper. Shadow needs no limits.",
        "Set money limits",
        `/deployments/${funded}?step=limits`,
      ],
      // The list cannot say which first step a draft is on, so its own page picks the step.
      [
        "Fresh Draft",
        "Write down what you expect, then run its first test.",
        "Continue setup",
        `/deployments/${draft}`,
      ],
    ] as const) {
      const row = screen.getByRole("heading", { level: 2, name }).closest("li")!;
      const text = within(row).getByText(instruction);
      for (let el: HTMLElement | null = text; el && el !== row.parentElement; el = el.parentElement) {
        expect(el.className).not.toMatch(/truncate|line-clamp|text-ellipsis|overflow-hidden/);
      }
      // One for the desktop track and one for the phone row; a media query shows only one.
      const links = within(row).getAllByRole("link", { name: `${action}: ${name}` });
      expect(new Set(links.map((link) => link.getAttribute("href")))).toEqual(new Set([href]));
    }

    const running = screen.getByRole("heading", { level: 2, name: "Already Running" }).closest("li")!;
    expect(within(running).getAllByRole("link")).toHaveLength(1);
  });
});
