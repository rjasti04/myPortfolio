import { within } from "@testing-library/react";
import { aiKeys, automationStatus, profile } from "../stand-in";
import { heading, open, screen, status } from "./page";

/* What the Profile page's three tests share: the page opened against a stand-in API, and the
   ways to find its parts. */

export const PROFILE = "GET /hunter/profile";
export const SAVE = "PUT /hunter/profile";
export const STATUS = "GET /hunter/automation/status";
export const DISCOVERY = "GET /hunter/discovery/status";
export const KEYS = "GET /hunter/ai-keys";
export const STEP_UP = "POST /hunter/step-up";
export const GRANT = { step_up_expires_at: "2026-12-23T09:05:00Z", max_age_seconds: 300 };
export const ASKS = status(403, "step_up_required");

/** A server without the worker, as the old page's tests' profile had it. */
export const NO_WORKER = automationStatus({ worker_enabled: false, worker_online: false });

/** Each answer in turn, the last one for good. */
export const inTurn = (...answers: unknown[]) => {
  let at = 0;
  return () => answers[Math.min(at++, answers.length - 1)];
};

/** Opens Profile once its form and its AI model part are there. The answers can be replaced one by one. */
export async function openProfile(answers: Parameters<typeof open>[1] = {}, path = "/profile") {
  const page = await open(path, {
    [PROFILE]: profile(),
    [STATUS]: NO_WORKER,
    [KEYS]: aiKeys(),
    ...answers,
  });
  await heading("Profile");
  await screen.findByRole("button", { name: "Save profile" });
  return page;
}

export const part = (name: string | RegExp) => within(screen.getByRole("region", { name }));
export const theForm = () => screen.getByRole("form", { name: "Profile" });

/** What a request sent, as an object. */
export const bodyOf = (sent: { json: unknown }[], at = 0) => sent[at]?.json as Record<string, unknown>;

/** The browser asks before the tab closes. */
export function asksBeforeClosing(): boolean {
  const event = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
}

export const stepUp = () => within(screen.getByRole("dialog", { name: "Confirm it is you" }));
export const terms = (name = "Turn on automatic submission?") => within(screen.getByRole("dialog", { name }));
