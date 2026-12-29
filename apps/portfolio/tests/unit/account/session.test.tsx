import { ACCESS_TOKEN_KEY, announceAuthChange, REFRESH_TOKEN_KEY } from "@shared/auth/tokens.ts";
import type { User } from "@shared/types/auth.ts";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
  alertText,
  ANN,
  type Answer,
  answers,
  byId,
  dialogName,
  field,
  late,
  loginButton,
  menuItem,
  NEEDS_CODE,
  open,
  openFromMenu,
  page,
  PAIR,
  refuse,
  sentTo,
  STRONG,
  submit,
  toasts,
  userButton,
} from "./page";

describe("a mailed link", () => {
  const token = (claims: object) => `h.${btoa(JSON.stringify(claims))}.s`;

  it("sets a new password, then goes to signing in", async () => {
    answers["POST /auth/reset-password"] = { message: "Password saved." };
    window.__rjAuthLink = { kind: "reset_token", token: "mailed" };
    const user = await open();
    expect(dialogName()).toBe("Choose a new password");
    expect(window.__rjAuthLink).toBeUndefined();
    await submit(user, { "New password": STRONG, "Confirm new password": "other" });
    expect(alertText()).toBe("The two passwords do not match.");
    await submit(user, { "Confirm new password": STRONG });
    expect(await screen.findByText("Password saved.")).toBeVisible();
    expect(sentTo("POST /auth/reset-password")).toEqual([{ token: "mailed", new_password: STRONG }]);
    await waitFor(() => expect(dialogName()).toBe("Sign in"), { timeout: 3000 });
  });

  it("confirms an address from an older link, and takes the token out of the address bar at once", async () => {
    answers["POST /auth/verify-email"] = { message: "Email address confirmed." };
    window.history.replaceState(null, "", "/?verify_token=mailed#contact");
    await open();
    expect(window.location.href).toBe(`${window.location.origin}/`);
    await waitFor(() => expect(dialogName()).toBe("Sign in"));
    expect(toasts()).toEqual(["Email address confirmed."]);
    expect(sentTo("POST /auth/verify-email")).toEqual([{ token: "mailed" }]);
  });

  it("says when an address could not be confirmed", async () => {
    answers["POST /auth/verify-email"] = refuse(400, "This link has expired.");
    window.__rjAuthLink = { kind: "verify_token", token: "mailed" };
    await open();
    await waitFor(() => expect(dialogName()).toBe("Sign in"));
    expect(alertText()).toBe("This link has expired.");
  });

  it("signs in only after the visitor agrees, and names the account", async () => {
    answers["POST /auth/magic-link/verify"] = PAIR;
    window.__rjAuthLink = { kind: "magic_token", token: token({ hint: "<b>eve</b>@example.com" }) };
    const user = await open();
    const question = await screen.findByRole("alertdialog", { name: "Finish signing in?" });
    expect(question).toHaveAccessibleDescription(
      "This link signs this browser in as <b>eve</b>@example.com. If you didn't ask for it, choose Not now.",
    );
    expect(within(question).getByRole("button", { name: "Not now" })).toHaveFocus();
    expect(sentTo("POST /auth/magic-link/verify")).toEqual([]);
    await user.click(within(question).getByRole("button", { name: "Sign in" }));
    expect(await userButton()).toBeVisible();
    expect(dialogName()).toBeNull();
  });

  it("warns that it replaces a session, and changes nothing when the visitor says no", async () => {
    window.__rjAuthLink = { kind: "magic_token", token: "not a token" };
    const user = await open({});
    expect(await screen.findByRole("alertdialog")).toHaveAccessibleDescription(
      "This link signs this browser in as the account it was sent for. You're already signed in here, and continuing replaces that session. If you didn't ask for it, choose Not now.",
    );
    await user.keyboard("{Escape}");
    expect(dialogName()).toBeNull();
    expect(sentTo("POST /auth/magic-link/verify")).toEqual([]);
    expect(localStorage.getItem(ACCESS_TOKEN_KEY)).toBe("access");
  });

  it.each([
    ["asks for the code of an account that needs one", NEEDS_CODE, "Two-factor authentication", ""],
    ["says when the link is spent", refuse(401, "This link was used."), "Sign in", "This link was used."],
  ])("%s", async (_, reply, name, error) => {
    answers["POST /auth/magic-link/verify"] = reply;
    window.__rjAuthLink = { kind: "magic_token", token: token({}) };
    const user = await open();
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Sign in" }));
    await waitFor(() => expect(sentTo("POST /auth/magic-link/verify")).toHaveLength(1));
    await waitFor(() => expect(alertText()).toBe(error));
    expect(dialogName()).toBe(name);
  });
});

