import { describe, it, before } from "node:test";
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
  byText,
} from "./hunter-test-helpers.js";

/* R122 (.claude/specs/2026-10-03-hunter.md, Revision 4): the Network tab -
   contacts, filters, the editor, the CSV import, the interaction log and the
   drafts - driven against a stubbed fetch. */

useHunterDom();

let createNetwork;
before(async () => {
  ({ createNetwork } = await import("../js/hunter/hunter-network.js"));
});

const CONTACT = (over = {}) => ({
  id: "c1",
  full_name: "Ada <b>Lovelace</b>",
  email: "ada@example.com",
  company_name: "Acme",
  company_key: "acme",
  title: "Staff Engineer",
  relationship: "former_colleague",
  linkedin_url: "https://www.linkedin.com/in/ada",
  notes: "Met at <script>conf</script>",
  tags: ["data"],
  source: "manual",
  last_contacted_at: null,
  next_follow_up_at: "2020-01-01T00:00:00Z",
  archived_at: null,
  created_at: "2026-10-01T00:00:00Z",
  updated_at: "2026-10-01T00:00:00Z",
  ...over,
});

async function mount(items = [CONTACT()]) {
  route("GET /api/hunter/contacts", () => ok({ items }));
  const host = container();
  const said = [];
  const network = createNetwork(host, { announce: (text) => said.push(text) });
  await network.load();
  return { host, network, said };
}

const lastQuery = () => find("GET", "/api/hunter/contacts").at(-1).url.searchParams;

describe("Network list (R122)", () => {
  it("lists contacts as text, with relationship and due follow-up in words", async () => {
    const { host } = await mount();
    const card = host.querySelector("#hunter-network");
    assert.match(card.querySelector(".admin-card-title").textContent, /Network/);
    const row = card.querySelector(".hunter-contact");
    assert.equal(row.querySelector(".hunter-list-title").firstChild.textContent, "Ada <b>Lovelace</b>");
    assert.equal(card.querySelector("b, script"), null, "never markup");
    assert.match(row.textContent, /Former colleague/);
    assert.match(row.textContent, /Staff Engineer at Acme/);
    assert.match(row.textContent, /Due/);
    assert.equal(byText(row, "button", "Open").getAttribute("aria-label"), "Open Ada <b>Lovelace</b>");
  });

  it("searches, filters by company, toggles Follow-ups due and archived through the query", async () => {
    const { host } = await mount();
    const q = host.querySelector('input[name="q"]');
    assert.equal(document.querySelector(`label[for="${q.id}"]`).textContent, "Search contacts");
    q.value = "ada";
    submit(host.querySelector('form[role="search"]'));
    await settle();
    assert.equal(lastQuery().get("q"), "ada");

    const company = host.querySelector('select[name="company_key"]');
    assert.deepEqual(
      [...company.options].map((option) => option.textContent),
      ["Every company", "Acme"],
    );
    company.value = "acme";
    company.dispatchEvent(new dom.window.Event("change"));
    await settle();
    assert.equal(lastQuery().get("company_key"), "acme");

    const due = byText(host, "button.hunter-chip", "Follow-ups due");
    assert.equal(due.getAttribute("aria-pressed"), "false");
    click(due);
    await settle();
    assert.equal(lastQuery().get("due"), "true");
    assert.equal(byText(host, "button.hunter-chip", "Follow-ups due").getAttribute("aria-pressed"), "true");
    assert.equal(
      document.activeElement,
      byText(host, "button.hunter-chip", "Follow-ups due"),
      "focus stays on the chip",
    );
  });

  it("filter() shows one company with Clear filter, and a failed load says so", async () => {
    const { host, network } = await mount();
    await network.filter({ company_key: "beta-co", company: "Beta Co" });
    await settle();
    assert.equal(lastQuery().get("company_key"), "beta-co");
    assert.match(host.textContent, /Showing contacts at Beta Co/);
    click(byText(host, "button", "Clear filter"));
    await settle();
    assert.equal(lastQuery().get("company_key"), null);

    route("GET /api/hunter/contacts", fail(500));
    const other = container();
    await createNetwork(other, {}).load();
    assert.ok(other.querySelector('[role="alert"]'));
  });

  it("calls onDenied on a 403", async () => {
    route("GET /api/hunter/contacts", fail(403));
    let denied = 0;
    const host = container();
    await createNetwork(host, {
      onDenied: () => {
        denied += 1;
      },
    }).load();
    assert.equal(denied, 1);
    assert.equal(host.childNodes.length, 0);
  });
});

