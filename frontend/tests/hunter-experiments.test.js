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

/* R105-R107, R124 (.claude/specs/2026-10-03-hunter.md, Revision 4): Resumes'
   Experiments card - each variant's rate with its 95% interval in words, the
   verdict in words, Stop and "Stop and make {label} active" (leader only),
   and a start form for 2-3 masters, a scope and a minimum. */

useHunterDom();

let createExperiments;
let createResumes;
let rateWithInterval;
let verdictText;

before(async () => {
  ({ createExperiments, rateWithInterval, verdictText } = await import("../js/hunter/hunter-experiments.js"));
  ({ createResumes } = await import("../js/hunter/hunter-resumes.js"));
});

const MASTERS = [
  { id: "d1", kind: "master_resume", label: "Platform", filename: "p.pdf", active: true, archived_at: null },
  { id: "d2", kind: "master_resume", label: "Data", filename: "d.pdf", active: false, archived_at: null },
  { id: "d3", kind: "master_resume", label: null, filename: "ml.pdf", active: false, archived_at: null },
];

const variant = (over) => ({
  document_id: "d1",
  label: "Platform",
  assigned: 30,
  submitted: 25,
  responded: 3,
  response_rate: 0.12,
  ci_low: 0.05,
  ci_high: 0.24,
  p_value: null,
  ...over,
});

const EXPERIMENT = (over = {}) => ({
  id: "e1",
  name: "Platform vs data",
  status: "active",
  search_id: "s1",
  min_per_variant: 20,
  started_at: "2026-10-01T10:00:00Z",
  stopped_at: null,
  winner_document_id: null,
  verdict: "collecting",
  leader_document_id: null,
  p_value: null,
  created_at: "2026-10-01T10:00:00Z",
  variants: [
    variant(),
    variant({
      document_id: "d2",
      label: "Data",
      submitted: 0,
      responded: 0,
      response_rate: null,
      ci_low: null,
      ci_high: null,
    }),
  ],
  ...over,
});

async function mount(items, masters = MASTERS) {
  route("GET /api/hunter/experiments", ok({ items }));
  route("GET /api/hunter/searches", ok({ items: [{ id: "s1", name: "Data roles" }] }));
  const log = { denied: 0, adopted: [] };
  const host = container();
  const tab = createExperiments({
    onDenied: () => {
      log.denied += 1;
    },
    onAdopted: (text) => log.adopted.push(text),
  });
  host.appendChild(tab.node);
  assert.equal(await tab.load(masters), true);
  return { host, tab, log };
}

