import { describe, it, before, afterEach } from "node:test";
import assert from "node:assert/strict";
import {
  useHunterDom,
  settle,
  dom,
  ok,
  fail,
  bodyOf,
  find,
  route,
  container,
  click,
  submit,
} from "./hunter-test-helpers.js";

/* R27 and R39 (.claude/specs/2026-10-03-hunter.md): the Email tab, driven
   against a stubbed fetch. Shared setup is in hunter-test-helpers.js. */

useHunterDom();

let consumeMailReturn;
let createMail;
let OAUTH_REASONS;
before(async () => {
  ({ consumeMailReturn, createMail } = await import("../js/hunter/hunter-mail.js"));
  ({ OAUTH_REASONS } = await import("../js/hunter/hunter-labels.js"));
});

const STATUS = {
  connected: false,
  provider: null,
  address: null,
  state: null,
  inbound_address: null,
  scopes_granted: null,
  last_sync_at: null,
  last_success_at: null,
  last_error_code: null,
  providers_available: { google: true, imap: true, forward: false },
  imap_allowed_hosts: ["imap.gmail.com", "outlook.office365.com"],
  operator_access_notice: "The operator can technically read connected mail.",
};
const ACTIVE = {
  ...STATUS,
  connected: true,
  provider: "gmail_oauth",
  address: "me@gmail.com",
  state: "active",
  last_sync_at: "2026-10-05T10:00:00Z",
  last_success_at: "2026-10-05T10:00:00Z",
};
const PENDING = { ...STATUS, provider: "gmail_oauth", state: "pending" };
const BROKEN = { ...ACTIVE, connected: false, state: "error", last_error_code: "grant_revoked" };
const SNAKE = /\b[a-z]+_[a-z_]+\b/;

/** Builds the tab with recording ctx hooks and loads it. */
async function mount(status, { messages = ok({ items: [] }) } = {}) {
  route("GET /api/hunter/mail", status);
  route("GET /api/hunter/mail/messages", messages);
  const went = [];
  const invalidated = [];
  const opened = [];
  const ctx = { invalidate: (tab) => invalidated.push(tab), openApplication: (id) => opened.push(id) };
  const root = container();
  const mail = createMail(root, ctx, { navigate: (url) => went.push(url) });
  await mail.load();
  return { root, mail, went, invalidated, opened };
}

const heading = (root) => root.querySelector("#hunter-mail-state h2").textContent.trim();

