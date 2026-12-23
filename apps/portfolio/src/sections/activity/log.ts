/** What the server has recorded of this visit. It is kept up to date while the page shows it. */
import { apiUrl } from "@shared/api-client/base.ts";
import { recordLatency } from "@/features/analytics/latency";
import { ensureVisit } from "@/features/analytics/tracker";
import { currentVisit, visitFetch } from "@/features/analytics/visit";
import { createStore } from "@/lib/store";
import { keyOf, type VisitEvent } from "./events";

/** The most that the API gives at once, and far more than a visit has. */
export const MAX_EVENTS = 500;
const TICK_MS = 15_000;

interface Summary {
  total_events: number;
  distinct_paths: number;
  first_event_at: string | null;
}

export interface Funnel {
  steps: { path: string | null; hits: number; share?: number }[];
  transitions: { from: string | null; to: string }[];
}

export type Health = "idle" | "ok" | "warn" | "error" | "bypass";

interface Pipeline {
  stages?: {
    kafka?: { health?: Health; mode?: string; messages?: number; lag?: number | null };
    postgres?: { health?: Health };
  };
}

export interface Problem {
  title: string;
  advice: string;
}

interface Log {
  visitId: string | null;
  state: "idle" | "loading" | "ready" | "failed";
  problem: Problem | null;
  /** The newest first. */
  events: readonly VisitEvent[];
  /** These two count what is not in the list too. What came last stays on show when a request fails. */
  summary: Summary | null;
  summaryFailed: boolean;
  funnel: Funnel | null;
  funnelFailed: boolean;
  /** How the server's own stages are doing. */
  pipeline: Pipeline | null;
  /** When the stream brought an event, by this browser's clock, and which one. */
  lastEventAt: number | null;
  arriving: string | null;
  /** The time that ages and the timeline are drawn for. */
  now: number;
}

const NOTHING: Log = {
  visitId: null,
  state: "idle",
  problem: null,
  events: [],
  summary: null,
  summaryFailed: false,
  funnel: null,
  funnelFailed: false,
  pipeline: null,
  lastEventAt: null,
  arriving: null,
  now: 0,
};

const log = createStore(NOTHING);
export const useLog = log.useValue;
const update = (change: Partial<Log>) => log.set({ ...log.get(), now: Date.now(), ...change });

const NO_VISIT: Problem = {
  title: "No session yet.",
  advice: "Your events appear here as soon as one starts.",
};
const UNREACHABLE: Problem = {
  title: "Couldn't reach the server.",
  advice: "Check your connection, then select Refresh. Your events are still being recorded.",
};

function problemOf(status: number): Problem {
  if (status === 404) {
    return {
      title: "This session has expired, so its events are no longer available.",
      advice: "Start a fresh visit by reloading the page in your browser.",
    };
  }
  if (status === 429) {
    return {
      title: "Too many refreshes in a row.",
      advice: "Wait a few seconds, then select Refresh. Your events are still being recorded.",
    };
  }
  return {
    title: status >= 500 ? "Activity data isn't loading right now." : "Couldn't load your events.",
    advice: "Select Refresh to try again. Your events are still being recorded.",
  };
}

async function loadEvents(visitId: string): Promise<void> {
  const sentAt = performance.now();
  try {
    const response = await visitFetch(`/sessions/${visitId}/events?limit=${MAX_EVENTS}&offset=0`, {});
    recordLatency(performance.now() - sentAt);
    if (!response.ok) return update({ state: "failed", problem: problemOf(response.status) });
    const events: unknown = await response.json();
    update({ state: "ready", events: Array.isArray(events) ? (events as VisitEvent[]) : [] });
  } catch (error) {
    console.error("Could not load the events of this visit:", error);
    update({ state: "failed", problem: UNREACHABLE });
  }
}

async function loadTotal<T>(path: string): Promise<T | null> {
  try {
    const response = await visitFetch(path, {});
    if (!response.ok) throw new Error(`Request failed (${response.status})`);
    return (await response.json()) as T;
  } catch (error) {
    console.warn("Could not load the totals of this visit:", error);
    return null;
  }
}

