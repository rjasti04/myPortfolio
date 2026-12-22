import { describe, it, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { DETAIL } from "./hunter-test-helpers.js";

/* R28 (.claude/specs/2026-10-03-hunter.md): the share target ingests the first
   https URL and strips its params, and a bookmarklet message is believed only
   from window.opener with a host matching the posting's. Nothing is posted
   before the role gate admits the account. R34 (Revision 2): every path
   confirms by naming the job, never the raw target, and offers "Open it". */

const ACCESS_TOKEN_KEY = "rj_access_token";
const settle = async () => {
  for (let i = 0; i < 6; i += 1) await new Promise((resolve) => setTimeout(resolve, 2));
};

let dom;
let calls;
let role;
let linkResponse;
let share;
let initHunterPage;

const ok = (body) => ({ ok: true, status: 200, json: async () => body });
const hunterCalls = () => calls.filter((call) => call.url.pathname.includes("/hunter"));
const linkPosts = () =>
  calls.filter((call) => call.url.pathname === "/api/hunter/links").map((call) => JSON.parse(call.body));

before(async () => {
  const html = readFileSync(new URL("../hunter.html", import.meta.url), "utf8");
  // Opened by a share: the link is in `text`, as many Android apps send it.
  const query =
    "?title=Staff%20Engineer&text=Look%20at%20this%20https%3A%2F%2Fboards.greenhouse.io%2Facme%2Fjobs%2F1%20!&url=";
  dom = new JSDOM(html, { url: `https://rjasti.com/hunter.html${query}`, pretendToBeVisual: true });
  global.window = dom.window;
  global.document = dom.window.document;
  global.localStorage = dom.window.localStorage;
  global.getComputedStyle = dom.window.getComputedStyle.bind(dom.window);
  global.requestAnimationFrame = dom.window.requestAnimationFrame.bind(dom.window);
  global.MutationObserver = dom.window.MutationObserver;
  global.Element = dom.window.Element;
  global.AbortController = dom.window.AbortController;
  global.Event = dom.window.Event;
  dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  dom.window.scrollTo = () => {};
  calls = [];
  role = "user";
  linkResponse = {
    created: true,
    application_id: "a1",
    posting_id: "p1",
    status: "discovered",
    block_reason: null,
    canonical_key: "gh:acme:1",
    target: "greenhouse",
  };
  global.fetch = async (url, init = {}) => {
    const parsed = new URL(String(url));
    calls.push({ url: parsed, method: init.method || "GET", body: init.body });
    if (parsed.pathname.endsWith("/auth/me")) {
      return ok({
        username: "owner",
        email: "o@example.com",
        role,
        permissions: role === "superuser" ? ["hunter"] : [],
      });
    }
    if (parsed.pathname === "/api/hunter/links") return ok(linkResponse);
    if (parsed.pathname === "/api/hunter/setup")
      return ok({
        profile_ready: true,
        active_resume: null,
        resumes: 0,
        core_answers: { answered: 0, total: 14 },
        mail: { connected: false },
        applications: 0,
      });
    if (parsed.pathname === "/api/hunter/applications") return ok({ items: [], counts: {} });
    if (parsed.pathname === "/api/hunter/applications/a1") return ok(DETAIL());
    if (parsed.pathname === "/api/hunter/suggestions") return ok({ items: [] });
    return { ok: false, status: 404, json: async () => ({}) };
  };
  // A signed-in plain user first: the page boots with the share params.
  localStorage.setItem(ACCESS_TOKEN_KEY, "token");
  share = await import("../js/hunter/hunter-share.js");
  ({ initHunterPage } = await import("../js/hunter/hunter.js"));
  document.dispatchEvent(new dom.window.Event("DOMContentLoaded"));
  await settle();
});

after(() => {
  dom.window.close();
  for (const name of [
    "window",
    "document",
    "localStorage",
    "getComputedStyle",
    "requestAnimationFrame",
    "MutationObserver",
    "Element",
    "AbortController",
    "Event",
    "fetch",
  ]) {
    delete global[name];
  }
});

describe("share target (page)", () => {
  it("posts nothing for an account the gate refuses, shared link or not", () => {
    assert.ok(document.getElementById("hunter-state-denied").hidden === false);
    assert.deepEqual(hunterCalls(), []);
  });

  it("ingests the first https URL once admitted, then strips the params", async () => {
    calls.length = 0;
    role = "superuser";
    await initHunterPage();
    await settle();

    assert.deepEqual(linkPosts(), [
      {
        url: "https://boards.greenhouse.io/acme/jobs/1",
        via: "share_target",
        title: "Staff Engineer",
        text: "Look at this https://boards.greenhouse.io/acme/jobs/1 !",
      },
    ]);
    assert.equal(calls[0].url.pathname, "/api/auth/me", "the gate answers first");
    assert.equal(dom.window.location.search, "");
    const status = document.getElementById("hunter-status").textContent;
    assert.match(status, /^Added Staff Engineer\./);
    assert.doesNotMatch(status, /greenhouse/i, "never the raw target");
  });

  it('offers "Open it" for the shared job, which opens its card', async () => {
    const linked = document.querySelector(".hunter-intake .hunter-linked");
    assert.match(linked.textContent, /Added Staff Engineer\./);
    const open = [...linked.querySelectorAll("button")].find((node) => node.textContent.includes("Open it"));
    assert.ok(open, "the share-target add offers it");
    open.click();
    await settle();
    assert.ok(calls.some((call) => call.url.pathname === "/api/hunter/applications/a1"));
    const review = document.querySelector("#hunter-panel-pipeline .hunter-review");
    assert.equal(review.hidden, false);
    assert.match(review.textContent, /Resume changes/);
  });

  it("does not post the same share twice when the gate runs again", async () => {
    calls.length = 0;
    await initHunterPage();
    await settle();
    assert.deepEqual(linkPosts(), []);
  });
});

describe("bookmarklet messages (page)", () => {
  let opener;
  const send = (data, { origin = "https://boards.greenhouse.io", source = opener } = {}) =>
    dom.window.dispatchEvent(new dom.window.MessageEvent("message", { data, origin, source }));

  before(() => {
    opener = new JSDOM("", { url: "https://boards.greenhouse.io/acme/jobs/2" }).window;
    Object.defineProperty(dom.window, "opener", { value: opener, configurable: true, writable: true });
  });

  beforeEach(() => {
    calls.length = 0;
  });

  it("accepts a posting from the opener on its own host", async () => {
    linkResponse = { ...linkResponse, created: false, status: "interviewing" };
    send({
      type: "hunter-link",
      url: "https://boards.greenhouse.io/acme/jobs/2",
      title: "Data",
      text: "JD",
      apply_href: "https://boards.greenhouse.io/acme/jobs/2/apply",
    });
    await settle();
    assert.deepEqual(linkPosts(), [
      {
        url: "https://boards.greenhouse.io/acme/jobs/2",
        via: "bookmarklet",
        title: "Data",
        text: "JD",
        apply_href: "https://boards.greenhouse.io/acme/jobs/2/apply",
      },
    ]);
    // LinkOut.created false is a 200 for a link already on the board.
    assert.match(
      document.getElementById("hunter-status").textContent,
      /Already tracked: Data, Interviewing\..*Record the outcome when you hear back/,
    );
    const linked = document.querySelector(".hunter-intake .hunter-linked");
    assert.match(linked.textContent, /Already tracked: Data/);
    assert.ok(
      [...linked.querySelectorAll("button")].some((node) => node.textContent.includes("Open it")),
      "the bookmarklet add offers it",
    );
  });

  it("ignores a message from any window but the opener", async () => {
    const stranger = new JSDOM("", { url: "https://boards.greenhouse.io/" }).window;
    send({ type: "hunter-link", url: "https://boards.greenhouse.io/acme/jobs/3" }, { source: stranger });
    send({ type: "hunter-link", url: "https://boards.greenhouse.io/acme/jobs/4" }, { source: null });
    await settle();
    assert.deepEqual(linkPosts(), []);
  });

  it("ignores a URL on another host than the sender", async () => {
    send({ type: "hunter-link", url: "https://jobs.lever.co/evil/1" });
    send({ type: "hunter-link", url: "https://boards.greenhouse.io/acme/jobs/5" }, { origin: "https://evil.example" });
    await settle();
    assert.deepEqual(linkPosts(), []);
  });
});

describe("share helpers", () => {
  it("takes the first https URL from url, then text, then title", () => {
    assert.equal(
      share.firstHttpsUrl({ url: "https://a.example/1", text: "https://b.example/2" }),
      "https://a.example/1",
    );
    assert.equal(
      share.firstHttpsUrl({ url: "", text: "see https://b.example/2 now", title: "https://c.example/3" }),
      "https://b.example/2",
    );
    assert.equal(
      share.firstHttpsUrl({ url: "http://plain.example/1", text: "no link", title: "Job https://c.example/3" }),
      "https://c.example/3",
    );
    assert.equal(share.firstHttpsUrl({ url: "javascript:alert(1)", text: "http://only-http.example" }), null);
    assert.equal(share.firstHttpsUrl({}), null);
  });

  it("believes a message only from the opener, about the sender's own host", () => {
    const opener = {};
    const event = (overrides = {}) => ({
      source: opener,
      origin: "https://acme.wd5.myworkdayjobs.com",
      data: { type: "hunter-link", url: "https://acme.wd5.myworkdayjobs.com/job/1" },
      ...overrides,
    });
    assert.deepEqual(share.linkFromMessage(event(), opener), {
      url: "https://acme.wd5.myworkdayjobs.com/job/1",
      via: "bookmarklet",
    });
    assert.equal(share.linkFromMessage(event({ source: {} }), opener), null, "another window");
    assert.equal(share.linkFromMessage(event(), null), null, "no opener at all");
    assert.equal(
      share.linkFromMessage(event({ origin: "https://other.wd5.myworkdayjobs.com" }), opener),
      null,
      "a sibling subdomain",
    );
    assert.equal(share.linkFromMessage(event({ origin: "null" }), opener), null, "an opaque origin");
    assert.equal(
      share.linkFromMessage(
        event({ data: { type: "other", url: "https://acme.wd5.myworkdayjobs.com/job/1" } }),
        opener,
      ),
      null,
    );
    assert.equal(
      share.linkFromMessage(event({ data: { type: "hunter-link", url: "javascript:alert(1)" } }), opener),
      null,
    );
    assert.equal(share.linkFromMessage(event({ data: "https://acme.wd5.myworkdayjobs.com/job/1" }), opener), null);
    // A non-web apply link is dropped, not forwarded.
    const withApply = share.linkFromMessage(
      event({
        data: { type: "hunter-link", url: "https://acme.wd5.myworkdayjobs.com/job/1", apply_href: "javascript:x" },
      }),
      opener,
    );
    assert.equal(withApply.apply_href, undefined);
  });

  it("builds a bookmarklet that opens this page and posts to its origin only", () => {
    const source = share.bookmarkletSource("https://rjasti.com");
    assert.match(source, /^javascript:/);
    const code = decodeURIComponent(source.slice("javascript:".length));
    assert.match(code, /window\.open\("https:\/\/rjasti\.com\/hunter\.html"/);
    assert.match(code, /type:'hunter-link'/);
    assert.match(code, /postMessage\(m,o\)/);
    assert.match(code, /const o="https:\/\/rjasti\.com"/);
    assert.doesNotMatch(code, /postMessage\([^)]*,\s*["']\*["']\)/, "never posts to any origin");
  });

  it("draws the bookmarklet into the intake card", async () => {
    const node = document.querySelector(".hunter-bookmarklet");
    assert.ok(node, "the pipeline tab offers it");
    assert.match(node.getAttribute("href"), /^javascript:/);
  });
});

describe("the manifest", () => {
  it("declares the share target", () => {
    const manifest = JSON.parse(readFileSync(new URL("../manifest.json", import.meta.url), "utf8"));
    assert.deepEqual(manifest.share_target, {
      action: "/hunter.html",
      method: "GET",
      params: { title: "title", text: "text", url: "url" },
    });
  });
});
