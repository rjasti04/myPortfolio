import { describe, it, before, after, beforeEach } from "node:test";
import assert from "node:assert";
import { JSDOM } from "jsdom";

/* The admin page's Visitors tab: one row per IP address, for the admin and superusers. */

describe("Admin visitors tab", () => {
  let dom;
  let createVisitors;
  let respond;
  let calls;
  let root;
  let denied;
  let visitors;

  const ok = (body) => ({ ok: true, status: 200, json: async () => body });
  const status = (code) => ({ ok: false, status: code, json: async () => ({}) });
  const tick = () => new Promise((resolve) => setTimeout(resolve, 10));

  const row = (overrides = {}) => ({
    ip_address: "203.0.113.8",
    first_seen_at: "2026-09-01T10:00:00Z",
    last_seen_at: "2026-09-27T10:00:00Z",
    is_new: false,
    sessions: 3,
    live: false,
    devices: [
      { device: "desktop", count: 2 },
      { device: "mobile", count: 1 },
    ],
    events: 12,
    share: 0.25,
    sign_ins: 2,
    last_sign_in_at: "2026-09-26T10:00:00Z",
    is_loopback: false,
    ...overrides,
  });
  const page = (items, extra = {}) => ({
    window_days: 30,
    total_events: 48,
    total_ips: items.length,
    offset: 0,
    limit: 25,
    sort: "last_seen",
    items,
    ...extra,
  });

  before(async () => {
    dom = new JSDOM('<!DOCTYPE html><html><body><div id="panel"></div></body></html>', {
      url: "http://localhost:8080/admin#visitors",
    });
    global.window = dom.window;
    global.document = dom.window.document;
    global.localStorage = dom.window.localStorage;
    global.fetch = async (url) => {
      const parsed = new URL(String(url));
      calls.push(parsed);
      return respond(parsed);
    };
    ({ createVisitors } = await import("../js/admin-visitors.js"));
  });

  after(() => {
    delete global.window;
    delete global.document;
    delete global.localStorage;
    delete global.fetch;
  });

  beforeEach(() => {
    calls = [];
    denied = 0;
    root = document.getElementById("panel");
    root.replaceChildren();
    dom.window.localStorage.setItem("rj_access_token", "token");
    visitors = createVisitors(root, {
      onDenied: () => {
        denied += 1;
      },
    });
  });

  it("lists each address with its figures and badges", async () => {
    respond = () =>
      ok(
        page([
          row(),
          row({ ip_address: "198.51.100.4", is_new: true, live: true, sign_ins: 0, last_sign_in_at: null }),
          row({ ip_address: "127.0.0.1", is_loopback: true }),
        ]),
      );
    await visitors.load(30);

    const request = calls[0];
    assert.equal(request.pathname, "/api/admin/analytics/ip-activity");
    assert.equal(request.searchParams.get("days"), "30");
    assert.equal(request.searchParams.get("sort"), "last_seen");
    assert.equal(request.searchParams.has("q"), false);

    const rows = root.querySelectorAll("tbody tr");
    assert.equal(rows.length, 3);
    const cells = (tr) => Object.fromEntries([...tr.children].map((td) => [td.dataset.label, td.textContent.trim()]));
    const first = cells(rows[0]);
    assert.equal(first["IP address"], "203.0.113.8");
    assert.equal(first.Sessions, "3");
    assert.match(first.Events, /12/);
    assert.match(first.Events, /25\.0%/);
    assert.match(first["Sign-ins"], /^2/);
    assert.match(first.Devices, /desktop ×2/);
    assert.match(cells(rows[1])["IP address"], /Live/);
    assert.match(cells(rows[1])["IP address"], /New/);
    assert.equal(cells(rows[1])["Sign-ins"], "—");
    assert.match(cells(rows[2])["IP address"], /Proxy/);
    // Every cell carries its column name for the narrow-screen card layout.
    assert.ok([...root.querySelectorAll("tbody td")].every((td) => td.dataset.label));
    // R3: the meta names this table's population, which is narrower than the
    // Overview's Distinct IPs (every session, signed in or not).
    assert.equal(
      root.querySelector(".admin-card-meta").textContent,
      "3 addresses · anonymous sessions only · 48 events",
    );
    assert.ok(root.querySelector("details.admin-caveats"));
  });

  it("shows an approximate location as plain text after the address (R10)", async () => {
    respond = () =>
      ok(
        page([
          row({
            location: { city: "Milton Keynes", region: "England", country: "United Kingdom", country_code: "GB" },
          }),
          row({ ip_address: "198.51.100.4", location: null }),
          row({ ip_address: "192.0.2.1", location: { city: null, region: "", country: null, country_code: null } }),
          row({
            ip_address: "192.0.2.2",
            location: { city: "<img src=x onerror=alert(1)>", region: null, country: "France", country_code: "FR" },
          }),
        ]),
      );
    await visitors.load(30);

    const headers = [...root.querySelectorAll("thead th")].map((th) => th.textContent.trim());
    assert.equal(headers[1], "Location");
    assert.equal(headers[0], "IP address");

    const location = (tr) => tr.querySelector('td[data-label="Location"]');
    const rows = root.querySelectorAll("tbody tr");
    assert.equal(location(rows[0]).textContent.trim(), "Milton Keynes, England, United Kingdom");
    assert.equal(location(rows[1]).textContent.trim(), "—");
    assert.ok(location(rows[1]).querySelector(".admin-muted"));
    assert.equal(location(rows[2]).textContent.trim(), "—");
    // An address the lookup service returned markup for renders it as text.
    assert.equal(location(rows[3]).textContent.trim(), "<img src=x onerror=alert(1)>, France");
    assert.equal(root.querySelector("tbody img"), null);
    assert.match(root.querySelector("details.admin-caveats").textContent, /Locations are approximate/);
  });

  it("searches by prefix and sorts through the API", async () => {
    respond = () => ok(page([row()]));
    await visitors.load(30);

    const input = root.querySelector("#admin-visitors-search");
    input.value = "203.0.";
    root.querySelector("form").dispatchEvent(new dom.window.Event("submit", { cancelable: true }));
    await tick();
    assert.equal(calls.at(-1).searchParams.get("q"), "203.0.");
    assert.match(root.textContent, /Addresses starting 203\.0\./);

    const sort = root.querySelector("#admin-visitors-sort");
    sort.value = "events";
    sort.dispatchEvent(new dom.window.Event("change"));
    await tick();
    assert.equal(calls.at(-1).searchParams.get("sort"), "events");
    assert.equal(calls.at(-1).searchParams.get("q"), "203.0.", "the search survives a sort change");
  });

  it("pages through the API", async () => {
    respond = (url) => {
      const offset = Number(url.searchParams.get("offset"));
      return ok(page([row({ ip_address: `203.0.113.${offset + 1}` })], { total_ips: 30, offset }));
    };
    await visitors.load(30);
    assert.match(root.querySelector(".admin-pager").textContent, /1–25 of 30/);

    const next = [...root.querySelectorAll(".admin-pager button")].find((b) => /Next/.test(b.textContent));
    next.click();
    await tick();
    assert.equal(calls.at(-1).searchParams.get("offset"), "25");
    assert.match(root.querySelector("tbody").textContent, /203\.0\.113\.26/);

    // A new window starts again from the first page.
    await visitors.load(7);
    assert.equal(calls.at(-1).searchParams.get("offset"), "0");
  });

  it("says so when nothing matched", async () => {
    respond = () => ok(page([]));
    await visitors.load(30);
    assert.equal(root.querySelector("table"), null);
    assert.match(root.textContent, /No sessions in this window/);
  });

  it("shows a failure with a retry rather than an empty table", async () => {
    respond = () => status(500);
    await visitors.load(30);
    assert.ok(root.querySelector('.admin-card--error [role="alert"]'));

    respond = () => ok(page([row()]));
    root.querySelector(".admin-card--error button").click();
    await tick();
    assert.equal(root.querySelectorAll("tbody tr").length, 1);
  });

  it("clears itself and hands back on a refusal", async () => {
    respond = () => ok(page([row()]));
    await visitors.load(30);
    respond = () => status(403);
    await visitors.load(90);
    assert.equal(root.textContent, "");
    assert.equal(denied, 1);
  });
});