function loadTotals(visitId: string): void {
  const path = `/sessions/${visitId}/events`;
  void loadTotal<Summary>(`${path}/summary`).then((summary) =>
    update(summary ? { summary, summaryFailed: false } : { summaryFailed: true }),
  );
  void loadTotal<Funnel>(`${path}/funnel`).then((funnel) =>
    update(funnel ? { funnel, funnelFailed: false } : { funnelFailed: true }),
  );
}

async function load(): Promise<void> {
  update({ state: log.get().events.length ? "ready" : "loading", problem: null });
  await ensureVisit();
  const visitId = currentVisit()?.id ?? null;
  // The server can have forgotten the visit, and then another one took its place.
  if (visitId !== log.get().visitId) update({ ...NOTHING, visitId, state: "loading" });
  if (!visitId) return update({ state: "failed", problem: NO_VISIT, summaryFailed: true, funnelFailed: true });
  loadTotals(visitId);
  await loadEvents(visitId);
}

const loading = createStore<Promise<void> | null>(null);
export const useIsLoading = (): boolean => loading.useValue() !== null;

function loadOnce(): Promise<void> {
  const current = loading.get() ?? load().finally(() => loading.set(null));
  loading.set(current);
  return current;
}

/** An event as the stream sends it. */
interface Frame {
  i: number | null;
  t: number;
  e: string;
  p: string | null;
  d: Record<string, unknown> | null;
}

let stream: { visitId: string; source: EventSource } | null = null;
/** The totals do not count these yet. */
let hasArrivals = false;

function onArrival({ i, t, e, p, d }: Frame): void {
  const event = { event_id: i, event_type: e, page_path: p, event_data: d, created_at: new Date(t).toISOString() };
  const { events, summary } = log.get();
  const key = keyOf(event);
  if (events.some((known) => keyOf(known) === key)) return;
  hasArrivals = true;
  update({
    events: [event, ...events],
    summary: summary && {
      ...summary,
      total_events: summary.total_events + 1,
      first_event_at: summary.first_event_at ?? event.created_at,
    },
    lastEventAt: Date.now(),
    arriving: key,
  });
}

function closeStream(): void {
  stream?.source.close();
  stream = null;
}

/** Leaves a stream alone that works. The browser reopens a broken one by itself, but not after a refusal. */
function listen(): void {
  const { visitId } = log.get();
  if (!visitId || (stream?.visitId === visitId && stream.source.readyState === EventSource.OPEN)) return;
  closeStream();
  // It cannot send a header, so the API knows the visit by a cookie.
  const source = new EventSource(apiUrl(`/sessions/${visitId}/stream`), { withCredentials: true });
  stream = { visitId, source };

  const on = <T>(channel: string, handle: (data: T) => void) =>
    source.addEventListener(channel, ({ data }: MessageEvent<string>) => {
      try {
        handle(JSON.parse(data) as T);
      } catch (error) {
        console.error("Could not read what the activity stream sent:", error);
      }
    });
  on("activity", onArrival);
  on("pipeline", (pipeline: Pipeline) => update({ pipeline }));
  on("hello", ({ pipeline }: { pipeline?: Pipeline }) => pipeline && update({ pipeline }));
}

let isOpen = false;

export async function refreshLog(): Promise<void> {
  await loadOnce();
  if (isOpen) listen();
}

/** Loads the visit and follows it until the function this returns is called. */
export function openLog(): () => void {
  isOpen = true;
  void refreshLog();
  const clock = window.setInterval(() => {
    update({});
    const { visitId } = log.get();
    // Once for all that came since, and not for each.
    if (hasArrivals && visitId) loadTotals(visitId);
    hasArrivals = false;
  }, TICK_MS);
  return () => {
    isOpen = false;
    window.clearInterval(clock);
    closeStream();
    update({ pipeline: null, lastEventAt: null });
  };
}