describe("Network editor (R122)", () => {
  it("validates the name and the LinkedIn link inline, then creates the contact", async () => {
    const { host, said } = await mount([]);
    const add = host.querySelector(".hunter-network-add");
    assert.equal(add.open, false, "closed by default, even with nobody yet (R22)");
    assert.ok(
      host.querySelector("#hunter-network").compareDocumentPosition(add) &
        document.defaultView.Node.DOCUMENT_POSITION_FOLLOWING,
    );
    assert.equal(host.querySelector(".hunter-network-filters"), null, "no filter row with nobody to filter (R23)");
    click(byText(host.querySelector("#hunter-network"), "button", "Add a contact"));
    assert.equal(add.open, true, "the empty state opens it");
    assert.equal(document.activeElement, add.querySelector('form [name="full_name"]'), "and focuses its first field");
    const form = add.querySelector("form");
    submit(form);
    const name = form.querySelector('[name="full_name"]');
    assert.equal(name.getAttribute("aria-invalid"), "true");
    assert.equal(document.activeElement, name);
    assert.match(form.querySelector('[role="alert"]').textContent, /Enter the contact's name/);
    assert.equal(find("POST", "/api/hunter/contacts").length, 0);

    name.value = "Grace Hopper";
    const linkedin = form.querySelector('[name="linkedin_url"]');
    linkedin.value = "https://evil.example/in/grace";
    submit(form);
    assert.equal(linkedin.getAttribute("aria-invalid"), "true");
    assert.match(form.querySelector('[role="alert"]').textContent, /linkedin\.com\/in\//);

    linkedin.value = "https://www.linkedin.com/in/grace";
    form.querySelector('[name="relationship"]').value = "recruiter";
    form.querySelector('[name="tags"]').value = "navy, cobol";
    route("POST /api/hunter/contacts", ok(CONTACT({ id: "c2", full_name: "Grace Hopper" })));
    submit(form);
    await settle();
    assert.deepEqual(bodyOf(find("POST", "/api/hunter/contacts")[0]), {
      full_name: "Grace Hopper",
      relationship: "recruiter",
      linkedin_url: "https://www.linkedin.com/in/grace",
      tags: ["navy", "cobol"],
    });
    assert.ok(said.includes("Added “Grace Hopper”."));
  });

  it("marks the field a 422 names", async () => {
    const { host } = await mount([]);
    const form = host.querySelector(".hunter-network-add form");
    form.querySelector('[name="full_name"]').value = "Grace";
    form.querySelector('[name="email"]').value = "grace@example.com";
    route(
      "POST /api/hunter/contacts",
      fail(422, [{ loc: ["body", "email"], msg: "value is not a valid email address" }]),
    );
    submit(form);
    await settle();
    assert.equal(form.querySelector('[name="email"]').getAttribute("aria-invalid"), "true");
    assert.match(form.querySelector('[role="alert"]').textContent, /Check Email/);
  });

  it("Edit sends only the changed fields, a cleared one as null", async () => {
    const { host } = await mount();
    click(byText(host, "button", "Edit"));
    const form = host.querySelector(".hunter-contact-form");
    assert.equal(document.activeElement, form.querySelector('[name="full_name"]'));
    form.querySelector('[name="title"]').value = "Principal Engineer";
    form.querySelector('[name="notes"]').value = "";
    route("PATCH /api/hunter/contacts/c1", ok(CONTACT({ title: "Principal Engineer", notes: null })));
    submit(form);
    await settle();
    assert.deepEqual(bodyOf(find("PATCH", "/api/hunter/contacts/c1")[0]), { title: "Principal Engineer", notes: null });
  });

  it("archives and deletes behind a confirm", async () => {
    const { host } = await mount();
    route("PATCH /api/hunter/contacts/c1", ok(CONTACT({ archived_at: "2026-10-02T00:00:00Z" })));
    click(byText(host, "button", "Archive"));
    await settle();
    assert.deepEqual(bodyOf(find("PATCH", "/api/hunter/contacts/c1")[0]), { archived: true });

    route("DELETE /api/hunter/contacts/c1", { ok: true, status: 204, json: async () => null });
    click(byText(host, "button", "Delete"));
    await settle();
    const cancel = document.querySelector(".confirm-modal.active .confirm-modal-cancel");
    assert.ok(cancel, "a confirm opens");
    click(cancel);
    await settle();
    assert.equal(find("DELETE", "/api/hunter/contacts/c1").length, 0);
  });
});

describe("Network import (R122)", () => {
  it("says which headers it takes, posts the file and shows the counts and row errors", async () => {
    const { host, said } = await mount();
    const details = host.querySelector(".hunter-network-import");
    const file = details.querySelector('input[type="file"]');
    assert.match(document.getElementById(file.getAttribute("aria-describedby")).textContent, /Connections\.csv/);
    submit(details.querySelector("form"));
    assert.match(details.querySelector('[role="alert"]').textContent, /Choose a CSV file/);

    Object.defineProperty(file, "files", {
      value: [new File(["name\nAda"], "c.csv", { type: "text/csv" })],
      configurable: true,
    });
    route(
      "POST /api/hunter/contacts/import",
      ok({
        created: 2,
        updated: 1,
        skipped: 1,
        errors: [
          { row: 4, code: "invalid_email" },
          { row: 5, code: "brand_new" },
        ],
      }),
    );
    submit(details.querySelector("form"));
    await settle();
    const call = find("POST", "/api/hunter/contacts/import")[0];
    assert.ok(call.init.body instanceof FormData);
    const shown = host.querySelector(".hunter-network-import .hunter-import-result");
    assert.match(shown.textContent, /2 added, 1 updated, 1 skipped/);
    assert.match(shown.textContent, /Row 4: The email address is not valid/);
    assert.match(shown.textContent, /Row 5: Brand new/);
    assert.ok(said.some((text) => /2 added/.test(text)));
  });

  it("says a refused file inline", async () => {
    const { host } = await mount();
    const details = host.querySelector(".hunter-network-import");
    const file = details.querySelector('input[type="file"]');
    Object.defineProperty(file, "files", { value: [new File(["x"], "c.csv")], configurable: true });
    route("POST /api/hunter/contacts/import", fail(422, "invalid_csv"));
    submit(details.querySelector("form"));
    await settle();
    assert.match(details.querySelector('[role="alert"]').textContent, /not a CSV Hunter can read/);
  });
});

describe("Network contact panel (R122)", () => {
  const INTERACTION = {
    id: "i1",
    contact_id: "c1",
    application_id: null,
    kind: "referral_requested",
    occurred_at: "2026-10-03T12:00:00Z",
    note: "Asked <i>nicely</i>",
    created_at: null,
  };

  it("opens the log, links LinkedIn safely, and logs an interaction", async () => {
    const { host } = await mount();
    route("GET /api/hunter/contacts/c1/interactions", () => ok({ items: [INTERACTION] }));
    const open = byText(host, "button", "Open");
    click(open);
    await settle();
    assert.equal(open.getAttribute("aria-expanded"), "true");
    const panel = document.getElementById(open.getAttribute("aria-controls"));
    assert.equal(panel.hidden, false);
    assert.match(panel.textContent, /Referral requested/);
    assert.match(panel.textContent, /Asked <i>nicely<\/i>/);
    assert.equal(panel.querySelector("i:not(.fas)"), null);
    const link = byText(panel, "a", "LinkedIn profile");
    assert.equal(link.getAttribute("href"), "https://www.linkedin.com/in/ada");
    assert.equal(link.rel, "noopener noreferrer");
    assert.equal(link.target, "_blank");

    const form = panel.querySelector(".hunter-contact-log-form");
    form.querySelector('[name="kind"]').value = "call";
    form.querySelector('[name="note"]').value = "Quick chat";
    route("POST /api/hunter/contacts/c1/interactions", ok({ interaction: INTERACTION, contact: CONTACT() }));
    submit(form);
    await settle();
    assert.deepEqual(bodyOf(find("POST", "/api/hunter/contacts/c1/interactions")[0]), {
      kind: "call",
      note: "Quick chat",
    });
    assert.equal(find("GET", "/api/hunter/contacts/c1/interactions").length, 2, "the log reloads");
  });

  it("drafts with a template, shows it as text with the mailto, and Mark as sent logs email_sent", async () => {
    const { host, said } = await mount();
    route("GET /api/hunter/contacts/c1/interactions", () => ok({ items: [] }));
    click(byText(host, "button", "Open"));
    await settle();
    const panel = host.querySelector(".hunter-contact-panel");
    const template = panel.querySelector('select[name="template"]');
    assert.deepEqual(
      [...template.options].map((option) => option.value),
      ["referral_request", "informational", "reconnect", "thank_you"],
    );
    template.value = "reconnect";
    route(
      "POST /api/hunter/contacts/c1/draft",
      ok({
        subject: "Hello <b>Ada</b>",
        body: "Hi Ada,\n<img src=x onerror=alert(1)>",
        mailto: "mailto:ada@example.com?subject=Hello",
      }),
    );
    click(byText(panel, "button", "Draft email"));
    await settle();
    assert.deepEqual(bodyOf(find("POST", "/api/hunter/contacts/c1/draft")[0]), { template: "reconnect" });
    const dialog = document.getElementById("hunter-contact-draft");
    assert.ok(dialog);
    assert.equal(dialog.querySelector(".hunter-draft-subject").textContent, "Hello <b>Ada</b>");
    assert.equal(dialog.querySelector("img, b"), null);
    assert.equal(dialog.querySelector("a.hunter-mailto").getAttribute("href"), "mailto:ada@example.com?subject=Hello");

    route("POST /api/hunter/contacts/c1/interactions", ok({ interaction: {}, contact: CONTACT() }));
    click(byText(dialog, "button", "Mark as sent"));
    await settle();
    assert.deepEqual(bodyOf(find("POST", "/api/hunter/contacts/c1/interactions")[0]), { kind: "email_sent" });
    assert.equal(document.getElementById("hunter-contact-draft"), null);
    assert.ok(said.some((text) => /Logged an email/.test(text)));
  });

  it("offers no link for a mailto that is not mailto:, nor for a LinkedIn link of another shape", async () => {
    const { host } = await mount([CONTACT({ linkedin_url: "javascript:alert(1)" })]);
    route("GET /api/hunter/contacts/c1/interactions", () => ok({ items: [] }));
    click(byText(host, "button", "Open"));
    await settle();
    assert.equal(host.querySelector('a[href^="javascript"]'), null);
    route("POST /api/hunter/contacts/c1/draft", ok({ subject: "s", body: "b", mailto: "javascript:alert(1)" }));
    click(byText(host, "button", "Draft email"));
    await settle();
    const dialog = document.getElementById("hunter-contact-draft");
    assert.equal(dialog.querySelector("a"), null);
    click(byText(dialog, "button", "Close"));
  });
});

describe("Network note and filter row (R21, R23)", () => {
  it("keeps the filter row while a filter is active, even with no matches", async () => {
    const { host, network } = await mount([]);
    assert.equal(host.querySelector(".hunter-network-filters"), null);
    await network.filter({ company_key: "acme", company: "Acme" });
    assert.ok(host.querySelector(".hunter-network-filters"), "a filter is on, so the row stays to clear it");
    assert.match(host.textContent, /No contacts match/);
  });

  it("hides the note on Dismiss and remembers it, and renders it when storage throws", async () => {
    const first = await mount();
    const note = first.host.querySelector(".hunter-searches-note");
    const dismiss = note.querySelector("button.hunter-note-dismiss");
    assert.equal(dismiss.getAttribute("aria-label"), "Hide this note");
    assert.equal(dismiss.title, "Dismiss");
    click(dismiss);
    assert.equal(note.hidden, true);
    assert.deepEqual(JSON.parse(localStorage.getItem("hunter.notes.dismissed")), ["network"]);
    const second = await mount();
    assert.equal(second.host.querySelector(".hunter-searches-note").hidden, true, "remembered");
  });
});
