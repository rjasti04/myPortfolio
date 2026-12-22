/** Errors on a visitor's page reach the owner as events, which need no endpoint of their own. */
import { pagePath, withoutQueries } from "@/lib/private";
import { trackEvent } from "@/lib/track";
import { showToast } from "./toasts";

/** An error in a loop or a timer can fire thousands of times. */
const MAX_REPORTS = 10;
const reported = new Set<string>();

/** What was thrown need not be an Error. */
const messageOf = (thrown: unknown) => String((thrown as Error | null | undefined)?.message ?? thrown ?? "");

export function reportProblem(thrown: unknown, source: string, at?: string): void {
  try {
    const { name = typeof thrown, stack = "" } = (thrown ?? {}) as Partial<Error>;
    const message = withoutQueries(messageOf(thrown)).slice(0, 300);
    const signature = `${name}:${message}`;
    if (reported.size >= MAX_REPORTS || reported.has(signature)) return;
    reported.add(signature);
    trackEvent("client_error", {
      name: name.slice(0, 100),
      message,
      stack_head: withoutQueries(stack.split("\n", 4).join(" | ")).slice(0, 500),
      path: pagePath(),
      source,
      at,
    });
  } catch {
    // Reporting an error must not cause one.
  }
}

/** Call once, before React starts: it reports what it cannot render as a window error. */
export function watchForErrors(): void {
  window.addEventListener("error", ({ error, message, filename, lineno }) => {
    reportProblem(error ?? message, "onerror", `${withoutQueries(filename)}:${lineno}`);
  });
  window.addEventListener("unhandledrejection", (event) => {
    const reason: unknown = event.reason;
    console.error("Unhandled promise rejection:", reason);
    reportProblem(reason, "unhandledrejection");
    if (!/fetch|network/i.test(messageOf(reason))) return;
    showToast("Can't reach the server. Check your connection and try again.", "error");
    event.preventDefault();
  });
}
