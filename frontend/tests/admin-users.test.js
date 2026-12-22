import { describe, it, before, after, beforeEach } from "node:test";
import assert from "node:assert";
import { JSDOM } from "jsdom";

/* The admin page's Users tab (R17-R20, .claude/specs/2026-12-12-superuser-permissions.md):
   the account list with each account's access, the permission filter, and the
   side panel whose five switches set a superuser's permissions. */

describe("Admin users tab", () => {
  let dom;
  let createUsers;
  let respond;
  let calls;
  let root;
  let denied;
  let users;
  let accounts;
  let sheet = false;

  const ok = (body) => ({ ok: true, status: 200, json: async () => body });
  const status = (code, body = {}) => ({ ok: false, status: code, json: async () => body });
  const tick = () => new Promise((resolve) => setTimeout(resolve, 10));
  const ORDER = ["owner_analytics", "client_errors", "visitor_ips", "hunter", "quant"];

  const account = (overrides = {}) => ({
    id: "user-1",
    email: "delegate@example.com",
    username: "delegate",
    created_at: "2026-09-01T00:00:00Z",
    last_login: "2026-09-26T00:00:00Z",
    email_verified_at: "2026-09-01T00:00:00Z",
    is_active: true,
    deleted_at: null,
    role: "user",
    status: "active",
    is_totp_enabled: false,
    locked_until: null,
    live_sessions: 2,
    superuser_granted_at: null,
    permissions: [],
    ...overrides,
  });

  const serve = (url, options = {}) => {
    if (url.pathname.endsWith("/permissions")) {
      const { permissions } = JSON.parse(options.body);
      const target = accounts.find((item) => url.pathname.includes(`/${item.id}/`));
      const before = target.permissions;
      target.permissions = permissions;
      target.role = permissions.length ? "superuser" : "user";
      target.superuser_granted_at = permissions.length ? target.superuser_granted_at || "2026-09-27T00:00:00Z" : null;
      return ok({
        user_id: target.id,
        role: target.role,
        superuser_granted_at: target.superuser_granted_at,
        permissions,
        changed: before.join() !== permissions.join(),
      });
    }
    return ok({ items: accounts, total: accounts.length, offset: 0, limit: 50 });
  };

  const opener = (id) => root.querySelector(`button[data-user-id="${id}"]`);
  const panel = () => document.getElementById("admin-user-panel");
  const host = () => root.querySelector(".admin-drawer-host");
  const switches = () => [...panel().querySelectorAll('input[type="checkbox"]')];
  const toggle = (key) => {
    const input = panel().querySelector(`input[name="${key}"]`);
    input.click();
    return input;
  };
  const saveButton = () => panel().querySelector(".admin-drawer-save");
  const confirmDialog = () => document.querySelector(".confirm-modal");
  const puts = () => calls.filter((call) => call.options.method === "PUT");
  const toast = () => document.getElementById("toast-container").textContent;
  const open = async (id) => {
    opener(id).click();
    await tick();
  };

  before(async () => {
    dom = new JSDOM('<!DOCTYPE html><html><body><div id="toast-container"></div><div id="panel"></div></body></html>', {
      url: "http://localhost:8080/admin#users",
      pretendToBeVisual: true,
    });
    global.window = dom.window;
    global.document = dom.window.document;
    global.localStorage = dom.window.localStorage;
    global.requestAnimationFrame = dom.window.requestAnimationFrame.bind(dom.window);
    global.getComputedStyle = dom.window.getComputedStyle.bind(dom.window);
    dom.window.scrollTo = () => {};
    // config.js reads its breakpoints at import; `sheet` plays the 1024px one.
    dom.window.matchMedia = (media) => ({
      media,
      get matches() {
        return /max-width: 1024px/.test(media) ? sheet : false;
      },
      addEventListener() {},
      removeEventListener() {},
    });
    global.fetch = async (url, options = {}) => {
      const parsed = new URL(String(url));
      calls.push({ url: parsed, options });
      return respond(parsed, options);
    };
    ({ createUsers } = await import("../js/admin-users.js"));
  });

  after(() => {
    for (const name of ["window", "document", "localStorage", "requestAnimationFrame", "getComputedStyle", "fetch"]) {
      delete global[name];
    }
  });

  beforeEach(() => {
    users?.clear();
    calls = [];
    denied = 0;
    sheet = false;
    accounts = [
      account({
        id: "admin-1",
        email: "owner@example.com",
        username: "owner",
        role: "admin",
        is_totp_enabled: true,
        permissions: [...ORDER],
      }),
      account(),
      account({
        id: "user-2",
        email: "new@example.com",
        username: null,
        status: "unverified",
        email_verified_at: null,
      }),
      account({
        id: "user-3",
        email: "gone@example.com",
        status: "deleted",
        deleted_at: "2026-09-20T00:00:00Z",
        is_active: false,
      }),
      account({
        id: "su-1",
        email: "su@example.com",
        username: "su",
        role: "superuser",
        superuser_granted_at: "2026-09-02T00:00:00Z",
        permissions: ["visitor_ips", "hunter"],
      }),
    ];
    respond = serve;
    root = document.getElementById("panel");
    root.replaceChildren();
    document.getElementById("toast-container").replaceChildren();
    dom.window.localStorage.setItem("rj_access_token", "token");
    users = createUsers(root, {
      onDenied: () => {
        denied += 1;
      },
    });
  });

  it("lists accounts in six columns, with access as named chips (R17)", async () => {
    await users.load();

    assert.equal(calls[0].url.pathname, "/api/admin/users");
    assert.deepEqual(
      [...root.querySelectorAll("thead th")].map((th) => th.textContent),
      ["Account", "Role", "Access", "Status", "2FA", "Last sign-in"],
    );
    const cell = (id, label) => root.querySelector(`tr[data-key="${id}"] td[data-label="${label}"]`);
    assert.equal(cell("admin-1", "Access").textContent.trim(), "All access");
    assert.equal(cell("user-1", "Access").textContent.trim(), "None");
    const chips = [...cell("su-1", "Access").querySelectorAll(".admin-perm-chip")];
    assert.deepEqual(
      chips.map((chip) => chip.dataset.permission),
      ["visitor_ips", "hunter"],
      "canonical order",
    );
    assert.deepEqual(
      chips.map((chip) => chip.textContent),
      ["Visitor IP activity", "Hunter"],
      "each chip has a text name",
    );
    assert.equal(
      cell("su-1", "Access").querySelector("ul").getAttribute("aria-label"),
      "Access: Visitor IP activity, Hunter",
    );
    assert.match(cell("user-3", "Status").textContent, /Deleted/);
    assert.match(root.textContent, /5 accounts/);
  });

  it("filters by permission, role and status and searches through the API (R17)", async () => {
    await users.load();
    const pick = (id, value) => {
      const select = root.querySelector(`#${id}`);
      assert.ok(select.classList.contains("sr-only"), `${id} is the hidden control of a combobox`);
      select.value = value;
      select.dispatchEvent(new dom.window.Event("change"));
    };
    assert.ok(root.querySelector('#admin-users-permission-trigger[role="combobox"]'));
    pick("admin-users-permission", "hunter");
    await tick();
    pick("admin-users-role", "superuser");
    await tick();
    pick("admin-users-status", "locked");
    await tick();
    root.querySelector("#admin-users-search").value = "dele";
    root.querySelector("form").dispatchEvent(new dom.window.Event("submit", { cancelable: true }));
    await tick();

    const params = calls.at(-1).url.searchParams;
    assert.equal(params.get("permission"), "hunter");
    assert.equal(params.get("role"), "superuser");
    assert.equal(params.get("status"), "locked");
    assert.equal(params.get("search"), "dele");
    assert.equal(params.get("offset"), "0");
  });

  it("opens the panel from the account button, and Escape returns focus to it (R18)", async () => {
    await users.load();
    const button = opener("su-1");
    assert.equal(button.tagName, "BUTTON");
    assert.equal(button.getAttribute("aria-controls"), "admin-user-panel");
    assert.equal(button.getAttribute("aria-expanded"), "false");
    assert.equal(host().hidden, true);

    await open("su-1");
    assert.equal(host().hidden, false);
    assert.equal(opener("su-1").getAttribute("aria-expanded"), "true");
    assert.equal(panel().getAttribute("role"), "dialog");
    assert.equal(panel().getAttribute("aria-labelledby"), "admin-user-panel-title");
    assert.equal(panel().hasAttribute("aria-modal"), false, "beside the table it is not modal");
    assert.ok(panel().contains(document.activeElement), "focus moved into the panel");
    assert.equal(document.getElementById("admin-user-panel-title").textContent, "su");
    for (const term of ["Role", "Status", "Superuser since", "2FA", "Signed-in devices", "Joined", "Last sign-in"]) {
      assert.ok(
        [...panel().querySelectorAll("dt")].some((dt) => dt.textContent === term),
        term,
      );
    }
    const legend = panel().querySelector("fieldset legend");
    assert.equal(legend.textContent, "Access");
    assert.equal(switches().length, 5);
    for (const input of switches()) {
      assert.equal(input.getAttribute("role"), "switch");
      const label = panel().querySelector(`label[for="${input.id}"]`);
      assert.ok(label && label.contains(input), "labelled");
      assert.ok(document.getElementById(input.getAttribute("aria-describedby")).textContent.length > 10, "described");
    }
    assert.deepEqual(
      switches().map((input) => input.name),
      ORDER,
    );
    assert.match(panel().textContent, /full IP address/);

    panel().dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    await tick();
    assert.equal(host().hidden, true);
    assert.equal(document.activeElement, opener("su-1"));
    assert.equal(opener("su-1").getAttribute("aria-expanded"), "false");
  });

  it("is a modal full-screen sheet at 1024px and below, and Close returns focus (R18)", async () => {
    sheet = true;
    await users.load();
    await open("user-1");
    assert.equal(panel().getAttribute("aria-modal"), "true");
    assert.ok(host().classList.contains("is-sheet"));
    assert.ok(host().querySelector(".admin-drawer-scrim"));
    panel().querySelector(".admin-drawer-close").click();
    await tick();
    assert.equal(host().hidden, true);
    assert.equal(document.activeElement, opener("user-1"));
    assert.equal(document.body.classList.contains("modal-scroll-locked"), false, "the scroll lock is released");
  });

  it("shows the admin fixed, a blocked account disabled with the reason, and others editable (R19)", async () => {
    await users.load();

    await open("admin-1");
    assert.ok(switches().every((input) => input.checked && input.disabled));
    assert.match(panel().textContent, /Set by ADMIN_EMAIL/);
    assert.equal(saveButton(), null);

    await open("user-2");
    assert.ok(switches().every((input) => !input.checked && input.disabled));
    assert.match(panel().textContent, /must be verified/);
    assert.equal(saveButton(), null);

    await open("user-3");
    assert.match(panel().textContent, /Deleted accounts can't be granted access/);
    assert.ok(switches().every((input) => input.disabled));

    await open("user-1");
    assert.ok(switches().every((input) => !input.checked && !input.disabled));
    assert.equal(saveButton().disabled, true, "nothing to save yet");
    assert.equal(saveButton().textContent, "Save access");
    toggle("hunter");
    assert.equal(saveButton().disabled, false);
    assert.equal(saveButton().textContent, "Make superuser");
    toggle("hunter");
    assert.equal(saveButton().disabled, true, "back to the saved set");
  });

  it('labels Save by what it does: revoke is destructive, a change is "Save access" (R19)', async () => {
    await users.load();
    await open("su-1");
    assert.deepEqual(
      switches()
        .filter((input) => input.checked)
        .map((input) => input.name),
      ["visitor_ips", "hunter"],
    );
    toggle("quant");
    assert.equal(saveButton().textContent, "Save access");
    assert.ok(saveButton().classList.contains("admin-btn--primary"));
    toggle("quant");
    toggle("visitor_ips");
    toggle("hunter");
    assert.equal(saveButton().textContent, "Revoke superuser");
    assert.ok(saveButton().classList.contains("admin-btn--danger"));
  });

  it("confirms the added permissions, then PUTs the set in canonical order and shows it saved (R19)", async () => {
    await users.load();
    await open("user-1");
    toggle("hunter");
    toggle("visitor_ips");
    saveButton().click();
    await tick();

    const dialog = confirmDialog();
    assert.ok(dialog.classList.contains("active"), "the confirm dialog opens");
    assert.equal(puts().length, 0, "nothing is sent before the confirmation");
    assert.match(dialog.textContent, /delegate \(delegate@example\.com\)/);
    assert.match(dialog.textContent, /Adds: Visitor IP activity, Hunter\./);
    assert.match(dialog.textContent, /full IP address of every anonymous visitor/);
    assert.equal(dialog.querySelector(".confirm-modal-confirm").textContent, "Make superuser");
    dialog.querySelector(".confirm-modal-confirm").click();
    await tick();
    await tick();

    assert.equal(puts().length, 1);
    const [put] = puts();
    assert.equal(put.url.pathname, "/api/admin/users/user-1/permissions");
    assert.deepEqual(JSON.parse(put.options.body), { permissions: ["visitor_ips", "hunter"] });
    assert.match(toast(), /delegate@example\.com is now a superuser/);
    assert.equal(calls.at(-1).url.pathname, "/api/admin/users", "the list is refreshed");
    const row = root.querySelector('tr[data-key="user-1"]');
    assert.match(row.textContent, /Superuser/);
    assert.equal(row.querySelectorAll(".admin-perm-chip").length, 2);
    assert.equal(host().hidden, false, "the panel stays open");
    assert.deepEqual(
      switches()
        .filter((input) => input.checked)
        .map((input) => input.name),
      ["visitor_ips", "hunter"],
    );
    assert.equal(saveButton().disabled, true);
    assert.equal(saveButton().textContent, "Save access");
  });

  it("confirms a removal and a revoke by name (R19)", async () => {
    await users.load();
    await open("su-1");
    toggle("visitor_ips");
    toggle("hunter");
    saveButton().click();
    await tick();
    const dialog = confirmDialog();
    assert.match(dialog.textContent, /Removes: Visitor IP activity, Hunter\./);
    assert.equal(dialog.querySelector(".confirm-modal-confirm").textContent, "Revoke superuser");
    assert.ok(dialog.querySelector(".confirm-modal-confirm").classList.contains("is-destructive"));
    dialog.querySelector(".confirm-modal-confirm").click();
    await tick();
    await tick();
    assert.deepEqual(JSON.parse(puts()[0].options.body), { permissions: [] });
    assert.match(toast(), /Superuser access revoked for su@example\.com/);
  });

  it("offers a blocked superuser only a full revoke, never a partial one the server would refuse (R11, R19)", async () => {
    accounts.push(
      account({
        id: "su-2",
        email: "paused@example.com",
        username: "paused",
        role: "superuser",
        status: "inactive",
        is_active: false,
        superuser_granted_at: "2026-09-02T00:00:00Z",
        permissions: ["visitor_ips", "hunter"],
      }),
    );
    await users.load();
    await open("su-2");
    assert.match(
      panel().textContent,
      /Inactive accounts can't be granted access\. Their access can only be revoked in full\./,
    );
    assert.ok(
      switches().every((input) => input.disabled),
      "no single area can be removed",
    );
    assert.deepEqual(
      switches()
        .filter((input) => input.checked)
        .map((input) => input.name),
      ["visitor_ips", "hunter"],
    );
    assert.equal(saveButton().disabled, false);
    assert.equal(saveButton().textContent, "Revoke superuser");
    assert.ok(saveButton().classList.contains("admin-btn--danger"));

    saveButton().click();
    await tick();
    const dialog = confirmDialog();
    assert.match(dialog.textContent, /Removes: Visitor IP activity, Hunter\./);
    dialog.querySelector(".confirm-modal-confirm").click();
    await tick();
    await tick();
    assert.equal(puts().length, 1);
    assert.equal(puts()[0].url.pathname, "/api/admin/users/su-2/permissions");
    assert.deepEqual(JSON.parse(puts()[0].options.body), { permissions: [] });
    assert.match(toast(), /Superuser access revoked for paused@example\.com/);
  });

  it("sends nothing when the confirmation is cancelled", async () => {
    await users.load();
    await open("user-1");
    toggle("quant");
    saveButton().click();
    await tick();
    confirmDialog().querySelector(".confirm-modal-cancel").click();
    await tick();
    assert.equal(puts().length, 0);
    assert.equal(panel().querySelector('input[name="quant"]').checked, true, "the edit is kept");
  });

  it("shows the server's reason on a refusal and keeps the edits (R19)", async () => {
    await users.load();
    respond = (url, options) =>
      options.method === "PUT"
        ? status(409, { detail: "Inactive accounts cannot be granted superuser access." })
        : serve(url, options);
    await open("user-1");
    toggle("owner_analytics");
    saveButton().click();
    await tick();
    confirmDialog().querySelector(".confirm-modal-confirm").click();
    await tick();

    assert.match(toast(), /Inactive accounts cannot/);
    assert.equal(panel().querySelector('input[name="owner_analytics"]').checked, true);
    assert.equal(saveButton().disabled, false, "the admin can retry");
    assert.equal(denied, 0);
  });

  it("hands back to the denied state when the save is refused with 403 (R19)", async () => {
    await users.load();
    respond = (url, options) => (options.method === "PUT" ? status(403) : serve(url, options));
    await open("user-1");
    toggle("quant");
    saveButton().click();
    await tick();
    confirmDialog().querySelector(".confirm-modal-confirm").click();
    await tick();
    assert.equal(denied, 1);
    assert.equal(root.textContent, "");
  });

  it("asks before discarding unsaved changes; cancelling keeps the panel and the edits (R20)", async () => {
    await users.load();
    await open("user-1");
    toggle("client_errors");

    panel().querySelector(".admin-drawer-close").click();
    await tick();
    let dialog = confirmDialog();
    assert.ok(dialog.classList.contains("active"));
    assert.match(dialog.textContent, /Discard your changes\?/);
    dialog.querySelector(".confirm-modal-cancel").click();
    await tick();
    assert.equal(host().hidden, false, "the panel stays");
    assert.equal(panel().querySelector('input[name="client_errors"]').checked, true, "and so does the edit");

    panel().dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    await tick();
    dialog = confirmDialog();
    assert.match(dialog.textContent, /Discard your changes\?/);
    dialog.querySelector(".confirm-modal-confirm").click();
    await tick();
    assert.equal(host().hidden, true);
    assert.equal(puts().length, 0);
  });

  it("steps back a page when a change empties the last page of a filtered list", async () => {
    // 51 plain users match the "user" filter: 50 on page 1, one on page 2.
    const filler = Array.from({ length: 50 }, (_, index) =>
      account({ id: `u-${index}`, email: `u${index}@example.com` }),
    );
    const last = account({ id: "user-last", email: "last@example.com", username: "last" });
    let matching = [...filler, last];
    respond = (url, options) => {
      if (options.method === "PUT") {
        matching = filler; // granted, so it no longer matches role=user
        return ok({
          user_id: last.id,
          role: "superuser",
          superuser_granted_at: "2026-09-27T00:00:00Z",
          permissions: ["hunter"],
          changed: true,
        });
      }
      const offset = Number(url.searchParams.get("offset"));
      return ok({ items: matching.slice(offset, offset + 50), total: matching.length, offset, limit: 50 });
    };
    await users.load();
    root.querySelector(".admin-pager button:last-child").click();
    await tick();
    assert.ok(opener("user-last"), "page 2 shows the last matching account");

    await open("user-last");
    toggle("hunter");
    saveButton().click();
    await tick();
    confirmDialog().querySelector(".confirm-modal-confirm").click();
    await tick();
    await tick();

    assert.doesNotMatch(root.textContent, /No account matches/);
    assert.ok(opener("u-0"), "back on page 1, which still has accounts");
    assert.equal(calls.at(-1).url.searchParams.get("offset"), "0");
  });

  it("renders account names and emails as text, in the table and the panel", async () => {
    accounts = [account({ username: "<img src=x onerror=alert(1)>", email: '"><svg onload=alert(1)>@x.com' })];
    await users.load();
    await open("user-1");
    assert.equal(root.querySelector("img, svg"), null);
    assert.match(root.textContent, /<img src=x/);
    assert.equal(document.getElementById("admin-user-panel-title").textContent, "<img src=x onerror=alert(1)>");
  });

  it("clears itself, panel and all, and hands back on a refusal", async () => {
    await users.load();
    await open("user-1");
    respond = () => status(403);
    await users.load();
    assert.equal(root.textContent, "");
    assert.equal(denied, 1);
  });
});
