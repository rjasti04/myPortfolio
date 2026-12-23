/**
 * The events of this visit, from when they happen until the server has them.
 *
 * localStorage holds the queue under the visit's own id. Tabs share that storage,
 * and the server refuses a whole batch that has another visit's event in it.
 */
import { pagePath } from "@/lib/private";
import { readStorage, writeStorage } from "@/lib/storage";
import type { Track } from "@/lib/track";
import { recordLatency } from "./latency";
import { currentVisit, visitFetch } from "./visit";

interface VisitEvent {
  session_id: string;
  event_type: string;
  page_path: string;
  event_data: Record<string, unknown>;
  /** Kept through every retry, so that a batch whose answer was lost is stored once. */
  client_event_id?: string;
}

type FlushReason = "threshold" | "timer" | "hidden" | "unload";

const QUEUE_KEY = "rj_event_queue";
const MAX_QUEUED = 200;
const FLUSH_AT = 10;

let queue: VisitEvent[] = [];
/** Sent while the page was being hidden and not answered yet. They stay queued until then. */
const unanswered = new Set<VisitEvent>();
let unansweredBytes = 0;

const queueKey = (visitId: string) => `${QUEUE_KEY}:${visitId}`;

/** Over the limit the oldest go: they are the ones a retry has put back. */
function keep(events: VisitEvent[]): void {
  const id = currentVisit()?.id;
  queue = events.filter((event) => event.session_id === id).slice(-MAX_QUEUED);
  if (id) writeStorage(queueKey(id), JSON.stringify(queue));
}

const drop = (events: Iterable<VisitEvent>) => {
  const dropped = new Set(events);
  keep(queue.filter((event) => !dropped.has(event)));
};

/** Takes up the queue an earlier page of this visit left, and clears what no visit can send any more. */
export function restoreQueue(): void {
  const id = currentVisit()?.id;
  const mine = id && queueKey(id);
  try {
    for (const key of Object.keys(window.localStorage)) {
      if ((key === QUEUE_KEY || key.startsWith(`${QUEUE_KEY}:`)) && key !== mine) writeStorage(key, null);
    }
    const stored: unknown = JSON.parse((mine && readStorage(mine)) || "[]");
    keep([...(Array.isArray(stored) ? (stored as VisitEvent[]).filter(Boolean) : []), ...queue]);
  } catch {
    // Blocked, or not a queue. There is nothing to take up.
  }
}

/** Forgets the queue with the visit it belongs to. Call before the visit is replaced. */
export function clearQueue(): void {
  const id = currentVisit()?.id;
  queue = [];
  unanswered.clear();
  if (id) writeStorage(queueKey(id), null);
}

/** Queues an event. Without a visit there is nobody to record it for. */
export const recordEvent: Track = (type, data = {}) => {
  const visit = currentVisit();
  if (!visit) return;
  const event: VisitEvent = {
    session_id: visit.id,
    event_type: type,
    page_path: pagePath(),
    event_data: data,
    // Not there on a page that is not served over HTTPS.
    client_event_id: crypto.randomUUID?.(),
  };
  keep([...queue, event]);
  if (queue.length >= FLUSH_AT) void flush("threshold");
};

const bodyOf = (events: VisitEvent[], reason: FlushReason) =>
  JSON.stringify({ events, client_ts: Date.now(), flush_reason: reason });

const canRetry = (status: number) => status >= 500 || status === 429;

export async function flush(reason: "threshold" | "timer"): Promise<void> {
  const batch = queue.filter((event) => !unanswered.has(event));
  if (!batch.length) return;
  drop(batch);
  const sentAt = performance.now();
  try {
    const response = await visitFetch("/events/bulk", { method: "POST", body: bodyOf(batch, reason) });
    if (response.ok) {
      recordLatency(performance.now() - sentAt, response);
      return await reportRejected(response);
    }
    if (!canRetry(response.status)) {
      const types = batch.map((event) => event.event_type);
      console.error(`Analytics: the server answered ${response.status}; dropped`, types);
      return;
    }
    console.error(`Analytics: the server answered ${response.status}; will retry`);
  } catch (error) {
    console.warn("Analytics: could not send events (blocked or offline).", error);
  }
  keep([...batch, ...queue]);
}

/** The server takes what it knows of a batch and names the rest. */
async function reportRejected(response: Response): Promise<void> {
  const body = (await response.json().catch(() => null)) as { rejected?: unknown[] } | null;
  if (body?.rejected?.length) console.warn("Analytics: the server rejected some events", body.rejected);
}

/**
 * A browser refuses a request that outlives its page when the bodies of all of
 * them together pass 64 KiB. This leaves room for the one that ends the visit.
 */
const KEEPALIVE_BYTES = 60 * 1024;
/** What `bodyOf` adds around the events, and a little more. */
const ENVELOPE_BYTES = 80;

const byteLength = (text: string) => new TextEncoder().encode(text).length;

function oldestThatFit(budget: number): VisitEvent[] {
  let size = ENVELOPE_BYTES;
  const waiting = queue.filter((event) => !unanswered.has(event));
  const tooMany = waiting.findIndex((event) => (size += byteLength(JSON.stringify(event)) + 1) > budget);
  return tooMany < 0 ? waiting : waiting.slice(0, tooMany);
}

/**
 * Sends the queue from a page that is hidden or going away.
 *
 * A hidden page usually lives to hear the answer, so its events leave the queue
 * only then. A closing one does not, so they leave at once, with those a hide just
 * before it sent. What does not fit stays stored for the next page of the visit.
 */
export function flushOnLeave(reason: "hidden" | "unload"): void {
  const batch = oldestThatFit(KEEPALIVE_BYTES - unansweredBytes);
  const isClosing = reason === "unload";
  if (batch.length) {
    const body = bodyOf(batch, reason);
    const bytes = byteLength(body);
    const request = visitFetch("/events/bulk", { method: "POST", body, keepalive: true });
    for (const event of batch) unanswered.add(event);
    unansweredBytes += bytes;
    void request
      .then(
        ({ status }) => !canRetry(status) && drop(batch),
        (error) => console.warn("Analytics: could not send events while leaving.", error),
      )
      .finally(() => {
        for (const event of batch) unanswered.delete(event);
        unansweredBytes -= bytes;
      });
  }
  if (isClosing) drop(unanswered);
}
