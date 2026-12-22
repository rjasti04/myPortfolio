import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { JSDOM } from "jsdom";

/* R101-R104 (.claude/specs/2026-10-03-hunter.md, Revision 4): the MV3
   extension holds no credential and reads no page. Its manifest asks for
   `activeTab`, `contextMenus` and `storage` and nothing else; a click opens
   Hunter's own share target with the tab's URL and title and
   `source=extension`, which the page posts as `via: "extension"`. */

const EXTENSION = new URL("../../extension/hunter/", import.meta.url);
const manifest = JSON.parse(readFileSync(new URL("manifest.json", EXTENSION), "utf8"));
const scripts = readdirSync(EXTENSION).filter((name) => name.endsWith(".js"));

const intake = await import("../../extension/hunter/intake.js");
const background = await import("../../extension/hunter/background.js");
const options = await import("../../extension/hunter/options.js");

/** A `chrome` stub that records what the worker asks of it. */
function stubChrome(stored = {}) {
  const listeners = {};
  const on = (name) => ({
    addListener: (fn) => {
      listeners[name] = fn;
    },
  });
  const api = {
    created: [],
    menus: [],
    stored: { ...stored },
    runtime: { onInstalled: on("installed") },
    action: { onClicked: on("action") },
    contextMenus: {
      onClicked: on("menu"),
      create: (item) => api.menus.push(item),
    },
    tabs: {
      create: async (opts) => {
        api.created.push(opts);
        return { id: 99 };
      },
    },
    storage: {
      sync: {
        get: async (key) => ({ [key]: api.stored[key] }),
        set: async (values) => Object.assign(api.stored, values),
      },
    },
    listeners,
  };
  return api;
}

describe("manifest (R101)", () => {
  it("is Manifest V3 with a module service worker and an options page", () => {
    assert.equal(manifest.manifest_version, 3);
    assert.deepEqual(manifest.background, { service_worker: "background.js", type: "module" });
    assert.equal(manifest.options_ui.page, "options.html");
    assert.equal(manifest.action.default_title, "Send to Hunter");
    assert.ok(manifest.commands._execute_action.suggested_key.default);
  });

  it("asks for exactly activeTab, contextMenus and storage", () => {
    assert.deepEqual([...manifest.permissions].sort(), ["activeTab", "contextMenus", "storage"]);
    for (const key of [
      "host_permissions",
      "optional_host_permissions",
      "optional_permissions",
      "content_scripts",
      "web_accessible_resources",
      "externally_connectable",
    ]) {
      assert.equal(manifest[key], undefined, `${key} must not be declared`);
    }
    assert.ok(!manifest.permissions.includes("scripting"));
    assert.ok(!manifest.permissions.includes("tabs"), "activeTab is the only way to a tab URL");
  });

  it("pins the extension-page CSP to local scripts", () => {
    assert.equal(manifest.content_security_policy.extension_pages, "script-src 'self'; object-src 'none'");
  });

  it("names only icon files that exist", () => {
    for (const path of new Set([...Object.values(manifest.icons), ...Object.values(manifest.action.default_icon)])) {
      assert.ok(readFileSync(new URL(path, EXTENSION)).length > 0, path);
    }
  });
});

describe("scripts never reach a page or the network (R101, R102)", () => {
  for (const name of scripts) {
    it(`${name} has no fetch, injection or eval`, () => {
      const source = readFileSync(new URL(name, EXTENSION), "utf8");
      for (const banned of [
        /\bfetch\s*\(/,
        /chrome\.scripting/,
        /executeScript/,
        /chrome\.cookies/,
        /\beval\s*\(/,
        /new Function\b/,
        /innerHTML/,
        /outerHTML/,
        /insertAdjacentHTML/,
        /XMLHttpRequest/,
        /importScripts/,
      ]) {
        assert.doesNotMatch(source, banned, `${name}: ${banned}`);
      }
      for (const specifier of source.matchAll(/\bfrom\s+["']([^"']+)["']/g)) {
        assert.match(specifier[1], /^\.\/[\w-]+\.js$/, `${name} imports only local modules`);
      }
    });
  }

  it("options.html loads only its own script and stylesheet", () => {
    const html = readFileSync(new URL("options.html", EXTENSION), "utf8");
    const sources = [...html.matchAll(/\b(?:src|href)="([^"]+)"/g)].map((match) => match[1]);
    assert.deepEqual(sources.sort(), ["options.css", "options.js"]);
    assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)/, "no inline script");
  });
});

