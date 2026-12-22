import { describe, it, before } from "node:test";
import assert from "node:assert/strict";
import { useHunterDom, settle, ok, fail, find, route, container, click, byText } from "./hunter-test-helpers.js";

/* R81 and R86 (.claude/specs/2026-10-03-hunter.md, Revision 3): Home's
   "Follow-ups due" card and its draft dialog, driven against a stubbed fetch. */

useHunterDom();

let createFollowups;
before(async () => {
  ({ createFollowups } = await import("../js/hunter/hunter-followups.js"));
});

const ITEM = (over = {}) => ({
  application_id: "a1",
  title: "Data Engineer",
  company: "Acme <b>Corp</b>",
  status: "submitted",
  submitted_at: "2026-09-30T12:00:00Z",
  follow_up_due_at: "2026-10-07T12:00:00Z",
  follow_up_count: 0,
  draft: {
    subject: "Following up: Data Engineer <script>",
    body: "Hello,\n\nI applied on 30 September.\n<img src=x onerror=alert(1)>",
    mailto: "mailto:?subject=Following%20up&body=Hello",
  },
  ...over,
});

async function mount(items) {
  route("GET /api/hunter/follow-ups", ok({ items }));
  const host = container();
  const said = [];
  const followups = createFollowups(host, { announce: (text) => said.push(text) });
  await followups.load();
  return { host, followups, said };
}

const draftDialog = () => document.getElementById("hunter-followup-draft");

