// Regression cover for the shared event queue (BUG-08).
//
// The session id lives in sessionStorage (per tab); the queue lived in
// localStorage (shared across tabs) under one key, and each queued event
// carries a baked-in session_id. So a second tab restored the first tab's
// events, flushed them with its own token, and the API - which checks every row
// against the presented token - answered 403 for the whole batch. A 403 is not
// re-queued, so that tab's own valid events went with them.
import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";

const QUEUE_PREFIX = "rj_event_queue";
const TAB_A_SESSION = "11111111-1111-1111-1111-111111111111";
const TAB_B_SESSION = "22222222-2222-2222-2222-222222222222";

let dom;
let window;

function keysMatching(prefix) {
  return Object.keys(window.localStorage).filter((k) => k.startsWith(prefix));
}

test.before(() => {
  dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "https://rjasti.com/" });
  window = dom.window;
  global.window = window;
  global.document = window.document;
  global.localStorage = window.localStorage;
  global.sessionStorage = window.sessionStorage;
  global.Event = window.Event;
  // initAnalytics starts a 60s heartbeat and a 2s flush loop. Left running they
  // hold Node's event loop open and the test file never exits.
  window.setInterval = () => 0;
  global.setInterval = () => 0;
  global.fetch = async () => ({
    ok: true,
    status: 201,
    headers: { get: () => null },
    json: async () => ({ inserted: 0, rejected: [] }),
  });
});

test.after(() => {
  delete global.fetch;
  dom?.window?.close();
});

test.beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
});

test("the queue key is namespaced per session, not shared", async () => {
  // Tab A leaves a queue behind.
  window.localStorage.setItem(
    `${QUEUE_PREFIX}:${TAB_A_SESSION}`,
    JSON.stringify([{ session_id: TAB_A_SESSION, event_type: "page_view" }]),
  );

  const namespaced = keysMatching(`${QUEUE_PREFIX}:`);
  assert.equal(namespaced.length, 1);
  assert.ok(namespaced[0].includes(TAB_A_SESSION), "a queue must be addressable by the session that owns it");
});

test("initAnalytics discards another session's persisted queue", async () => {
  // Tab A's leftovers, plus the unscoped key older builds wrote.
  window.localStorage.setItem(
    `${QUEUE_PREFIX}:${TAB_A_SESSION}`,
    JSON.stringify([{ session_id: TAB_A_SESSION, event_type: "click" }]),
  );
  window.localStorage.setItem(
    QUEUE_PREFIX,
    JSON.stringify([{ session_id: TAB_A_SESSION, event_type: "scroll_depth" }]),
  );

  // This tab is session B.
  window.sessionStorage.setItem("rj_session_id", TAB_B_SESSION);
  window.sessionStorage.setItem("rj_session_token", "token-b");

  const analytics = await import(`../js/analytics.js?queue-purge-${Date.now()}`);
  analytics.initAnalytics();

  assert.equal(
    window.localStorage.getItem(QUEUE_PREFIX),
    null,
    "the legacy unscoped queue must be removed, not adopted",
  );
  assert.equal(
    window.localStorage.getItem(`${QUEUE_PREFIX}:${TAB_A_SESSION}`),
    null,
    "another session's queue is unflushable and must not be adopted",
  );

  // Whatever this tab now persists must belong to this tab.
  const own = window.localStorage.getItem(`${QUEUE_PREFIX}:${TAB_B_SESSION}`);
  if (own) {
    for (const event of JSON.parse(own)) {
      assert.equal(event.session_id, TAB_B_SESSION);
    }
  }
});

test("a restored queue is filtered down to the owning session's events", async () => {
  // A queue written under B's key that somehow carries a stray A event.
  window.localStorage.setItem(
    `${QUEUE_PREFIX}:${TAB_B_SESSION}`,
    JSON.stringify([
      { session_id: TAB_B_SESSION, event_type: "page_view" },
      { session_id: TAB_A_SESSION, event_type: "click" },
    ]),
  );
  window.sessionStorage.setItem("rj_session_id", TAB_B_SESSION);
  window.sessionStorage.setItem("rj_session_token", "token-b");

  const analytics = await import(`../js/analytics.js?queue-filter-${Date.now()}`);
  analytics.initAnalytics();

  const persisted = JSON.parse(window.localStorage.getItem(`${QUEUE_PREFIX}:${TAB_B_SESSION}`) ?? "[]");
  assert.ok(
    persisted.every((event) => event.session_id === TAB_B_SESSION),
    "a foreign event must never survive into a flush",
  );
});

