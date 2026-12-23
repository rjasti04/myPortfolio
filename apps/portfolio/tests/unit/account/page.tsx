/** The API, the page around the account, and what a test looks for in it. */
import { resetApiBase } from "@shared/api-client/base.ts";
import { ACCESS_TOKEN_KEY, announceAuthChange, REFRESH_TOKEN_KEY } from "@shared/auth/tokens.ts";
import type { User } from "@shared/types/auth.ts";
import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, vi } from "vitest";
import { ConfirmDialog } from "@/app/ConfirmDialog";
import { answer } from "@/app/confirm";
import { closePanel } from "@/app/panels";
import Toasts from "@/app/Toasts";
import { removeToast, useToasts } from "@/app/toasts";
import AccountDialog from "@/features/account/AccountDialog";
import AccountMenu from "@/features/account/AccountMenu";
import { accountView, closeDialog, emptyForms } from "@/features/account/view";

const API = "http://localhost:8000";
export const STRONG = "Correct-horse-9";

export const ANN: User = {
  id: "1",
  email: "ann@example.com",
  username: "ann",
  created_at: "2026-01-01T00:00:00Z",
  is_active: true,
  is_totp_enabled: false,
  email_verified_at: "2026-01-01T00:00:00Z",
  role: "user",
  permissions: [],
};

export const PAIR = { requires_2fa: false, pre_auth_token: null, access_token: "access", refresh_token: "refresh" };
export const NEEDS_CODE = { requires_2fa: true, pre_auth_token: "first-step", access_token: null, refresh_token: null };

export type Answer = object | (() => Response | Promise<Response>);

/** The API, one answer for each "METHOD /path". A path without one is refused. */
export let answers: Record<string, Answer>;
const request = vi.fn<typeof fetch>();
export const refuse = (status: number, detail: string) => () => new Response(JSON.stringify({ detail }), { status });

/** An answer that comes when the test says so. */
export function late(reply: object) {
  let send = () => {};
  const response = new Promise<Response>((resolve) => {
    send = () => resolve(new Response(JSON.stringify(reply)));
  });
  return { answer: () => response, arrive: () => act(async () => send()) };
}

/** What was sent to a path, in order. */
export const sentTo = (route: string) =>
  request.mock.calls
    .filter(([url, init]) => `${init?.method ?? "GET"} ${String(url).replace(API, "")}` === route)
    .map(([, init]) => (init?.body ? (JSON.parse(String(init.body)) as unknown) : null));

function NoToastsLeft() {
  for (const { id } of useToasts()) queueMicrotask(() => removeToast(id));
  return null;
}

beforeEach(() => {
  answers = { "GET /health": {}, "GET /auth/me": ANN, "POST /auth/logout": {} };
  request.mockImplementation(async (url, init) => {
    const reply = answers[`${init?.method ?? "GET"} ${String(url).replace(API, "")}`];
    if (!reply) return new Response("{}", { status: 404 });
    return typeof reply === "function" ? reply() : new Response(JSON.stringify(reply));
  });
  vi.stubGlobal("fetch", request);
  sessionStorage.setItem("username_nudge_shown", "1");
});

afterEach(async () => {
  localStorage.clear();
  sessionStorage.clear();
  await act(async () => {
    answer(false);
    closePanel();
    emptyForms();
    closeDialog();
    announceAuthChange();
    render(<NoToastsLeft />);
  });
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.resetAllMocks();
  resetApiBase();
});

export const page = (
  <>
    <Toasts />
    <main>
      <AccountMenu />
    </main>
    <AccountDialog />
    <ConfirmDialog />
  </>
);

/** The page of somebody who is signed in, or of a visitor. */
export async function open(signedInAs?: Partial<User>) {
  if (signedInAs) {
    answers["GET /auth/me"] = { ...ANN, ...signedInAs };
    localStorage.setItem(ACCESS_TOKEN_KEY, "access");
    localStorage.setItem(REFRESH_TOKEN_KEY, "refresh");
  }
  render(page);
  if (signedInAs) await screen.findByRole("button", { name: /^Account menu for/ });
  return userEvent.setup();
}

export const byId = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
export const panel = () => within(byId(`auth-tab-${accountView().panel}`));
export const field = (label: string) => panel().getByLabelText<HTMLInputElement>(label);
export const dialogName = () => {
  const dialog = byId("auth-modal");
  return dialog.classList.contains("hidden") ? null : byId(dialog.getAttribute("aria-labelledby") ?? "").textContent;
};
export const alertText = () => panel().getAllByRole("alert")[0]?.textContent;
export const toasts = () => [...document.querySelectorAll(".toast-text")].map((toast) => toast.textContent);
export const loginButton = () => screen.getByRole("button", { name: "Sign in", description: "" });
export const userButton = () => screen.findByRole("button", { name: "Account menu for ann" });

/** The dialog has buttons of the same names, which only its stylesheet hides. */
export const menuItem = (name: string) => within(byId("nav-user-dropdown")).getByRole("button", { name });

export async function openSignIn() {
  const user = await open();
  await user.click(byId("nav-login-btn"));
  return user;
}

/** Signed in, with the dialog a menu item opens. */
export async function openFromMenu(item: string, signedInAs: Partial<User> = {}) {
  const user = await open(signedInAs);
  await user.click(byId("nav-user-btn"));
  await user.click(menuItem(item));
  return user;
}

/** Fills the panel's fields by label and sends the form. */
export async function submit(user: ReturnType<typeof userEvent.setup>, fields: Record<string, string>) {
  for (const [label, text] of Object.entries(fields)) {
    await user.clear(field(label));
    await user.type(field(label), text);
  }
  const form = byId(`auth-tab-${accountView().panel}`).querySelector("form") as HTMLFormElement;
  await user.click(form.querySelector('button[type="submit"]') as HTMLButtonElement);
}
