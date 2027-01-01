import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useQuery, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "@/App";
import { AUTH_TOKEN_KEY } from "@/api/auth";
import { quantFetchOrThrow, quantSend } from "@/api/client";
import { createQuantQueryClient, quantKeys } from "@/api/queries";
import { AuthProvider } from "@/auth/AuthContext";
import { PreferencesProvider } from "@/lib/theme";
import { AccessGate } from "@/pages/LoginPage";
import { jsonResponse, makeAdminUser, makeJwt, makeOverview, makeResearchUser } from "./fixtures";

function MissingDeploymentProbe() {
  const query = useQuery({
    queryKey: quantKeys.deployment("missing-id"),
    queryFn: () => quantFetchOrThrow("/deployments/missing-id"),
  });
  return (
    <div>
      <h1>Admitted Workspace</h1>
      {query.isError && <p role="alert">Deployment not found</p>}
    </div>
  );
}

function DirectMutationProbe() {
  return (
    <div>
      <h1>Admitted Mutation Host</h1>
      <button
        type="button"
        onClick={() => {
          void quantSend("/deployments/1", { method: "PATCH", json: { name: "Renamed" } });
        }}
      >
        Submit direct mutation
      </button>
    </div>
  );
}

/** The departure board on the sign-in page: the stop, what it says, and its signal. */
const boardRows = () =>
  within(screen.getByRole("region", { name: "From an idea to paper trading, calling at" }))
    .getAllByRole("listitem")
    .map((row) => [
      ...[...row.querySelectorAll(":scope > span")].map((cell) => cell.textContent),
      row.querySelector("svg")?.dataset.signal,
    ]);

