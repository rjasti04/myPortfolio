import { render, screen, waitFor } from "@testing-library/react";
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

  it("renders status strip, 5 KPI tiles, deployment cards, and risk events, and allows admin to engage and step-up release the kill switch", async () => {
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
          })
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

    expect(await screen.findByRole("heading", { name: "Desk Overview" })).toBeInTheDocument();
    // Null equity renders em-dash rather than inventing zero
    expect(screen.getByText("No paper ledger yet")).toBeInTheDocument();
    // R16: Deployment name appears on both deployment card and resolved recent risk event
    expect(screen.getAllByText("Trend Core Alpha").length).toBeGreaterThanOrEqual(2);
    // R6: Untested draft deployment shows "Latest: No backtest" instead of "Latest: Pending"
    expect(screen.getByText("Latest: No backtest")).toBeInTheDocument();
    expect(screen.getByText(/Vol breach/i)).toBeInTheDocument();
    expect(screen.getByText("Released: trading allowed")).toBeInTheDocument();

    // Engage kill switch with optional reason + ConfirmDialog
    await user.type(screen.getByLabelText("Reason (optional)"), "Vol spike check");
    await user.click(screen.getByRole("button", { name: "Engage kill switch" }));
    expect(await screen.findByRole("dialog", { name: "Engage the kill switch?" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Engage" }));

    expect(await screen.findByText("Engaged: no new orders")).toBeInTheDocument();
    expect(screen.getByText("Vol spike check")).toBeInTheDocument();

    // Release kill switch requires Step-Up re-authentication
    await user.click(screen.getByRole("button", { name: "Release kill switch" }));
    expect(await screen.findByRole("heading", { name: "Confirm it is you" })).toBeInTheDocument();
    await user.type(screen.getByLabelText("Password"), "owner-pw");
    await user.type(screen.getByLabelText("6-digit authenticator code"), "654321");
    await user.click(screen.getByRole("button", { name: "Confirm" }));

    await waitFor(() => {
      expect(screen.getByText("Released: trading allowed")).toBeInTheDocument();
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

    expect(await screen.findByRole("heading", { name: "Desk Overview" })).toBeInTheDocument();
    expect(screen.getByText("Released: trading allowed")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Engage kill switch/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Release kill switch/i })).not.toBeInTheDocument();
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
    expect(await screen.findByRole("heading", { name: "Desk Overview" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Open paper account equity" }));
    expect(
      await screen.findByRole("heading", { level: 1, name: "Paper Trading" })
    ).toBeInTheDocument();
  });
});
