/** How long the API takes to answer this page. The Activity section shows it. */
import { createStore } from "@/lib/store";

interface Latency {
  /** The last round trips in milliseconds, oldest first. */
  trips: readonly number[];
  /** What the server needed to record the last events, if it has said so. */
  serverMs: number | null;
}

const MAX_TRIPS = 200;

export const latency = createStore<Latency>({ trips: [], serverMs: null });

export function recordLatency(tripMs: number, response?: Response): void {
  const { trips, serverMs } = latency.get();
  const said = /app;dur=([\d.]+)/.exec(response?.headers.get("Server-Timing") ?? "")?.[1];
  latency.set({ trips: [...trips, tripMs].slice(-MAX_TRIPS), serverMs: said ? Number(said) : serverMs });
}
