/**
 * Resumes' "Experiments" card (R105-R107, R124): two or three base resumes
 * compared on new applications. `GET /hunter/experiments` lists them newest
 * first with their results; each variant's response rate is shown with its
 * 95% interval in words ("12% (5-24%)"), and the verdict in words. A running
 * experiment has Stop and, once one resume leads, "Stop and make {label}
 * active" (`POST .../stop {adopt_winner}`). The start form (`POST
 * /hunter/experiments`) picks 2-3 masters, a scope from `GET /hunter/searches`
 * and a minimum per variant; it is offered only while nothing is running.
 *
 * The Resumes tab passes its masters in (`load(masters)`), so the documents
 * are listed once. Every server string is written as text.
 */

import { API_BASE } from "../analytics.js";
import { el, badge, card, emptyState, formatDate } from "../admin-ui.js";
import {
  announce,
  busy,
  button,
  confirmFirst,
  field,
  input,
  isDenied,
  message,
  nextId,
  select,
  send,
  showMessage,
} from "./hunter-api.js";
import { EXPERIMENT_STATES, label } from "./hunter-labels.js";

const NAME_MAX = 80;
const MIN_LOW = 10;
const MIN_HIGH = 200;
const MIN_DEFAULT = 20;

const pct = (value) => `${Math.round(Number(value) * 100)}%`;

/** "12% (5-24%)", or "—" while nothing was sent. */
export function rateWithInterval(variant) {
  if (!Number(variant?.submitted) || variant.response_rate === null || variant.response_rate === undefined) return "—";
  const rate = pct(variant.response_rate);
  if (
    variant.ci_low === null ||
    variant.ci_low === undefined ||
    variant.ci_high === null ||
    variant.ci_high === undefined
  ) {
    return rate;
  }
  return `${rate} (${Math.round(variant.ci_low * 100)}-${pct(variant.ci_high)})`;
}

/** "p = 0.02", "p < 0.001". */
export function pText(value) {
  const p = Number(value);
  if (!Number.isFinite(p)) return "";
  if (p < 0.001) return "p < 0.001";
  return `p = ${Number(p.toPrecision(2))}`;
}

function variantName(experiment, documentId, masters) {
  const variant = (experiment.variants || []).find((row) => row.document_id === documentId);
  if (variant?.label) return variant.label;
  const doc = masters.find((row) => row.id === documentId);
  return doc?.label || doc?.filename || "This resume";
}

/** The verdict in words. */
export function verdictText(experiment, masters = []) {
  if (experiment.verdict === "leader" && experiment.leader_document_id) {
    const p = pText(experiment.p_value);
    return `${variantName(experiment, experiment.leader_document_id, masters)} is ahead${p ? ` (${p})` : ""}.`;
  }
  if (experiment.verdict === "no_clear_winner") return "No clear winner yet.";
  return `Still collecting: each resume needs ${Number(experiment.min_per_variant) || MIN_DEFAULT} sent.`;
}

