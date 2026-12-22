import { describe, it, before, after, beforeEach } from "node:test";
import assert from "node:assert";
import { JSDOM } from "jsdom";

/* The admin page's Inbox tab: contact form messages (R16). */

describe("Admin inbox tab", () => {
  let dom;
  let createInbox;
  let replyHref;
  let respond;
  let calls;
  let root;
  let denied;
  let inbox;
  let messages;

  const ok = (body) => ({ ok: true, status: 200, json: async () => body });
  const status = (code, body = {}) => ({ ok: false, status: code, json: async () => body });
  const tick = () => new Promise((resolve) => setTimeout(resolve, 10));

  const PAYLOAD = '<img src=x onerror="window.__pwned=1"><script>window.__pwned=2</script>';

  const message = (overrides = {}) => ({
    id: "msg-1",
    name: "Ada Visitor",
    email: "ada+jobs@example.com",
    message: "Hello there,\nI would like to talk about a role.",
    status: "sent",
    created_at: "2026-11-18T10:00:00Z",
    delivered_at: "2026-11-18T10:00:02Z",
    archived_at: null,
    ...overrides,
  });

  const serve = (url, options = {}) => {
    const id = url.pathname.split("/").at(-1);
    if (options.method === "PATCH") {
      const body = JSON.parse(options.body);
      const target = messages.find((item) => item.id === id);
      target.archived_at = body.archived ? "2026-11-19T00:00:00Z" : null;
      return ok(target);
    }
    if (options.method === "DELETE") {
      messages = messages.filter((item) => item.id !== id);
      return {
        ok: true,
        status: 204,
        json: async () => {
          throw new Error("no body");
        },
      };
    }
    const archived = url.searchParams.get("include_archived") === "true";
    const items = messages.filter((item) => archived || !item.archived_at);
    return ok({ total: items.length, items });
  };

  const rows = () => [...root.querySelectorAll(".admin-inbox-item")];
  const control = (id, action) =>
    [...root.querySelectorAll(`[data-action="${action}"]`)].find((node) => node.dataset.messageId === id);
  const confirmDialog = () => document.querySelector(".confirm-modal");
  const mutations = () => calls.filter((call) => call.options.method && call.options.method !== "GET");

  before(async () => {
    dom = new JSDOM(
      '<!DOCTYPE html><html><body><div id="toast-container"></div><div id="panel" tabindex="0"></div></body></html>',
      { url: "http://localhost:8080/admin#inbox", pretendToBeVisual: true },
    );
    global.window = dom.window;
    global.document = dom.window.document;
    global.localStorage = dom.window.localStorage;
    global.requestAnimationFrame = dom.window.requestAnimationFrame.bind(dom.window);
    global.getComputedStyle = dom.window.getComputedStyle.bind(dom.window);
    dom.window.scrollTo = () => {};
    global.fetch = async (url, options = {}) => {
      const parsed = new URL(String(url));
      calls.push({ url: parsed, options });
      return respond(parsed, options);
    };
    ({ createInbox, replyHref } = await import("../js/admin-inbox.js"));
  });

  after(() => {
    for (const name of ["window", "document", "localStorage", "requestAnimationFrame", "getComputedStyle", "fetch"]) {
      delete global[name];
    }
  });

  beforeEach(() => {
    calls = [];
    denied = 0;
    messages = [
      message(),
      message({ id: "msg-2", name: "", email: "quiet@example.com", status: "failed", delivered_at: null }),
      message({ id: "msg-3", name: "Pending Pat", email: "pat@example.com", status: "pending", delivered_at: null }),
      message({ id: "msg-old", name: "Archived Al", email: "al@example.com", archived_at: "2026-11-01T00:00:00Z" }),
    ];
    respond = serve;
    root = document.getElementById("panel");
    root.replaceChildren();
    document.getElementById("toast-container").replaceChildren();
    dom.window.localStorage.setItem("rj_access_token", "token");
    delete dom.window.__pwned;
    inbox = createInbox(root, {
      onDenied: () => {
        denied += 1;
      },
    });
  });

  it("lists messages with name, email, date and status, archived ones hidden by default", async () => {
    const painted = await inbox.load();

    assert.equal(painted, true);
    assert.equal(calls[0].url.pathname, "/api/admin/contact");
    assert.equal(calls[0].url.searchParams.get("include_archived"), "false");
    assert.equal(calls[0].url.searchParams.get("limit"), "50");
    assert.equal(calls[0].url.searchParams.get("offset"), "0");
    const list = rows();
    assert.equal(list.length, 3);
    assert.equal(list[0].querySelector(".admin-inbox-name").textContent, "Ada Visitor");
    assert.equal(list[0].querySelector(".admin-inbox-email").textContent, "ada+jobs@example.com");
    assert.ok(list[0].querySelector("time.admin-time"), "the date is a <time>");
    assert.match(list[0].querySelector(".admin-badge").textContent, /Emailed/);
    assert.ok(list[1].querySelector(".admin-badge--danger"), "a failed email is flagged");
    assert.match(list[1].textContent, /No name given/);
    assert.match(list[2].querySelector(".admin-badge").textContent, /Sending/);
    assert.match(root.textContent, /3 messages/);
    // The message is behind a <details>, its full text in a wrapping paragraph.
    const details = list[0].querySelector("details.admin-inbox-details");
    assert.ok(details);
    assert.equal(details.open, false);
    assert.equal(details.querySelector(".admin-inbox-message").textContent, messages[0].message);
  });

  it("keeps an HTML or script payload as text", async () => {
    messages = [message({ name: PAYLOAD, message: PAYLOAD, email: "x@example.com" })];

    await inbox.load();
    await tick();

    assert.equal(root.querySelector("img"), null);
    assert.equal(root.querySelector("script"), null);
    assert.equal(root.querySelector(".admin-inbox-name").textContent, PAYLOAD);
    assert.equal(root.querySelector(".admin-inbox-message").textContent, PAYLOAD);
    assert.equal(dom.window.__pwned, undefined);
  });

  it("builds the reply link from a fixed mailto: scheme and the encoded address", async () => {
    await inbox.load();

    const link = rows()[0].querySelector('a[href^="mailto:"]');
    assert.ok(link);
    const href = link.getAttribute("href");
    assert.ok(href.startsWith(`mailto:${encodeURIComponent("ada+jobs@example.com")}?subject=`), href);
    assert.equal(href, replyHref("ada+jobs@example.com"));
    // An address that tries to add headers or a new scheme stays inside the address part.
    const hostile = replyHref("a@b.c?bcc=evil@x.y&body=hi");
    assert.ok(hostile.startsWith("mailto:a%40b.c%3Fbcc%3Devil%40x.y%26body%3Dhi?subject="), hostile);
    assert.equal(hostile.split("?").length, 2, "only the subject query survives");
    assert.ok(replyHref("javascript:alert(1)").startsWith("mailto:javascript%3Aalert(1)"));
  });

  it("archives with PATCH {archived: true} and repaints without the row", async () => {
    await inbox.load();

    control("msg-1", "archive").click();
    await tick();

    const patch = mutations()[0];
    assert.equal(patch.options.method, "PATCH");
    assert.equal(patch.url.pathname, "/api/admin/contact/msg-1");
    assert.deepEqual(JSON.parse(patch.options.body), { archived: true });
    assert.equal(patch.options.headers["Content-Type"], "application/json");
    assert.equal(rows().length, 2);
    assert.equal(control("msg-1", "archive"), undefined);
    assert.equal(document.activeElement, root, "focus lands on the panel when the row has gone");
  });

  it("shows archived messages on request, and unarchives with {archived: false}", async () => {
    await inbox.load();

    const toggle = root.querySelector(".admin-inbox-archived");
    assert.equal(toggle.getAttribute("aria-pressed"), "false");
    toggle.click();
    await tick();

    assert.equal(toggle.getAttribute("aria-pressed"), "true");
    const last = calls.at(-1);
    assert.equal(last.url.searchParams.get("include_archived"), "true");
    assert.equal(last.url.searchParams.get("offset"), "0");
    assert.equal(rows().length, 4);
    const archivedRow = rows().find((row) => row.classList.contains("is-archived"));
    assert.match(archivedRow.textContent, /Archived/);

    const unarchive = control("msg-old", "archive");
    assert.match(unarchive.textContent, /Unarchive/);
    unarchive.click();
    await tick();
    assert.deepEqual(JSON.parse(mutations()[0].options.body), { archived: false });
    assert.equal(document.activeElement, control("msg-old", "archive"), "focus stays on the row it acted on");
  });

  it("deletes only after the confirm dialog, and sends nothing on cancel", async () => {
    await inbox.load();

    control("msg-1", "delete").click();
    await tick();
    assert.ok(confirmDialog(), "the confirm dialog opened");
    assert.match(confirmDialog().textContent, /Ada Visitor/);
    assert.equal(mutations().length, 0, "nothing is sent before the answer");
    confirmDialog().querySelector(".confirm-modal-cancel").click();
    await tick();
    assert.equal(mutations().length, 0, "cancel sends nothing");
    assert.equal(rows().length, 3);

    control("msg-1", "delete").click();
    await tick();
    confirmDialog().querySelector(".confirm-modal-confirm").click();
    await tick();
    const removal = mutations()[0];
    assert.equal(removal.options.method, "DELETE");
    assert.equal(removal.url.pathname, "/api/admin/contact/msg-1");
    assert.equal(rows().length, 2);
    assert.equal(
      rows().some((row) => row.textContent.includes("Ada Visitor")),
      false,
    );
  });

  it("pages when there are more messages than one page", async () => {
    respond = () =>
      ok({
        total: 120,
        items: Array.from({ length: 50 }, (_, i) => message({ id: `m-${i}`, name: `Sender ${i}` })),
      });

    await inbox.load();
    const next = [...root.querySelectorAll(".admin-pager button")].at(-1);
    next.click();
    await tick();

    assert.equal(calls.at(-1).url.searchParams.get("offset"), "50");
  });

  it("shows the empty state, and a retryable failure", async () => {
    messages = [];
    await inbox.load();
    assert.match(root.textContent, /No messages in the inbox/);

    respond = () => status(500);
    await inbox.load();
    assert.match(root.textContent, /Could not load this panel/);
    respond = serve;
    root.querySelector(".admin-card--error .admin-btn").click();
    await tick();
    assert.match(root.textContent, /No messages in the inbox/);
  });

  it("hands a refused request back to the gate", async () => {
    respond = () => status(403);

    const painted = await inbox.load();

    assert.equal(painted, false);
    assert.equal(denied, 1);
    assert.equal(root.childElementCount, 0, "nothing stays on screen");
  });

  it("hands a refused archive back to the gate", async () => {
    await inbox.load();
    // 403, not 401: a 401 would send auth.js off to refresh the token first.
    respond = (url, options) => (options.method === "PATCH" ? status(403) : serve(url, options));

    control("msg-1", "archive").click();
    await tick();

    assert.equal(denied, 1);
    assert.equal(root.childElementCount, 0);
  });
});
