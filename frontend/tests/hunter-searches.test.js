import { describe, it, before } from "node:test";
import assert from "node:assert/strict";
import {
  useHunterDom,
  settle,
  ok,
  fail,
  find,
  bodyOf,
  route,
  container,
  click,
  submit,
  byText,
} from "./hunter-test-helpers.js";

/* R41 (.claude/specs/2026-10-03-hunter.md, Revision 2): Searches tell the
   truth about Phase 1 (they score the jobs you add; nothing checks job
   boards), list first with "New search" folded below, workplaces in words,
   an inline edit that PATCHes only what changed, and no base-resume field.
   The last block covers R30 of .claude/specs/2026-10-28-hunter-employer-match.md. */

useHunterDom();

let createSearches;

before(async () => {
  ({ createSearches } = await import("../js/hunter/hunter-searches.js"));
});

const SEARCH = () => ({
  id: "s1",
  name: "Data roles",
  criteria: {
    roles: ["Data engineer"],
    keywords: ["Spark", "Kafka"],
    exclude_keywords: ["Perl"],
    locations: ["London"],
    workplace_types: ["onsite", "remote"],
    employment_types: [],
    seniority: [],
    min_salary: 120000,
    salary_currency: "USD",
  },
  max_new_per_day: null,
  auto_queue: false,
  master_document_id: null,
  rewrite_level_override: null,
  apply_mode_override: null,
  poll_interval_minutes: 360,
  last_matched_at: "2026-09-30T12:00:00Z",
  paused_at: null,
  created_at: "2026-09-01T00:00:00Z",
});

async function mount(items = [SEARCH()]) {
  route("GET /api/hunter/searches", ok({ items }));
  const root = container();
  const tab = createSearches(root, {});
  assert.equal(await tab.load(), true);
  return root;
}

const row = (root) => root.querySelector('.hunter-search[data-search-id="s1"]');
const openEdit = async (root) => {
  click(row(root).querySelector(".hunter-search-edit"));
  await settle();
  return row(root).querySelector("form");
};