describe("Quant AccessGate, native Login + 2FA, and ADR-035/037 RBAC (R10)", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("completes native Password -> 2FA login and admits admin user", async () => {
    const user = userEvent.setup();
    const token = makeJwt("admin-1");
    const overview = makeOverview();

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("/auth/login")) {
        return jsonResponse({ requires_2fa: true, pre_auth_token: "pre-123" });
      }
      if (url.endsWith("/auth/2fa/verify")) {
        return jsonResponse({ access_token: token, refresh_token: "ref-1" });
      }
      if (url.endsWith("/auth/me")) {
        return jsonResponse(makeAdminUser());
      }
      if (url.endsWith("/quant/overview")) {
        return jsonResponse(overview);
      }
      return jsonResponse({}, 404);
    });

    const { container } = render(<App basename="/" />);

    expect(await screen.findByRole("heading", { name: "Sign in to Quant" })).toBeInTheDocument();
    // R1: no masthead yet, but the board, the paper-only plate and the theme toggle
    expect(container.querySelector("header")).toBeNull();
    expect(boardRows()[0]).toEqual(["Sign in", "Waiting for you", "wait"]);
    expect(screen.getByText("Paper trading only")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Theme:/i })).toBeInTheDocument();
    // The main site has the one form that mails a reset link, and an address that opens it.
    const forgot = () => screen.queryByRole("link", { name: "Forgot your password?" });
    expect(forgot()).toHaveAttribute("href", "/#forgot-password");

    await user.type(screen.getByLabelText("Email or username"), "owner@rjasti.com");
    await user.type(screen.getByLabelText("Password"), "secret-pass");
    await user.click(screen.getByRole("button", { name: "Sign in" }));

    expect(await screen.findByRole("heading", { name: "One more check" })).toBeInTheDocument();
    expect(forgot()).toBeNull();
    expect(boardRows()[0]).toEqual(["Sign in", "Waiting for your code", "wait"]);
    expect(screen.getByLabelText("Authenticator or recovery code")).toHaveFocus();
    await user.type(screen.getByLabelText("Authenticator or recovery code"), "123456");
    await user.click(screen.getByRole("button", { name: "Check the code" }));

    expect(await screen.findByRole("heading", { level: 1, name: /waiting for you/i })).toBeInTheDocument();
    expect(screen.queryByText("You have research access")).not.toBeInTheDocument();
  });

  it("lists the five steps after signing in, with the form before the board in reading order (R14, R17)", async () => {
    render(<App basename="/" />);
    const title = await screen.findByRole("heading", { level: 1, name: "Sign in to Quant" });
    expect(boardRows()).toEqual([
      ["Sign in", "Waiting for you", "wait"],
      ["Set up", "Pick the markets and the rules.", "idle"],
      ["Write it down", "Say what you expect before you test.", "idle"],
      ["Test", "See how it would have done on past data.", "idle"],
      ["Money limits", "Cap what it may put at risk.", "idle"],
      ["Start", "Watch it in shadow, then run it on paper.", "idle"],
    ]);
    const board = screen.getByRole("heading", { level: 2 });
    expect(title.compareDocumentPosition(board)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
  });

  it("holds the signal at not reached while a stored session is checked (R15)", async () => {
    window.localStorage.setItem(AUTH_TOKEN_KEY, makeJwt());
    vi.spyOn(globalThis, "fetch").mockImplementation(() => new Promise<Response>(() => undefined));
    render(<App basename="/" />);
    await waitFor(() => expect(boardRows()[0]).toEqual(["Sign in", "Checking your access", "idle"]));
    expect(screen.queryByLabelText("Password")).toBeNull();
  });

  it("goes from the check to the form without the board leaving the page (R15)", async () => {
    // Load the app afresh: the sign-in chunk must be one this file has not opened yet.
    vi.resetModules();
    const { App: FreshApp } = await import("@/App");
    window.localStorage.setItem(AUTH_TOKEN_KEY, makeJwt());
    let answer: (res: Response) => void = () => undefined;
    vi.spyOn(globalThis, "fetch").mockImplementation(() => new Promise<Response>((resolve) => (answer = resolve)));
    render(<FreshApp basename="/" />);
    await waitFor(() => expect(boardRows()[0]).toEqual(["Sign in", "Checking your access", "idle"]));

    const boardLeft = vi.fn();
    const observer = new MutationObserver(() => {
      if (!document.querySelector("section[aria-labelledby='quant-board']")) boardLeft();
    });
    observer.observe(document.body, { childList: true, subtree: true, attributes: true });
    answer(jsonResponse({ detail: "expired" }, 401));
    expect(await screen.findByRole("heading", { name: "Sign in to Quant" })).toBeInTheDocument();
    observer.disconnect();
    expect(boardLeft).not.toHaveBeenCalled();
    expect(boardRows()[0]).toEqual(["Sign in", "Waiting for you", "wait"]);
  });

  it("clears spent single-use pre_auth_token on 2FA HTTP refusal but keeps it on network error", async () => {
    const user = userEvent.setup();
    let verifyAttempt = 0;

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("/auth/login")) {
        return jsonResponse({ requires_2fa: true, pre_auth_token: "pre-single-use" });
      }
      if (url.endsWith("/auth/2fa/verify")) {
        verifyAttempt += 1;
        if (verifyAttempt === 1) {
          throw new TypeError("Failed to fetch");
        }
        return jsonResponse({ detail: "Invalid verification code." }, 401);
      }
      return jsonResponse({}, 404);
    });

    const { container } = render(<App basename="/" />);

    expect(await screen.findByRole("heading", { name: "Sign in to Quant" })).toBeInTheDocument();
    // R1: no masthead yet, but the board, the paper-only plate and the theme toggle
    expect(container.querySelector("header")).toBeNull();
    expect(boardRows()[0]).toEqual(["Sign in", "Waiting for you", "wait"]);
    expect(screen.getByText("Paper trading only")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Theme:/i })).toBeInTheDocument();

    await user.type(screen.getByLabelText("Email or username"), "owner@rjasti.com");
    await user.type(screen.getByLabelText("Password"), "secret-pass");
    await user.click(screen.getByRole("button", { name: "Sign in" }));

    expect(await screen.findByRole("heading", { name: "One more check" })).toBeInTheDocument();

    // Network failure keeps the 2FA screen open for retry
    await user.type(screen.getByLabelText("Authenticator or recovery code"), "123456");
    await user.click(screen.getByRole("button", { name: "Check the code" }));
    expect(await screen.findByText(/Could not reach the server/i)).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "One more check" })).toBeInTheDocument();

    // HTTP refusal burns the single-use pre_auth_token and returns cleanly to password login
    await user.click(screen.getByRole("button", { name: "Check the code" }));
    expect(await screen.findByRole("heading", { name: "Sign in to Quant" })).toBeInTheDocument();
    expect(screen.getByText(/Invalid verification code\. Sign in again\./i)).toBeInTheDocument();
  });

  it("shows neutral unavailable state when QUANT_ENABLED is off (404) without leaking data", async () => {
    window.localStorage.setItem(AUTH_TOKEN_KEY, makeJwt());
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("/auth/me")) return jsonResponse(makeAdminUser());
      if (url.endsWith("/quant/overview")) return jsonResponse({ detail: "not_found" }, 404);
      return jsonResponse({}, 404);
    });

    const { container } = render(<App basename="/" />);

    expect(await screen.findByRole("heading", { name: "Quant is not available" })).toBeInTheDocument();
    expect(container.querySelector("header")).toBeNull();
    expect(boardRows()[0]).toEqual(["Sign in", "Not open to this account", "stop"]);
    expect(screen.queryByText(/waiting for you/i)).not.toBeInTheDocument();
  });

  it("does not reload or clear cache on a resource-level 404 when /overview is still 200", async () => {
    window.localStorage.setItem(AUTH_TOKEN_KEY, makeJwt("admin-1"));
    let overviewCalls = 0;

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("/auth/me")) return jsonResponse(makeAdminUser());
      if (url.endsWith("/quant/overview")) {
        overviewCalls += 1;
        return jsonResponse(makeOverview());
      }
      if (url.endsWith("/quant/deployments/missing-id")) {
        return jsonResponse({ detail: "deployment_not_found" }, 404);
      }
      return jsonResponse({}, 404);
    });

    const qc = createQuantQueryClient();
    render(
      <PreferencesProvider>
        <QueryClientProvider client={qc}>
          <AuthProvider>
            <AccessGate>
              <MissingDeploymentProbe />
            </AccessGate>
          </AuthProvider>
        </QueryClientProvider>
      </PreferencesProvider>,
    );

    expect(await screen.findByRole("heading", { name: "Admitted Workspace" })).toBeInTheDocument();
    expect(await screen.findByText("Deployment not found")).toBeInTheDocument();
    await waitFor(() => {
      expect(overviewCalls).toBe(2);
    });
    // Workspace stays mounted and overview cache remains populated (no infinite reload loop)
    expect(screen.getByRole("heading", { name: "Admitted Workspace" })).toBeInTheDocument();
    expect(qc.getQueryData(quantKeys.overview())).toBeDefined();
  });

  it("evicts private cache and transitions to unavailable if /overview flips to 404 mid-session", async () => {
    window.localStorage.setItem(AUTH_TOKEN_KEY, makeJwt("admin-1"));
    let quantEnabled = true;

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("/auth/me")) return jsonResponse(makeAdminUser());
      if (url.endsWith("/quant/overview")) {
        return quantEnabled ? jsonResponse(makeOverview()) : jsonResponse({ detail: "not_found" }, 404);
      }
      if (url.endsWith("/quant/deployments/missing-id")) {
        quantEnabled = false;
        return jsonResponse({ detail: "not_found" }, 404);
      }
      return jsonResponse({}, 404);
    });

    const qc = createQuantQueryClient();
    render(
      <PreferencesProvider>
        <QueryClientProvider client={qc}>
          <AuthProvider>
            <AccessGate>
              <MissingDeploymentProbe />
            </AccessGate>
          </AuthProvider>
        </QueryClientProvider>
      </PreferencesProvider>,
    );

    expect(await screen.findByRole("heading", { name: "Quant is not available" })).toBeInTheDocument();
    expect(qc.getQueryData(quantKeys.overview())).toBeUndefined();
  });

  it("shows ADR-037 Research access banner for superuser holding quant permission", async () => {
    window.localStorage.setItem(AUTH_TOKEN_KEY, makeJwt("super-1"));
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("/auth/me")) return jsonResponse(makeResearchUser());
      if (url.endsWith("/quant/overview")) return jsonResponse(makeOverview());
      return jsonResponse({}, 404);
    });

    render(<App basename="/" />);

    expect(await screen.findByText("You have research access")).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 1, name: /waiting for you/i })).toBeInTheDocument();
  });

  it("returns to Sign in on cross-tab storage logout event", async () => {
    window.localStorage.setItem(AUTH_TOKEN_KEY, makeJwt("admin-1"));
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("/auth/me")) return jsonResponse(makeAdminUser());
      if (url.endsWith("/quant/overview")) return jsonResponse(makeOverview());
      return jsonResponse({}, 404);
    });

    render(<App basename="/" />);
    expect(await screen.findByRole("heading", { level: 1, name: /waiting for you/i })).toBeInTheDocument();

    act(() => {
      window.localStorage.removeItem(AUTH_TOKEN_KEY);
      window.dispatchEvent(new StorageEvent("storage", { key: AUTH_TOKEN_KEY, newValue: null }));
    });

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Sign in to Quant" })).toBeInTheDocument();
    });
  });

  it("evicts private cache on direct quantSend() 403 revocation and 404 feature shutdown", async () => {
    const user = userEvent.setup();
    window.localStorage.setItem(AUTH_TOKEN_KEY, makeJwt("super-1"));
    let permissionHeld = true;

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.endsWith("/auth/me")) {
        return jsonResponse(makeResearchUser({ permissions: permissionHeld ? ["quant"] : [] }));
      }
      if (url.endsWith("/quant/overview")) {
        return permissionHeld ? jsonResponse(makeOverview()) : jsonResponse({ detail: "forbidden" }, 403);
      }
      if (url.endsWith("/quant/deployments/1") && init?.method === "PATCH") {
        permissionHeld = false;
        return jsonResponse({ detail: "forbidden" }, 403);
      }
      return jsonResponse({}, 404);
    });

    const qc = createQuantQueryClient();
    render(
      <PreferencesProvider>
        <QueryClientProvider client={qc}>
          <AuthProvider>
            <AccessGate>
              <DirectMutationProbe />
            </AccessGate>
          </AuthProvider>
        </QueryClientProvider>
      </PreferencesProvider>,
    );

    expect(await screen.findByRole("heading", { name: "Admitted Mutation Host" })).toBeInTheDocument();
    expect(qc.getQueryData(quantKeys.overview())).toBeDefined();

    await user.click(screen.getByRole("button", { name: "Submit direct mutation" }));
    expect(await screen.findByRole("heading", { name: "Quant is not available" })).toBeInTheDocument();
    expect(qc.getQueryData(quantKeys.overview())).toBeUndefined();
  });

  it("evicts private cache when direct quantSend() hits 404 after QUANT_ENABLED flips off", async () => {
    const user = userEvent.setup();
    window.localStorage.setItem(AUTH_TOKEN_KEY, makeJwt("admin-1"));
    let quantEnabled = true;

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.endsWith("/auth/me")) return jsonResponse(makeAdminUser());
      if (url.endsWith("/quant/overview")) {
        return quantEnabled ? jsonResponse(makeOverview()) : jsonResponse({ detail: "not_found" }, 404);
      }
      if (url.endsWith("/quant/deployments/1") && init?.method === "PATCH") {
        quantEnabled = false;
        return jsonResponse({ detail: "not_found" }, 404);
      }
      return jsonResponse({}, 404);
    });

    const qc = createQuantQueryClient();
    render(
      <PreferencesProvider>
        <QueryClientProvider client={qc}>
          <AuthProvider>
            <AccessGate>
              <DirectMutationProbe />
            </AccessGate>
          </AuthProvider>
        </QueryClientProvider>
      </PreferencesProvider>,
    );

    expect(await screen.findByRole("heading", { name: "Admitted Mutation Host" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Submit direct mutation" }));
    expect(await screen.findByRole("heading", { name: "Quant is not available" })).toBeInTheDocument();
    expect(qc.getQueryData(quantKeys.overview())).toBeUndefined();
  });

  it("routes transient 503 refresh failures to error state instead of Sign in while preserving tokens", async () => {
    window.localStorage.setItem(AUTH_TOKEN_KEY, makeJwt("admin-1"));
    window.localStorage.setItem("rj_refresh_token", "keep-refresh");
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("/auth/me")) return jsonResponse({ detail: "expired" }, 401);
      if (url.endsWith("/auth/refresh")) return jsonResponse({ detail: "unavailable" }, 503);
      return jsonResponse({}, 404);
    });

    const { container } = render(<App basename="/" />);
    expect(await screen.findByRole("heading", { name: "Could not check access" })).toBeInTheDocument();
    expect(boardRows()[0]).toEqual(["Sign in", "No answer from the server", "wait"]);
    expect(container.querySelector("header")).toBeNull();
    expect(window.localStorage.getItem("rj_refresh_token")).toBe("keep-refresh");
  });
});