describe("the account menu", () => {
  it("opens on its first item, moves with the arrow keys, and gives the focus back", async () => {
    const user = await open({});
    const button = await userButton();
    await user.click(button);
    const items = [...byId("nav-user-dropdown").querySelectorAll("button")];
    expect(items.map((item) => item.textContent?.trim())).toEqual([
      "Change username",
      "Change password",
      "Set up 2FA",
      "Signed-in devices",
      "Sign out",
      "Delete account",
    ]);
    await waitFor(() => expect(items[0]).toHaveFocus());
    expect(document.body).toHaveClass("dropdown-open");
    await user.keyboard("{ArrowDown}");
    expect(items[1]).toHaveFocus();
    await user.keyboard("{Home}{ArrowUp}");
    expect(items[5]).toHaveFocus();
    await user.keyboard("{ArrowDown}");
    expect(items[0]).toHaveFocus();
    await user.keyboard("{End}{Escape}");
    expect(button).toHaveFocus();
    expect(button).toHaveAttribute("aria-expanded", "false");
    expect(document.body).not.toHaveClass("dropdown-open");
  });

  it("closes when Tab leaves it, and lets the focus go", async () => {
    render(<button type="button">After</button>);
    const after = screen.getByRole("button", { name: "After" });
    const user = await open({});
    await user.click(await userButton());
    await waitFor(() => expect(menuItem("Change username")).toHaveFocus());
    await user.keyboard("{End}");
    act(() => after.focus());
    expect(await userButton()).toHaveAttribute("aria-expanded", "false");
    expect(after).toHaveFocus();
  });

  it("gives the focus back to its button after a dialog", async () => {
    const user = await openFromMenu("Change password");
    expect(dialogName()).toBe("Change password");
    await user.keyboard("{Escape}");
    expect(dialogName()).toBeNull();
    expect(await userButton()).toHaveFocus();
  });

  it.each<[string, Partial<User>, string[]]>([
    ["nothing to a user", { permissions: ["hunter"] }, []],
    [
      "what a superuser was granted",
      { role: "superuser", permissions: ["client_errors", "quant"] },
      ["/admin/", "/quant/"],
    ],
    ["everything to the admin", { role: "admin" }, ["/admin/", "/hunter/", "/quant/"]],
  ])("offers %s", async (_, account, links) => {
    await open(account);
    const found = [...byId("nav-user-dropdown").querySelectorAll("a")];
    expect(found.map((link) => link.getAttribute("href"))).toEqual(links);
  });

  it("signs out, says so, and leaves neither the page dimmed nor a password behind", async () => {
    const user = await openFromMenu("Change password");
    await user.type(field("Current password"), "secret");
    await user.keyboard("{Escape}");
    await user.click(await userButton());
    await user.click(menuItem("Sign out"));
    await waitFor(() => expect(byId("nav-login-btn")).toHaveFocus());
    expect(toasts()).toEqual(["Signed out."]);
    expect(sentTo("POST /auth/logout")).toEqual([{ refresh_token: "refresh" }]);
    expect(localStorage.getItem(ACCESS_TOKEN_KEY)).toBeNull();
    expect(document.body).not.toHaveClass("dropdown-open");
    expect(byId<HTMLInputElement>("change-current-password").value).toBe("");
  });

  it("suggests a username once in a visit", async () => {
    sessionStorage.clear();
    await open({ username: null });
    expect(toasts()).toEqual(["Add a username in your account menu to sign in faster."]);
    expect(screen.getByRole("button", { name: "Account menu for ann@example.com" })).toBeVisible();
    await act(async () => announceAuthChange());
    expect(toasts()).toHaveLength(1);
  });
});