/** `ctx`: { onDenied, onAdopted(text) } */
export function createExperiments(ctx = {}) {
  let seq = 0;
  let masters = [];
  const { node, body } = card({ title: "Experiments", iconName: "shuffle", className: "hunter-experiments-card" });
  const heading = node.querySelector(".admin-card-title");
  heading?.setAttribute("tabindex", "-1");

  function denied() {
    clear();
    ctx.onDenied?.();
  }

  async function stop(experiment, adopt, slot, btn) {
    const winner = adopt ? variantName(experiment, experiment.leader_document_id, masters) : "";
    const confirmed = await confirmFirst({
      destructive: false,
      title: adopt ? `Stop “${experiment.name}” and make ${winner} active?` : `Stop “${experiment.name}”?`,
      body: adopt
        ? `${winner} becomes your default resume. New applications stop alternating between resumes.`
        : "New applications stop alternating between resumes. The results so far are kept.",
      confirmLabel: adopt ? "Stop and make active" : "Stop experiment",
    });
    if (!confirmed) return;
    const result = await busy(
      btn,
      send(`${API_BASE}/hunter/experiments/${experiment.id}/stop`, { method: "POST", json: { adopt_winner: adopt } }),
    );
    if (isDenied(result)) return denied();
    if (!result.ok) return showMessage(slot, result.message, "error");
    if (adopt) {
      ctx.onAdopted?.(`Stopped “${experiment.name}”. ${winner} is now your default resume.`);
    } else {
      announce(`Stopped “${experiment.name}”.`, "ok");
    }
    await load(masters);
    heading?.focus();
  }

  function resultsTable(experiment) {
    const table = el("table", "admin-table hunter-experiment-table");
    table.appendChild(el("caption", "sr-only", `Results for ${experiment.name}`));
    const head = el("tr");
    const columns = ["Resume", "Sent", "Answered", "Response rate (95% range)"];
    for (const text of columns) {
      const th = el("th", "", text);
      th.scope = "col";
      head.appendChild(th);
    }
    table.appendChild(el("thead")).appendChild(head);
    const rows = el("tbody");
    for (const variant of experiment.variants || []) {
      const tr = el("tr");
      tr.dataset.documentId = variant.document_id;
      const name = el("th", "", variant.label || variantName(experiment, variant.document_id, masters));
      name.scope = "row";
      if (experiment.leader_document_id === variant.document_id) name.appendChild(badge("Ahead", "ok"));
      if (experiment.winner_document_id === variant.document_id) name.appendChild(badge("Made active", "ok", "check"));
      tr.appendChild(name);
      const cells = [
        String(Number(variant.submitted) || 0),
        String(Number(variant.responded) || 0),
        rateWithInterval(variant),
      ];
      cells.forEach((text, index) => {
        const td = el("td", "", text);
        td.dataset.label = columns[index + 1];
        tr.appendChild(td);
      });
      rows.appendChild(tr);
    }
    table.appendChild(rows);
    const wrap = el("div", "admin-table-wrap");
    wrap.appendChild(table);
    return wrap;
  }

  function experimentItem(experiment, searches) {
    const item = el("li", "hunter-experiment");
    item.dataset.id = experiment.id;
    const head = el("div", "hunter-experiment-head");
    head.appendChild(el("h3", "hunter-experiment-name", experiment.name || "Experiment"));
    const state = EXPERIMENT_STATES[experiment.status] || EXPERIMENT_STATES.stopped;
    head.appendChild(badge(label(EXPERIMENT_STATES, experiment.status), state.tone));
    item.appendChild(head);

    const scope = experiment.search_id
      ? `Applications from “${searches.get(String(experiment.search_id)) || "one search"}”`
      : "All applications";
    const meta = [scope, `Started ${formatDate(experiment.started_at || experiment.created_at, { time: false })}`];
    if (experiment.stopped_at) meta.push(`stopped ${formatDate(experiment.stopped_at, { time: false })}`);
    item.appendChild(el("p", "hunter-hint", meta.join(" · ")));
    item.appendChild(el("p", "hunter-experiment-verdict", verdictText(experiment, masters)));
    item.appendChild(resultsTable(experiment));

    if (experiment.status === "active") {
      const slot = el("div", "hunter-msg-slot");
      const actions = el("div", "hunter-action-row");
      if (experiment.verdict === "leader" && experiment.leader_document_id) {
        const winner = variantName(experiment, experiment.leader_document_id, masters);
        const adopt = button(`Stop and make ${winner} active`, { variant: "primary", iconName: "check" });
        adopt.classList.add("hunter-experiment-adopt");
        adopt.addEventListener("click", () => stop(experiment, true, slot, adopt));
        actions.appendChild(adopt);
      }
      const halt = button("Stop", { iconName: "stop-circle", label: `Stop the experiment ${experiment.name}` });
      halt.classList.add("hunter-experiment-stop");
      halt.addEventListener("click", () => stop(experiment, false, slot, halt));
      actions.appendChild(halt);
      item.append(actions, slot);
    }
    return item;
  }

  function startForm(searchOptions) {
    const form = el("form", "hunter-form hunter-grid hunter-experiment-form");
    form.noValidate = true;
    const idBase = nextId("hunter-experiment");
    const name = input("text", {
      name: "name",
      required: true,
      maxlength: NAME_MAX,
      autocomplete: "off",
      placeholder: "Platform vs data focus",
    });
    const picks = el("fieldset", "hunter-fieldset hunter-inline-checks hunter-experiment-variants");
    picks.appendChild(el("legend", "hunter-label", "Resumes to compare (choose 2 or 3)"));
    const pickError = el("div", "hunter-msg-slot");
    pickError.id = `${idBase}-variants-error`;
    picks.setAttribute("aria-describedby", pickError.id);
    const boxes = masters.map((doc) => {
      const box = el("input");
      box.type = "checkbox";
      box.name = "variant_document_ids";
      box.value = doc.id;
      box.id = `${idBase}-${doc.id}`;
      const text = el("label", "hunter-check-label", doc.label || doc.filename || "Untitled resume");
      text.htmlFor = box.id;
      const row = el("span", "hunter-check");
      row.append(box, text);
      picks.appendChild(row);
      return box;
    });
    picks.appendChild(pickError);
    const scope = select([["", "All searches"], ...searchOptions], "", { name: "search_id" });
    const minimum = input("number", {
      name: "min_per_variant",
      value: MIN_DEFAULT,
      min: MIN_LOW,
      max: MIN_HIGH,
      step: 1,
      inputmode: "numeric",
    });
    const errors = el("div", "hunter-msg-slot");
    const start = button("Start experiment", { variant: "outline", iconName: "play", type: "submit" });
    form.append(
      field("Name", name),
      picks,
      field("Applications from", scope, { hint: "Only applications from this search take part." }),
      field("Minimum sent per resume", minimum, {
        hint: `Hunter names no winner until each resume has been sent this many times (${MIN_LOW}-${MIN_HIGH}).`,
      }),
      errors,
      start,
    );
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      showMessage(errors, "");
      showMessage(pickError, "");
      for (const control of [name, minimum, ...boxes]) control.removeAttribute("aria-invalid");
      const value = name.value.trim();
      if (!value) {
        name.setAttribute("aria-invalid", "true");
        showMessage(errors, "Give the experiment a name.", "error");
        name.focus();
        return;
      }
      const chosen = boxes.filter((box) => box.checked).map((box) => box.value);
      if (chosen.length < 2 || chosen.length > 3) {
        for (const box of boxes) box.setAttribute("aria-invalid", "true");
        showMessage(pickError, "Choose two or three resumes to compare.", "error");
        boxes[0]?.focus();
        return;
      }
      const min = Number(minimum.value);
      if (!Number.isInteger(min) || min < MIN_LOW || min > MIN_HIGH) {
        minimum.setAttribute("aria-invalid", "true");
        showMessage(errors, `Choose a minimum from ${MIN_LOW} to ${MIN_HIGH}.`, "error");
        minimum.focus();
        return;
      }
      const json = { name: value, variant_document_ids: chosen, search_id: scope.value || null, min_per_variant: min };
      const result = await busy(start, send(`${API_BASE}/hunter/experiments`, { method: "POST", json, form }));
      if (isDenied(result)) return denied();
      if (!result.ok) return showMessage(errors, result.message, "error");
      announce(`Started “${value}”. New applications now alternate between the resumes you chose.`, "ok");
      await load(masters);
      heading?.focus();
    });
    return form;
  }

  function render(items, searches) {
    const parts = [
      el(
        "p",
        "hunter-hint",
        "Compare two or three base resumes. Hunter alternates them on new applications and shows which one employers answer more.",
      ),
    ];
    if (items.length) {
      const list = el("ul", "hunter-list hunter-experiment-list");
      for (const experiment of items) list.appendChild(experimentItem(experiment, searches));
      parts.push(list);
    } else {
      parts.push(emptyState("No experiments yet.", "trophy"));
    }
    if (items.some((experiment) => experiment.status === "active")) {
      parts.push(el("p", "hunter-hint", "Stop the running experiment to start another."));
    } else if (masters.length < 2) {
      parts.push(message("Upload at least two base resumes to run an experiment.", "info"));
    } else {
      const details = el("details", "hunter-details hunter-experiment-new");
      details.appendChild(el("summary", "", "Start an experiment"));
      details.appendChild(startForm([...searches.entries()]));
      parts.push(details);
    }
    body.replaceChildren(...parts);
  }

  /** `list`: the base resumes that are not archived. */
  async function load(list = masters) {
    masters = list || [];
    const mine = ++seq;
    const [result, searchResult] = await Promise.all([
      send(`${API_BASE}/hunter/experiments`),
      send(`${API_BASE}/hunter/searches`),
    ]);
    if (mine !== seq) return false;
    if (isDenied(result) || isDenied(searchResult)) {
      denied();
      return false;
    }
    if (!result.ok) {
      const retry = button("Retry", { iconName: "rotate-right" });
      retry.addEventListener("click", () => load(masters));
      body.replaceChildren(message("Could not load your experiments.", "error"), retry);
      return false;
    }
    // A failed search list only drops the scope's names.
    const searches = new Map(
      (searchResult.ok ? searchResult.data?.items || [] : []).map((search) => [
        String(search.id),
        search.name || "Search",
      ]),
    );
    render(result.data?.items || [], searches);
    return true;
  }

  function clear() {
    seq += 1;
    masters = [];
    body.replaceChildren();
  }

  return { node, load, clear };
}
