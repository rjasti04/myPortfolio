import { describe, it, before, after, beforeEach, afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";

/* The admin Logs tab (spec 2026-11-01-admin-logs-elasticache, revision 2,
   R16-R29): persistent controls, request ordering, live tail and its
   lifecycle, rows and drawers, the states, paging, request drill-down, the
   summary, filters in the hash, the header, and the no-markup rule. */

const CSS_TEXT = readFileSync(new URL("../admin.css", import.meta.url), "utf8");
const MODULE_TEXT = readFileSync(new URL("../js/admin-logs.js", import.meta.url), "utf8");

const entry = (id, over = {}) => ({
  id,
  timestamp: "2026-11-03T12:00:00Z",
  service: "fastapi",
  level: "INFO",
  message: `message ${id}`,
  host: null,
  request_id: null,
  raw: null,
  ...over,
});

const page = (logs, over = {}) => ({
  status: "connected",
  detail: null,
  key: "logs:list",
  total_buffered: 48211,
  scanned: logs.length,
  oldest_scanned_at: "2026-11-03T11:00:00Z",
  has_more: false,
  next_cursor: null,
  gap: false,
  summary: [],
  summary_scanned: 1000,
  logs,
  ...over,
});

const ok = (body) => ({ ok: true, status: 200, json: async () => body });
const fail = (code) => ({ ok: false, status: code, json: async () => ({}) });

function deferred() {
  let resolve;
  const promise = new Promise((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

describe("Admin Logs tab", () => {
  let dom;
  let createLogs;
  let panel;
  let calls;
  let respond;
  let copied;

  // Promise callbacks, not timers: mocked setTimeout must not gate the flush.
  const flush = async () => {
    for (let i = 0; i < 8; i += 1) await new Promise((r) => setImmediate(r));
  };
  const last = () => calls[calls.length - 1];
  const rows = () => [...panel.querySelectorAll("ol.admin-log-list > li.admin-log-row")];
  const messages = () => rows().map((row) => row.querySelector(".admin-log-msg").textContent);
  const filterBtn = (attr, value) => panel.querySelector(`.admin-window-btn[data-${attr}="${value}"]`);
  const liveBtn = () => panel.querySelector(".admin-log-live");
  const input = () => panel.querySelector(".admin-log-search-input");

  async function mount(first = page([entry("e3"), entry("e2"), entry("e1")]), options = {}) {
    respond = () => ok(first);
    const tab = createLogs(panel, options);
    await tab.load();
    await flush();
    return tab;
  }

  before(async () => {
    dom = new JSDOM('<!doctype html><html><body><div id="panel"></div></body></html>', {
      url: "https://rjasti.com/admin",
      pretendToBeVisual: true,
    });
    global.window = dom.window;
    global.document = dom.window.document;
    global.localStorage = dom.window.localStorage;
    global.Event = dom.window.Event;
    copied = [];
    Object.defineProperty(globalThis, "navigator", {
      value: { clipboard: { writeText: async (text) => copied.push(text) } },
      configurable: true,
      writable: true,
    });
    calls = [];
    global.fetch = async (url) => {
      const parsed = new URL(String(url));
      calls.push(parsed);
      return respond(parsed);
    };
    ({ createLogs } = await import("../js/admin-logs.js"));
  });

  after(() => {
    dom.window.close();
  });

  beforeEach(() => {
    mock.timers.enable({ apis: ["setTimeout"] });
    calls.length = 0;
    copied.length = 0;
    respond = () => ok(page([]));
    dom.window.history.replaceState(null, "", "/admin");
    panel = document.getElementById("panel");
    panel.hidden = false;
    panel.replaceChildren();
  });

  afterEach(() => {
    mock.timers.reset();
  });

  describe("R16/R27 stylesheet", () => {
    const block = CSS_TEXT.slice(CSS_TEXT.indexOf("/* --- Logs tab"));
    const selectors = block
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .split("\n")
      .filter((line) => /^\s*[.#[\w:][^{};]*[{,]\s*$/.test(line) && !/^\s*@/.test(line))
      .map((line) => line.trim().replace(/\s*[{,]$/, ""));

    it("defines .admin-chip and .admin-search-input once each, outside the Logs block", () => {
      assert.equal((CSS_TEXT.match(/^\.admin-chip\s*\{/gm) || []).length, 1);
      assert.equal((CSS_TEXT.match(/^\.admin-search-input\s*\{/gm) || []).length, 1);
    });

    it("scopes every Logs selector to .admin-log or .log-level-", () => {
      assert.ok(selectors.length > 20, "the selector scan found the block");
      for (const selector of selectors) {
        assert.match(selector, /^(\.admin-log|\.log-level-)/, `unscoped selector: ${selector}`);
      }
    });

    it("meets the layout and accessibility rules", () => {
      assert.doesNotMatch(block, /outline:\s*none/);
      assert.doesNotMatch(block, /word-break:\s*break-all/);
      assert.match(block, /overflow-wrap:\s*anywhere/);
      assert.match(block, /\.log-level-debug/);
      assert.match(block, /\.log-level-critical/);
      assert.match(block, /\.admin-log-console \{[^}]*max-height:[^}]*overflow-y: auto/);
      assert.match(
        block,
        /@media \(pointer: coarse\) \{[^@]*\.admin-log-search-input \{[^}]*font-size: var\(--text-base\)/,
      );
      assert.match(block, /@media \(width <= 640px\) \{[^@]*\.admin-log-msg \{[^}]*flex-basis: 100%/);
      assert.match(block, /animation: admin-pulse/);
    });
  });

  describe("R17 persistent controls", () => {
    it("keeps the same search box, and focus, through search, filters and expands", async () => {
      await mount(page([entry("e2", { raw: { a: 1 } }), entry("e1")]));
      const box = input();
      box.focus();
      box.value = "boom";
      box.dispatchEvent(new dom.window.Event("input"));
      mock.timers.tick(300);
      await flush();
      assert.equal(last().searchParams.get("query"), "boom");
      assert.equal(input(), box, "the search input was not rebuilt");
      assert.equal(document.activeElement, box, "focus stayed in the search box");

      const httpd = filterBtn("service", "httpd");
      httpd.focus();
      httpd.click();
      await flush();
      assert.equal(input(), box);
      assert.equal(document.activeElement, httpd);
      assert.equal(httpd.getAttribute("aria-pressed"), "true");

      respond = () => ok(page([entry("e2", { raw: { a: 1 } }), entry("e1")]));
      filterBtn("service", "all").click();
      await flush();
      const expand = panel.querySelector(".admin-log-expand");
      expand.focus();
      expand.click();
      assert.equal(document.activeElement, expand, "expanding toggles in place");
      assert.equal(input(), box);
    });
  });

  describe("R18 request ordering", () => {
    it("drops a superseded filter response", async () => {
      await mount();
      const slow = deferred();
      const fast = deferred();
      respond = (url) => (url.searchParams.get("service") === "httpd" ? slow.promise : fast.promise);
      filterBtn("service", "httpd").click();
      filterBtn("service", "alembic").click();
      fast.resolve(ok(page([entry("a1", { service: "alembic", message: "alembic line" })])));
      await flush();
      slow.resolve(ok(page([entry("h1", { service: "httpd", message: "httpd line" })])));
      await flush();
      assert.deepEqual(messages(), ["alembic line"]);
      assert.equal(filterBtn("service", "alembic").getAttribute("aria-pressed"), "true");
    });

    it("applies a filter clicked while a live-tail poll is in flight", async () => {
      await mount();
      liveBtn().click();
      const poll = deferred();
      respond = (url) =>
        url.searchParams.has("after") ? poll.promise : ok(page([entry("f1", { message: "fastapi only" })]));
      mock.timers.tick(3000);
      await flush();
      assert.ok(last().searchParams.has("after"), "the poll is in flight");
      filterBtn("service", "fastapi").click();
      await flush();
      poll.resolve(ok(page([entry("stale", { message: "from the poll" })])));
      await flush();
      assert.deepEqual(messages(), ["fastapi only"]);
      assert.equal(calls.filter((url) => url.searchParams.get("service") === "fastapi").length, 1);
    });
  });

  describe("R19 live tail", () => {
    it("polls with after=<newest id> and prepends", async () => {
      const box = (await mount(), input());
      liveBtn().click();
      respond = () => ok(page([entry("e5"), entry("e4")]));
      mock.timers.tick(3000);
      await flush();
      assert.equal(last().searchParams.get("after"), "e3");
      assert.deepEqual(messages().slice(0, 3), ["message e5", "message e4", "message e3"]);
      assert.equal(input(), box, "a merge does not rebuild the toolbar");
    });

    it("asks for nothing while the panel or the document is hidden", async () => {
      await mount();
      liveBtn().click();
      panel.hidden = true;
      calls.length = 0;
      mock.timers.tick(3000);
      mock.timers.tick(3000);
      await flush();
      assert.equal(calls.length, 0);
      panel.hidden = false;
      Object.defineProperty(document, "hidden", { value: true, configurable: true });
      mock.timers.tick(3000);
      await flush();
      assert.equal(calls.length, 0);
      delete document.hidden;
      mock.timers.tick(3000);
      await flush();
      assert.equal(calls.length, 1, "polling resumes once visible");
    });

    it("keeps the list and backs off after failures, then reloads on a gap", async () => {
      await mount();
      liveBtn().click();
      respond = () => fail(500);
      mock.timers.tick(3000);
      await flush();
      assert.match(panel.querySelector(".admin-log-alert").textContent, /Retrying in 3 s/);
      assert.equal(rows().length, 3, "the rows stay");
      mock.timers.tick(3000);
      await flush();
      assert.match(panel.querySelector(".admin-log-alert").textContent, /Retrying in 6 s/);
      calls.length = 0;
      mock.timers.tick(3000);
      await flush();
      assert.equal(calls.length, 0, "the second retry waits 6 s");
      respond = (url) =>
        url.searchParams.has("after") ? ok(page([], { gap: true })) : ok(page([entry("n2"), entry("n1")]));
      mock.timers.tick(3000);
      await flush();
      assert.equal(panel.querySelector(".admin-log-alert"), null, "the notice clears on success");
      assert.ok(
        calls.some((url) => !url.searchParams.has("after")),
        "a gap reloads the newest page",
      );
      assert.deepEqual(messages(), ["message n2", "message n1"]);
      respond = () => ok(page([]));
      mock.timers.tick(3000);
      await flush();
      assert.equal(last().searchParams.get("after"), "n2", "live tail carries on after the reload");
    });

    it("resets everything on clear()", async () => {
      const tab = await mount();
      filterBtn("service", "httpd").click();
      await flush();
      liveBtn().click();
      tab.clear();
      assert.equal(panel.childElementCount, 0, "clear empties the panel");
      calls.length = 0;
      mock.timers.tick(10000);
      await flush();
      assert.equal(calls.length, 0, "no poll after clear");
      // The URL is the next load's source of truth (R26), so start from a bare one.
      dom.window.history.replaceState(null, "", "/admin");
      assert.equal(tab.hashSuffix(), "", "no filter survives in memory");
      respond = () => ok(page([entry("x")]));
      await tab.load();
      assert.equal(last().searchParams.has("service"), false, "filters reset");
      assert.equal(liveBtn().getAttribute("aria-pressed"), "false", "live tail reset");
    });
  });

  describe("R20 holding new entries", () => {
    it("holds entries while a drawer is open and merges them on request", async () => {
      await mount(page([entry("e2", { raw: { a: 1 } }), entry("e1")]));
      panel.querySelector(".admin-log-expand").click();
      liveBtn().click();
      respond = () => ok(page([entry("e3")]));
      mock.timers.tick(3000);
      await flush();
      const pending = panel.querySelector(".admin-log-pending");
      assert.equal(pending.hidden, false);
      assert.match(pending.textContent, /1 new entry/);
      assert.equal(messages()[0], "message e2", "nothing moved under the reader");
      pending.click();
      assert.equal(messages()[0], "message e3");
      assert.equal(pending.hidden, true);
      const kept = rows().find((row) => row.dataset.id === "e2");
      assert.ok(kept.querySelector(".admin-log-drawer"), "the open drawer survived the merge");
      assert.equal(kept.querySelector(".admin-log-expand").getAttribute("aria-expanded"), "true");
    });

    it("holds entries while the console is scrolled down", async () => {
      await mount();
      Object.defineProperty(panel.querySelector(".admin-log-console"), "scrollTop", { value: 120, writable: true });
      liveBtn().click();
      respond = () => ok(page([entry("e4")]));
      mock.timers.tick(3000);
      await flush();
      assert.equal(panel.querySelector(".admin-log-pending").hidden, false);
      assert.equal(messages()[0], "message e3");
    });
  });

  describe("R21 rows", () => {
    it("are list items with a real expand button only when there are details", async () => {
      await mount(page([entry("e2", { host: "ip-10-0-0-1", raw: { pid: 7 } }), entry("e1")]));
      const [withDetails, plain] = rows();
      assert.equal(withDetails.closest("ol").tagName, "OL");
      assert.equal(withDetails.hasAttribute("tabindex"), false);
      assert.equal(withDetails.hasAttribute("role"), false);
      assert.equal(plain.querySelector(".admin-log-expand"), null, "nothing to expand, no button");
      const expand = withDetails.querySelector(".admin-log-expand");
      assert.equal(expand.tagName, "BUTTON");
      assert.equal(expand.getAttribute("aria-expanded"), "false");
      expand.click();
      const drawer = withDetails.querySelector(".admin-log-drawer");
      assert.equal(drawer.id, expand.getAttribute("aria-controls"));
      assert.equal(expand.contains(drawer), false, "the drawer is not inside the button");
      assert.match(drawer.textContent, /ip-10-0-0-1/);
      assert.deepEqual(JSON.parse(drawer.querySelector("pre").textContent), { pid: 7 });
      assert.equal(rows()[1], plain, "other rows are untouched");
      drawer.querySelector(".admin-log-copy-json").click();
      plain.querySelector(".admin-log-copy").click();
      await flush();
      assert.equal(JSON.parse(copied[0]).id, "e2");
      assert.match(copied[1], /fastapi INFO message e1/);
      expand.click();
      assert.equal(withDetails.querySelector(".admin-log-drawer"), null);
    });

    it("caps the screen at 1,000 rows", async () => {
      const many = Array.from({ length: 1000 }, (_, i) => entry(`r${1000 - i}`));
      await mount(page(many, { has_more: true, next_cursor: "c" }));
      liveBtn().click();
      respond = () => ok(page([entry("r1002"), entry("r1001")]));
      mock.timers.tick(3000);
      await flush();
      assert.equal(rows().length, 1000);
      assert.equal(rows()[0].dataset.id, "r1002");
      assert.match(panel.querySelector(".admin-log-scope").textContent, /newest 1,000/);
      assert.equal(panel.querySelector(".admin-log-older").hidden, true);
    });

    it("formats timestamps with both date and clock consistently for today and prior days", async () => {
      const todayIso = new Date().toISOString();
      const pastIso = new Date(Date.now() - 86400000 * 5).toISOString();
      await mount(
        page([
          entry("today", { timestamp: todayIso }),
          entry("past", { timestamp: pastIso }),
          entry("nodate", { timestamp: null }),
        ]),
      );
      const [todayRow, pastRow, noDateRow] = rows();
      const todayTime = todayRow.querySelector(".admin-log-time");
      const pastTime = pastRow.querySelector(".admin-log-time");
      const noDateTime = noDateRow.querySelector(".admin-log-time");

      assert.equal(todayTime.tagName, "TIME");
      assert.equal(todayTime.dateTime, new Date(todayIso).toISOString());
      const expectedTodayClock = new Date(todayIso).toLocaleTimeString(undefined, {
        hour12: false,
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
      });
      const expectedTodayDate = new Date(todayIso).toLocaleDateString(undefined, {
        month: "short",
        day: "numeric",
      });
      assert.equal(todayTime.textContent, `${expectedTodayDate} ${expectedTodayClock}`);

      const expectedPastClock = new Date(pastIso).toLocaleTimeString(undefined, {
        hour12: false,
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
      });
      const expectedPastDate = new Date(pastIso).toLocaleDateString(undefined, {
        month: "short",
        day: "numeric",
      });
      assert.equal(pastTime.textContent, `${expectedPastDate} ${expectedPastClock}`);

      assert.equal(noDateTime.textContent, "—");
    });
  });

  describe("R22 states", () => {
    it("shows three skeleton lines under a usable toolbar, then aria-busy on reloads", async () => {
      const first = deferred();
      respond = () => first.promise;
      const tab = createLogs(panel);
      const loading = tab.load();
      assert.equal(panel.querySelectorAll(".admin-skeleton-line").length, 3);
      assert.ok(input(), "the toolbar is there while loading");
      first.resolve(ok(page([entry("e1")])));
      await loading;
      const next = deferred();
      respond = () => next.promise;
      filterBtn("level", "ERROR").click();
      assert.equal(panel.querySelector(".admin-log-console").getAttribute("aria-busy"), "true");
      next.resolve(ok(page([entry("e9")])));
      await flush();
      assert.equal(panel.querySelector(".admin-log-console").hasAttribute("aria-busy"), false);
    });

    it("names a failed request and retries it", async () => {
      respond = () => fail(500);
      const tab = createLogs(panel);
      assert.equal(await tab.load(), false);
      assert.equal(panel.querySelector(".admin-card-title").textContent, "Logs unavailable");
      assert.match(panel.querySelector(".admin-log-detail").textContent, /500/);
      respond = () => ok(page([entry("back")]));
      panel.querySelector(".admin-card--error button").click();
      await flush();
      assert.deepEqual(messages(), ["message back"]);
    });

    it("names the store status: error, unconfigured, empty", async () => {
      await mount(page([], { status: "error", detail: "Log store unreachable." }));
      assert.match(panel.textContent, /Log store unavailable/);
      assert.match(panel.querySelector(".admin-log-detail").textContent, /Log store unreachable\./);
      panel.replaceChildren();
      await mount(page([], { status: "unconfigured", detail: "Log store is switched off (LOGS_REDIS_URL=off)." }));
      assert.match(panel.textContent, /switched off/);
      panel.replaceChildren();
      await mount(page([], { status: "empty", total_buffered: 0 }));
      assert.match(panel.querySelector(".admin-empty").textContent, /buffer is empty/);
    });

    it("says how far a filtered miss searched, and offers Load older", async () => {
      await mount();
      respond = () => ok(page([], { scanned: 5000, has_more: true, next_cursor: "c1" }));
      filterBtn("service", "httpd").click();
      await flush();
      assert.match(panel.querySelector(".admin-empty").textContent, /5,000/);
      assert.match(panel.querySelector(".admin-empty").textContent, /Load older/);
      assert.equal(panel.querySelector(".admin-log-older").hidden, false);
    });
  });

  describe("R23 load older", () => {
    it("pages with before=<next_cursor> and the current filters, appending", async () => {
      await mount(page([entry("e2"), entry("e1")], { has_more: true, next_cursor: "cur-1" }));
      const box = input();
      respond = () => ok(page([entry("e0")], { has_more: false }));
      panel.querySelector(".admin-log-older").click();
      await flush();
      assert.equal(last().searchParams.get("before"), "cur-1");
      assert.deepEqual(messages(), ["message e2", "message e1", "message e0"]);
      assert.equal(panel.querySelector(".admin-log-older").hidden, true);
      assert.equal(input(), box);
    });
  });

  describe("R24 request drill-down", () => {
    it("filters to a request and shows a removable pill", async () => {
      await mount(page([entry("e1", { request_id: "9f2c1a7e-55b1" }), entry("e0")]));
      assert.equal(rows()[1].querySelector(".admin-log-rid-btn"), null);
      rows()[0].querySelector(".admin-log-rid-btn").click();
      await flush();
      assert.equal(last().searchParams.get("request_id"), "9f2c1a7e-55b1");
      const pill = panel.querySelector(".admin-log-rid");
      assert.equal(pill.hidden, false);
      assert.match(pill.textContent, /9f2c1a7e/);
      pill.querySelector("button").click();
      await flush();
      assert.equal(last().searchParams.has("request_id"), false);
      assert.equal(pill.hidden, true);
    });
  });

  describe("R25 summary", () => {
    it("shows the store and turns each service count into a filter", async () => {
      await mount(
        page([entry("e1")], {
          summary: [
            { service: "httpd", warnings: 2, errors: 3 },
            { service: "fastapi", warnings: 1, errors: 0 },
          ],
        }),
      );
      const summary = panel.querySelector(".admin-log-summary");
      assert.match(summary.textContent, /48,211 buffered/);
      assert.match(summary.textContent, /Newest 1,000/);
      const [httpd, fastapi] = summary.querySelectorAll(".admin-log-health-btn");
      assert.match(httpd.textContent, /3 errors, 2 warnings/);
      httpd.click();
      await flush();
      assert.equal(last().searchParams.get("service"), "httpd");
      assert.equal(last().searchParams.get("level"), "ERROR");
      panel.querySelector(".admin-log-summary .admin-log-health-btn:last-child")?.click();
      fastapi.click();
      await flush();
      assert.equal(last().searchParams.get("level"), "WARNING");
    });
  });

  describe("R26 filters in the hash", () => {
    it("reads valid filters from #logs?…, ignores invalid ones, and writes changes back", async () => {
      dom.window.history.replaceState(null, "", "/admin#logs?service=httpd&level=ERROR&q=timeout&rid=abc-1");
      const tab = await mount();
      const first = calls[0].searchParams;
      assert.equal(first.get("service"), "httpd");
      assert.equal(first.get("level"), "ERROR");
      assert.equal(first.get("query"), "timeout");
      assert.equal(first.get("request_id"), "abc-1");
      assert.equal(input().value, "timeout");
      assert.equal(filterBtn("service", "httpd").getAttribute("aria-pressed"), "true");
      filterBtn("service", "alembic").click();
      await flush();
      assert.equal(dom.window.location.hash, "#logs?service=alembic&level=ERROR&q=timeout&rid=abc-1");
      assert.equal(tab.hashSuffix(), "?service=alembic&level=ERROR&q=timeout&rid=abc-1");

      tab.clear();
      dom.window.history.replaceState(null, "", "/admin#logs?service=evil&level=LOUD&rid=%3Cscript%3E");
      calls.length = 0;
      await tab.load();
      assert.equal(calls[0].searchParams.has("service"), false);
      assert.equal(calls[0].searchParams.has("level"), false);
      assert.equal(calls[0].searchParams.has("request_id"), false);
    });
  });

  describe("R28 header", () => {
    it("has one live toggle with a static label, no in-tab refresh, and reports paints", async () => {
      let updates = 0;
      await mount(page([entry("e1")]), {
        onUpdate: () => {
          updates += 1;
        },
      });
      const button = liveBtn();
      assert.ok(button.classList.contains("admin-btn"));
      assert.equal(button.textContent, "Live tail");
      assert.equal(button.getAttribute("aria-pressed"), "false");
      assert.equal(button.querySelectorAll(".admin-log-live-dot").length, 1);
      assert.equal(
        [...panel.querySelectorAll("button")].some((b) => /refresh/i.test(b.textContent)),
        false,
      );
      assert.equal(updates, 1);
      button.click();
      assert.equal(button.getAttribute("aria-pressed"), "true");
      assert.equal(button.textContent, "Live tail");
      respond = () => ok(page([entry("e2")]));
      mock.timers.tick(3000);
      await flush();
      assert.equal(updates, 2, "a live-tail merge counts as a paint");
    });
  });

  describe("R29 no markup from log data", () => {
    it("renders hostile strings as text everywhere", async () => {
      const hostile = '<img src=x onerror="window.__xss=1">';
      await mount(
        page(
          [
            entry("x1", {
              message: hostile,
              host: hostile,
              request_id: "abc",
              raw: { payload: "<script>window.__xss2=1</script>" },
            }),
          ],
          { summary: [{ service: "fastapi", warnings: 0, errors: 1 }] },
        ),
      );
      rows()[0].querySelector(".admin-log-expand").click();
      assert.equal(window.__xss, undefined);
      assert.equal(window.__xss2, undefined);
      assert.equal(panel.querySelector("img"), null);
      assert.equal(panel.querySelector("script"), null);
      assert.equal(rows()[0].querySelector(".admin-log-msg").textContent, hostile);
      assert.doesNotMatch(MODULE_TEXT, /innerHTML/);
    });
  });
});