describe("Follow-ups due (R86)", () => {
  it("is hidden when nothing is due, and when the request fails", async () => {
    const empty = await mount([]);
    assert.equal(empty.host.childNodes.length, 0);
    route("GET /api/hunter/follow-ups", fail(500));
    const host = container();
    await createFollowups(host, {}).load();
    assert.equal(host.childNodes.length, 0);
    assert.equal(host.querySelector('[role="alert"]'), null);
  });

  it("lists each due application with a labelled Draft button, as text", async () => {
    const { host } = await mount([
      ITEM(),
      ITEM({ application_id: "a2", title: null, company: "Beta", follow_up_count: 1 }),
    ]);
    const card = host.querySelector("#hunter-followups");
    assert.match(card.querySelector(".admin-card-title").textContent, /Follow-ups due/);
    const rows = [...card.querySelectorAll(".hunter-list-item")];
    assert.equal(rows.length, 2);
    assert.equal(rows[0].querySelector(".hunter-list-title").textContent, "Data Engineer · Acme <b>Corp</b>");
    assert.equal(card.querySelector("b"), null, "never markup");
    assert.match(rows[1].textContent, /1 follow-up sent/);
    assert.equal(
      rows[0].querySelector("button").getAttribute("aria-label"),
      "Draft a follow-up for Data Engineer · Acme <b>Corp</b>",
    );
  });

  it("opens the draft with subject and body as text, the server's mailto verbatim, and returns focus on close", async () => {
    const { host } = await mount([ITEM()]);
    const draft = byText(host, "button", "Draft");
    draft.focus();
    click(draft);
    const dialog = draftDialog();
    assert.ok(dialog);
    assert.equal(dialog.tagName, "DIALOG");
    assert.equal(document.getElementById(dialog.getAttribute("aria-labelledby")).textContent, "Follow-up draft");
    assert.equal(dialog.querySelector(".hunter-draft-subject").textContent, "Following up: Data Engineer <script>");
    assert.equal(dialog.querySelector(".hunter-draft-body").textContent, ITEM().draft.body);
    assert.equal(dialog.querySelector("script, img"), null);
    assert.equal(
      dialog.querySelector("a.hunter-mailto").getAttribute("href"),
      "mailto:?subject=Following%20up&body=Hello",
    );

    dialog.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    assert.equal(draftDialog(), null);
    assert.equal(document.activeElement, draft, "focus goes back to Draft");
  });

  it("offers no link for a mailto that is not mailto:", async () => {
    const { host } = await mount([ITEM({ draft: { subject: "s", body: "b", mailto: "javascript:alert(1)" } })]);
    click(byText(host, "button", "Draft"));
    assert.equal(draftDialog().querySelector("a"), null);
    click(byText(draftDialog(), "button", "Close"));
  });

  it("copies the draft, and says so", async () => {
    const written = [];
    Object.defineProperty(globalThis.navigator, "clipboard", {
      value: { writeText: async (text) => written.push(text) },
      configurable: true,
    });
    try {
      const { host, said } = await mount([ITEM()]);
      click(byText(host, "button", "Draft"));
      click(byText(draftDialog(), "button", "Copy"));
      await settle();
      assert.equal(written[0], `Subject: ${ITEM().draft.subject}\n\n${ITEM().draft.body}`);
      assert.deepEqual(said, ["Draft copied."]);
      click(byText(draftDialog(), "button", "Close"));
    } finally {
      delete globalThis.navigator.clipboard;
    }
  });

  it("marks as sent and dismisses through their own POSTs, then reloads", async () => {
    route(
      "POST /api/hunter/follow-ups/a1/sent",
      ok({ application_id: "a1", follow_up_due_at: null, follow_up_count: 1, follow_up_dismissed_at: null }),
    );
    route(
      "POST /api/hunter/follow-ups/a2/dismiss",
      ok({
        application_id: "a2",
        follow_up_due_at: null,
        follow_up_count: 0,
        follow_up_dismissed_at: "2026-10-07T12:00:00Z",
      }),
    );
    const { host, said } = await mount([ITEM(), ITEM({ application_id: "a2", title: "Second" })]);

    route("GET /api/hunter/follow-ups", ok({ items: [ITEM({ application_id: "a2", title: "Second" })] }));
    click(host.querySelectorAll(".hunter-list-item button")[0]);
    click(byText(draftDialog(), "button", "Mark as sent"));
    await settle();
    assert.equal(find("POST", "/api/hunter/follow-ups/a1/sent").length, 1);
    assert.equal(draftDialog(), null, "the dialog closed");
    assert.equal(host.querySelectorAll(".hunter-list-item").length, 1);
    assert.equal(document.activeElement, host.querySelector(".hunter-list-item button"), "focus stays in the list");

    route("GET /api/hunter/follow-ups", ok({ items: [] }));
    click(byText(host, "button", "Draft"));
    click(byText(draftDialog(), "button", "Dismiss"));
    await settle();
    assert.equal(find("POST", "/api/hunter/follow-ups/a2/dismiss").length, 1);
    assert.equal(host.childNodes.length, 0, "nothing left is due");
    assert.equal(document.activeElement, host, "with nothing left, focus stays where the card was");
    assert.deepEqual(said, ["Marked as sent.", "Follow-up dismissed."]);
  });

  it("shows a refusal inside the dialog", async () => {
    route("POST /api/hunter/follow-ups/a1/sent", fail(404, "not_found"));
    const { host } = await mount([ITEM()]);
    click(byText(host, "button", "Draft"));
    click(byText(draftDialog(), "button", "Mark as sent"));
    await settle();
    assert.match(draftDialog().querySelector('[role="alert"]').textContent, /no longer here/);
    click(byText(draftDialog(), "button", "Close"));
  });
});

describe("Follow-ups due count (R12)", () => {
  it("resolves load() to the number due, 0 included, and reports it through onDue; false on failure", async () => {
    const counts = [];
    route("GET /api/hunter/follow-ups", ok({ items: [ITEM(), ITEM({ application_id: "a2" })] }));
    const followups = createFollowups(container(), { onDue: (count) => counts.push(count) });
    assert.equal(await followups.load(), 2);
    route("GET /api/hunter/follow-ups", ok({ items: [] }));
    assert.equal(await followups.load(), 0);
    route("GET /api/hunter/follow-ups", fail(500));
    assert.equal(await followups.load(), false);
    assert.deepEqual(counts, [2, 0], "a failure reports no count");
  });
});