describe("buildIntakeUrl (R102)", () => {
  const ORIGIN = "https://rjasti.com";

  it("opens the share target with the page URL, its title and the source", () => {
    const url = new URL(
      intake.buildIntakeUrl(ORIGIN, {
        url: "https://boards.greenhouse.io/acme/jobs/1#apply",
        title: "  Staff   Engineer  ",
      }),
    );
    assert.equal(url.origin + url.pathname, "https://rjasti.com/hunter.html");
    assert.equal(url.searchParams.get("url"), "https://boards.greenhouse.io/acme/jobs/1", "the fragment is dropped");
    assert.equal(url.searchParams.get("title"), "Staff Engineer");
    assert.equal(url.searchParams.get("source"), "extension");
  });

  it("sends a LinkedIn or Indeed page as its URL and title only", () => {
    const url = new URL(
      intake.buildIntakeUrl(ORIGIN, {
        url: "https://www.linkedin.com/jobs/view/1234567890/",
        title: "Engineer | LinkedIn",
      }),
    );
    assert.deepEqual([...url.searchParams.keys()].sort(), ["source", "title", "url"]);
  });

  it("refuses pages that are not http(s), and URLs with userinfo", () => {
    for (const page of [
      "chrome://extensions/",
      "file:///etc/passwd",
      "data:text/html,hi",
      "about:blank",
      "javascript:alert(1)",
      "https://user:pw@example.com/job",
      "not a url",
      "",
      null,
      undefined,
    ]) {
      assert.equal(intake.buildIntakeUrl(ORIGIN, { url: page, title: "x" }), null, String(page));
    }
  });

  it("cuts the title to 300 characters, and drops it before the URL gets too long", () => {
    const long = new URL(intake.buildIntakeUrl(ORIGIN, { url: "https://example.com/job", title: "x".repeat(900) }));
    assert.equal(long.searchParams.get("title").length, intake.MAX_TITLE);
    const bigPage = `https://example.com/job?q=${"a".repeat(3600)}`;
    const dropped = intake.buildIntakeUrl(ORIGIN, { url: bigPage, title: "é".repeat(300) });
    assert.ok(dropped.length <= intake.MAX_URL);
    assert.equal(new URL(dropped).searchParams.get("title"), null);
    assert.equal(intake.buildIntakeUrl(ORIGIN, { url: `https://example.com/?q=${"a".repeat(5000)}` }), null);
  });

  it("accepts https origins and only local http ones", () => {
    assert.equal(intake.normaliseOrigin("https://rjasti.com/hunter.html?x=1"), "https://rjasti.com");
    assert.equal(intake.normaliseOrigin("https://staging.example.com:8443"), "https://staging.example.com:8443");
    assert.equal(intake.normaliseOrigin("http://localhost:8000"), "http://localhost:8000");
    assert.equal(intake.normaliseOrigin("http://127.0.0.1:5500/"), "http://127.0.0.1:5500");
    for (const bad of [
      "http://rjasti.com",
      "ftp://rjasti.com",
      "https://u:p@rjasti.com",
      "javascript:alert(1)",
      "",
      " ",
      null,
    ]) {
      assert.equal(intake.normaliseOrigin(bad), null, String(bad));
    }
    assert.equal(intake.buildIntakeUrl("http://evil.example", { url: "https://example.com/job" }), null);
  });
});