describe("Hunter Searches (R41)", () => {
  it('says what a search does now that boards are polled, not "Saved for later" (R87)', async () => {
    const root = await mount();
    const note = root.querySelector(".hunter-searches-note");
    assert.equal(
      note.textContent.trim(),
      "Searches describe the jobs you want. Hunter checks the boards of the companies it watches, or only the boards a search lists, and scores every job you add.",
    );
    assert.doesNotMatch(root.textContent, /doesn't check job boards yet/);
    assert.notEqual(note.getAttribute("role"), "alert");
    assert.doesNotMatch(root.textContent, /Saved for later/);
  });

  it("lists saved searches before the collapsible New search", async () => {
    const root = await mount();
    const list = root.querySelector(".hunter-searches-list");
    const details = root.querySelector("details.hunter-searches-new");
    assert.ok(list && details);
    assert.match(details.querySelector("summary").textContent, /New search/);
    assert.ok(list.compareDocumentPosition(details) & document.defaultView.Node.DOCUMENT_POSITION_FOLLOWING);
    assert.equal(details.open, false, "folded while searches exist");
  });

  it("describes a row in words: workplace labels, salary, paused state and the last match as a date", async () => {
    const root = await mount([
      SEARCH(),
      { ...SEARCH(), id: "s2", name: "Paused one", paused_at: "2026-10-01T00:00:00Z", last_matched_at: null },
    ]);
    const text = row(root).textContent;
    assert.match(text, /On-site or Remote/);
    assert.doesNotMatch(text, /onsite/);
    assert.match(text, /Keywords: Spark, Kafka/);
    assert.match(text, /Excluding Perl/);
    assert.match(text, /From \$120,000/);
    assert.match(text, /Active/);
    assert.match(text, /Last matched .*2026/);
    const paused = root.querySelector('.hunter-search[data-search-id="s2"]').textContent;
    assert.match(paused, /Paused/);
    assert.match(paused, /Not matched yet/);
    const labels = [...root.querySelectorAll(".hunter-check-label")].map((node) => node.textContent);
    assert.ok(labels.includes("On-site") && !labels.includes("onsite"));
  });

  it("inline edit PATCHes only the changed fields; Cancel sends nothing and restores the row", async () => {
    const root = await mount();
    let form = await openEdit(root);
    assert.equal(form.querySelector('[name="name"]').value, "Data roles");
    assert.equal(form.querySelector('[name="keywords"]').value, "Spark, Kafka");
    click(byText(form, "button", "Cancel"));
    await settle();
    assert.equal(find("PATCH", "/api/hunter/searches/s1").length, 0);
    assert.ok(row(root).querySelector(".hunter-search-edit"), "the row is back");

    route("PATCH /api/hunter/searches/s1", ok(SEARCH()));
    form = await openEdit(root);
    form.querySelector('[name="name"]').value = "Data platform roles";
    form.querySelector('[name="paused"]').checked = true;
    submit(form);
    await settle();
    const patches = find("PATCH", "/api/hunter/searches/s1");
    assert.equal(patches.length, 1);
    assert.deepEqual(bodyOf(patches[0]), { name: "Data platform roles", paused: true });
  });

  it("sends max_new_per_day on create and patch, and clears it when blanked", async () => {
    const root = await mount();
    route("POST /api/hunter/searches", ok(SEARCH()));
    const create = root.querySelector("details.hunter-searches-new form");
    create.querySelector('[name="name"]').value = "Capped Search";
    create.querySelector('[name="max_new_per_day"]').value = "15";
    submit(create);
    await settle();
    const createdBody = bodyOf(find("POST", "/api/hunter/searches")[0]);
    assert.equal(createdBody.max_new_per_day, 15);

    route("PATCH /api/hunter/searches/s1", ok(SEARCH()));
    const form = await openEdit(root);
    form.querySelector('[name="max_new_per_day"]').value = "25";
    submit(form);
    await settle();
    const patchedBody = bodyOf(find("PATCH", "/api/hunter/searches/s1")[0]);
    assert.equal(patchedBody.max_new_per_day, 25);

    const root2 = await mount([{ ...SEARCH(), id: "s2", max_new_per_day: 20 }]);
    route("PATCH /api/hunter/searches/s2", ok(SEARCH()));
    click(root2.querySelector('.hunter-search[data-search-id="s2"] .hunter-search-edit'));
    await settle();
    const form2 = root2.querySelector('.hunter-search[data-search-id="s2"] form');
    form2.querySelector('[name="max_new_per_day"]').value = "";
    submit(form2);
    await settle();
    const clearedPatch = bodyOf(find("PATCH", "/api/hunter/searches/s2")[0]);
    assert.equal(clearedPatch.max_new_per_day, null);
  });

  it("sends the whole criteria object when one criterion changes", async () => {
    const root = await mount();
    route("PATCH /api/hunter/searches/s1", ok(SEARCH()));
    const form = await openEdit(root);
    form.querySelector('[name="keywords"]').value = "Spark, Flink";
    submit(form);
    await settle();
    const body = bodyOf(find("PATCH", "/api/hunter/searches/s1")[0]);
    assert.deepEqual(Object.keys(body), ["criteria"]);
    assert.deepEqual(body.criteria.keywords, ["Spark", "Flink"]);
    assert.deepEqual(body.criteria.workplace_types, ["remote", "onsite"]);
  });

  it("shows search_name_taken inline on the name field", async () => {
    const root = await mount();
    route("PATCH /api/hunter/searches/s1", fail(409, "search_name_taken"));
    const form = await openEdit(root);
    const name = form.querySelector('[name="name"]');
    name.value = "Taken";
    submit(form);
    await settle();
    assert.equal(name.getAttribute("aria-invalid"), "true");
    const error = document.getElementById(name.getAttribute("aria-describedby").split(" ")[0]);
    assert.equal(error.textContent, "Choose another name: a saved search already uses that one.");
    assert.equal(error.querySelector('[role="alert"]') !== null, true);
    assert.doesNotMatch(root.textContent, /search_name_taken/);
  });

  it("has no base-resume field in either form, and never sends one", async () => {
    const root = await mount();
    route("POST /api/hunter/searches", ok(SEARCH()));
    await openEdit(root);
    assert.equal(root.querySelectorAll('[name="master_document_id"]').length, 0);
    assert.doesNotMatch(root.textContent, /Base resume/);
    assert.equal(find("GET", "/api/hunter/documents").length, 0);

    const create = root.querySelector("details.hunter-searches-new form");
    create.querySelector('[name="name"]').value = "New one";
    submit(create);
    await settle();
    const body = bodyOf(find("POST", "/api/hunter/searches")[0]);
    assert.equal(body.name, "New one");
    assert.equal("master_document_id" in body, false);
    assert.equal("master_document_id" in body.criteria, false);
  });

  it("confirms before deleting", async () => {
    const root = await mount();
    route("DELETE /api/hunter/searches/s1", { ok: true, status: 204, json: async () => null });
    click(row(root).querySelector(".admin-btn--danger"));
    await settle();
    assert.equal(find("DELETE", "/api/hunter/searches/s1").length, 0);
    click(document.body.querySelector(".confirm-modal-confirm"));
    await settle();
    assert.equal(find("DELETE", "/api/hunter/searches/s1").length, 1);
  });
});

describe("Searches: boards, filters, polling status (R77, R79, R87)", () => {
  const BOARDED = () => ({
    ...SEARCH(),
    criteria: {
      ...SEARCH().criteria,
      boards: [
        { ats: "lever", token: "acme", region: "eu" },
        { ats: "ashby", token: "beta", region: "global" },
      ],
      hide_ghost: true,
      require_salary: false,
    },
  });
  const STATUS = (over = {}) => ({
    search_id: "s1",
    name: "Data roles",
    paused: false,
    boards: 2,
    last_polled_at: "2026-10-07T10:00:00Z",
    next_poll_at: "2026-10-07T16:00:00Z",
    last_error: null,
    found_last_24h: 3,
    found_today: 2,
    daily_cap: 10,
    last_matched_at: null,
    ...over,
  });
  async function mountWith(items, status) {
    if (status !== undefined) route("GET /api/hunter/discovery/status", status);
    return mount(items);
  }

  it("shows each search's polling status as chips in words, and the last error with what to do", async () => {
    const root = await mountWith([BOARDED()], ok({ items: [STATUS({ last_error: "board_http_error" })] }));
    const status = row(root).querySelector(".hunter-search-status");
    const text = status.textContent;
    assert.match(text, /2 boards/);
    assert.match(text, /Last checked /);
    assert.match(text, /Next check /);
    assert.match(text, /3 found in the last 24 hours/);
    assert.match(text, /2 of 10 today/);
    assert.match(text, /A board refused the request/);
    assert.match(text, /Check the board's type and token in Edit/);
    assert.doesNotMatch(text, /board_http_error/);
  });

  it("labels every discovery error code", async () => {
    const { DISCOVERY_ERRORS } = await import("../js/hunter/hunter-labels.js");
    for (const code of ["board_disabled", "board_http_error", "board_unreachable"]) {
      assert.ok(DISCOVERY_ERRORS[code].label && DISCOVERY_ERRORS[code].help, code);
    }
  });

  it('shows "N today" when uncapped and "N of M today" when capped', async () => {
    const root = await mountWith([BOARDED()], ok({ items: [STATUS({ found_today: 5, daily_cap: null })] }));
    const status = row(root).querySelector(".hunter-search-status");
    assert.match(status.textContent, /5 today/);
    assert.doesNotMatch(status.textContent, /5 of/);
  });

  it('says a "listed" search with no boards only scores added jobs, and opens its editor at the boards, Advanced unfolded (R30)', async () => {
    const listed = { ...SEARCH(), criteria: { ...SEARCH().criteria, scope: "listed" } };
    const root = await mountWith(
      [listed],
      ok({ items: [STATUS({ boards: 0, last_polled_at: null, next_poll_at: null, found_last_24h: 0 })] }),
    );
    assert.match(row(root).textContent, /No job boards: Hunter only scores the jobs you add/);
    assert.equal(byText(row(root), "button", "Poll now"), undefined, "nothing to poll");
    click(byText(row(root), "button", "Add a job board"));
    await settle();
    const form = row(root).querySelector("form");
    assert.ok(form, "the editor opened");
    const advanced = form.querySelector("details.hunter-search-advanced");
    assert.equal(advanced.open, true, "Advanced is unfolded so the focus is visible");
    assert.ok(advanced.contains(document.activeElement));
    assert.equal(document.activeElement, form.querySelector(".hunter-board-add"));
  });

  it('never calls a "known" search with no listed boards board-less (R30)', async () => {
    const root = await mountWith(
      [SEARCH()],
      ok({ items: [STATUS({ boards: 0, last_polled_at: null, next_poll_at: null, found_last_24h: 0 })] }),
    );
    const text = row(root).querySelector(".hunter-search-status").textContent;
    assert.doesNotMatch(text, /No job boards/);
    assert.match(text, /Companies Hunter watches/);
    assert.doesNotMatch(text, /Not checked yet/, "the check times are the listed boards' only");
    assert.doesNotMatch(text, /\d boards?\b/);
  });

  it("keeps the searches when the status request fails", async () => {
    const root = await mountWith([BOARDED()], fail(500));
    assert.match(row(root).textContent, /2 boards/);
    assert.match(row(root).textContent, /Polling status unavailable/);
    assert.equal(root.querySelector('[role="alert"]'), null);
    assert.match(root.querySelector(".hunter-watched-card").textContent, /Could not load the companies Hunter watches/);
  });

  it("polls now under busy(), says when the next check is, and words a 429", async () => {
    route("POST /api/hunter/searches/s1/poll-now", [
      {
        ok: true,
        status: 202,
        json: async () => ({ search_id: "s1", boards: 2, next_poll_at: "2026-10-07T12:05:00Z" }),
      },
      fail(429, "poll_too_soon"),
    ]);
    const root = await mountWith([BOARDED()], ok({ items: [STATUS()] }));
    const poll = byText(row(root), "button", "Poll now");
    assert.equal(poll.getAttribute("aria-label"), "Poll Data roles now");
    click(poll);
    assert.equal(poll.getAttribute("aria-busy"), "true");
    await settle();
    assert.equal(find("POST", "/api/hunter/searches/s1/poll-now").length, 1);
    assert.equal(poll.getAttribute("aria-busy"), null);
    assert.match(row(root).querySelector(".hunter-msg--ok").textContent, /checks “Data roles” next at /);
    assert.match(document.getElementById("hunter-status").textContent, /next at/);

    click(poll);
    await settle();
    assert.match(row(root).querySelector('[role="alert"]').textContent, /Try again in 10 minutes/);
  });

  it("edits boards: region only for Greenhouse and Lever, add and remove rows, and sends them in criteria", async () => {
    const root = await mountWith([BOARDED()], ok({ items: [STATUS()] }));
    route("PATCH /api/hunter/searches/s1", ok(BOARDED()));
    const form = await openEdit(root);
    const rows = () => [...form.querySelectorAll(".hunter-board-row")];
    assert.equal(rows().length, 2);
    assert.deepEqual(
      rows().map((node) => node.querySelector("legend").textContent),
      ["Board 1", "Board 2"],
    );
    const regionOf = (node) => node.querySelector('[name="board_region"]').closest(".hunter-field");
    assert.equal(regionOf(rows()[0]).hidden, false);
    assert.equal(rows()[0].querySelector('[name="board_region"]').value, "eu");
    assert.equal(regionOf(rows()[1]).hidden, true, "Ashby has no region");
    for (const control of form.querySelectorAll(".hunter-board-row select, .hunter-board-row input")) {
      assert.ok(document.querySelector(`label[for="${control.id}"]`), control.name);
    }

    // Unchanged boards send nothing.
    submit(form);
    await settle();
    assert.equal(find("PATCH", "/api/hunter/searches/s1").length, 0);

    const again = await openEdit(root);
    click(byText(again, "button", "Add a job board"));
    const added = [...again.querySelectorAll(".hunter-board-row")][2];
    // The new row's visible select trigger, not its hidden native <select> (20261122-U2).
    assert.equal(
      document.activeElement,
      added.querySelector('[name="board_ats"]').closest(".hunter-select-wrap").querySelector(".hunter-select-trigger"),
    );
    added.querySelector('[name="board_ats"]').value = "lever";
    added.querySelector('[name="board_ats"]').dispatchEvent(new window.Event("change"));
    added.querySelector('[name="board_token"]').value = "gamma";
    click([...again.querySelectorAll(".hunter-board-row")][1].querySelector("button"));
    assert.deepEqual(
      [...again.querySelectorAll(".hunter-board-row legend")].map((node) => node.textContent),
      ["Board 1", "Board 2"],
    );
    submit(again);
    await settle();
    const body = bodyOf(find("PATCH", "/api/hunter/searches/s1")[0]);
    assert.deepEqual(Object.keys(body), ["criteria"]);
    assert.deepEqual(body.criteria.boards, [
      { ats: "lever", token: "acme", region: "eu" },
      { ats: "lever", token: "gamma", region: "global" },
    ]);
  });

  it("checks a token against the server's pattern before sending, with a clear message", async () => {
    const root = await mountWith([SEARCH()], ok({ items: [] }));
    route("POST /api/hunter/searches", ok(SEARCH()));
    const create = root.querySelector("details.hunter-searches-new form");
    create.querySelector('[name="name"]').value = "Boards";
    click(byText(create, "button", "Add a job board"));
    const token = create.querySelector('[name="board_token"]');
    token.value = "-acme/jobs";
    submit(create);
    await settle();
    assert.equal(find("POST", "/api/hunter/searches").length, 0);
    assert.equal(token.getAttribute("aria-invalid"), "true");
    assert.equal(document.activeElement, token);
    assert.match(
      create.querySelector('.hunter-boards [role="alert"]').textContent,
      /Board 1: A token uses only letters, digits, - and _/,
    );

    token.value = "";
    submit(create);
    await settle();
    assert.match(
      create.querySelector('.hunter-boards [role="alert"]').textContent,
      /Enter the board's token, or remove the row/,
    );

    token.value = "acme-corp_1";
    submit(create);
    await settle();
    const body = bodyOf(find("POST", "/api/hunter/searches")[0]);
    assert.deepEqual(body.criteria.boards, [{ ats: "greenhouse", token: "acme-corp_1", region: "global" }]);
    assert.equal(token.hasAttribute("aria-invalid"), false);
  });

  it("caps the editor at 50 boards and says so", async () => {
    const many = {
      ...SEARCH(),
      criteria: {
        ...SEARCH().criteria,
        boards: Array.from({ length: 50 }, (_, i) => ({ ats: "ashby", token: `co${i}`, region: "global" })),
      },
    };
    const root = await mountWith([many], ok({ items: [] }));
    const form = await openEdit(root);
    const add = byText(form, "button", "Add a job board");
    assert.equal(add.disabled, true);
    assert.match(form.querySelector(".hunter-boards").textContent, /At most 50 boards/);
  });

  it('offers min salary, "only jobs with a pay range" and "hide ghost jobs" with help, and sends them', async () => {
    const root = await mountWith([SEARCH()], ok({ items: [] }));
    route("POST /api/hunter/searches", ok(SEARCH()));
    const create = root.querySelector("details.hunter-searches-new form");
    const ghost = create.querySelector('[name="hide_ghost"]');
    const pay = create.querySelector('[name="require_salary"]');
    assert.equal(ghost.checked, true, "on by default");
    assert.equal(pay.checked, false);
    assert.equal(
      document.querySelector(`label[for="${ghost.id}"]`).textContent,
      "Hide jobs that look like they are not really open",
    );
    assert.ok(document.getElementById(ghost.getAttribute("aria-describedby")).textContent.length > 10);
    create.querySelector('[name="name"]').value = "Paid only";
    create.querySelector('[name="min_salary"]').value = "90000";
    create.querySelector('[name="salary_currency"]').value = "eur";
    pay.checked = true;
    ghost.checked = false;
    submit(create);
    await settle();
    const { criteria } = bodyOf(find("POST", "/api/hunter/searches")[0]);
    assert.equal(criteria.min_salary, 90000);
    assert.equal(criteria.salary_currency, "EUR");
    assert.equal(criteria.require_salary, true);
    assert.equal(criteria.hide_ghost, false);
    assert.deepEqual(criteria.boards, []);
  });
});

/* R118, R125 (Revision 4): the sponsor filter, sent with the rest of
   `criteria`, with a note while no sponsor data is loaded. */
describe("Hunter Searches sponsor filter (R118, R125)", () => {
  it('offers "Only employers with an H-1B sponsorship record" with help, and sends require_sponsor', async () => {
    route("GET /api/hunter/sponsors/status", ok({ data_loaded: true, imports: [] }));
    const root = await mount([SEARCH()]);
    route("POST /api/hunter/searches", ok(SEARCH()));
    const create = root.querySelector("details.hunter-searches-new form");
    const box = create.querySelector('[name="require_sponsor"]');
    assert.equal(box.checked, false, "off by default");
    assert.equal(
      document.querySelector(`label[for="${box.id}"]`).textContent,
      "Only employers with an H-1B sponsorship record",
    );
    assert.match(document.getElementById(box.getAttribute("aria-describedby")).textContent, /USCIS and DOL/);
    assert.equal(create.querySelector(".hunter-sponsor-empty"), null, "no note while data is loaded");
    create.querySelector('[name="name"]').value = "Sponsors";
    box.checked = true;
    submit(create);
    await settle();
    assert.equal(bodyOf(find("POST", "/api/hunter/searches")[0]).criteria.require_sponsor, true);
  });

  it("says the filter does nothing yet when no sponsor data is loaded, and describes a search that uses it", async () => {
    route("GET /api/hunter/sponsors/status", ok({ data_loaded: false, imports: [] }));
    const root = await mount([{ ...SEARCH(), criteria: { ...SEARCH().criteria, require_sponsor: true } }]);
    assert.match(row(root).textContent, /H-1B sponsors only/);
    const form = await openEdit(root);
    const box = form.querySelector('[name="require_sponsor"]');
    assert.equal(box.checked, true);
    const note = form.querySelector(".hunter-sponsor-empty");
    assert.match(note.textContent, /No sponsor data is loaded on this server yet/);
    assert.ok(box.getAttribute("aria-describedby").split(" ").includes(note.id));
  });
});

describe("Searches add pattern and note (R21, R22)", () => {
  it('keeps New search closed with no searches, and the empty state\'s "Add a search" opens it at the name', async () => {
    const root = await mount([]);
    const details = root.querySelector("details.hunter-searches-new");
    assert.equal(details.open, false, "closed by default");
    assert.equal(
      details.previousElementSibling.querySelector(".admin-card-title").textContent.trim(),
      "Saved searches",
    );
    click(byText(root, "button", "Add a search"));
    assert.equal(details.open, true);
    assert.equal(document.activeElement, details.querySelector("form input, form select, form textarea"));
  });

  it("renders the note, with its Dismiss, when storage throws, and a dismissal still hides it", async () => {
    const proto = Object.getPrototypeOf(localStorage);
    const { getItem, setItem } = proto;
    // Only the notes key throws: the auth token still reads, as a blocked
    // partition would not let the page load at all.
    proto.getItem = function (key) {
      if (key === "hunter.notes.dismissed") throw new Error("blocked");
      return getItem.call(this, key);
    };
    proto.setItem = function (key, value) {
      if (key === "hunter.notes.dismissed") throw new Error("blocked");
      return setItem.call(this, key, value);
    };
    try {
      const root = await mount();
      const note = root.querySelector(".hunter-searches-note");
      assert.equal(note.hidden, false);
      assert.equal(
        note.querySelector(".hunter-note-text").textContent,
        "Searches describe the jobs you want. Hunter checks the boards of the companies it watches, or only the boards a search lists, and scores every job you add.",
      );
      click(note.querySelector('[aria-label="Hide this note"]'));
      assert.equal(note.hidden, true);
    } finally {
      proto.getItem = getItem;
      proto.setItem = setItem;
    }
  });
});

/* Spec 2026-10-28, R30: "Where to look" (criteria.scope), the boards editor
   folded into "Advanced: specific boards", and "Companies Hunter watches"
   with a mute switch per board and "Add a company by link". */
describe("Searches: where to look and the companies Hunter watches (R30)", () => {
  const KNOWN = () => [
    {
      id: "b1",
      ats: "greenhouse",
      token: "acme",
      site: null,
      company_name: "Acme <img src=x onerror=alert(1)>",
      origin: "manual",
      muted: false,
    },
    {
      id: "b2",
      ats: "workday",
      token: "globex",
      site: "External",
      company_name: null,
      origin: "harvested",
      muted: true,
    },
  ];
  async function mountKnown(items, known = KNOWN()) {
    route("GET /api/hunter/discovery/status", ok({ items: [], known_boards: known }));
    return mount(items);
  }
  const watched = (root) => [...root.querySelectorAll(".hunter-watched-list .hunter-watched")];
  const scopeOf = (form) => form.querySelector('select[name="scope"]');
  const setScope = (form, value) => {
    scopeOf(form).value = value;
    scopeOf(form).dispatchEvent(new window.Event("change"));
  };

  it('defaults a new search to "Companies Hunter watches", folds the boards into a closed Advanced, and sends scope', async () => {
    const root = await mountKnown([SEARCH()]);
    route("POST /api/hunter/searches", ok(SEARCH()));
    const create = root.querySelector("details.hunter-searches-new form");
    const scope = scopeOf(create);
    assert.ok(scope.classList.contains("sr-only"), "the combobox, not a bare select");
    assert.equal(scope.value, "known");
    assert.deepEqual(
      [...scope.options].map((option) => option.textContent),
      [
        "Only the boards listed below",
        "Companies Hunter watches (recommended)",
        "Companies Hunter watches and the board directory",
      ],
    );
    assert.equal(document.querySelector(`label[for="${scope.id}"]`).textContent, "Where to look");
    const advanced = create.querySelector("details.hunter-search-advanced");
    assert.equal(advanced.querySelector("summary").textContent, "Advanced: specific boards");
    assert.equal(advanced.open, false, "collapsed for a new search");
    assert.ok(advanced.querySelector(".hunter-boards"), "the boards editor lives inside it");

    create.querySelector('[name="name"]').value = "Watched only";
    submit(create);
    await settle();
    assert.equal(bodyOf(find("POST", "/api/hunter/searches")[0]).criteria.scope, "known");
  });

  it('unfolds Advanced when "Only the boards listed" is chosen, and sends that scope', async () => {
    const root = await mountKnown([SEARCH()]);
    route("POST /api/hunter/searches", ok(SEARCH()));
    const create = root.querySelector("details.hunter-searches-new form");
    setScope(create, "listed");
    assert.equal(create.querySelector("details.hunter-search-advanced").open, true);
    create.querySelector('[name="name"]').value = "Listed";
    submit(create);
    await settle();
    assert.equal(bodyOf(find("POST", "/api/hunter/searches")[0]).criteria.scope, "listed");
  });

  it("reads a stored scope (absent: listed with boards, else known), and PATCHes an edit that only changes scope", async () => {
    const boarded = {
      ...SEARCH(),
      criteria: { ...SEARCH().criteria, boards: [{ ats: "ashby", token: "beta", region: "global" }] },
    };
    let root = await mountKnown([boarded]);
    let form = await openEdit(root);
    assert.equal(scopeOf(form).value, "listed");
    assert.equal(form.querySelector("details.hunter-search-advanced").open, true, "open when the search lists boards");

    root = await mountKnown([{ ...SEARCH(), criteria: { ...SEARCH().criteria, scope: "all" } }]);
    form = await openEdit(root);
    assert.equal(scopeOf(form).value, "all");

    root = await mountKnown([SEARCH()]);
    route("PATCH /api/hunter/searches/s1", ok(SEARCH()));
    form = await openEdit(root);
    assert.equal(scopeOf(form).value, "known");
    assert.equal(form.querySelector("details.hunter-search-advanced").open, false);
    submit(form);
    await settle();
    assert.equal(find("PATCH", "/api/hunter/searches/s1").length, 0, "the default scope is not a change");

    form = await openEdit(root);
    setScope(form, "all");
    submit(form);
    await settle();
    const body = bodyOf(find("PATCH", "/api/hunter/searches/s1")[0]);
    assert.deepEqual(Object.keys(body), ["criteria"]);
    assert.equal(body.criteria.scope, "all");
  });

  it("lists the companies Hunter watches: name (else token), vendor and origin in words, server text as text", async () => {
    const root = await mountKnown([SEARCH()]);
    const card = root.querySelector(".hunter-watched-card");
    assert.equal(card.querySelector(".admin-card-title").textContent.trim(), "Companies Hunter watches");
    assert.equal(card.querySelector(".admin-card-meta").textContent, "2");
    const rows = watched(root);
    assert.deepEqual(
      rows.map((node) => node.dataset.boardId),
      ["b1", "b2"],
    );
    assert.equal(rows[0].querySelector(".hunter-list-title").textContent, "Acme <img src=x onerror=alert(1)>");
    assert.equal(card.querySelector("img"), null, "never parsed as markup");
    assert.match(rows[0].textContent, /Greenhouse/);
    assert.match(rows[0].textContent, /Added by you/);
    assert.equal(rows[1].querySelector(".hunter-list-title").textContent, "globex");
    assert.match(rows[1].textContent, /Workday/);
    assert.match(rows[1].textContent, /From a job you saw/);
    assert.doesNotMatch(card.textContent, /harvested|manual/);
    const switches = rows.map((node) => node.querySelector('input[role="switch"]'));
    assert.deepEqual(
      switches.map((box) => box.checked),
      [false, true],
    );
    assert.equal(switches[1].getAttribute("aria-label"), "Mute globex");
    assert.equal(document.querySelector(`label[for="${switches[1].id}"]`).textContent, "Mute");
    assert.ok(switches[0].closest(".hunter-check"), "the 44px check row");
  });

  it("says when no company is watched yet", async () => {
    const root = await mountKnown([SEARCH()], []);
    const card = root.querySelector(".hunter-watched-card");
    assert.equal(watched(root).length, 0);
    assert.match(card.textContent, /No companies yet/);
    assert.equal(card.querySelector(".admin-card-meta").textContent, "0");
  });

  it("mutes through PATCH /hunter/boards/{id}, and flips the switch back with the error when that fails", async () => {
    route("PATCH /api/hunter/boards/b1", [ok({ ...KNOWN()[0], muted: true }), fail(404)]);
    const root = await mountKnown([SEARCH()]);
    const box = watched(root)[0].querySelector('input[role="switch"]');
    click(box);
    assert.equal(box.checked, true);
    await settle();
    const patches = find("PATCH", "/api/hunter/boards/b1");
    assert.equal(patches.length, 1);
    assert.deepEqual(bodyOf(patches[0]), { muted: true });
    assert.equal(box.checked, true);
    assert.match(document.getElementById("hunter-status").textContent, /Muted “Acme/);

    click(box);
    assert.equal(box.checked, false);
    await settle();
    assert.deepEqual(bodyOf(find("PATCH", "/api/hunter/boards/b1")[1]), { muted: false });
    assert.equal(box.checked, true, "reverted");
    assert.match(watched(root)[0].querySelector('[role="alert"]').textContent, /Not found/);
  });

  it("adds a company by link under busy(): puts it on top, replaces a row with the same id, and clears the field", async () => {
    const added = {
      id: "b3",
      ats: "lever",
      token: "initech",
      site: null,
      company_name: "Initech",
      origin: "manual",
      muted: false,
    };
    route("POST /api/hunter/boards", [ok(added), ok({ ...KNOWN()[1], muted: false, origin: "manual" })]);
    const root = await mountKnown([SEARCH()]);
    const form = root.querySelector(".hunter-watched-add");
    const url = form.querySelector('[name="board_url"]');
    const add = byText(form, "button", "Add company");
    assert.equal(document.querySelector(`label[for="${url.id}"]`).textContent, "Add a company by link");
    url.value = "https://jobs.lever.co/initech";
    submit(form);
    assert.equal(add.getAttribute("aria-busy"), "true");
    assert.equal(add.getAttribute("aria-disabled"), "true");
    await settle();
    assert.deepEqual(bodyOf(find("POST", "/api/hunter/boards")[0]), { url: "https://jobs.lever.co/initech" });
    assert.equal(add.getAttribute("aria-busy"), null);
    assert.deepEqual(
      watched(root).map((node) => node.dataset.boardId),
      ["b3", "b1", "b2"],
    );
    assert.equal(url.value, "");
    assert.equal(root.querySelector(".hunter-watched-card .admin-card-meta").textContent, "3");

    url.value = "https://globex.wd5.myworkdayjobs.com/External";
    submit(form);
    await settle();
    assert.deepEqual(
      watched(root).map((node) => node.dataset.boardId),
      ["b2", "b3", "b1"],
      "replaced, not doubled",
    );
    assert.equal(
      watched(root)[0].querySelector('input[role="switch"]').checked,
      false,
      "a board followed again comes back unmuted",
    );
  });

  it("sends nothing for an empty link, and words unknown_board, boards_limit and too_many_boards", async () => {
    const { MESSAGES } = await import("../js/hunter/hunter-api.js");
    route("POST /api/hunter/boards", [
      fail(422, "unknown_board"),
      fail(422, "boards_limit"),
      fail(429, "too_many_boards"),
    ]);
    const root = await mountKnown([SEARCH()]);
    const form = root.querySelector(".hunter-watched-add");
    const url = form.querySelector('[name="board_url"]');
    submit(form);
    await settle();
    assert.equal(find("POST", "/api/hunter/boards").length, 0);
    assert.equal(url.getAttribute("aria-invalid"), "true");

    url.value = "https://example.com/careers";
    for (const code of ["unknown_board", "boards_limit", "too_many_boards"]) {
      submit(form);
      await settle();
      assert.equal(form.querySelector('[role="alert"]').textContent, MESSAGES[code], code);
    }
    assert.equal(find("POST", "/api/hunter/boards").length, 3);
    assert.deepEqual(
      watched(root).map((node) => node.dataset.boardId),
      ["b1", "b2"],
      "the list is unchanged",
    );
    assert.doesNotMatch(root.textContent, /unknown_board|boards_limit|too_many_boards/);
  });
});

/* Phase D (R33 of .claude/specs/2026-10-28-hunter-employer-match.md): the paid
   job search's switch, offered only while the server has it on. */
describe("Hunter Searches job search switch (R33)", () => {
  const status = (searchApi) =>
    route("GET /api/hunter/discovery/status", ok({ items: [], known_boards: [], search_api: searchApi }));

  it('offers "Also look for this search on job sites once a day" while the server has it on, and sends it', async () => {
    status({ enabled: true, calls_today: 0, cap: 20 });
    const root = await mount([SEARCH()]);
    route("POST /api/hunter/searches", ok(SEARCH()));
    const create = root.querySelector("details.hunter-searches-new form");
    const box = create.querySelector('[name="use_search_api"]');
    assert.equal(box.checked, false, "off by default");
    assert.equal(
      document.querySelector(`label[for="${box.id}"]`).textContent,
      "Also look for this search on job sites once a day",
    );
    assert.match(document.getElementById(box.getAttribute("aria-describedby")).textContent, /employer's own site/);
    assert.equal(create.querySelector(".hunter-search-api-off"), null, "no note while it is on");
    create.querySelector('[name="name"]').value = "Everywhere";
    box.checked = true;
    submit(create);
    await settle();
    assert.equal(bodyOf(find("POST", "/api/hunter/searches")[0]).criteria.use_search_api, true);
  });

  it("offers nothing while the server has it off, or the status failed", async () => {
    status({ enabled: false, calls_today: 0, cap: 0 });
    let root = await mount([SEARCH()]);
    assert.equal(root.querySelector('[name="use_search_api"]'), null);
    route("GET /api/hunter/discovery/status", fail(500, "internal_error"));
    root = await mount([SEARCH()]);
    assert.equal(root.querySelector('[name="use_search_api"]'), null);
  });

  it("keeps the switch on a search that uses it, says it does nothing while off, and an edit keeps it", async () => {
    status({ enabled: false, calls_today: 0, cap: 0 });
    const using = { ...SEARCH(), criteria: { ...SEARCH().criteria, use_search_api: true } };
    const root = await mount([using]);
    assert.match(row(root).textContent, /Also on job sites/);
    route("PATCH /api/hunter/searches/s1", ok(using));
    const form = await openEdit(root);
    const box = form.querySelector('[name="use_search_api"]');
    assert.equal(box.checked, true);
    const note = form.querySelector(".hunter-search-api-off");
    assert.match(note.textContent, /switched off on this server/);
    assert.ok(box.getAttribute("aria-describedby").split(" ").includes(note.id));
    form.querySelector('[name="roles"]').value = "Data engineer, Analytics engineer";
    submit(form);
    await settle();
    assert.equal(bodyOf(find("PATCH", "/api/hunter/searches/s1")[0]).criteria.use_search_api, true);
  });
});
