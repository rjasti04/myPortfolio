import { useState } from "react";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { quantSend } from "@/api/client";
import { createQuantQueryClient } from "@/api/queries";
import { AuthProvider, useAuth } from "@/auth/AuthContext";
import { StepUpProvider, useStepUp } from "@/auth/StepUpContext";
import { jsonResponse, makeAdminUser, makeJwt, makeOverview, makeResearchUser } from "./fixtures";

function StepUpHarness() {
  const { gate } = useAuth();
  const { withStepUp } = useStepUp();
  const [status, setStatus] = useState("idle");

  return (
    <div>
      <span data-testid="gate">{gate}</span>
      <span data-testid="result">{status}</span>
      <button
        type="button"
        onClick={async () => {
          const res = await withStepUp(() =>
            quantSend<{ released: boolean }>("/kill-switch", {
              method: "POST",
              json: { engaged: false },
            }),
          );
          if (!res) setStatus("cancelled");
          else if (res.ok) setStatus("succeeded");
          else setStatus(`refused:${res.code}`);
        }}
      >
        Release kill switch
      </button>
    </div>
  );
}

describe("Quant Step-Up re-authentication modal (R11)", () => {
  beforeEach(() => {
    window.localStorage.clear();
    window.localStorage.setItem("rj_access_token", makeJwt());
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("opens step-up modal on 403 step_up_required for admin and retries once after grant", async () => {
    const user = userEvent.setup();
    let killCalls = 0;

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("/auth/me")) return jsonResponse(makeAdminUser());
      if (url.endsWith("/quant/overview")) return jsonResponse(makeOverview());
      if (url.endsWith("/quant/step-up")) return jsonResponse({ granted: true }, 200);
      if (url.endsWith("/quant/kill-switch")) {
        killCalls += 1;
        if (killCalls === 1) return jsonResponse({ detail: "step_up_required" }, 403);
        return jsonResponse({ released: true }, 200);
      }
      return jsonResponse({}, 404);
    });

    const qc = createQuantQueryClient();
    render(
      <QueryClientProvider client={qc}>
        <AuthProvider>
          <StepUpProvider>
            <StepUpHarness />
          </StepUpProvider>
        </AuthProvider>
      </QueryClientProvider>,
    );

    // Wait for AuthProvider to admit admin
    await screen.findByText("admitted");

    await user.click(screen.getByRole("button", { name: "Release kill switch" }));
    expect(await screen.findByRole("heading", { name: "Confirm it is you" })).toBeInTheDocument();

    await user.type(screen.getByLabelText("Password"), "owner-pw");
    await user.type(screen.getByLabelText("6-digit authenticator code"), "654321");
    await user.click(screen.getByRole("button", { name: "Confirm" }));

    expect(await screen.findByTestId("result")).toHaveTextContent("succeeded");
    expect(killCalls).toBe(2);
  });

  it("never opens step-up modal for ADR-037 research-only superuser", async () => {
    const user = userEvent.setup();

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("/auth/me")) return jsonResponse(makeResearchUser());
      if (url.endsWith("/quant/overview")) return jsonResponse(makeOverview());
      if (url.endsWith("/quant/kill-switch")) {
        return jsonResponse({ detail: "step_up_required" }, 403);
      }
      return jsonResponse({}, 404);
    });

    const qc = createQuantQueryClient();
    render(
      <QueryClientProvider client={qc}>
        <AuthProvider>
          <StepUpProvider>
            <StepUpHarness />
          </StepUpProvider>
        </AuthProvider>
      </QueryClientProvider>,
    );

    await screen.findByText("admitted");

    await user.click(screen.getByRole("button", { name: "Release kill switch" }));
    expect(await screen.findByTestId("result")).toHaveTextContent("refused:step_up_required");
    expect(screen.queryByRole("heading", { name: "Confirm it is you" })).not.toBeInTheDocument();
  });

  it("immediately closes and cancels step-up modal on sign-out without retrying", async () => {
    const user = userEvent.setup();
    let killCalls = 0;

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("/auth/me")) return jsonResponse(makeAdminUser());
      if (url.endsWith("/quant/overview")) return jsonResponse(makeOverview());
      if (url.endsWith("/quant/kill-switch")) {
        killCalls += 1;
        return jsonResponse({ detail: "step_up_required" }, 403);
      }
      return jsonResponse({}, 404);
    });

    const qc = createQuantQueryClient();
    render(
      <QueryClientProvider client={qc}>
        <AuthProvider>
          <StepUpProvider>
            <StepUpHarness />
          </StepUpProvider>
        </AuthProvider>
      </QueryClientProvider>,
    );

    await screen.findByText("admitted");
    await user.click(screen.getByRole("button", { name: "Release kill switch" }));
    expect(await screen.findByRole("heading", { name: "Confirm it is you" })).toBeInTheDocument();

    act(() => {
      window.localStorage.removeItem("rj_access_token");
      window.dispatchEvent(new StorageEvent("storage", { key: "rj_access_token", newValue: null }));
    });

    await waitFor(() => {
      expect(screen.getByTestId("result")).toHaveTextContent("cancelled");
    });
    expect(screen.queryByRole("heading", { name: "Confirm it is you" })).not.toBeInTheDocument();
    expect(killCalls).toBe(1);
  });
});
