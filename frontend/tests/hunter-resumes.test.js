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
} from "./hunter-test-helpers.js";

/* R31, R32 (.claude/specs/2026-10-03-hunter.md, Revision 2): the Resumes tab,
   driven against a stubbed fetch. Shared setup is in hunter-test-helpers.js. */

useHunterDom();

let createResumes;
before(async () => {
  ({ createResumes } = await import("../js/hunter/hunter-resumes.js"));
});

const doc = (fields) => ({
  label: null,
  parent_id: null,
  mime: "application/pdf",
  size_bytes: 2048,
  sha256: "x",
  rewrite_level: null,
  active: false,
  active_since: null,
  archived_at: null,
  locked_at: null,
  parsed: true,
  created_at: "2026-09-01T10:00:00Z",
  application: null,
  state: null,
  tailored_count: 0,
  deletable: true,
  delete_blocked: null,
  ...fields,
});

const docs = () => ({
  items: [
    doc({
      id: "d1",
      kind: "master_resume",
      label: "Data",
      filename: "data.pdf",
      active: true,
      tailored_count: 2,
      deletable: false,
      delete_blocked: "has_kept_copies",
    }),
    doc({
      id: "t1",
      kind: "tailored_resume",
      parent_id: "d1",
      filename: "data-acme.pdf",
      rewrite_level: 2,
      state: "draft",
      application: { id: "app1", title: "Data Eng", company: "Acme", status: "ready_for_review" },
    }),
    doc({
      id: "t2",
      kind: "tailored_resume",
      parent_id: "d1",
      filename: "data-globex.pdf",
      rewrite_level: 1,
      state: "sent",
      locked_at: "2026-09-02T10:00:00Z",
      application: { id: "app2", title: "Platform Eng", company: "Globex", status: "submitted" },
      deletable: false,
      delete_blocked: "kept_as_record",
    }),
    doc({ id: "d2", kind: "master_resume", filename: "ml.pdf", size_bytes: 4096, tailored_count: 1 }),
    doc({
      id: "t3",
      kind: "tailored_resume",
      parent_id: "d2",
      filename: "ml-initech.pdf",
      rewrite_level: 3,
      state: "approved",
      application: null,
    }),
    doc({
      id: "t9",
      kind: "tailored_resume",
      parent_id: "gone",
      filename: "orphan.pdf",
      state: "draft",
      application: { id: "app9", title: "Analyst", company: "Umbrella", status: "queued" },
    }),
    doc({ id: "c1", kind: "cover_letter", parent_id: "d2", filename: "cover.pdf", state: null, application: null }),
  ],
});

/** Renders the tab and returns its root and a log of ctx calls. */
async function mount(list = docs()) {
  route("GET /api/hunter/documents", ok(list));
  const log = { invalidated: [], opened: [] };
  const root = container();
  const tab = createResumes(root, {
    invalidate: (id) => log.invalidated.push(id),
    openApplication: (id) => log.opened.push(id),
  });
  await tab.load();
  const card = (id) => root.querySelector(`.hunter-resume-card[data-id="${id}"]`);
  return { root, tab, log, card };
}

