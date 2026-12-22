/** Ports analytics-queue.test.js and analytics-unload-flush.test.js: no event is lost, sent twice or given to another visit. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  anEvent,
  batches,
  callsTo,
  close,
  open,
  pathsOf,
  QUEUE,
  reopen,
  reply,
  type SentEvent,
  sentEvents,
  showPage,
  startServer,
  stored,
  VISIT,
} from "./server";

const ANOTHER = "11111111-1111-4111-8111-111111111111";
const some = (count: number, size = 0) =>
  Array.from({ length: count }, (_, index) => anEvent(`/q-${index}`, size ? { pad: "x".repeat(size) } : {}));
const settle = () => vi.advanceTimersByTimeAsync(0);
const isBatch = ({ path }: { path: string }) => path.endsWith("/events/bulk");

let warn: ReturnType<typeof vi.spyOn>;
let error: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  vi.useFakeTimers();
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  error = vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  close();
  vi.restoreAllMocks();
});

describe("the event queue", () => {
  it("belongs to one visit: what others left is cleared, not sent", async () => {
    startServer();
    localStorage.setItem(`rj_event_queue:${ANOTHER}`, JSON.stringify([anEvent("/other", {}, ANOTHER)]));
    localStorage.setItem("rj_event_queue", JSON.stringify([anEvent("/legacy", {}, ANOTHER)]));
    localStorage.setItem("unrelated", "kept");
    await reopen([anEvent("/mine"), anEvent("/stray", {}, ANOTHER)]);
    expect(Object.keys(localStorage).sort()).toEqual([QUEUE, "unrelated"].sort());
    await vi.advanceTimersByTimeAsync(2000);
    expect(pathsOf(sentEvents())).toEqual(["/mine", "/"]);
    expect(sentEvents().every((event) => event.session_id === VISIT)).toBe(true);
  });

  it("goes out after two seconds, or at once with ten events", async () => {
    startServer();
    const { trackEvent } = await reopen();
    await vi.advanceTimersByTimeAsync(1999);
    expect(batches()).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(callsTo("/events/bulk")).toEqual([
      expect.objectContaining({
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Session-Token": "token" },
        body: expect.objectContaining({ client_ts: expect.any(Number), flush_reason: "timer" }),
      }),
    ]);
    for (let count = 0; count < 10; count += 1) trackEvent("click");
    await settle();
    expect(callsTo("/events/bulk")[1]?.body).toMatchObject({ flush_reason: "threshold" });
    expect(batches()[1]).toHaveLength(10);
    expect(stored()).toEqual([]);
  });

  it.each([
    ["the server is down", () => reply(503)],
    ["there are too many requests", () => reply(429)],
    ["there is no network", () => Promise.reject(new TypeError("Failed to fetch"))],
  ])("tries again when %s, under the same keys", async (_why, answer) => {
    let isBroken = true;
    startServer((call) => (isBatch(call) && isBroken ? answer() : undefined));
    const { trackEvent } = await reopen();
    trackEvent("click", { n: 1 });
    await vi.advanceTimersByTimeAsync(2000);
    expect(stored()).toHaveLength(2);
    isBroken = false;
    await vi.advanceTimersByTimeAsync(2000);
    const [first, second] = batches() as [SentEvent[], SentEvent[]];
    expect(second).toEqual(first);
    const keys = first.map((event) => event.client_event_id);
    expect(new Set(keys).size).toBe(2);
    for (const key of keys) expect(key).toMatch(/^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/);
    expect(stored()).toEqual([]);
  });

  it("gives up on what the server refuses, and says what was lost", async () => {
    startServer((call) => (isBatch(call) ? reply(422) : undefined));
    await reopen([anEvent("/bad")]);
    await vi.advanceTimersByTimeAsync(4000);
    expect(batches()).toHaveLength(1);
    expect(stored()).toEqual([]);
    expect(error).toHaveBeenCalledWith(expect.stringContaining("422"), ["click", "page_view"]);
  });

  it("names the events that the server declined out of a batch", async () => {
    const rejected = [{ index: 0, reason: "unknown type" }];
    startServer((call) => (isBatch(call) ? reply(200, { inserted: 0, rejected }) : undefined));
    await reopen();
    await vi.advanceTimersByTimeAsync(2000);
    expect(warn).toHaveBeenCalledWith(expect.any(String), rejected);
  });

  it("drops the oldest of more than two hundred", async () => {
    startServer((call) => (isBatch(call) ? reply(503) : undefined));
    const { trackEvent } = await reopen(some(200));
    trackEvent("theme_change", { theme: "newest" });
    await settle();
    expect(stored()).toHaveLength(200);
    expect(pathsOf(stored())).not.toContain("/q-0");
    expect(stored().at(-1)?.event_data).toEqual({ theme: "newest" });
  });

  it("works where storage is blocked", async () => {
    startServer();
    const names = ["localStorage", "sessionStorage"] as const;
    const before = names.map((name) => Object.getOwnPropertyDescriptor(window, name) as PropertyDescriptor);
    const get = () => {
      throw new DOMException("Blocked", "SecurityError");
    };
    for (const name of names) Object.defineProperty(window, name, { configurable: true, get });
    try {
      await open();
      await vi.advanceTimersByTimeAsync(2000);
      expect(sentEvents().map((event) => event.event_type)).toEqual(["page_view"]);
    } finally {
      names.forEach((name, index) => Object.defineProperty(window, name, before[index] as PropertyDescriptor));
    }
  });
});

describe("the queue of a page that is hidden or closing", () => {
  it("keeps what could not be sent", async () => {
    startServer((call) => (call.keepalive ? Promise.reject(new TypeError("Failed to fetch")) : undefined));
    await reopen(some(3));
    showPage("hidden");
    await settle();
    expect(pathsOf(stored())).toEqual(["/q-0", "/q-1", "/q-2", "/"]);
  });

  it("removes what a hidden page sent only once it is answered, and nothing newer", async () => {
    const answers: ((response: Response) => void)[] = [];
    startServer((call) => (call.keepalive ? new Promise((resolve) => answers.push(resolve)) : undefined));
    const { trackEvent } = await reopen(some(3));
    showPage("hidden");
    expect(callsTo("/events/bulk")[0]?.body).toMatchObject({ flush_reason: "hidden" });
    expect(stored()).toHaveLength(4);
    trackEvent("theme_change", { theme: "dark" });
    answers[0]?.(reply(200));
    await settle();
    expect(stored().map((event) => event.event_type)).toEqual(["theme_change"]);
  });

  it("does not send the same events again while it waits for the answer", async () => {
    startServer((call) => (call.keepalive ? new Promise(() => {}) : undefined));
    await reopen(some(3));
    showPage("hidden");
    showPage("hidden");
    await vi.advanceTimersByTimeAsync(2000);
    expect(batches()).toHaveLength(1);
  });

  it("does not keep what the server refuses for good", async () => {
    startServer((call) => (call.keepalive ? reply(422) : undefined));
    await reopen(some(3));
    showPage("hidden");
    await settle();
    expect(stored()).toEqual([]);
  });

  it("sends a closing page's oldest events in one body a browser takes, and leaves the rest", async () => {
    startServer((call) => (isBatch(call) && !call.keepalive ? reply(503) : undefined));
    await reopen(some(150, 1000));
    window.dispatchEvent(new Event("pagehide"));
    const [batch] = callsTo("/events/bulk").filter(({ keepalive }) => keepalive);
    expect(new TextEncoder().encode(batch?.text).length).toBeLessThanOrEqual(60 * 1024);
    const sent = pathsOf(batch?.body.events ?? []);
    expect(sent.length).toBeGreaterThan(40);
    expect(sent).toEqual(pathsOf(some(sent.length)));
    // At once: a page that closes does not hear the answer.
    expect(pathsOf(stored())).toEqual([...pathsOf(some(150)).slice(sent.length), "/"]);
  });

  it("sends nothing twice when a page is hidden and then closed", async () => {
    startServer((call) => (call.keepalive ? new Promise(() => {}) : undefined));
    await reopen(some(3));
    showPage("hidden");
    window.dispatchEvent(new Event("pagehide"));
    expect(batches()).toHaveLength(1);
    expect(stored()).toEqual([]);
  });

  it("counts what is still on its way against the limit", async () => {
    startServer((call) => (call.keepalive ? new Promise(() => {}) : isBatch(call) ? reply(503) : undefined));
    await reopen(some(150, 1000));
    showPage("hidden");
    showPage("hidden");
    window.dispatchEvent(new Event("pagehide"));
    const bodies = callsTo("/events/bulk").filter(({ keepalive }) => keepalive);
    const total = bodies.reduce((sum, { text }) => sum + new TextEncoder().encode(text).length, 0);
    expect(total).toBeGreaterThan(50 * 1024);
    expect(total).toBeLessThanOrEqual(60 * 1024);
  });
});
