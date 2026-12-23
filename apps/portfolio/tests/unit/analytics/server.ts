/** Stands in for the API: it keeps what a visit sends and answers as a test tells it to. */
import { vi } from "vitest";

export interface SentEvent {
  session_id: string;
  event_type: string;
  page_path: string;
  event_data: Record<string, unknown>;
  client_event_id?: string;
}

export interface Call {
  method: string;
  path: string;
  headers: Record<string, string>;
  text: string;
  body: { events: SentEvent[]; flush_reason: string } & Record<string, unknown>;
  keepalive: boolean;
}

type Answer = Response | Promise<Response> | undefined;

export const calls: Call[] = [];
export const reply = (status: number, json: unknown = {}) => new Response(JSON.stringify(json), { status });

export const callsTo = (end: string) => calls.filter(({ path }) => path.endsWith(end));
export const batches = () => callsTo("/events/bulk").map(({ body }) => body.events);
export const sentEvents = () => batches().flat();

/** `answer` goes first. What it leaves alone is answered as the API does when all is well. */
export function startServer(answer: (call: Call) => Answer = () => undefined): void {
  calls.length = 0;
  let visits = 0;
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    const text = String(init.body ?? "");
    const call: Call = {
      method: init.method ?? "GET",
      path: new URL(url).pathname,
      headers: init.headers as Record<string, string>,
      text,
      body: text ? JSON.parse(text) : {},
      keepalive: init.keepalive ?? false,
    };
    calls.push(call);
    const own = answer(call);
    if (own) return own;
    if (call.path.endsWith("/sessions")) {
      visits += 1;
      return reply(201, { session_id: `new-${visits}`, session_token: `token-${visits}` });
    }
    return reply(200, { inserted: call.body.events?.length ?? 0, rejected: [] });
  });
}

export const VISIT = "33333333-3333-4333-8333-333333333333";
export const QUEUE = `rj_event_queue:${VISIT}`;

export const anEvent = (path: string, data: Record<string, unknown> = {}, visit = VISIT): SentEvent => ({
  session_id: visit,
  event_type: "click",
  page_path: path,
  event_data: data,
});

export const stored = (key = QUEUE): SentEvent[] => JSON.parse(localStorage.getItem(key) ?? "[]");
export const pathsOf = (events: SentEvent[]) => events.map((event) => event.page_path);

/** Opens the page again within a visit, with what an earlier page of it left. */
export async function reopen(left: SentEvent[] = []) {
  sessionStorage.setItem("rj_session_id", VISIT);
  sessionStorage.setItem("rj_session_token", "token");
  localStorage.setItem(QUEUE, JSON.stringify(left));
  return open();
}

let stop: (() => void) | undefined;

/** Loads the code afresh, as a page load does. */
export async function open() {
  vi.resetModules();
  const { ensureVisit, startAnalytics } = await import("@/features/analytics/tracker");
  const { trackEvent } = await import("@/lib/track");
  stop = startAnalytics();
  return { ensureVisit, trackEvent, stop };
}

export function close(): void {
  stop?.();
  stop = undefined;
  sessionStorage.clear();
  showPage("visible");
  vi.unstubAllGlobals();
}

export function showPage(state: "visible" | "hidden"): void {
  Object.defineProperty(document, "visibilityState", { value: state, configurable: true });
  document.dispatchEvent(new Event("visibilitychange", { bubbles: true }));
}