describe("Hunter experiments (R105-R107, R124)", () => {
  it("words a rate with its interval, and each verdict", () => {
    assert.equal(rateWithInterval(variant()), "12% (5-24%)");
    assert.equal(rateWithInterval(variant({ submitted: 0 })), "—");
    const exp = EXPERIMENT();
    assert.equal(verdictText(exp), "Still collecting: each resume needs 20 sent.");
    assert.equal(
      verdictText({ ...exp, verdict: "leader", leader_document_id: "d1", p_value: 0.0213 }),
      "Platform is ahead (p = 0.021).",
    );
    assert.equal(
      verdictText({ ...exp, verdict: "leader", leader_document_id: "d1", p_value: 0.02 }),
      "Platform is ahead (p = 0.02).",
    );
    assert.equal(verdictText({ ...exp, verdict: "no_clear_winner" }), "No clear winner yet.");
  });

  it("shows a running experiment with its scope, results table and Stop, and no start form", async () => {
    const { host } = await mount([EXPERIMENT()]);
    const item = host.querySelector('.hunter-experiment[data-id="e1"]');
    assert.match(item.textContent, /Platform vs data/);
    assert.match(item.textContent, /Running/);
    assert.match(item.textContent, /Applications from “Data roles”/);
    assert.equal(
      item.querySelector(".hunter-experiment-verdict").textContent,
      "Still collecting: each resume needs 20 sent.",
    );
    const rows = [...item.querySelectorAll("tbody tr")].map((row) => [...row.children].map((cell) => cell.textContent));
    assert.deepEqual(rows[0], ["Platform", "25", "3", "12% (5-24%)"]);
    assert.deepEqual(rows[1], ["Data", "0", "0", "—"]);
    assert.ok(item.querySelector("caption"), "the table is captioned");
    assert.equal(item.querySelectorAll('th[scope="col"]').length, 4);
    assert.ok(item.querySelector(".hunter-experiment-stop"));
    assert.equal(item.querySelector(".hunter-experiment-adopt"), null, "no adopt while collecting");
    assert.equal(host.querySelector(".hunter-experiment-form"), null);
    assert.match(host.textContent, /Stop the running experiment to start another\./);
  });

  it('offers "Stop and make {label} active" only for a leader, confirms, and posts adopt_winner', async () => {
    const leader = EXPERIMENT({ verdict: "leader", leader_document_id: "d2", p_value: 0.004 });
    const { host, log } = await mount([leader]);
    assert.match(host.querySelector(".hunter-experiment-verdict").textContent, /^Data is ahead \(p = 0\.004\)\.$/);
    const adopt = host.querySelector(".hunter-experiment-adopt");
    assert.equal(adopt.textContent.trim(), "Stop and make Data active");
    route("POST /api/hunter/experiments/e1/stop", ok({ ...leader, status: "stopped", winner_document_id: "d2" }));
    route("GET /api/hunter/experiments", ok({ items: [{ ...leader, status: "stopped", winner_document_id: "d2" }] }));
    click(adopt);
    await settle();
    assert.match(document.querySelector(".confirm-modal-body").textContent, /Data becomes your default resume/);
    click(document.body.querySelector(".confirm-modal-confirm"));
    await settle();
    const posts = find("POST", "/api/hunter/experiments/e1/stop");
    assert.equal(posts.length, 1);
    assert.deepEqual(bodyOf(posts[0]), { adopt_winner: true });
    assert.equal(log.adopted.length, 1);
    assert.match(log.adopted[0], /Data is now your default resume/);
    assert.match(host.textContent, /Stopped/);
  });

  it("Stop sends adopt_winner false; a 409 is shown inline", async () => {
    const { host } = await mount([EXPERIMENT()]);
    route("POST /api/hunter/experiments/e1/stop", fail(409, "invalid_transition"));
    click(host.querySelector(".hunter-experiment-stop"));
    await settle();
    click(document.body.querySelector(".confirm-modal-confirm"));
    await settle();
    assert.deepEqual(bodyOf(find("POST", "/api/hunter/experiments/e1/stop")[0]), { adopt_winner: false });
    assert.match(
      host.querySelector('.hunter-experiment [role="alert"]').textContent,
      /not available from the application's current status/,
    );
  });

  it("starts one from 2-3 masters, a scope and a minimum, refusing a wrong count first", async () => {
    const { host } = await mount([]);
    assert.match(host.textContent, /No experiments yet\./);
    const form = host.querySelector(".hunter-experiment-form");
    form.querySelector('[name="name"]').value = "Two ways";
    const boxes = [...form.querySelectorAll('[name="variant_document_ids"]')];
    assert.equal(boxes.length, 3);
    assert.ok(document.querySelector(`label[for="${boxes[2].id}"]`).textContent, "ml.pdf");
    boxes[0].checked = true;
    submit(form);
    await settle();
    assert.equal(find("POST", "/api/hunter/experiments").length, 0);
    assert.match(form.querySelector('[role="alert"]').textContent, /Choose two or three resumes/);

    boxes[1].checked = true;
    form.querySelector('[name="search_id"]').value = "s1";
    form.querySelector('[name="min_per_variant"]').value = "30";
    route("POST /api/hunter/experiments", ok(EXPERIMENT()));
    route("GET /api/hunter/experiments", ok({ items: [EXPERIMENT()] }));
    submit(form);
    await settle();
    assert.deepEqual(bodyOf(find("POST", "/api/hunter/experiments")[0]), {
      name: "Two ways",
      variant_document_ids: ["d1", "d2"],
      search_id: "s1",
      min_per_variant: 30,
    });
    assert.ok(host.querySelector('.hunter-experiment[data-id="e1"]'));
  });

  it("shows experiment_active from the server by the form", async () => {
    const { host } = await mount([]);
    const form = host.querySelector(".hunter-experiment-form");
    form.querySelector('[name="name"]').value = "Again";
    for (const box of [...form.querySelectorAll('[name="variant_document_ids"]')].slice(0, 2)) box.checked = true;
    route("POST /api/hunter/experiments", fail(409, "experiment_active"));
    submit(form);
    await settle();
    assert.match(form.querySelector('[role="alert"]').textContent, /already have an experiment running/);
  });

  it("asks for a second base resume before offering the form", async () => {
    const { host } = await mount([], MASTERS.slice(0, 1));
    assert.equal(host.querySelector(".hunter-experiment-form"), null);
    assert.match(host.textContent, /Upload at least two base resumes/);
  });

  it("is mounted by Resumes with the unarchived masters", async () => {
    route(
      "GET /api/hunter/documents",
      ok({
        items: [
          ...MASTERS.map((doc) => ({ ...doc, size_bytes: 1, tailored_count: 0, deletable: true })),
          {
            id: "d4",
            kind: "master_resume",
            label: "Old",
            filename: "o.pdf",
            archived_at: "2026-01-01T00:00:00Z",
            size_bytes: 1,
          },
        ],
      }),
    );
    route("GET /api/hunter/experiments", ok({ items: [] }));
    route("GET /api/hunter/searches", ok({ items: [] }));
    const root = container();
    await createResumes(root, {}).load();
    await settle();
    const card = root.querySelector(".hunter-experiments-card");
    assert.ok(card);
    assert.equal(card.querySelectorAll('[name="variant_document_ids"]').length, 3, "archived masters are left out");
    assert.ok(byText(root, "h2", "Translate & LinkedIn"));
  });
});
