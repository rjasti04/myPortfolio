import type { TwoFactorSetup, UserSession } from "@shared/types/auth.ts";
import { flushSync } from "react-dom";
import { createStore } from "@/lib/store";

export type PanelName =
  | "login"
  | "register"
  | "forgot"
  | "reset-password"
  | "change-password"
  | "magic-link"
  | "2fa-verify"
  | "2fa-setup"
  | "2fa-manage"
  | "sessions"
  | "delete-account"
  | "username";

/** What the panel on show knows. Leaving the panel forgets all of it, secrets included. */
interface PanelState {
  error?: string;
  /** The error of the second form, on the one panel that has two. */
  codesError?: string;
  success?: string;
  /** An address that a new confirmation link can be sent to. */
  unconfirmed?: string;
  /** From a mailed link, or from the first of the two steps of signing in. */
  token?: string;
  enrolment?: TwoFactorSetup;
  recoveryCodes?: readonly string[];
  devices?: readonly UserSession[] | "loading" | "failed";
}

interface AccountView {
  isOpen: boolean;
  panel: PanelName;
  /** A new number each time a panel is shown or left, so a late answer can tell that its panel has gone. */
  visit: number;
  state: PanelState;
}

const view = createStore<AccountView>({ isOpen: false, panel: "login", visit: 0, state: {} });

export const useAccountView = view.useValue;
export const accountView = view.get;

const NOTHING: PanelState = {};

export function usePanelState(name: PanelName): PanelState {
  const { panel, state } = view.useValue();
  return panel === name ? state : NOTHING;
}

/** What gets the focus: recovery codes to be saved, or else the first field. */
export const startOf = (panel: PanelName) =>
  document.querySelector<HTMLElement>(`#auth-tab-${panel} .twofa-codes:not([hidden]) h4`) ??
  document.querySelector<HTMLElement>(`#auth-tab-${panel} input:not([type="hidden"])`);

/** Opens the dialog on a panel, or goes to that panel in the open dialog. */
export function showPanel(panel: PanelName, state: PanelState = {}): number {
  const { isOpen, visit } = view.get();
  const next = { isOpen: true, panel, visit: visit + 1, state };
  if (isOpen) {
    // Whatever had the focus is about to go, and the new panel has to be there to take it.
    flushSync(() => view.set(next));
    startOf(panel)?.focus();
  } else {
    view.set(next);
  }
  return next.visit;
}

export const isOnShow = (visit: number): boolean => view.get().visit === visit;

/** Changes nothing once the visitor has left the panel. */
export function updatePanel(visit: number, change: PanelState): void {
  if (!isOnShow(visit)) return;
  const now = view.get();
  view.set({ ...now, state: { ...now.state, ...change } });
}

export function closeDialog(): void {
  const { isOpen, visit, panel } = view.get();
  if (!isOpen) return;
  flushSync(() => view.set({ isOpen: false, panel, visit: visit + 1, state: {} }));
  forgetSecrets();
  // Focus goes back to what opened the dialog. A mailed link has no such control.
  if (document.activeElement === document.body) {
    document.querySelector<HTMLElement>("#nav-auth-container button")?.focus();
  }
}

/** Closes the dialog, unless the visitor has already left that panel. */
export function leavePanel(visit: number): void {
  if (isOnShow(visit)) closeDialog();
}

/**
 * A password or a code that was given up is not for the next person at this
 * screen. The rest of a half-filled form stays for whoever comes back to it.
 */
function forgetSecrets(): void {
  const secrets = '#auth-modal :is([type="password"], [autocomplete="one-time-code"])';
  for (const field of document.querySelectorAll<HTMLInputElement>(secrets)) {
    if (!field.value) continue;
    field.value = "";
    // What the form says about the password follows its input events.
    field.dispatchEvent(new Event("input", { bubbles: true }));
  }
}

/** For when somebody signs in, or their session ends. */
export function emptyForms(): void {
  for (const form of document.querySelectorAll<HTMLFormElement>("#auth-modal form")) form.reset();
}