describe("email settings", () => {
  afterEach(() => {
    delete globalThis.navigator.clipboard;
  });

  it("starts Gmail with the transaction cookie, offers IMAP to allowed hosts only, and disables an unavailable provider", async () => {
    route("POST /api/hunter/mail/google/start", ok({ auth_url: "https://accounts.google.com/o/oauth2/v2/auth?x=1" }));
    route("POST /api/hunter/mail/imap", ok({}));
    const { root, went, invalidated } = await mount(ok(STATUS));

    assert.match(root.querySelector("#hunter-mail-notice").textContent, /technically read/);
    // The notice comes before every connect option.
    const notice = root.querySelector("#hunter-mail-notice");
    const firstProvider = root.querySelector(".hunter-provider");
    assert.ok(notice.compareDocumentPosition(firstProvider) & dom.window.Node.DOCUMENT_POSITION_FOLLOWING);
    assert.equal(root.querySelector("#hunter-mail-forward").disabled, true);
    assert.match(
      root.querySelector('[data-provider="forward_inbound"]').textContent,
      /Forwarding is not set up on this server/,
    );

    click(root.querySelector("#hunter-mail-google"));
    await settle();
    const start = find("POST", "/api/hunter/mail/google/start")[0];
    assert.equal(start.init.credentials, "include");
    assert.deepEqual(went, ["https://accounts.google.com/o/oauth2/v2/auth?x=1"]);

    const form = root.querySelector("#hunter-mail-imap");
    const hosts = [...form.querySelectorAll('select[name="host"] option')].map((option) => option.value);
    assert.deepEqual(hosts, STATUS.imap_allowed_hosts);
    form.querySelector('select[name="host"]').value = "outlook.office365.com";
    form.querySelector('input[name="username"]').value = "me@example.com";
    form.querySelector('input[name="app_password"]').value = "app-pass";
    submit(form);
    await settle();
    assert.deepEqual(bodyOf(find("POST", "/api/hunter/mail/imap")[0]), {
      host: "outlook.office365.com",
      port: 993,
      username: "me@example.com",
      app_password: "app-pass",
    });
    assert.deepEqual(invalidated, ["pipeline"]);
    assert.equal(dom.window.document.getElementById("hunter-status").textContent, "Mailbox connected.");
  });

  it("issues a forwarding address, reloads to show it with Copy and steps, and disconnects a connected mailbox", async () => {
    const forwarded = {
      ...STATUS,
      connected: true,
      provider: "forward_inbound",
      inbound_address: "u1@in.rjasti.com",
      state: "active",
    };
    route("POST /api/hunter/mail/forward", ok({ inbound_address: "u1@in.rjasti.com" }));
    route("DELETE /api/hunter/mail", ok({}));
    const { root, invalidated } = await mount([
      ok({ ...STATUS, providers_available: { google: false, imap: false, forward: true } }),
      ok(forwarded),
      ok(STATUS),
    ]);
    assert.equal(root.querySelector("#hunter-mail-google").disabled, true);
    click(root.querySelector("#hunter-mail-forward"));
    await settle();
    assert.equal(find("GET", "/api/hunter/mail").length, 2);
    assert.equal(root.querySelector("#hunter-mail-state").dataset.state, "active");
    assert.match(root.querySelector(".hunter-forward-address").textContent, /u1@in\.rjasti\.com/);
    assert.ok(root.querySelector("#hunter-mail-copy"));
    assert.match(
      root.querySelector(".hunter-mail-steps").textContent,
      /In your mail settings, forward job mail to this address\./,
    );
    assert.match(root.textContent, /Forwarding address/);

    click(root.querySelector("#hunter-mail-disconnect"));
    click(document.body.querySelector(".confirm-modal-confirm"));
    await settle();
    assert.equal(find("DELETE", "/api/hunter/mail").length, 1);
    assert.deepEqual(invalidated, ["pipeline", "pipeline"]);
    assert.equal(root.querySelector("#hunter-mail-state").dataset.state, "none");
  });

  it("copies the forwarding address, and falls back to a selection when the clipboard refuses", async () => {
    const written = [];
    Object.defineProperty(globalThis.navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: async (text) => {
          written.push(text);
        },
      },
    });
    const { root } = await mount(
      ok({ ...ACTIVE, provider: "forward_inbound", address: null, inbound_address: "u2@in.rjasti.com" }),
    );
    click(root.querySelector("#hunter-mail-copy"));
    await settle();
    assert.deepEqual(written, ["u2@in.rjasti.com"]);
    assert.equal(dom.window.document.getElementById("hunter-status").textContent, "Forwarding address copied.");

    const rejections = [];
    const onRejection = (reason) => rejections.push(reason);
    process.on("unhandledRejection", onRejection);
    Object.defineProperty(globalThis.navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: async () => {
          throw new Error("denied");
        },
      },
    });
    click(root.querySelector("#hunter-mail-copy"));
    await settle();
    process.off("unhandledRejection", onRejection);
    assert.deepEqual(rejections, []);
    assert.match(root.querySelector(".hunter-forward-box").textContent, /Press Ctrl\+C to copy\./);
    assert.equal(dom.window.getSelection().toString(), "u2@in.rjasti.com");
    assert.equal(root.querySelector("#hunter-mail-copy").getAttribute("aria-busy"), null);
  });

  it("gives each of the four states its own heading", async () => {
    const cases = [
      [STATUS, "none", "Connect your email"],
      [{ ...STATUS, state: "revoked" }, "none", "Connect your email"],
      [PENDING, "pending", "Setup not finished"],
      [ACTIVE, "active", "Email connected"],
      [BROKEN, "error", "Needs reconnecting"],
      [{ ...BROKEN, connected: true }, "error", "Needs reconnecting"],
    ];
    for (const [status, state, title] of cases) {
      const { root } = await mount(ok(status));
      assert.equal(root.querySelector("#hunter-mail-state").dataset.state, state, title);
      assert.equal(heading(root), title);
      root.remove();
    }
  });

  it("shows a connected mailbox with its provider label and dates, never a raw code", async () => {
    const { root } = await mount(ok(ACTIVE));
    const facts = root.querySelector(".hunter-mail-facts").textContent;
    assert.match(facts, /me@gmail\.com/);
    assert.match(facts, /Gmail/);
    assert.equal(root.querySelectorAll(".hunter-mail-facts time").length, 2);
    assert.doesNotMatch(root.querySelector("#hunter-mail-state").textContent, SNAKE);
  });

  it("reconnects a failed Gmail through Google sign-in, never through disconnect", async () => {
    route("POST /api/hunter/mail/google/start", ok({ auth_url: "https://accounts.google.com/o/oauth2/v2/auth?y=2" }));
    route("DELETE /api/hunter/mail", ok({}));
    const { root, went } = await mount(ok(BROKEN));
    const card = root.querySelector("#hunter-mail-state");
    assert.match(card.textContent, /Hunter lost access to me@gmail\.com/);
    assert.match(card.textContent, /withdrawn/);
    assert.doesNotMatch(card.textContent, SNAKE);
    click(root.querySelector("#hunter-mail-reconnect"));
    await settle();
    assert.equal(find("POST", "/api/hunter/mail/google/start").length, 1);
    assert.equal(find("DELETE", "/api/hunter/mail").length, 0);
    assert.deepEqual(went, ["https://accounts.google.com/o/oauth2/v2/auth?y=2"]);
  });

  it("reconnects a failed IMAP mailbox through the form, prefilled with its username", async () => {
    route("DELETE /api/hunter/mail", ok({}));
    const { root } = await mount(
      ok({ ...BROKEN, provider: "imap_app_password", address: "me@outlook.com", last_error_code: "error" }),
    );
    assert.match(root.querySelector("#hunter-mail-state").textContent, /Hunter could not reach this mailbox/);
    click(root.querySelector("#hunter-mail-reconnect"));
    await settle();
    const form = root.querySelector("#hunter-mail-state #hunter-mail-imap");
    assert.equal(form.querySelector('input[name="username"]').value, "me@outlook.com");
    assert.equal(form.querySelector('select[name="host"]').value, "imap.gmail.com");
    assert.equal(find("DELETE", "/api/hunter/mail").length, 0);
  });

  it("offers Continue and Cancel for a setup that was not finished", async () => {
    route("POST /api/hunter/mail/google/start", ok({ auth_url: "https://accounts.google.com/o/oauth2/v2/auth?z=3" }));
    route("DELETE /api/hunter/mail", ok({}));
    // The first load, the re-check Cancel makes before deleting, then the reload.
    const { root, went, invalidated } = await mount([ok(PENDING), ok(PENDING), ok(STATUS)]);
    assert.match(root.querySelector("#hunter-mail-state").textContent, /You started connecting Gmail/);
    click(root.querySelector("#hunter-mail-continue"));
    await settle();
    assert.deepEqual(went, ["https://accounts.google.com/o/oauth2/v2/auth?z=3"]);

    click(root.querySelector("#hunter-mail-cancel"));
    await settle();
    assert.equal(find("DELETE", "/api/hunter/mail").length, 1);
    assert.deepEqual(invalidated, ["pipeline"]);
    assert.equal(root.querySelector("#hunter-mail-state").dataset.state, "none");
  });

  it("never cancels a setup that finished meanwhile: a stale Cancel re-checks and deletes nothing", async () => {
    route("DELETE /api/hunter/mail", ok({}));
    const { root } = await mount([ok(PENDING), ok(ACTIVE), ok(ACTIVE)]);
    click(root.querySelector("#hunter-mail-cancel"));
    await settle();
    assert.equal(find("DELETE", "/api/hunter/mail").length, 0, "nothing was disconnected");
    assert.equal(root.querySelector("#hunter-mail-state").dataset.state, "active");
  });

  it("marks the first available provider Recommended and puts it first", async () => {
    let { root } = await mount(ok(STATUS));
    let cards = [...root.querySelectorAll(".hunter-provider")];
    assert.equal(cards[0].dataset.provider, "gmail_oauth");
    assert.match(cards[0].textContent, /Recommended/);
    assert.equal(root.querySelectorAll(".hunter-provider .admin-badge--ok").length, 1);
    root.remove();

    ({ root } = await mount(ok({ ...STATUS, providers_available: { google: false, imap: true, forward: true } })));
    cards = [...root.querySelectorAll(".hunter-provider")];
    assert.deepEqual(
      cards.map((node) => node.dataset.provider),
      ["imap_app_password", "forward_inbound", "gmail_oauth"],
    );
    assert.match(cards[0].textContent, /Recommended/);
    assert.doesNotMatch(cards[1].textContent, /Recommended/);
    assert.equal(root.querySelector("#hunter-mail-google").disabled, true);
    assert.match(cards[2].textContent, /Gmail sign-in is not set up on this server/);
  });

  it("announces the OAuth callback's result and cleans the address", () => {
    dom.window.history.replaceState(null, "", "/hunter.html?mail=error&reason=denied#mail");
    const said = consumeMailReturn();
    assert.equal(said.tone, "error");
    assert.match(said.text, /denied/);
    assert.equal(dom.window.location.search, "");
    assert.equal(dom.window.location.hash, "#mail");

    dom.window.history.replaceState(null, "", "/hunter.html?mail=connected");
    assert.deepEqual(consumeMailReturn(), { text: "Mailbox connected.", tone: "ok" });
    assert.equal(consumeMailReturn(), null);
  });

  it("words each of the 8 OAuth reasons, shows it inline in the tab, and falls back for an unknown one", async () => {
    const reasons = [
      "missing_state",
      "invalid_state",
      "denied",
      "not_permitted",
      "token_exchange_failed",
      "email_mismatch",
      "scope_mismatch",
      "no_refresh_token",
    ];
    for (const reason of reasons) {
      dom.window.history.replaceState(null, "", `/hunter.html?mail=error&reason=${reason}`);
      const said = consumeMailReturn();
      assert.ok(said.text.includes(OAUTH_REASONS[reason]), reason);
      assert.doesNotMatch(said.text, SNAKE);
      const { root } = await mount(ok(STATUS));
      const alert = root.querySelector('#hunter-mail-return [role="alert"]');
      assert.ok(alert.textContent.includes(OAUTH_REASONS[reason]), reason);
      root.remove();
    }
    dom.window.history.replaceState(null, "", "/hunter.html?mail=error&reason=weird_new_code");
    const said = consumeMailReturn();
    assert.match(said.text, /Something went wrong at sign-in/);
    assert.doesNotMatch(said.text, /weird/);
    // Shown once: the next load has no stale error.
    const { root } = await mount(ok(STATUS));
    assert.ok(root.querySelector('#hunter-mail-return [role="alert"]'));
    await createMail(root, {}).load();
    assert.equal(root.querySelector('#hunter-mail-return [role="alert"]'), null);
  });

  it("confirms Disconnect, and sends nothing when the confirm is cancelled", async () => {
    route("DELETE /api/hunter/mail", ok({}));
    const { root } = await mount(ok(ACTIVE));
    click(root.querySelector("#hunter-mail-disconnect"));
    assert.equal(
      document.body.querySelector(".confirm-modal-body").textContent,
      "Hunter stops reading this mailbox. Mail it already matched stays.",
    );
    click(document.body.querySelector(".confirm-modal-cancel"));
    await settle();
    assert.equal(find("DELETE", "/api/hunter/mail").length, 0);
  });

  it("lists recent mail with its class, sender and date, and opens its job", async () => {
    const item = {
      id: "m1",
      received_at: "2026-10-04T09:00:00Z",
      from_domain: "acme.example",
      subject_redacted: "Interview for [role]",
      message_class: "interview_invite",
      class_source: "rules",
      confidence: null,
      application_id: "app-7",
      dkim_aligned: true,
      excerpt_redacted: null,
    };
    const { root, opened } = await mount(ok(ACTIVE), {
      messages: ok({ items: [item, { ...item, id: "m2", application_id: null }] }),
    });
    const rows = root.querySelectorAll("#hunter-mail-messages .hunter-list-item");
    assert.equal(rows.length, 2);
    assert.match(rows[0].textContent, /Interview invitation/);
    assert.match(rows[0].textContent, /acme\.example/);
    assert.ok(rows[0].querySelector("time"));
    assert.doesNotMatch(rows[0].textContent, /interview_invite/);
    assert.equal(rows[1].querySelector(".hunter-mail-open"), null);
    click(rows[0].querySelector(".hunter-mail-open"));
    assert.deepEqual(opened, ["app-7"]);
  });

  it("offers Retry when recent mail fails to load, and refetches it", async () => {
    const item = {
      id: "m1",
      received_at: null,
      from_domain: "acme.example",
      subject_redacted: "Thanks for applying",
      message_class: "application_received",
      class_source: "rules",
      confidence: null,
      application_id: null,
      dkim_aligned: false,
      excerpt_redacted: null,
    };
    const { root } = await mount(ok(ACTIVE), { messages: [fail(500), ok({ items: [item] })] });
    const card = () => root.querySelector("#hunter-mail-messages");
    assert.ok(card().querySelector('[role="alert"]'));
    click(card().querySelector("#hunter-mail-retry"));
    await settle();
    assert.equal(find("GET", "/api/hunter/mail/messages").length, 2);
    assert.equal(card().querySelector('[role="alert"]'), null);
    assert.match(card().textContent, /Application received/);
    assert.match(card().textContent, /Sender not verified/);
  });
});