describe("the stored session", () => {
  async function openWith(reply: Answer) {
    vi.spyOn(console, "error").mockImplementation(() => {});
    answers["GET /auth/me"] = reply;
    localStorage.setItem(ACCESS_TOKEN_KEY, "access");
    localStorage.setItem(REFRESH_TOKEN_KEY, "refresh");
    await act(async () => void render(page));
    await waitFor(() => expect(sentTo("GET /auth/me")).not.toEqual([]));
    await act(async () => {});
    expect(loginButton()).toBeVisible();
  }

  it("stays over when the answer about it comes after signing out", async () => {
    const user = await open({});
    const reply = late(ANN);
    answers["GET /auth/me"] = reply.answer;
    act(announceAuthChange);
    await user.click(await userButton());
    await user.click(menuItem("Sign out"));
    await waitFor(() => expect(loginButton()).toBeVisible());
    await reply.arrive();
    expect(loginButton()).toBeVisible();
  });

  it.each<[string, number]>([
    ["accepted", 200],
    ["refused", 401],
  ])("asks again when another tab switched account and the first request is %s", async (_, status) => {
    const access = (sub: string) => `h.${btoa(JSON.stringify({ sub }))}.s`;
    const switchTo = (sub: string) => {
      localStorage.setItem(ACCESS_TOKEN_KEY, access(sub));
      localStorage.setItem(REFRESH_TOKEN_KEY, `refresh-${sub}`);
    };
    switchTo("ann");
    let asked = 0;
    answers["GET /auth/me"] = () => {
      asked += 1;
      if (asked > 1) return new Response(JSON.stringify({ ...ANN, id: "2", username: "ben" }));
      switchTo("ben");
      return new Response(JSON.stringify(ANN), { status });
    };
    await act(async () => void render(page));
    await waitFor(() => expect(asked).toBe(2));
    expect(await screen.findByRole("button", { name: "Account menu for ben" })).toBeVisible();
    expect(localStorage.getItem(REFRESH_TOKEN_KEY)).toBe("refresh-ben");
  });

  it("takes an open account panel and what was typed along when the server ends it", async () => {
    const user = await openFromMenu("Change password");
    await user.type(field("Current password"), "secret");
    answers["GET /auth/me"] = refuse(401, "expired");
    answers["POST /auth/refresh"] = refuse(401, "revoked");
    await act(async () => announceAuthChange());
    await waitFor(() => expect(dialogName()).toBe("Sign in"));
    expect(alertText()).toBe("Your session has ended. Sign in again.");
    expect(byId<HTMLInputElement>("change-current-password").value).toBe("");
  });

  it("ends when the server refuses it", async () => {
    answers["POST /auth/refresh"] = refuse(401, "revoked");
    await openWith(refuse(401, "expired"));
    expect(localStorage.getItem(ACCESS_TOKEN_KEY)).toBeNull();
  });

  it.each<[string, Answer]>([
    ["is busy", refuse(429, "slow down")],
    ["is broken", refuse(502, "")],
    ["cannot be reached", () => Promise.reject(new TypeError("Failed to fetch"))],
  ])("stays when the server %s", async (_, reply) => {
    await openWith(reply);
    expect(localStorage.getItem(ACCESS_TOKEN_KEY)).toBe("access");
  });
});