describe("resumes", () => {
  it("lists cards, activates, renames, deletes, downloads and uploads", async () => {
    route("POST /api/hunter/documents/d2/activate", ok({}));
    route("PATCH /api/hunter/documents/d2", ok({ id: "d2", label: "Machine Learning" }));
    route("DELETE /api/hunter/documents/d2", ok(null));
    route("GET /api/hunter/documents/d1/file", ok("%PDF"));
    route("POST /api/hunter/documents", ok({}));
    const created = [];
    const originalCreate = URL.createObjectURL;
    URL.createObjectURL = (blob) => {
      created.push(blob);
      return "blob:test";
    };
    try {
      const { root, log, card } = await mount();
      const cards = root.querySelectorAll(".hunter-resume-card");
      assert.equal(cards.length, 2);
      assert.match(cards[0].textContent, /Default/);
      assert.match(cards[0].textContent, /2 tailored copies/);
      assert.match(cards[1].textContent, /1 tailored copy(?!ies)/);
      // Only the inactive resume offers Make default.
      assert.equal(cards[0].querySelector('[aria-label^="Make"]'), null);

      click(card("d2").querySelector('[aria-label="Make default: ml.pdf"]'));
      await settle();
      assert.equal(find("POST", "/api/hunter/documents/d2/activate").length, 1);
      assert.deepEqual(log.invalidated, ["pipeline"]);
      assert.equal(find("GET", "/api/hunter/documents").length, 2, "the list reloads after activate");
      assert.match(document.getElementById("hunter-status").textContent, /ml\.pdf is now your default resume/);

      click(card("d2").querySelector('[aria-label="Rename ml.pdf"]'));
      const renameForm = card("d2").querySelector(".hunter-rename-slot form");
      renameForm.querySelector('input[name="label"]').value = "Machine Learning";
      submit(renameForm);
      await settle();
      assert.equal(find("PATCH", "/api/hunter/documents/d2").length, 1);

      click(card("d2").querySelector('[aria-label="Delete ml.pdf"]'));
      click(document.body.querySelector(".confirm-modal-confirm"));
      await settle();
      assert.equal(find("DELETE", "/api/hunter/documents/d2").length, 1);

      click(root.querySelector('[aria-label="Download Data"]'));
      await settle();
      assert.equal(find("GET", "/api/hunter/documents/d1/file").length, 1);
      assert.equal(created.length, 1);

      const form = root.querySelector("#hunter-upload-form");
      assert.equal(form.querySelector('input[name="label"]').getAttribute("maxlength"), "120");
      const fileInput = form.querySelector('input[type="file"]');
      assert.match(fileInput.getAttribute("accept"), /\.PDF/);
      assert.match(fileInput.getAttribute("accept"), /application\/octet-stream/);
      Object.defineProperty(fileInput, "files", {
        value: [new File(["resume"], "new.pdf", { type: "application/pdf" })],
      });
      form.querySelector('input[name="label"]').value = "Platform";
      submit(form);
      await settle();
      const upload = find("POST", "/api/hunter/documents")[0];
      assert.ok(upload.init.body instanceof FormData);
      assert.equal(upload.init.body.get("file").name, "new.pdf");
      assert.equal(upload.init.body.get("label"), "Platform");
      assert.equal(upload.init.body.get("activate"), "true");
      assert.equal(upload.init.headers?.["Content-Type"], undefined, "the browser sets the multipart boundary");
      assert.equal(find("GET", "/api/hunter/documents").length, 5, "every change reloads the list");
      assert.deepEqual(log.invalidated, ["pipeline", "pipeline", "pipeline", "pipeline"]);
    } finally {
      URL.createObjectURL = originalCreate;
    }
  });

  it("shows the Default chip on the active base resume only", async () => {
    const { root, card } = await mount();
    const chips = [...root.querySelectorAll(".admin-badge")].filter((node) => node.textContent.trim() === "Default");
    assert.equal(chips.length, 1);
    assert.ok(card("d1").contains(chips[0]));
    assert.doesNotMatch(root.textContent, /Used for tailoring/);
    assert.equal(root.querySelector(".hunter-msg--warn"), null, "no notice while a default exists");
  });

  it("offers Make default on the others and posts to activate", async () => {
    route("POST /api/hunter/documents/d2/activate", ok({}));
    const { card } = await mount();
    assert.equal(card("d1").querySelector(".hunter-make-default"), null);
    const make = card("d2").querySelector(".hunter-make-default");
    assert.match(make.textContent, /Make default/);
    click(make);
    await settle();
    const [call] = find("POST", "/api/hunter/documents/d2/activate");
    assert.ok(call);
  });

  it("renames inline: a labelled field, PATCH {label}, Escape cancels, a 409 shows inline", async () => {
    route("PATCH /api/hunter/documents/d2", [fail(409, "not_a_master"), ok({ id: "d2", label: "ML" })]);
    const { root, card, log } = await mount();
    const toggle = card("d2").querySelector(".hunter-rename-toggle");
    assert.equal(toggle.getAttribute("aria-expanded"), "false");

    click(toggle);
    let form = card("d2").querySelector(".hunter-rename-form");
    const box = form.querySelector('input[name="label"]');
    assert.equal(box.getAttribute("maxlength"), "120");
    const labelEl = root.querySelector(`label[for="${box.id}"]`);
    assert.ok(labelEl, "a real <label for>");
    assert.match(labelEl.textContent, /New name for ml\.pdf/);
    assert.equal(toggle.getAttribute("aria-expanded"), "true");

    box.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    assert.equal(card("d2").querySelector(".hunter-rename-form"), null, "Escape closes the form");
    assert.equal(toggle.getAttribute("aria-expanded"), "false");
    assert.equal(document.activeElement, toggle);
    assert.equal(find("PATCH", "/api/hunter/documents/d2").length, 0);

    click(toggle);
    form = card("d2").querySelector(".hunter-rename-form");
    form.querySelector('input[name="label"]').value = "  ML  ";
    submit(form);
    await settle();
    const [first] = find("PATCH", "/api/hunter/documents/d2");
    assert.deepEqual(bodyOf(first), { label: "ML" });
    const alert = form.querySelector('[role="alert"]');
    assert.equal(alert?.textContent, "Only a base resume can be renamed or made the default.");
    assert.equal(document.getElementById("hunter-status").textContent.includes("Only a base"), false);
    assert.deepEqual(log.invalidated, []);

    submit(form);
    await settle();
    assert.equal(find("PATCH", "/api/hunter/documents/d2").length, 2);
    assert.deepEqual(log.invalidated, ["pipeline"]);
    assert.equal(find("GET", "/api/hunter/documents").length, 2);
  });

  it("deletes a base resume after a confirm that names its drafts; a cancel sends nothing", async () => {
    const list = docs();
    list.items.push(
      doc({
        id: "t4",
        kind: "tailored_resume",
        parent_id: "d2",
        filename: "ml-2.pdf",
        state: "draft",
        application: { id: "app4", title: "ML Eng", company: "Hooli", status: "needs_input" },
      }),
    );
    route("DELETE /api/hunter/documents/d2", ok(null));
    const { card, log } = await mount(list);

    click(card("d2").querySelector('[aria-label="Delete ml.pdf"]'));
    const body = document.querySelector(".confirm-modal-body").textContent;
    assert.match(body, /1 draft tailored copy is deleted with it/);
    assert.match(body, /ML Eng · Hooli/, "the draft is named by its job");
    click(document.body.querySelector(".confirm-modal-cancel"));
    await settle();
    assert.equal(find("DELETE", "/api/hunter/documents/d2").length, 0);

    click(card("d2").querySelector('[aria-label="Delete ml.pdf"]'));
    click(document.body.querySelector(".confirm-modal-confirm"));
    await settle();
    assert.equal(find("DELETE", "/api/hunter/documents/d2").length, 1);
    assert.equal(find("GET", "/api/hunter/documents").length, 2, "the list reloads");
    assert.deepEqual(log.invalidated, ["pipeline"]);
  });

  it("shows why a base resume cannot be deleted, in place of the button", async () => {
    const { card } = await mount();
    assert.equal(card("d1").querySelector('[aria-label="Delete Data"]'), null);
    assert.equal(
      card("d1").querySelector(".hunter-delete-blocked").textContent,
      "Its tailored copies are kept as records",
    );
  });

  it("groups copies under their base resume, with state chips, drafts-only Delete and Open job", async () => {
    route("DELETE /api/hunter/documents/t1", ok(null));
    const { root, card, log } = await mount();
    const group = card("d1").querySelector("details.hunter-tailored-group");
    assert.equal(group.open, false, "closed by default");
    assert.equal(group.querySelector("summary").textContent, "Tailored copies (2)");

    const draft = group.querySelector('[data-id="t1"]');
    assert.match(draft.textContent, /Data Eng · Acme/);
    assert.match(draft.textContent, /Draft/);
    assert.match(draft.textContent, /Ready for review/);
    assert.match(draft.textContent, /L2 · Reword to the posting/);
    const sent = group.querySelector('[data-id="t2"]');
    assert.match(sent.textContent, /Sent \(kept as a record\)/);
    assert.equal(sent.querySelector(".admin-btn--danger"), null, "only drafts can be deleted");

    const d2group = card("d2").querySelector("details.hunter-tailored-group");
    assert.equal(d2group.querySelector("summary").textContent, "Tailored copies (2)");
    const approved = d2group.querySelector('[data-id="t3"]');
    assert.match(approved.textContent, /Job removed/);
    assert.match(approved.textContent, /Approved/);
    assert.equal(approved.querySelector(".admin-btn--danger"), null);
    assert.equal(
      [...approved.querySelectorAll("button")].some((b) => /Open job/.test(b.textContent)),
      false,
    );
    const letter = d2group.querySelector('[data-id="c1"]');
    assert.match(letter.textContent, /Cover letter/);
    assert.equal(letter.querySelector(".admin-badge"), null, "a cover letter has no state chip");

    const other = root.querySelector(".hunter-resumes-other");
    assert.match(other.textContent, /Other tailored copies/);
    assert.ok(other.querySelector('[data-id="t9"]'));

    click([...draft.querySelectorAll("button")].find((b) => /Open job/.test(b.textContent)));
    assert.deepEqual(log.opened, ["app1"]);

    click(draft.querySelector('[aria-label="Delete the draft copy for Data Eng · Acme"]'));
    assert.equal(
      document.querySelector(".confirm-modal-body").textContent,
      "The job goes back to the queue, to be tailored again.",
    );
    click(document.body.querySelector(".confirm-modal-confirm"));
    await settle();
    assert.equal(find("DELETE", "/api/hunter/documents/t1").length, 1);
    assert.equal(find("GET", "/api/hunter/documents").length, 2);
  });

  it("asks for a default when base resumes exist but none is active", async () => {
    const list = docs();
    list.items[0].active = false;
    const { root } = await mount(list);
    const note = root.querySelector(".hunter-msg--warn");
    assert.equal(note.textContent, "Choose a default resume: Hunter tailors from it.");
    assert.equal(note.getAttribute("role"), null, "a warning never alerts");
    assert.equal(root.querySelectorAll(".hunter-make-default").length, 2);
  });

  it("shows an upload error inline next to the form", async () => {
    route("POST /api/hunter/documents", fail(415, "unsupported_file_type"));
    const { root } = await mount();
    const form = root.querySelector("#hunter-upload-form");
    submit(form);
    await settle();
    assert.equal(find("POST", "/api/hunter/documents").length, 0, "no file, no request");
    assert.match(root.querySelector('.hunter-upload-error [role="alert"]').textContent, /Choose a PDF or Word file/);

    Object.defineProperty(form.querySelector('input[type="file"]'), "files", { value: [new File(["x"], "x.txt")] });
    submit(form);
    await settle();
    assert.equal(
      root.querySelector('.hunter-upload-error [role="alert"]').textContent,
      "Upload a PDF or a Word document (.docx).",
    );
  });

  it("shows no raw code in any text node", async () => {
    const { root } = await mount();
    for (const details of root.querySelectorAll("details")) details.open = true;
    const walker = document.createTreeWalker(root, window.NodeFilter.SHOW_TEXT);
    const raw =
      /master_resume|tailored_resume|cover_letter|kept_as_record|has_kept_copies|ready_for_review|\bdraft\b|\bsent\b/;
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      assert.doesNotMatch(node.textContent, raw);
    }
  });
});

describe("Resumes: one primary action and the note (R21, R25)", () => {
  it("makes Upload the only primary button; Translate and Write LinkedIn text are outline", async () => {
    const { root } = await mount();
    const primaries = [...root.querySelectorAll(".admin-btn--primary")].map((node) => node.textContent.trim());
    assert.deepEqual(primaries, ["Upload"]);
    const byLabel = (text) => [...root.querySelectorAll("button")].find((node) => node.textContent.trim() === text);
    assert.ok(byLabel("Translate").classList.contains("admin-btn--outline"));
    assert.ok(byLabel("Write LinkedIn text").classList.contains("admin-btn--outline"));
  });

  it("dismisses the explanatory note and remembers it", async () => {
    const { root } = await mount();
    const note = root.querySelector(".hunter-resumes-purpose");
    assert.match(note.textContent, /Hunter tailors your default resume/);
    click(note.querySelector('[aria-label="Hide this note"]'));
    assert.equal(note.hidden, true);
    assert.deepEqual(JSON.parse(localStorage.getItem("hunter.notes.dismissed")), ["resumes"]);
    const next = await mount();
    assert.equal(next.root.querySelector(".hunter-resumes-purpose").hidden, true);
  });
});