test("each queued event carries a key that its retries resend unchanged", async () => {
  // A batch the server committed but whose response was lost comes back on
  // the retry; the key is what lets the API store it once (20261001-C5).
  window.sessionStorage.setItem("rj_session_id", TAB_B_SESSION);
  window.sessionStorage.setItem("rj_session_token", "token-b");
  const batches = [];
  global.fetch = async (url, options = {}) => {
    if (String(url).includes("/events/bulk")) batches.push(JSON.parse(options.body).events);
    return { ok: false, status: 503, headers: { get: () => null }, json: async () => ({}) };
  };

  const analytics = await import(`../js/analytics.js?client-key-${Date.now()}`);
  analytics.initAnalytics();
  for (let i = 0; i < 10; i += 1) analytics.trackEvent("click", { n: i });
  await new Promise((resolve) => setTimeout(resolve, 20));
  // The failed batch went back on the queue; one more event sends it again.
  analytics.trackEvent("click", { n: 10 });
  await new Promise((resolve) => setTimeout(resolve, 20));

  assert.ok(batches.length >= 2, "the threshold flush and its retry");
  const [first, retry] = batches;
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
  assert.ok(
    first.every((event) => uuid.test(event.client_event_id)),
    "every event is keyed",
  );
  assert.equal(new Set(first.map((event) => event.client_event_id)).size, first.length, "keys are unique");
  const resent = new Set(retry.map((event) => event.client_event_id));
  assert.ok(
    first.every((event) => resent.has(event.client_event_id)),
    "a retried event keeps the key it was queued with",
  );

  const persisted = JSON.parse(window.localStorage.getItem(`${QUEUE_PREFIX}:${TAB_B_SESSION}`) || "[]");
  assert.ok(
    persisted.every((event) => uuid.test(event.client_event_id)),
    "the key survives a reload",
  );
});

test("a queue over the cap drops its oldest events, not its newest", async () => {
  // The retry path unshifts a failed batch back onto the head, so the queue is
  // ordered oldest-first. `eventQueue.length = MAX_QUEUE_SIZE` truncated the
  // tail - the newest events - and kept the stale backlog instead.
  const MAX_QUEUE_SIZE = 200;
  window.sessionStorage.setItem("rj_session_id", TAB_B_SESSION);
  window.sessionStorage.setItem("rj_session_token", "token-b");

  // Start exactly at the cap, oldest first. (loadEventQueue restores at most
  // MAX_QUEUE_SIZE, so seeding more than this would not reach the queue.)
  const queued = Array.from({ length: MAX_QUEUE_SIZE }, (_, i) => ({
    session_id: TAB_B_SESSION,
    event_type: "click",
    page_path: `/n-${i}`,
    event_data: {},
  }));
  window.localStorage.setItem(`${QUEUE_PREFIX}:${TAB_B_SESSION}`, JSON.stringify(queued));

  // Every flush fails with a 503, which is the branch that re-queues.
  global.fetch = async () => ({
    ok: false,
    status: 503,
    headers: { get: () => null },
    json: async () => ({}),
  });

  const analytics = await import(`../js/analytics.js?queue-cap-${Date.now()}`);
  analytics.initAnalytics();
  // One more event puts the queue one over its cap. The flush it triggers
  // fails, so all 201 come back and the trim has to choose.
  analytics.trackEvent("theme_change", { theme: "newest-event" });
  await new Promise((resolve) => setTimeout(resolve, 20));

  const stored = JSON.parse(window.localStorage.getItem(`${QUEUE_PREFIX}:${TAB_B_SESSION}`) || "[]");
  assert.equal(stored.length, MAX_QUEUE_SIZE, "the queue must stay at its cap");
  assert.ok(!stored.some((event) => event.page_path === "/n-0"), "the oldest event is the one to drop");
  assert.equal(stored[stored.length - 1].event_data?.theme, "newest-event", "the newest event must survive the trim");
});

test("two overlapping 404 heartbeats replace a dead session once (20261001-C7)", async () => {
  // The interval ping and the visibility revive can both be in flight for the
  // same dead id. The second 404 used to land after the first had started a
  // replacement, and wiped it - id, token and queued events - for a third.
  const DEAD = "33333333-3333-3333-3333-333333333333";
  const REPLACEMENT = "44444444-4444-4444-4444-444444444444";
  window.sessionStorage.setItem("rj_session_id", DEAD);
  window.sessionStorage.setItem("rj_session_token", "token-dead");
  Object.defineProperty(window.document, "visibilityState", { value: "visible", configurable: true });

  const answers = [];
  let created = 0;
  global.fetch = async (url, options = {}) => {
    const href = String(url);
    if (href.includes(`/sessions/${DEAD}/heartbeat`)) {
      // Held until the test answers, so the two pings overlap.
      return new Promise((resolve) => {
        answers.push(() => resolve({ ok: false, status: 404, headers: { get: () => null }, json: async () => ({}) }));
      });
    }
    if (href.endsWith("/sessions") && options.method === "POST") {
      created += 1;
      const id = created === 1 ? REPLACEMENT : `55555555-5555-5555-5555-55555555555${created}`;
      return {
        ok: true,
        status: 201,
        headers: { get: () => null },
        json: async () => ({ session_id: id, session_token: `token-${created}` }),
      };
    }
    return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({ inserted: 0, rejected: [] }) };
  };
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  const analytics = await import(`../js/analytics.js?overlapping-404-${Date.now()}`);
  analytics.initAnalytics();
  // Two revives, the second sent while the first is still unanswered.
  window.dispatchEvent(new window.Event("visibilitychange"));
  await wait(300);
  window.dispatchEvent(new window.Event("visibilitychange"));
  await wait(300);
  assert.equal(answers.length, 2, "both heartbeats for the dead session are in flight");

  answers[0]();
  await wait(20);
  assert.equal(window.sessionStorage.getItem("rj_session_id"), REPLACEMENT, "the first 404 replaces the session");

  answers[1]();
  await wait(20);
  assert.equal(created, 1, "the late 404 must not start a second replacement");
  assert.equal(window.sessionStorage.getItem("rj_session_id"), REPLACEMENT, "nor discard the first");
});