describe("service worker (R102)", () => {
  it("registers the link menu on install", () => {
    const api = stubChrome();
    background.register(api);
    api.listeners.installed();
    assert.deepEqual(api.menus, [{ id: background.MENU_ID, title: "Send link to Hunter", contexts: ["link"] }]);
  });

  it("opens Hunter next to the clicked tab with that tab's URL and title", async () => {
    const api = stubChrome();
    background.register(api);
    await api.listeners.action({
      id: 7,
      index: 2,
      url: "https://jobs.lever.co/acme/0b8d3c4e-1111-4222-8333-944455556666",
      title: "Backend",
    });
    assert.equal(api.created.length, 1);
    const [opened] = api.created;
    assert.equal(opened.index, 3);
    assert.equal(opened.openerTabId, 7);
    const url = new URL(opened.url);
    assert.equal(url.searchParams.get("title"), "Backend");
    assert.equal(url.searchParams.get("source"), "extension");
  });

  it("sends a right-clicked link without a title, and ignores other menu items", async () => {
    const api = stubChrome({ hunterOrigin: "http://localhost:8000" });
    background.register(api);
    await api.listeners.menu(
      { menuItemId: background.MENU_ID, linkUrl: "https://www.indeed.com/viewjob?jk=0123456789abcdef" },
      { id: 1, index: 0 },
    );
    await api.listeners.menu({ menuItemId: "something-else", linkUrl: "https://example.com/" }, { id: 1, index: 0 });
    assert.equal(api.created.length, 1);
    const url = new URL(api.created[0].url);
    assert.equal(url.origin, "http://localhost:8000");
    assert.equal(url.searchParams.get("title"), null);
  });

  it("does nothing on a browser page, and falls back from a bad stored origin", async () => {
    const api = stubChrome({ hunterOrigin: "http://evil.example" });
    background.register(api);
    await api.listeners.action({ id: 1, index: 0, url: "chrome://newtab/", title: "New Tab" });
    assert.equal(api.created.length, 0);
    assert.equal(await background.hunterOrigin(api), intake.DEFAULT_ORIGIN);
  });
});

describe("options page (R102)", () => {
  it("shows the stored origin, refuses a bad one and saves a good one", async () => {
    const html = readFileSync(new URL("options.html", EXTENSION), "utf8");
    const dom = new JSDOM(html);
    const doc = dom.window.document;
    const api = stubChrome();
    await options.initOptions(doc, api);
    const input = doc.getElementById("hunter-origin");
    const status = doc.getElementById("hunter-origin-status");
    const form = doc.getElementById("hunter-options");
    assert.equal(input.value, intake.DEFAULT_ORIGIN);

    input.value = "http://rjasti.com";
    form.dispatchEvent(new dom.window.Event("submit", { cancelable: true }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(input.getAttribute("aria-invalid"), "true");
    assert.match(status.textContent, /https:\/\//);
    assert.equal(api.stored.hunterOrigin, undefined);

    input.value = "https://staging.example.com/anything";
    form.dispatchEvent(new dom.window.Event("submit", { cancelable: true }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(api.stored.hunterOrigin, "https://staging.example.com");
    assert.equal(input.hasAttribute("aria-invalid"), false);
    assert.match(status.textContent, /^Saved\./);
    dom.window.close();
  });
});

describe('Hunter page takes the extension\'s share as via "extension" (R103)', () => {
  let dom;
  const posts = [];
  const ok = (body) => ({ ok: true, status: 200, json: async () => body });
  const settle = async () => {
    for (let i = 0; i < 6; i += 1) await new Promise((resolve) => setTimeout(resolve, 2));
  };

  before(async () => {
    const html = readFileSync(new URL("../hunter.html", import.meta.url), "utf8");
    const opened = intake.buildIntakeUrl("https://rjasti.com", {
      url: "https://www.linkedin.com/jobs/view/1234567890/",
      title: "Platform Engineer",
    });
    dom = new JSDOM(html, { url: opened, pretendToBeVisual: true });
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
    global.fetch = async (url, init = {}) => {
      const parsed = new URL(String(url));
      if (parsed.pathname.endsWith("/auth/me"))
        return ok({ username: "owner", email: "o@example.com", role: "superuser", permissions: ["hunter"] });
      if (parsed.pathname === "/api/hunter/links") {
        posts.push(JSON.parse(init.body));
        return ok({
          created: true,
          application_id: "a1",
          posting_id: "p1",
          status: "needs_input",
          block_reason: "jd_text_required",
          canonical_key: "linkedin:1234567890",
          target: "linkedin",
        });
      }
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
      if (parsed.pathname === "/api/hunter/suggestions") return ok({ items: [] });
      return { ok: false, status: 404, json: async () => ({}) };
    };
    localStorage.setItem("rj_access_token", "token");
    await import("../js/hunter/hunter.js");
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

  it('posts the link once, as via "extension", with the title and no page text', () => {
    assert.deepEqual(posts, [
      {
        url: "https://www.linkedin.com/jobs/view/1234567890/",
        via: "extension",
        title: "Platform Engineer",
      },
    ]);
  });

  it("strips url, title and source from the address", () => {
    assert.equal(dom.window.location.search, "");
    assert.equal(dom.window.location.pathname, "/hunter.html");
  });
});