describe("Microsoft mail (R75, R87)", () => {
  const MS_ACTIVE = {
    ...ACTIVE,
    provider: "ms_graph_oauth",
    address: "me@outlook.com",
    providers_available: { google: true, imap: true, forward: false, ms_graph_oauth: true },
    provider_revoked_on_disconnect: false,
    disconnect_notice: "Remove Hunter in your Microsoft account under Apps and services.",
  };

  it("shows no Microsoft card unless providers_available lists it", async () => {
    const off = await mount(
      ok({ ...STATUS, providers_available: { ...STATUS.providers_available, ms_graph_oauth: false } }),
    );
    assert.equal(off.root.querySelector('[data-provider="ms_graph_oauth"]'), null);
    off.root.remove();
    const absent = await mount(ok(STATUS));
    assert.equal(absent.root.querySelector('[data-provider="ms_graph_oauth"]'), null);
  });

  it("starts Outlook through POST /mail/microsoft/start and opens the returned https URL", async () => {
    route(
      "POST /api/hunter/mail/microsoft/start",
      ok({ auth_url: "https://login.microsoftonline.com/common/oauth2/v2.0/authorize?x=1" }),
    );
    const { root, went } = await mount(
      ok({ ...STATUS, providers_available: { ...STATUS.providers_available, ms_graph_oauth: true } }),
    );
    const card = root.querySelector('[data-provider="ms_graph_oauth"]');
    assert.match(card.textContent, /Outlook or Microsoft 365/);
    click(card.querySelector("#hunter-mail-microsoft"));
    await settle();
    const call = find("POST", "/api/hunter/mail/microsoft/start")[0];
    assert.equal(call.init.credentials, "include");
    assert.deepEqual(went, ["https://login.microsoftonline.com/common/oauth2/v2.0/authorize?x=1"]);
  });

  it("refuses a non-https sign-in link", async () => {
    route("POST /api/hunter/mail/microsoft/start", ok({ auth_url: "javascript:alert(1)" }));
    const { root, went } = await mount(
      ok({ ...STATUS, providers_available: { ...STATUS.providers_available, ms_graph_oauth: true } }),
    );
    click(root.querySelector("#hunter-mail-microsoft"));
    await settle();
    assert.deepEqual(went, []);
    assert.match(
      root.querySelector('[data-provider="ms_graph_oauth"] [role="alert"]').textContent,
      /usable sign-in link/,
    );
  });

  it("words token_revoked and graph_link_refused, and reconnects through Microsoft", async () => {
    route(
      "POST /api/hunter/mail/microsoft/start",
      ok({ auth_url: "https://login.microsoftonline.com/common/oauth2/v2.0/authorize?y=2" }),
    );
    const revoked = await mount(
      ok({ ...MS_ACTIVE, connected: false, state: "error", last_error_code: "token_revoked" }),
    );
    assert.match(revoked.root.textContent, /Microsoft stopped the connection: reconnect/);
    click(revoked.root.querySelector("#hunter-mail-reconnect"));
    await settle();
    assert.equal(find("POST", "/api/hunter/mail/microsoft/start").length, 1);
    assert.equal(find("DELETE", "/api/hunter/mail").length, 0);
    revoked.root.remove();

    const refused = await mount(ok({ ...MS_ACTIVE, last_error_code: "graph_link_refused" }));
    assert.match(refused.root.textContent, /link to somewhere other than Microsoft Graph/);
    assert.doesNotMatch(refused.root.textContent, /graph_link_refused/);
  });

  it("shows the disconnect notice after disconnecting a provider that keeps its grant", async () => {
    route("DELETE /api/hunter/mail", ok({}));
    const { root } = await mount(ok(MS_ACTIVE));
    route("GET /api/hunter/mail", ok({ ...STATUS, providers_available: MS_ACTIVE.providers_available }));
    click(root.querySelector("#hunter-mail-disconnect"));
    click(document.querySelector(".confirm-modal-confirm"));
    await settle();
    assert.equal(find("DELETE", "/api/hunter/mail").length, 1);
    const note = root.querySelector("#hunter-mail-return .hunter-msg--warn");
    assert.equal(note.textContent, MS_ACTIVE.disconnect_notice);
    assert.equal(note.getAttribute("role"), null);
    assert.match(document.getElementById("hunter-status").textContent, /Remove Hunter in your Microsoft account/);
  });

  it("says nothing more after disconnecting Gmail, whose grant is revoked", async () => {
    route("DELETE /api/hunter/mail", ok({}));
    const { root } = await mount(ok({ ...ACTIVE, provider_revoked_on_disconnect: true, disconnect_notice: null }));
    route("GET /api/hunter/mail", ok(STATUS));
    click(root.querySelector("#hunter-mail-disconnect"));
    click(document.querySelector(".confirm-modal-confirm"));
    await settle();
    assert.equal(root.querySelector("#hunter-mail-return .hunter-msg"), null);
  });
});
