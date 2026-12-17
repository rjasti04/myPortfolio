/**
 * The new-deployment wizard (R52), in the order the intent fixes:
 *
 *   template -> params -> universe -> create -> pre-registration ->
 *   backtest (validation report) -> one-time holdout -> shadow, or activate
 *   on paper (step-up).
 *
 * Budget and limits and risk thresholds are only needed to activate, so they
 * open as sub-views of the last step, not as steps of the research path (R142).
 *
 * Steps 1-3 are local until step 4 posts `POST /quant/deployments`; from
 * then on every step writes to that deployment and reads back its
 * `DeploymentOut`, whose `readiness` lists are shown as sentences under each
 * step. Every refusal code is shown as a sentence (api.js), never as JSON;
 * a 403 `step_up_required` opens the step-up dialog and retries once.
 *
 * State is this closure's: nothing is written to web storage. `resume()`
 * opens an existing draft at its first unfinished step.
 */

import { selectField } from "../admin-ui.js";
import { confirmAction } from "../confirm-dialog.js";
import { READINESS, describe, issueSentence, jobHoldoutId, jobRunId, pollJob, send } from "./api.js";
import { withStepUp } from "./step-up.js";
import { holdoutFacts, preregistrationFacts, showRun } from "./validation.js";
import {
  announce,
  badge,
  busy,
  button,
  checkbox,
  clearInvalid,
  droppedList,
  el,
  emptyState,
  facts,
  failure,
  field,
  flagInvalid,
  fmtMoney,
  fmtNum,
  hindsightBadge,
  humanize,
  input,
  loading,
  message,
  nextId,
  numberField,
  readAll,
  readNumber,
  revealInStrip,
  sentenceList,
  showMessage,
  stageBadge,
  stateVerdictBadge,
  textarea,
  verdictBadge,
} from "./dom.js";

export const STEPS = [
  { id: "template", label: "Template" },
  { id: "params", label: "Parameters" },
  { id: "universe", label: "Universe" },
  { id: "create", label: "Create" },
  { id: "prereg", label: "Pre-registration" },
  { id: "backtest", label: "Backtest" },
  { id: "holdout", label: "Holdout" },
  { id: "launch", label: "Shadow or activate" },
];
const FIRST_AFTER_CREATE = STEPS.findIndex((step) => step.id === "prereg");
// R142: the launch step's sub-views.
const SUBVIEWS = { limits: "Budget and limits", risk: "Risk thresholds" };
// R149: the readiness codes each step can settle; the launch step shows every code.
const STEP_CODES = { prereg: ["preregistration_missing"], backtest: ["backtest_missing", "validation_pending"], holdout: [] };
const MONEY = { min: 0.01, max: 10000000000, decimals: 2 };
const TICKER = /^[A-Za-z0-9.-]{1,16}$/;

/** Tickers typed as a list: split on commas and whitespace, upper-cased. */
export function parseTickers(text) {
  return String(text || "")
    .split(/[\s,;]+/)
    .map((part) => part.trim().toUpperCase())
    .filter(Boolean);
}

/** The JSON Schema property's enum, from `enum` or an `anyOf` of consts. */
function enumOf(prop) {
  if (Array.isArray(prop?.enum)) return prop.enum;
  if (prop && "const" in prop) return [prop.const];
  if (Array.isArray(prop?.anyOf) && prop.anyOf.every((part) => "const" in part)) return prop.anyOf.map((part) => part.const);
  return null;
}

function typeOf(prop) {
  if (enumOf(prop)) return "enum";
  if (prop?.type === "boolean") return "boolean";
  if (prop?.type === "integer") return "integer";
  if (prop?.type === "number") return "number";
  return "string";
}

const same = (a, b) => (typeof a === "number" && typeof b === "number" ? Math.abs(a - b) < 1e-12 : a === b);

export function createWizard(panel, ctx) {
  let seq = 0;
  let catalog = null;
  let presets = [];
  let state = fresh();

  function fresh() {
    return {
      step: 0,
      // The launch step's open sub-view, "limits" or "risk" (R142).
      sub: null,
      template: null,
      name: "",
      // True once the user typed a name that is not the default (R143).
      nameEdited: false,
      // The hypothesis as typed, kept over Back and Next (R144).
      hypothesis: null,
      offlineTrials: 0,
      params: {},
      universe: null,
      validated: null,
      deployment: null,
      run: null,
      // The backtest job step 8 queued, while it runs: { deploymentId, job } (R88).
      backtestJob: null,
    };
  }

  const template = () => catalog?.templates?.find((item) => item.key === state.template) || null;
  const deploymentId = () => state.deployment?.id;
  const live = (mine) => mine === seq && ctx.current();

  async function load() {
    const mine = ++seq;
    panel.replaceChildren(loading("Loading the catalog…"));
    const [cat, pre] = await Promise.all([ctx.loadCatalog(), send("/presets")]);
    if (!live(mine)) return;
    if (!cat.ok || !pre.ok) {
      const bad = cat.ok ? pre : cat;
      if (ctx.isDenied(bad)) return ctx.onDenied();
      panel.replaceChildren(failure(describe(bad), load));
      return;
    }
    catalog = cat.data;
    presets = pre.data?.presets || [];
    render();
  }

  // --- frame --------------------------------------------------------------------------

  function stepper() {
    const list = el("ol", "quant-steps");
    list.setAttribute("aria-label", "Wizard steps");
    // R150: a phone scrolls the strip; focusable, so a keyboard can scroll it too.
    list.tabIndex = 0;
    STEPS.forEach((step, index) => {
      const item = el("li", `quant-step${index === state.step ? " is-current" : index < state.step ? " is-done" : ""}`);
      if (index === state.step) item.setAttribute("aria-current", "step");
      item.appendChild(el("span", "quant-step-num", String(index + 1)));
      item.appendChild(el("span", "quant-step-label", step.label));
      if (index < state.step) item.appendChild(el("span", "sr-only", " (done)"));
      list.appendChild(item);
    });
    return list;
  }

  /** `DeploymentOut.readiness` as sentences, under every step after create: only the codes
   *  this step settles, and every code on the launch step and its sub-views (R149). */
  function readinessPanel() {
    const dep = state.deployment;
    const box = el("section", "quant-readiness");
    box.setAttribute("aria-label", "Readiness");
    const head = el("div", "quant-readiness-head");
    head.append(el("h4", "quant-subtitle", `${dep.name}`), stageBadge(dep.stage));
    if (dep.current_version?.hindsight_selected) head.appendChild(hindsightBadge());
    box.appendChild(head);
    const only = STEP_CODES[STEPS[state.step].id];
    let rows = 0;
    for (const [key, label] of [
      ["shadow", "To start in shadow"],
      ["activate", "To activate on paper"],
    ]) {
      const codes = (dep.readiness?.[key] || []).filter((code) => !only || only.includes(code));
      if (only && !codes.length) continue;
      rows += 1;
      const row = el("div", "quant-readiness-row");
      row.appendChild(el("p", "quant-label", label));
      if (!codes.length) {
        row.appendChild(badge("Ready", "ok", "circle-check"));
      } else {
        const list = sentenceList(codes.map((code) => READINESS[code] || humanize(code)), "quant-readiness-list");
        list.id = `quant-wizard-ready-${key}`;
        row.appendChild(list);
      }
      box.appendChild(row);
    }
    if (!rows) box.appendChild(el("p", "quant-hint", "Nothing on this step blocks shadow or activation."));
    return box;
  }

  function render() {
    launch = null;
    // Budget, limits and risk are the admin's (ADR-037): no route opens them for research access.
    if (ctx.research?.()) state.sub = null;
    const step = STEPS[state.step];
    const head = el("div", "quant-wizard-head");
    const sub = state.sub ? ` - ${SUBVIEWS[state.sub]}` : "";
    const title = el("h3", "quant-step-title", `Step ${state.step + 1} of ${STEPS.length}: ${step.label}${sub}`);
    title.id = "quant-wizard-title";
    title.tabIndex = -1;
    const restart = button("Start over", { iconName: "rotate-left" });
    restart.addEventListener("click", () => {
      seq += 1;
      state = fresh();
      render();
    });
    head.append(title, restart);
    const body = el("div", "quant-wizard-body");
    body.setAttribute("aria-labelledby", title.id);
    body.setAttribute("role", "group");
    const slot = el("div", "quant-msg-slot");
    const actions = el("div", "quant-actions");
    const parts = [stepper(), head];
    if (state.deployment) parts.push(readinessPanel());
    parts.push(body, slot, actions);
    panel.replaceChildren(...parts);
    revealInStrip(parts[0].querySelector(".is-current"));
    RENDER[state.sub || step.id](body, actions, slot);
    return title;
  }

  function go(index) {
    state.step = Math.max(0, Math.min(STEPS.length - 1, index));
    state.sub = null;
    render().focus();
  }

  /** R142: opens a launch sub-view, or closes it back to the launch step with `text` said. */
  function openSub(id) {
    state.sub = id;
    render().focus();
  }

  function closeSub(text = "") {
    openSub(null);
    if (!text) return;
    panel.querySelector(".quant-msg-slot").replaceChildren(message(text, "ok"));
    announce(text);
  }

  function subBack() {
    const back = button("Back to Shadow or activate", { iconName: "chevron-left" });
    back.addEventListener("click", () => closeSub());
    return back;
  }

  /** R143: "<template> <universe> default", within the server's 80 characters. */
  function defaultName() {
    const universe = state.universe;
    const preset = (key) => presets.find((item) => item.key === key)?.name || key;
    const part = !universe
      ? ""
      : universe.kind === "preset"
        ? preset(universe.preset)
        : universe.kind === "derived"
          ? `${preset(universe.preset)} without ${universe.drop.join(", ")}`
          : `Custom ${universe.tickers.length}`;
    return [template()?.name, part, "default"].filter(Boolean).join(" ").slice(0, 80).trim();
  }

  /** The name follows the default until the user types their own, and a new template resets
   *  it (R143). */
  function syncName() {
    if (!state.nameEdited) state.name = defaultName();
  }

  function backButton() {
    const back = button("Back", { iconName: "chevron-left" });
    const floor = state.deployment ? FIRST_AFTER_CREATE : 0;
    back.disabled = state.step <= floor;
    back.addEventListener("click", () => go(state.step - 1));
    return back;
  }

  /* The launch step's Shadow and Activate buttons, while that step is shown. */
  let launch = null;

  /**
   * Enables Shadow and Activate only when their readiness list is empty
   * (amendment A11): `/activate` spends the step-up grant before it checks
   * readiness, so a blocked button must not invite one. While blocked, each
   * points at the sentences that say why.
   */
  function gateLaunch() {
    if (!launch || !state.deployment) return;
    for (const [key, btn] of Object.entries(launch)) {
      const blocked = (state.deployment.readiness?.[key] || []).length > 0;
      btn.disabled = blocked;
      if (blocked) btn.setAttribute("aria-describedby", `quant-wizard-ready-${key}`);
      else btn.removeAttribute("aria-describedby");
    }
  }

  /** Stores a fresh `DeploymentOut`, redraws the readiness panel and re-gates. */
  function setDeployment(dep) {
    state.deployment = dep;
    const old = panel.querySelector(".quant-readiness");
    if (old) old.replaceWith(readinessPanel());
    gateLaunch();
  }

  async function refreshDeployment(mine) {
    const result = await send(`/deployments/${encodeURIComponent(deploymentId())}`);
    if (live(mine) && result.ok) setDeployment(result.data);
    return result;
  }

  /** A failed write: the sentence, plus any ticker issues. */
  function refuse(slot, result) {
    if (ctx.isDenied(result)) {
      ctx.onDenied();
      return;
    }
    slot.replaceChildren(message(describe(result), "error"));
    if (result.issues?.length) slot.appendChild(sentenceList(result.issues.map(issueSentence), "quant-issues"));
  }

  // --- 1. template ----------------------------------------------------------------------

  function renderTemplate(body, actions, slot) {
    const group = el("fieldset", "quant-options");
    group.appendChild(el("legend", "quant-label", "Choose a strategy template"));
    for (const item of catalog.templates || []) {
      const option = el("label", "quant-option");
      const radio = el("input");
      radio.type = "radio";
      radio.name = "quant-template";
      radio.value = item.key;
      radio.checked = state.template === item.key;
      const main = el("div", "quant-option-body");
      const top = el("div", "quant-option-head");
      top.append(el("span", "quant-option-title", `${item.label} · ${item.name}`), badge(humanize(item.family), "muted"), badge(humanize(item.schedule), "muted"));
      main.appendChild(top);
      const universe =
        item.universe_kind === "rule"
          ? "Built by rule from US common stocks"
          : `${humanize(item.universe_kind)}, ${item.min_tickers} to ${item.max_tickers ?? "any number of"} tickers`;
      main.appendChild(
        facts([
          ["Edge source", item.edge_source],
          ["Persists because", item.persists_because],
          ["Fails when", item.fails_when],
          ["Warm-up", `${fmtNum(item.warmup_sessions, 0)} sessions`],
          ["Universe", universe],
        ])
      );
      if (item.optional_rules?.length) {
        main.appendChild(el("p", "quant-hint", "Optional rules, off by default:"));
        main.appendChild(sentenceList(item.optional_rules.map((rule) => `${rule.id} · ${rule.name}: ${rule.summary}`)));
      }
      const notes = [];
      if (item.refuses_cash_like) notes.push("Refuses cash-like funds.");
      if (item.backtest_only_short) notes.push("Its short side is a backtest option only.");
      if (notes.length) main.appendChild(el("p", "quant-hint", notes.join(" ")));
      option.append(radio, main);
      group.appendChild(option);
    }
    body.appendChild(group);
    const next = button("Next", { variant: "primary", iconName: "chevron-right" });
    next.addEventListener("click", () => {
      const chosen = group.querySelector('input[name="quant-template"]:checked');
      if (!chosen) {
        showMessage(slot, "Choose a template to continue.", "error");
        group.querySelector("input")?.focus();
        return;
      }
      if (chosen.value !== state.template) {
        state.template = chosen.value;
        state.params = {};
        state.universe = null;
        state.validated = null;
        // A name never carries over to another template, typed or not (R143).
        state.nameEdited = false;
      }
      go(state.step + 1);
    });
    actions.append(backButton(), next);
  }

  // --- 2. params ------------------------------------------------------------------------

  function renderParams(body, actions, slot) {
    const tpl = template();
    const schema = tpl.params_schema || {};
    const props = schema.properties || {};
    const ruleParams = new Set((tpl.optional_rules || []).map((rule) => rule.param));
    const readers = [];

    syncName();
    const name = input("text", { name: "name", value: state.name, maxLength: 80, required: true, autocomplete: "off" });
    const trials = numberField("Offline trials", state.offlineTrials, { integer: true, min: 0, max: 100000 }, {
      hint: "Trials of this idea run outside the app before this version. They deflate the Sharpe ratio (B1).",
    });
    const basics = el("div", "quant-grid");
    const nameField = field("Deployment name", name, {
      hint: "1 to 80 characters, unique. Until you edit it, it follows the template and the universe you choose.",
    });
    // R143: an empty name says so inline, tied to the field, not only by its outline.
    const nameError = el("div", "quant-wizard-field-error");
    nameError.id = `${name.id}-error`;
    nameField.appendChild(nameError);
    const checkName = () => {
      const bad = !name.value.trim() || name.value.trim().length > 80;
      nameError.replaceChildren(bad ? message("Enter a deployment name of 1 to 80 characters.", "error") : "");
      name.setAttribute("aria-describedby", bad ? `${name.id}-hint ${nameError.id}` : `${name.id}-hint`);
      if (bad) name.setAttribute("aria-invalid", "true");
      else name.removeAttribute("aria-invalid");
      return !bad;
    };
    name.addEventListener("input", () => {
      const text = name.value.trim();
      state.name = text;
      state.nameEdited = Boolean(text) && text !== defaultName();
      checkName();
    });
    basics.append(nameField, trials.wrap);
    body.appendChild(basics);

    const grid = el("div", "quant-grid");
    for (const [key, prop] of Object.entries(props)) {
      if (ruleParams.has(key)) continue;
      const fallback = tpl.defaults?.[key] ?? prop.default ?? null;
      const current = key in state.params ? state.params[key] : fallback;
      const label = prop.title || humanize(key);
      const kind = typeOf(prop);
      const marker = el("span", "quant-changed", "");
      const wrap = el("div", "quant-param");
      let read;
      const mark = (value) => {
        const changed = !same(value, fallback);
        wrap.classList.toggle("is-changed", changed);
        marker.textContent = changed ? `Changed from the default (${String(fallback)})` : "";
      };
      if (kind === "enum") {
        const options = enumOf(prop);
        let value = current;
        wrap.appendChild(
          selectField({
            id: nextId("quant-param"),
            label,
            options: options.map((option) => [String(option), String(option)]),
            value: String(current),
            onChange: (text) => {
              value = options.find((option) => String(option) === text) ?? text;
              mark(value);
            },
          })
        );
        read = () => ({ value });
      } else if (kind === "boolean") {
        const { wrap: box, box: control } = checkbox(label, current === true, { hint: prop.description || null });
        control.addEventListener("change", () => mark(control.checked));
        wrap.appendChild(box);
        read = () => ({ value: control.checked });
      } else if (kind === "integer" || kind === "number") {
        const rule = {
          label,
          integer: kind === "integer",
          min: prop.minimum ?? null,
          max: prop.maximum ?? null,
          above: prop.exclusiveMinimum ?? null,
          below: prop.exclusiveMaximum ?? null,
        };
        const bounds = [
          rule.min !== null ? `at least ${rule.min}` : rule.above !== null ? `above ${rule.above}` : null,
          rule.max !== null ? `at most ${rule.max}` : rule.below !== null ? `below ${rule.below}` : null,
        ].filter(Boolean);
        const hint = `${bounds.length ? `${bounds.join(", ")}. ` : ""}Default ${String(fallback)}.`;
        const num = numberField(label, current, rule, { hint, name: key });
        num.control.addEventListener("input", () => {
          const result = readNumber(num.control, rule);
          if (!result.error) mark(result.value);
        });
        wrap.appendChild(num.wrap);
        read = () => readNumber(num.control, rule);
        read.control = num.control;
      } else {
        const control = input("text", { name: key, value: current ?? "" });
        control.addEventListener("input", () => mark(control.value));
        wrap.appendChild(field(label, control));
        read = () => ({ value: control.value });
      }
      wrap.appendChild(marker);
      mark(current);
      grid.appendChild(wrap);
      readers.push([key, fallback, read]);
    }
    body.appendChild(el("h4", "quant-subtitle", "Parameters"));
    body.appendChild(
      el("p", "quant-hint", "Defaults are the published values. A changed field is marked, and every change counts as a trial.")
    );
    body.appendChild(grid);

    if (tpl.optional_rules?.length) {
      const rules = el("fieldset", "quant-rules");
      rules.appendChild(el("legend", "quant-label", "Optional rules (off by default)"));
      for (const rule of tpl.optional_rules) {
        const fallback = tpl.defaults?.[rule.param] ?? false;
        const current = rule.param in state.params ? state.params[rule.param] : fallback;
        const { wrap, box } = checkbox(`${rule.id} · ${rule.name}`, current === true, {
          hint: `${rule.summary} Turning it on counts as a trial.`,
        });
        const marker = el("span", "quant-changed", "");
        const mark = () => {
          const changed = box.checked !== fallback;
          wrap.classList.toggle("is-changed", changed);
          marker.textContent = changed ? "Changed from the default (off)" : "";
        };
        box.addEventListener("change", mark);
        mark();
        wrap.appendChild(marker);
        rules.appendChild(wrap);
        readers.push([rule.param, fallback, () => ({ value: box.checked })]);
      }
      body.appendChild(rules);
    }

    const next = button("Next", { variant: "primary", iconName: "chevron-right" });
    next.addEventListener("click", () => {
      clearInvalid(body);
      slot.replaceChildren();
      const nameText = name.value.trim();
      if (!checkName()) {
        name.focus();
        return;
      }
      const trialCount = readNumber(trials.control, trials.rule);
      if (trialCount.error) {
        flagInvalid(trials.control, slot, trialCount.error);
        return;
      }
      const params = {};
      for (const [key, fallback, read] of readers) {
        const result = read();
        if (result.error) {
          flagInvalid(read.control, slot, result.error);
          return;
        }
        if (!same(result.value, fallback)) params[key] = result.value;
      }
      state.name = nameText;
      state.offlineTrials = trialCount.value ?? 0;
      state.params = params;
      go(state.step + 1);
    });
    actions.append(backButton(), next);
  }

  // --- 3. universe ----------------------------------------------------------------------

  function issuesBlock(issues) {
    const wrap = el("div", "quant-issues");
    const refuse = issues.filter((issue) => issue.level === "refuse");
    const warn = issues.filter((issue) => issue.level !== "refuse");
    if (refuse.length) {
      wrap.appendChild(el("p", "quant-label", `Refused (${refuse.length})`));
      wrap.appendChild(sentenceList(refuse.map(issueSentence), "quant-issues-refuse"));
    }
    if (warn.length) {
      wrap.appendChild(el("p", "quant-label", `Warnings (${warn.length})`));
      wrap.appendChild(sentenceList(warn.map(issueSentence), "quant-issues-warn"));
    }
    return wrap;
  }

  function renderUniverse(body, actions, slot) {
    const tpl = template();
    const fitting = presets.filter((preset) => (preset.templates || []).includes(tpl.key));
    const listAllowed = tpl.universe_kind !== "rule";
    const choice = el("fieldset", "quant-options");
    choice.appendChild(el("legend", "quant-label", "Choose the universe"));
    const radio = (value, checked, disabled = false) => {
      const node = el("input");
      node.type = "radio";
      node.name = "quant-universe";
      node.value = value;
      node.checked = checked;
      node.disabled = disabled;
      return node;
    };
    const currentKind = state.universe?.kind || (fitting.length ? "preset" : "custom");
    for (const preset of fitting) {
      const option = el("label", "quant-option");
      const main = el("div", "quant-option-body");
      const top = el("div", "quant-option-head");
      top.append(el("span", "quant-option-title", preset.name), badge(preset.kind === "rule" ? "Rule" : `${preset.tickers.length} tickers`, "muted"));
      main.appendChild(top);
      main.appendChild(el("p", "quant-hint", preset.description));
      if (preset.tickers?.length) main.appendChild(el("p", "quant-tickers", preset.tickers.join(" ")));
      main.appendChild(el("p", "quant-hint", `Frozen on ${preset.created}; not chosen with hindsight.`));
      // A list derived from this preset (R137) keeps its preset picked, so going Back shows the check again.
      const mine = (currentKind === "preset" || currentKind === "derived") && state.universe?.preset === preset.key;
      option.append(radio(`preset:${preset.key}`, mine), main);
      choice.appendChild(option);
    }
    if (!fitting.length) choice.appendChild(emptyState("No preset fits this template."));
    const customOption = el("label", "quant-option");
    const customBody = el("div", "quant-option-body");
    const customHead = el("div", "quant-option-head");
    customHead.append(el("span", "quant-option-title", "Custom ticker list"), hindsightBadge());
    customBody.appendChild(customHead);
    customBody.appendChild(
      el(
        "p",
        "quant-hint",
        listAllowed
          ? "A list you choose is labelled hindsight-selected: picking names you already know did well flatters any backtest."
          : "This template builds its universe by rule, so a custom list is not allowed."
      )
    );
    customOption.append(radio("custom", currentKind === "custom" && listAllowed, !listAllowed), customBody);
    choice.appendChild(customOption);
    body.appendChild(choice);

    // R136: a list preset is judged here as Create will judge it - refusals first, warnings
    // apart - and, refused over named tickers only, offered without them (R137).
    const presetCheck = el("div", "quant-validation quant-preset-check");
    presetCheck.setAttribute("aria-live", "polite");
    body.appendChild(presetCheck);
    const checks = new Map(); // preset key -> the check's answer, for this visit to the step
    let checkSeq = 0;
    const pickedPreset = () => {
      const picked = choice.querySelector('input[name="quant-universe"]:checked');
      return picked?.value.startsWith("preset:") ? fitting.find((preset) => `preset:${preset.key}` === picked.value) || null : null;
    };

    /* R138: a broker-rule issue (not tradable, not fractionable, not yet checked) can be settled
       by asking the broker. One read-only lookup of the tickers those issues name - a job, one
       at a time - and, when it has finished, `recheck` judges the universe again. The finished
       job's sentence outlives the redraw it causes. */
    let brokerNote = null;
    function brokerLine(job) {
      if (job?.status === "queued") return "The broker check is queued.";
      if (job?.status === "running") return "Asking the broker…";
      if (job?.status === "succeeded") {
        const out = job.result || {};
        const count = (value) => fmtNum(Number(value) || 0, 0);
        return `The broker answered for ${count(out.checked)} ${Number(out.checked) === 1 ? "ticker" : "tickers"}: ${count(out.tradable)} tradable, ${count(out.fractionable)} fractionable, ${count(out.unknown)} it does not list.`;
      }
      if (job?.status === "cancelled") return "The broker check was cancelled.";
      return job?.error ? `The broker check failed: ${String(job.error)}` : "The broker check failed.";
    }
    function brokerCheck(issues, recheck) {
      const tickers = [...new Set(issues.filter((issue) => issue.rule === "broker" && issue.ticker).map((issue) => issue.ticker))].slice(0, 100);
      if (!tickers.length && !brokerNote) return null;
      const box = el("div", "quant-broker-check");
      const status = brokerNote ? message(brokerNote.text, brokerNote.tone) : el("p", "quant-hint");
      if (!tickers.length) {
        box.appendChild(status);
        return box;
      }
      box.appendChild(
        el(
          "p",
          "quant-hint",
          `Ask the broker whether ${tickers.join(", ")} can be traded and bought in fractions. A read-only lookup: it places no order.`
        )
      );
      const ask = button("Check at the broker", { iconName: "magnifying-glass", label: `Check ${tickers.join(", ")} at the broker` });
      box.append(ask, status);
      let line = status;
      const show = (text, tone = null) => {
        const node = tone ? message(text, tone) : el("p", "quant-hint", text);
        line.replaceWith(node);
        line = node;
      };
      ask.addEventListener("click", async () => {
        const mine = seq;
        const here = () => live(mine) && box.isConnected;
        const posted = await busy(ask, () => send("/tickers/broker-check", { method: "POST", json: { tickers } }));
        if (!here() || !posted) return;
        if (!posted.ok) {
          refuse(slot, posted);
          return;
        }
        ask.disabled = true;
        show(brokerLine(posted.data));
        // The route answers a queued job, or the one already in flight (202 or 200).
        const done = await pollJob(posted.data.id, {
          isCurrent: here,
          onUpdate: (update) => {
            if (update.ok) show(brokerLine(update.data));
          },
        });
        if (!here() || !done) return;
        ask.disabled = false;
        if (!done.ok) {
          refuse(slot, done);
          return;
        }
        const succeeded = done.data.status === "succeeded";
        brokerNote = { text: brokerLine(done.data), tone: succeeded ? "ok" : "error" };
        show(brokerNote.text, brokerNote.tone);
        announce(brokerNote.text);
        if (succeeded) recheck();
      });
      return box;
    }

    // The custom list editor.
    const editor = el("div", "quant-universe-editor");
    const list = textarea({ name: "tickers", rows: 4, value: state.universe?.kind === "custom" ? state.universe.tickers.join(" ") : "" });
    list.spellcheck = false;
    editor.appendChild(field("Tickers", list, { hint: "Separate with spaces or commas. Up to 500." }));
    const searchRow = el("div", "quant-field-row");
    const query = input("search", { name: "q", maxLength: 16, pattern: "[A-Za-z0-9.\\-]{1,16}", autocomplete: "off", spellcheck: false });
    const searchBtn = button("Search", { iconName: "magnifying-glass" });
    searchRow.append(field("Find a ticker", query, { hint: "Letters, digits, dot or hyphen; up to 16." }), searchBtn);
    const results = el("div", "quant-search-results");
    results.setAttribute("aria-live", "polite");
    const validateBtn = button("Validate list", { iconName: "circle-check" });
    const verdict = el("div", "quant-validation");
    editor.append(searchRow, results, validateBtn, verdict);
    body.appendChild(editor);

    const overrides = { ...(state.universe?.kind === "custom" ? state.universe.asset_classes : {}) };
    const syncEditor = () => {
      const picked = choice.querySelector('input[name="quant-universe"]:checked');
      editor.hidden = picked?.value !== "custom";
      const preset = pickedPreset();
      if (preset?.kind === "list") checkPreset(preset);
      else {
        checkSeq += 1;
        presetCheck.replaceChildren();
      }
    };
    choice.addEventListener("change", syncEditor);

    /** `POST /universe/check` for a list preset, once per visit; null when it could not answer. */
    async function checkPreset(preset) {
      if (checks.has(preset.key)) {
        showPresetCheck(preset, checks.get(preset.key));
        return checks.get(preset.key);
      }
      const ask = ++checkSeq;
      const mine = seq;
      presetCheck.replaceChildren(loading(`Checking ${preset.name} against the instrument reference…`));
      const result = await send("/universe/check", {
        method: "POST",
        json: { template: tpl.key, universe: { kind: "preset", preset: preset.key } },
      });
      if (!live(mine) || !presetCheck.isConnected) return null;
      if (!result.ok) {
        if (ask === checkSeq) {
          presetCheck.replaceChildren();
          refuse(slot, result);
        }
        return null;
      }
      checks.set(preset.key, result.data);
      if (ask === checkSeq) showPresetCheck(preset, result.data);
      return result.data;
    }

    function showPresetCheck(preset, out) {
      const refusals = Array.isArray(out.refusals) ? out.refusals : [];
      const warnings = Array.isArray(out.warnings) ? out.warnings : [];
      const count = Array.isArray(out.tickers) ? out.tickers.length : preset.tickers.length;
      presetCheck.replaceChildren(
        el(
          "p",
          "quant-hint",
          out.reference_as_of ? `Checked against the instrument reference as of ${out.reference_as_of}.` : "The instrument reference has not been loaded yet."
        )
      );
      presetCheck.appendChild(
        out.valid
          ? message(`All ${count} tickers in ${preset.name} pass the ticker rules.`, "ok")
          : message(`${preset.name} cannot be used as frozen: the ticker rules refuse it, as listed below.`, "error")
      );
      if (refusals.length || warnings.length) presetCheck.appendChild(issuesBlock([...refusals, ...warnings]));
      const broker = brokerCheck([...refusals, ...warnings], () => {
        checks.delete(preset.key);
        if (pickedPreset() === preset) checkPreset(preset);
      });
      if (broker) presetCheck.appendChild(broker);
      if (out.valid) return;
      const derivable = out.derivable;
      if (!derivable) {
        presetCheck.appendChild(el("p", "quant-hint", "Dropping the refused tickers would not leave a list this template accepts. Choose another universe."));
        return;
      }
      const box = el("div", "quant-derive");
      const head = el("div", "quant-option-head");
      head.append(el("span", "quant-option-title", "Use this preset without the refused tickers"), hindsightBadge());
      box.appendChild(head);
      box.appendChild(
        el(
          "p",
          "quant-hint",
          `Creates a custom list of the other ${derivable.tickers.length} tickers. Like any list you choose, it is labelled hindsight-selected. The version records that it came from ${preset.name} (frozen ${derivable.preset_created}) and which rule dropped each ticker, so the audit trail shows a rule removed it, not its performance.`
        )
      );
      box.appendChild(droppedList(derivable.dropped));
      box.appendChild(el("p", "quant-tickers", derivable.tickers.join(" ")));
      const use = button("Use this preset without the refused tickers", {
        iconName: "chevron-right",
        label: `Use ${preset.name} without ${derivable.drop.join(", ")}`,
      });
      use.addEventListener("click", () => {
        state.universe = {
          kind: "derived",
          preset: preset.key,
          preset_created: derivable.preset_created,
          drop: [...derivable.drop],
          tickers: [...derivable.tickers],
          asset_classes: { ...derivable.asset_classes },
          dropped: derivable.dropped,
        };
        state.validated = null;
        go(state.step + 1);
      });
      box.appendChild(use);
      presetCheck.appendChild(box);
    }
    syncEditor();

    function showValidation(result) {
      verdict.replaceChildren();
      const out = result.data;
      verdict.appendChild(out.valid ? message(`${out.tickers.length} tickers can be used.`, "ok") : message("Some tickers were refused.", "error"));
      if (out.issues?.length) verdict.appendChild(issuesBlock(out.issues));
      const broker = brokerCheck(out.issues || [], () => {
        if (!editor.hidden) validate();
      });
      if (broker) verdict.appendChild(broker);
      const assumed = (out.issues || []).filter((issue) => issue.code === "asset_class_assumed" && issue.ticker);
      if (assumed.length && catalog.asset_classes?.length) {
        const grid = el("div", "quant-grid");
        for (const issue of assumed) {
          grid.appendChild(
            selectField({
              id: nextId("quant-class"),
              label: `Asset class of ${issue.ticker}`,
              options: catalog.asset_classes.map((value) => [value, humanize(value)]),
              value: overrides[issue.ticker] || out.asset_classes?.[issue.ticker] || "other",
              onChange: (value) => {
                overrides[issue.ticker] = value;
                if (state.validated) state.validated.asset_classes = { ...overrides };
              },
            })
          );
        }
        verdict.appendChild(grid);
      }
    }

    searchBtn.addEventListener("click", async () => {
      const q = query.value.trim();
      if (!TICKER.test(q)) {
        flagInvalid(query, slot, "Search for 1 to 16 letters, digits, dots or hyphens.");
        return;
      }
      query.removeAttribute("aria-invalid");
      const mine = seq;
      const result = await busy(searchBtn, () => send(`/tickers/search?q=${encodeURIComponent(q)}&template=${encodeURIComponent(tpl.key)}`));
      if (!live(mine) || !result) return;
      if (!result.ok) {
        refuse(slot, result);
        return;
      }
      const found = result.data?.results || [];
      results.replaceChildren(
        el("p", "quant-hint", result.data?.as_of ? `Instrument reference as of ${result.data.as_of}.` : "The instrument reference has not been loaded yet.")
      );
      if (!found.length) {
        results.appendChild(emptyState("No ticker matches."));
        return;
      }
      const ul = el("ul", "quant-search-list");
      for (const item of found) {
        const li = el("li", "quant-search-item");
        const text = el("div", "quant-search-text");
        text.appendChild(el("span", "quant-option-title", item.ticker));
        text.appendChild(
          el(
            "span",
            "quant-hint",
            [humanize(item.kind), item.exchange, item.sector, `${fmtNum(item.sessions, 0)} sessions`, item.median_dollar_volume ? `${fmtMoney(item.median_dollar_volume)} a day` : null]
              .filter(Boolean)
              .join(" · ")
          )
        );
        if (item.issues?.length) text.appendChild(sentenceList(item.issues.map(issueSentence), "quant-issues"));
        const add = button("Add", { iconName: "plus", label: `Add ${item.ticker}` });
        add.addEventListener("click", () => {
          const tickers = parseTickers(list.value);
          if (!tickers.includes(item.ticker)) tickers.push(item.ticker);
          list.value = tickers.join(" ");
          state.validated = null;
          announce(`${item.ticker} added.`);
        });
        li.append(text, add);
        ul.appendChild(li);
      }
      results.appendChild(ul);
    });
    query.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        searchBtn.click();
      }
    });
    list.addEventListener("input", () => {
      state.validated = null;
    });

    async function validate() {
      const tickers = parseTickers(list.value);
      if (!tickers.length) {
        flagInvalid(list, slot, "Enter at least one ticker.");
        return null;
      }
      const bad = tickers.find((ticker) => !TICKER.test(ticker));
      if (bad) {
        flagInvalid(list, slot, `${bad} is not a ticker: use letters, digits, dots or hyphens, up to 16.`);
        return null;
      }
      if (tickers.length > 500) {
        flagInvalid(list, slot, "A custom list holds at most 500 tickers.");
        return null;
      }
      list.removeAttribute("aria-invalid");
      const mine = seq;
      const asset = Object.fromEntries(Object.entries(overrides).filter(([ticker]) => tickers.includes(ticker)));
      const result = await busy(validateBtn, () =>
        send("/tickers/validate", { method: "POST", json: { template: tpl.key, tickers, asset_classes: asset } })
      );
      if (!live(mine) || !result) return null;
      if (!result.ok) {
        refuse(slot, result);
        return null;
      }
      slot.replaceChildren();
      showValidation(result);
      state.validated = { text: list.value, valid: result.data.valid, tickers: result.data.tickers, asset_classes: asset };
      return state.validated;
    }
    validateBtn.addEventListener("click", validate);

    const next = button("Next", { variant: "primary", iconName: "chevron-right" });
    next.addEventListener("click", async () => {
      const picked = choice.querySelector('input[name="quant-universe"]:checked');
      if (!picked) {
        showMessage(slot, "Choose a preset or a custom list.", "error");
        choice.querySelector("input:not(:disabled)")?.focus();
        return;
      }
      if (picked.value.startsWith("preset:")) {
        const preset = pickedPreset();
        if (preset?.kind === "list") {
          const out = await busy(next, () => checkPreset(preset));
          if (!out || !presetCheck.isConnected) return;
          if (!out.valid) {
            const derived = state.universe?.kind === "derived" && state.universe.preset === preset.key ? state.universe : null;
            const same = derived && out.derivable && [...out.derivable.drop].sort().join(" ") === [...derived.drop].sort().join(" ");
            if (same) {
              // Back from Create with the derived list still current: keep it.
              go(state.step + 1);
              return;
            }
            const use = presetCheck.querySelector(".quant-derive button");
            showMessage(
              slot,
              use ? "This preset is refused as frozen. Use it without the refused tickers, or choose another universe." : "This preset is refused as frozen. Choose another universe.",
              "error"
            );
            (use || picked).focus();
            return;
          }
        }
        state.universe = { kind: "preset", preset: picked.value.slice("preset:".length) };
        go(state.step + 1);
        return;
      }
      const checked = state.validated && state.validated.text === list.value ? state.validated : await validate();
      if (!checked) return;
      if (!checked.valid) {
        showMessage(slot, "Fix the refused tickers before continuing.", "error");
        list.focus();
        return;
      }
      // Overrides only for the tickers the list still holds (R90).
      const assetClasses = Object.fromEntries(Object.entries(overrides).filter(([ticker]) => checked.tickers.includes(ticker)));
      state.universe = { kind: "custom", tickers: checked.tickers, asset_classes: assetClasses };
      go(state.step + 1);
    });
    actions.append(backButton(), next);
  }

  // --- 4. create ------------------------------------------------------------------------

  function universeText() {
    const universe = state.universe;
    if (!universe) return "—";
    const name = (key) => presets.find((preset) => preset.key === key)?.name || key;
    if (universe.kind === "preset") return name(universe.preset);
    if (universe.kind === "derived") {
      return `${name(universe.preset)} without ${universe.drop.join(", ")}: a custom list of ${universe.tickers.length}: ${universe.tickers.join(" ")}`;
    }
    return `Custom list of ${universe.tickers.length}: ${universe.tickers.join(" ")}`;
  }

  /** A derived list is sent as the preset and the tickers to drop: the server re-derives it and
   *  refuses a `drop` that is no longer exactly what the rules refuse (R137). */
  function universeBody(universe) {
    if (universe.kind === "preset") return { kind: "preset", preset: universe.preset };
    if (universe.kind === "derived") return { kind: "derived", preset: universe.preset, drop: universe.drop };
    return { kind: "custom", tickers: universe.tickers, asset_classes: universe.asset_classes };
  }

  /** The body Create sends, and the duplicate check before it (R128). */
  function createBody() {
    return {
      name: state.name,
      template: template().key,
      params: state.params,
      universe: universeBody(state.universe),
      offline_trials: state.offlineTrials,
    };
  }

  /** R128: other deployments' versions with this exact configuration, named before Create. A
   *  warning only - Create stays available - and a check that fails says nothing. */
  function checkDuplicates(host) {
    const mine = seq;
    send("/deployments/preview", { method: "POST", json: createBody() }).then((result) => {
      if (!live(mine) || !result.ok) return;
      const duplicates = Array.isArray(result.data?.duplicates) ? result.data.duplicates : [];
      if (!duplicates.length) return;
      const list = el("ul", "quant-sentences quant-issues-warn quant-duplicates-list");
      for (const dup of duplicates) {
        const item = el("li", "", `Same configuration as ${dup.name} (version ${dup.version})`);
        const open = button("Open", { iconName: "chevron-right", label: `Open ${dup.name}` });
        open.addEventListener("click", () => ctx.openDeployment?.(dup.deployment_id));
        item.append(" ", open);
        list.appendChild(item);
      }
      host.replaceChildren(
        message("This configuration already exists. Create it only if you mean to run the same configuration again.", "warn"),
        list
      );
    });
  }

  function renderCreate(body, actions, slot) {
    const tpl = template();
    syncName();
    const changed = Object.entries(state.params);
    body.appendChild(
      facts([
        ["Name", state.name],
        ["Template", `${tpl.label} · ${tpl.name}`],
        ["Changed parameters", changed.length ? changed.map(([key, value]) => `${key} = ${String(value)}`).join(", ") : "None: the published defaults"],
        ["Universe", universeText()],
        ["Offline trials", fmtNum(state.offlineTrials, 0)],
      ])
    );
    if (state.universe?.kind === "custom" || state.universe?.kind === "derived") body.appendChild(hindsightBadge());
    if (state.universe?.kind === "derived") {
      body.appendChild(el("p", "quant-label", "Dropped from the preset by its rules"));
      body.appendChild(droppedList(state.universe.dropped));
    }
    const duplicates = el("div", "quant-duplicates");
    body.appendChild(duplicates);
    checkDuplicates(duplicates);
    const create = button("Create deployment", { variant: "primary", iconName: "plus" });
    create.addEventListener("click", async () => {
      const mine = seq;
      const json = createBody();
      const result = await busy(create, () => send("/deployments", { method: "POST", json }));
      if (!live(mine) || !result) return;
      if (!result.ok) {
        refuse(slot, result);
        return;
      }
      state.deployment = result.data;
      ctx.invalidate?.("deployments", "overview");
      announce(`${result.data.name} created as a draft.`);
      go(FIRST_AFTER_CREATE);
      const warnings = result.data.warnings || [];
      if (warnings.length) {
        const host = panel.querySelector(".quant-msg-slot");
        host.replaceChildren(message("Created, with warnings:", "warn"), sentenceList(warnings.map(issueSentence), "quant-issues"));
      }
    });
    actions.append(backButton(), create);
  }

  // --- 8a. budget and dollar limits (a launch sub-view, R142) -----------------------------

  /* Research access (ADR-037) never reaches the sub-views: limits, budgets and risk are the
     admin's, so the launch step offers them only to the admin. */
  function renderLimits(body, actions, slot) {
    const dep = state.deployment;
    const stored = dep.limits || {};
    const context = el("div", "quant-context");
    context.appendChild(loading("Loading the account limits…"));
    body.appendChild(context);
    const mine = seq;
    send("/limits").then((result) => {
      if (!live(mine)) return;
      const limits = result.ok ? result.data?.limits : null;
      context.replaceChildren(
        limits
          ? facts([
              ["Total capital cap", fmtMoney(limits.total_capital_cap)],
              ["Already allocated", fmtMoney(result.data.allocated_total)],
              ["Account order cap", fmtMoney(limits.max_order_notional)],
              ["Account daily cap", fmtMoney(limits.max_daily_notional)],
            ])
          : message("The account-wide limits are not set yet. Set them on the Limits tab before activating.", "warn")
      );
    });

    const form = el("div", "quant-grid");
    const capital = numberField("Allocated capital ($)", stored.allocated_capital, MONEY, { name: "allocated_capital" });
    const order = numberField("Max per order ($)", stored.max_order_notional, MONEY, { name: "max_order_notional" });
    const daily = numberField("Max traded per day ($)", stored.max_daily_notional, MONEY, { name: "max_daily_notional" });
    const position = numberField("Max per position ($)", stored.max_position_notional, MONEY, { name: "max_position_notional" });
    form.append(capital.wrap, order.wrap, daily.wrap, position.wrap);
    body.appendChild(el("h4", "quant-subtitle", "Dollar limits"));
    body.appendChild(form);

    const budget = dep.budget || {};
    const budgetGrid = el("div", "quant-grid");
    const vol = numberField("Risk budget (annual volatility)", budget.is_default ? null : budget.budget_vol, { required: false, above: 0, max: 0.25, decimals: 6 }, {
      hint: "A fraction, e.g. 0.05. Leave empty for the equal per-cluster budget.",
      name: "budget_vol",
    });
    const cluster = input("text", { name: "cluster_override", value: budget.cluster_override ?? "", maxLength: 64, autocomplete: "off" });
    budgetGrid.append(vol.wrap, field("Cluster override", cluster, { hint: "Optional; leave empty for the worker's clustering." }));
    body.appendChild(el("h4", "quant-subtitle", "Risk budget"));
    body.appendChild(budgetGrid);

    const save = button("Save and return", { variant: "primary", iconName: "check", note: "Raising a stored limit needs re-authentication" });
    save.addEventListener("click", async () => {
      const values = readAll(
        [
          [capital.control, capital.rule],
          [order.control, order.rule],
          [daily.control, daily.rule],
          [position.control, position.rule],
          [vol.control, vol.rule],
        ],
        body,
        slot
      );
      if (!values) return;
      const [allocated, maxOrder, maxDaily, maxPosition, budgetVol] = values;
      if (maxOrder > maxDaily) return flagInvalid(order.control, slot, "The per-order cap cannot be above the daily cap.");
      if (maxPosition > allocated) return flagInvalid(position.control, slot, "The position cap cannot be above the allocated capital.");
      const clusterText = cluster.value.trim();
      const mineSave = seq;
      const id = encodeURIComponent(deploymentId());
      const result = await busy(save, () =>
        withStepUp(
          ctx.user(),
          () =>
            send(`/deployments/${id}/limits`, {
              method: "PUT",
              json: { allocated_capital: allocated, max_order_notional: maxOrder, max_daily_notional: maxDaily, max_position_notional: maxPosition },
            }),
          { current: () => live(mineSave) }
        )
      );
      if (!live(mineSave) || !result) return;
      if (!result.ok) return refuse(slot, result);
      setDeployment(result.data);
      const budgetChanged = budgetVol !== (budget.is_default ? null : budget.budget_vol) || (clusterText || null) !== (budget.cluster_override ?? null);
      if (budgetChanged) {
        const saved = await busy(save, () =>
          withStepUp(
            ctx.user(),
            () =>
              send("/budgets", {
                method: "PUT",
                json: { budgets: [{ deployment_id: deploymentId(), budget_vol: budgetVol, cluster_override: clusterText || null }] },
              }),
            { current: () => live(mineSave) }
          )
        );
        if (!live(mineSave) || !saved) return;
        if (!saved.ok) return refuse(slot, saved);
        await refreshDeployment(mineSave);
      }
      closeSub("Limits saved.");
    });
    actions.append(subBack(), save);
  }

  // --- 8b. risk thresholds (a launch sub-view, R142) ---------------------------------------

  function optionalNumber(label, value, rule, hint) {
    const { wrap, box } = checkbox(`${label}: on`, value !== null && value !== undefined);
    const num = numberField(label, value ?? "", { ...rule, required: false }, { hint });
    const sync = () => {
      num.control.disabled = !box.checked;
    };
    box.addEventListener("change", sync);
    sync();
    const group = el("div", "quant-optional");
    group.append(wrap, num.wrap);
    return {
      wrap: group,
      read() {
        if (!box.checked) return { value: null };
        const result = readNumber(num.control, { ...num.rule, required: true });
        return result;
      },
      control: num.control,
    };
  }

  function renderRisk(body, actions, slot) {
    const risk = state.deployment.risk || {};
    body.appendChild(
      el(
        "p",
        "quant-hint",
        risk.is_default
          ? "These are the §10 defaults. Change any, or keep them. Loosening a threshold needs re-authentication."
          : "These are this deployment's stored thresholds. Loosening one needs re-authentication."
      )
    );
    const frac = { above: 0, below: 1, decimals: 6 };
    const mult = { min: 1, max: 5, decimals: 6 };
    const stopLoss = optionalNumber("Stop-loss", risk.stop_loss_pct, frac, "A fraction of the entry price, e.g. 0.08.");
    const dailyLoss = optionalNumber("Daily loss limit", risk.daily_loss_pct, frac, "A positive fraction of NAV, e.g. 0.05.");
    const breakdown = optionalNumber("Breakdown multiple", risk.breakdown_multiple, mult, "1 to 5.");
    const volBreach = optionalNumber("Volatility breach multiple", risk.vol_breach_multiple, mult, "1 to 5.");
    const reentry = numberField("Re-entry cooldown (sessions)", risk.reentry_cooldown_sessions ?? 5, { integer: true, min: 0, max: 63 });
    const losing = numberField("Cooldown after a losing stop (sessions)", risk.losing_stop_cooldown_sessions ?? 31, { integer: true, min: 0, max: 63 });
    let trailingKind = risk.trailing_stop_kind ?? "off";
    let stopCheck = risk.stop_check ?? "close";
    const trailingValue = numberField("Trailing stop value", risk.trailing_stop_value ?? "", { required: false, above: 0, max: 10, decimals: 6 }, {
      hint: "A fraction for a percentage stop (below 1); k × ATR(20) for an ATR stop.",
    });
    trailingValue.control.disabled = trailingKind === "off";
    const ladder = checkbox("Drawdown ladder", risk.drawdown_ladder !== false);
    const active = checkbox("Active breakdown", risk.active_breakdown !== false);

    const grid = el("div", "quant-grid");
    grid.append(
      stopLoss.wrap,
      selectField({
        id: nextId("quant-trailing"),
        label: "Trailing stop",
        options: [
          ["off", "Off"],
          ["pct", "Percentage"],
          ["atr", "ATR multiple"],
        ],
        value: trailingKind,
        onChange: (value) => {
          trailingKind = value;
          // No value applies with the stop off: a disabled field says so (R90).
          trailingValue.control.disabled = value === "off";
        },
      }),
      trailingValue.wrap,
      reentry.wrap,
      losing.wrap,
      selectField({
        id: nextId("quant-stopcheck"),
        label: "Stops checked at",
        options: [
          ["close", "The close"],
          ["intraday", "Intraday"],
        ],
        value: stopCheck,
        onChange: (value) => {
          stopCheck = value;
        },
      }),
      dailyLoss.wrap,
      breakdown.wrap,
      volBreach.wrap,
      ladder.wrap,
      active.wrap
    );
    body.appendChild(grid);

    const save = button("Save and return", { variant: "primary", iconName: "check", note: "Loosening needs re-authentication" });
    save.addEventListener("click", async () => {
      clearInvalid(body);
      const read = {};
      for (const [key, part] of [
        ["stop_loss_pct", stopLoss],
        ["daily_loss_pct", dailyLoss],
        ["breakdown_multiple", breakdown],
        ["vol_breach_multiple", volBreach],
      ]) {
        const result = part.read();
        if (result.error) return flagInvalid(part.control, slot, result.error);
        read[key] = result.value;
      }
      const counts = readAll(
        [
          [reentry.control, reentry.rule],
          [losing.control, losing.rule],
        ],
        body,
        slot
      );
      if (!counts) return;
      let trailing = null;
      if (trailingKind !== "off") {
        const result = readNumber(trailingValue.control, { ...trailingValue.rule, required: true, below: trailingKind === "pct" ? 1 : null });
        if (result.error) return flagInvalid(trailingValue.control, slot, result.error);
        trailing = result.value;
      }
      const json = {
        ...read,
        trailing_stop_kind: trailingKind === "off" ? null : trailingKind,
        trailing_stop_value: trailing,
        reentry_cooldown_sessions: counts[0],
        losing_stop_cooldown_sessions: counts[1],
        stop_check: stopCheck,
        drawdown_ladder: ladder.box.checked,
        active_breakdown: active.box.checked,
      };
      const mine = seq;
      const result = await busy(save, () =>
        withStepUp(ctx.user(), () => send(`/deployments/${encodeURIComponent(deploymentId())}/risk`, { method: "PUT", json }), {
          current: () => live(mine),
        })
      );
      if (!live(mine) || !result) return;
      if (!result.ok) return refuse(slot, result);
      setDeployment(result.data);
      closeSub("Risk thresholds saved.");
    });
    actions.append(subBack(), save);
  }

  // --- 5. pre-registration ---------------------------------------------------------------

  function renderPrereg(body, actions, slot) {
    const existing = state.deployment.current_version?.preregistration;
    const next = button("Next", { variant: "primary", iconName: "chevron-right" });
    next.addEventListener("click", () => go(state.step + 1));
    if (existing) {
      body.appendChild(message("This version is pre-registered. A pre-registration is written once and never replaced.", "ok"));
      body.appendChild(preregistrationFacts(existing));
      actions.append(backButton(), next);
      return;
    }
    const rules = catalog.preregistration || {};
    body.appendChild(
      message("Write the hypothesis and pass/fail thresholds before the first backtest. It is written once and can never be replaced.", "warn")
    );
    // R144: prefilled from the template's catalog text, never past the maximum; what the user
    // typed is kept over Back and Next and never overwritten.
    const tpl = template();
    const prefill = [
      ["Edge source", tpl?.edge_source],
      ["Persists because", tpl?.persists_because],
      ["Fails when", tpl?.fails_when],
    ]
      .filter(([, text]) => text)
      .map(([label, text]) => `${label}: ${/[.!?]$/.test(text) ? text : `${text}.`}`)
      .join(" ")
      .slice(0, rules.hypothesis_max ?? 4000);
    const hypothesis = textarea({
      name: "hypothesis",
      rows: 5,
      minLength: rules.hypothesis_min ?? 20,
      maxLength: rules.hypothesis_max ?? 4000,
      value: state.hypothesis ?? prefill,
    });
    hypothesis.addEventListener("input", () => {
      state.hypothesis = hypothesis.value;
    });
    const metrics = textarea({ name: "metrics", rows: 3, value: "return_risk.sharpe\nreturn_risk.max_drawdown" });
    metrics.spellcheck = false;
    const maxDd = numberField("Max drawdown limit", "", { above: 0, max: 1 }, {
      hint: "Required. A fraction, e.g. 0.25: the version fails if its drawdown is deeper.",
      name: "max_drawdown_limit",
    });
    const sharpe = numberField("Published Sharpe", "", { required: false, above: 0, max: 5 }, {
      hint: "Optional, with its source: the Sharpe the literature reports.",
      name: "published_sharpe",
    });
    const source = input("text", { name: "published_source", maxLength: rules.source_max ?? 500, autocomplete: "off" });
    body.append(
      field("Hypothesis", hypothesis, { hint: `${rules.hypothesis_min ?? 20} to ${rules.hypothesis_max ?? 4000} characters: what edge, and why it should persist.` }),
      field("Metrics judged", metrics, { hint: `One per line, at most ${rules.max_metrics ?? 40}, each up to ${rules.metric_name_max ?? 100} characters.` })
    );
    const grid = el("div", "quant-grid");
    grid.append(maxDd.wrap, sharpe.wrap, field("Published source", source, { hint: "The paper or book the published Sharpe comes from." }));
    body.appendChild(grid);

    // Gates may only tighten: a `min` gate may rise, a `max` gate may fall.
    const gates = el("details", "quant-gates-edit");
    gates.appendChild(el("summary", "", "Tighten gates (optional)"));
    const gateGrid = el("div", "quant-grid");
    const gateInputs = [];
    for (const [name, fallback] of Object.entries(rules.gate_defaults || {})) {
      const direction = rules.gate_directions?.[name];
      const rule = direction === "max" ? { max: fallback } : { min: fallback };
      const num = numberField(humanize(name), fallback, rule, {
        hint: direction === "max" ? `At most ${fallback} (the default); lower is tighter.` : `At least ${fallback} (the default); higher is tighter.`,
        name,
      });
      gateGrid.appendChild(num.wrap);
      gateInputs.push([name, fallback, num]);
    }
    gates.appendChild(gateGrid);
    body.appendChild(gates);

    const save = button("Pre-register", { variant: "primary", iconName: "lock" });
    save.addEventListener("click", async () => {
      clearInvalid(body);
      const text = hypothesis.value;
      const min = rules.hypothesis_min ?? 20;
      if (text.trim().length < min || text.length > (rules.hypothesis_max ?? 4000)) {
        return flagInvalid(hypothesis, slot, `Write a hypothesis of ${min} to ${rules.hypothesis_max ?? 4000} characters.`);
      }
      const names = metrics.value.split("\n").map((line) => line.trim()).filter(Boolean);
      if (!names.length || names.length > (rules.max_metrics ?? 40)) {
        return flagInvalid(metrics, slot, `Name 1 to ${rules.max_metrics ?? 40} metrics, one per line.`);
      }
      if (names.some((item) => item.length > (rules.metric_name_max ?? 100)) || new Set(names).size !== names.length) {
        return flagInvalid(metrics, slot, "Each metric name must be distinct and short enough.");
      }
      const values = readAll(
        [
          [maxDd.control, maxDd.rule],
          [sharpe.control, sharpe.rule],
        ],
        body,
        slot
      );
      if (!values) return;
      const [maxDrawdown, publishedSharpe] = values;
      const sourceText = source.value.trim();
      if ((publishedSharpe === null) !== (sourceText === "")) {
        return flagInvalid(publishedSharpe === null ? sharpe.control : source, slot, "Give the published Sharpe and its source together, or neither.");
      }
      const tightened = {};
      for (const [name, fallback, num] of gateInputs) {
        const result = readNumber(num.control, num.rule);
        if (result.error) {
          gates.open = true;
          return flagInvalid(num.control, slot, result.error);
        }
        if (!same(result.value, fallback)) tightened[name] = result.value;
      }
      const json = { hypothesis: text, metrics: names, gates: tightened, max_drawdown_limit: maxDrawdown };
      if (publishedSharpe !== null) {
        json.published_sharpe = publishedSharpe;
        json.published_source = sourceText;
      }
      const ok = await confirmAction({
        title: "Pre-register this version?",
        body: "The hypothesis, metrics and gates are written once and can never be replaced.",
        confirmLabel: "Pre-register",
        destructive: false,
      });
      if (!ok) return;
      const mine = seq;
      const result = await busy(save, () => send(`/deployments/${encodeURIComponent(deploymentId())}/preregistration`, { method: "PUT", json }));
      if (!live(mine) || !result) return;
      if (!result.ok) return refuse(slot, result);
      setDeployment(result.data);
      announce("Pre-registered.");
      go(state.step + 1);
    });
    actions.append(backButton(), save);
  }

  // --- 6. backtest ----------------------------------------------------------------------

  function progressLine(job) {
    const pct = typeof job?.progress === "number" ? ` ${Math.round(job.progress * 100)}%` : "";
    return `Backtest of ${state.deployment?.name}: ${humanize(job?.status || "queued")}${pct}.`;
  }

  async function openRun(host, runId, mine) {
    const result = await send(`/backtests/${encodeURIComponent(runId)}`);
    if (!live(mine)) return;
    if (!result.ok) {
      host.replaceChildren(message(describe(result), "error"));
      return;
    }
    state.run = result.data;
    showRun(host, result.data, {
      catalog,
      isCurrent: () => live(mine),
      onDone: (run) => {
        state.run = run;
        refreshDeployment(mine);
      },
    });
  }

  function renderBacktest(body, actions, slot) {
    const host = el("div", "quant-report-host");
    const progress = el("div", "quant-progress");
    progress.setAttribute("role", "status");
    progress.setAttribute("aria-live", "polite");
    body.append(
      el("p", "quant-hint", "A single backtest of the current version, then the sensitivity grid. The verdict waits for the grid."),
      progress,
      host
    );
    const latest = state.deployment.latest_backtest;
    if (latest && latest.deployment_version_id === state.deployment.current_version?.id) {
      host.appendChild(loading("Loading the latest report…"));
      openRun(host, latest.id, seq);
    }
    const run = button(latest ? "Run the backtest again" : "Run backtest", { variant: "primary", iconName: "play" });

    /* Polls the queued job into this step's progress region while the step is shown. Leaving
       the step (Back, Next, a redraw) detaches the region and ends the poll, but the job stays
       in `state.backtestJob`, so coming back shows its progress again instead of offering a
       second run (R88). */
    async function follow(job) {
      const mine = seq;
      const here = () => live(mine) && progress.isConnected;
      const bar = el("progress", "quant-progress-bar");
      bar.setAttribute("aria-label", "Backtest progress");
      const line = el("p", "", progressLine(job));
      progress.replaceChildren(line, bar);
      ctx.jobStatus(progressLine(job));
      run.disabled = true;
      const done = await pollJob(job.id, {
        isCurrent: here,
        onUpdate: (update) => {
          if (!update.ok) return;
          line.textContent = progressLine(update.data);
          if (typeof update.data.progress === "number") {
            bar.max = 1;
            bar.value = update.data.progress;
          }
          ctx.jobStatus(progressLine(update.data));
        },
      });
      if (!here() || !done) return;
      state.backtestJob = null;
      run.disabled = false;
      if (!done.ok) return refuse(slot, done);
      if (done.data.status !== "succeeded") {
        progress.replaceChildren(message(done.data.error ? String(done.data.error) : "The backtest did not finish.", "error"));
        ctx.jobStatus("The backtest did not finish.");
        return;
      }
      progress.replaceChildren(message("Backtest finished.", "ok"));
      ctx.jobStatus("Backtest finished.");
      // The run the job wrote; the deployment's newest run when the result names none.
      let runId = jobRunId(done.data);
      const fresh = await refreshDeployment(mine);
      if (!live(mine)) return;
      if (!runId && fresh.ok) runId = fresh.data.latest_backtest?.id;
      if (runId) openRun(host, runId, mine);
    }

    run.addEventListener("click", async () => {
      const mine = seq;
      const result = await busy(run, () =>
        send("/backtests", { method: "POST", json: { deployment_ids: [deploymentId()], mode: "single" } })
      );
      if (!live(mine) || !result) return;
      if (!result.ok) return refuse(slot, result);
      slot.replaceChildren();
      const job = result.data?.jobs?.[0];
      if (!job) return;
      state.backtestJob = { deploymentId: deploymentId(), job };
      follow(job);
    });
    if (state.backtestJob?.deploymentId === deploymentId()) follow(state.backtestJob.job);
    const next = button("Next", { variant: "primary", iconName: "chevron-right" });
    next.addEventListener("click", () => {
      if (!state.run && !state.deployment.latest_backtest) {
        showMessage(slot, "Run the backtest first.", "error");
        return;
      }
      go(state.step + 1);
    });
    actions.append(backButton(), run, next);
  }

  // --- 7. holdout -----------------------------------------------------------------------

  function renderHoldout(body, actions, slot) {
    const runId = state.run?.id || state.deployment.latest_backtest?.id;
    const result = el("div", "quant-holdout");
    const holdout = state.deployment.holdout || state.run?.holdout || null;
    result.appendChild(holdoutFacts(holdout));
    const progress = el("div", "quant-progress");
    progress.setAttribute("role", "status");
    progress.setAttribute("aria-live", "polite");
    body.append(
      el(
        "p",
        "quant-hint",
        "The holdout tests the version once on data the backtest never saw. It can be run only once per version, and its result is final."
      ),
      progress,
      result
    );
    const run = button("Run the one-time holdout", { variant: "accent", iconName: "lock" });
    run.disabled = Boolean(holdout) || !runId;
    run.addEventListener("click", async () => {
      const ok = await confirmAction({
        title: "Run the one-time holdout?",
        body: "This can be run once for this version. Its result is final and cannot be run again.",
        confirmLabel: "Run it once",
        destructive: false,
      });
      if (!ok) return;
      const mine = seq;
      const posted = await busy(run, () => send(`/backtests/${encodeURIComponent(runId)}/holdout`, { method: "POST" }));
      if (!live(mine) || !posted) return;
      if (!posted.ok) return refuse(slot, posted);
      run.disabled = true;
      progress.replaceChildren(el("p", "", "Holdout queued."));
      ctx.jobStatus("Holdout queued.");
      const done = await pollJob(posted.data.id, {
        isCurrent: () => live(mine),
        onUpdate: (update) => {
          if (!update.ok) return;
          const text = `Holdout: ${humanize(update.data.status)}.`;
          progress.replaceChildren(el("p", "", text));
          ctx.jobStatus(text);
        },
      });
      if (!live(mine) || !done) return;
      if (!done.ok) return refuse(slot, done);
      if (done.data.status !== "succeeded") {
        progress.replaceChildren(message(done.data.error ? String(done.data.error) : "The holdout did not finish.", "error"));
        return;
      }
      const holdoutId = jobHoldoutId(done.data);
      const fresh = await refreshDeployment(mine);
      if (!live(mine)) return;
      let shown = fresh.ok ? fresh.data.holdout : null;
      // Show the holdout this job wrote: when the deployment does not carry it
      // yet, the backtest it was run from does.
      if (holdoutId && shown?.id !== holdoutId) {
        const owner = await send(`/backtests/${encodeURIComponent(runId)}`);
        if (!live(mine)) return;
        if (owner.ok && owner.data?.holdout?.id === holdoutId) shown = owner.data.holdout;
      }
      progress.replaceChildren(message("Holdout finished.", "ok"));
      result.replaceChildren(holdoutFacts(shown));
    });
    const next = button("Next", { variant: "primary", iconName: "chevron-right" });
    next.addEventListener("click", () => go(state.step + 1));
    actions.append(backButton(), run, next);
  }

  // --- 8. shadow or activate ---------------------------------------------------------------

  function renderLaunch(body, actions, slot) {
    const dep = state.deployment;
    body.appendChild(
      facts([
        ["Stage", stageBadge(dep.stage)],
        ["Latest verdict", stateVerdictBadge(dep.latest_backtest ? dep.latest_backtest.verdict_state : "none", dep.latest_backtest?.verdict)],
        ["Validation label at activation", dep.activation_label ? verdictBadge(dep.activation_label) : "Not activated"],
      ])
    );
    body.appendChild(
      el(
        "p",
        "quant-hint",
        "Shadow runs the strategy on live data without orders. Activating places paper orders only, and always needs re-authentication. The verdict is shown, not gated."
      )
    );
    const shadow = button("Start in shadow", { iconName: "eye" });
    const activate = button("Activate on paper", { variant: "primary", iconName: "paper-plane", note: "Needs re-authentication" });
    const act = async (btn, path, step) => {
      const mine = seq;
      const request = () => send(`/deployments/${encodeURIComponent(deploymentId())}/${path}`, { method: "POST" });
      const result = await busy(btn, () => (step ? withStepUp(ctx.user(), request, { current: () => live(mine) }) : request()));
      if (!live(mine) || !result) return;
      if (!result.ok) return refuse(slot, result);
      setDeployment(result.data);
      ctx.invalidate?.("deployments", "overview");
      const text = path === "shadow" ? `${result.data.name} is running in shadow.` : `${result.data.name} is active on paper.`;
      slot.replaceChildren(message(text, "ok"));
      announce(text);
    };
    shadow.addEventListener("click", () => act(shadow, "shadow", false));
    activate.addEventListener("click", () => act(activate, "activate", true));
    const open = button("Open in Deployments", { iconName: "layer-group" });
    open.addEventListener("click", () => ctx.openDeployment?.(deploymentId()));
    if (ctx.research?.()) {
      // Shadow is research; activating on paper is the admin's (ADR-037).
      body.appendChild(message("Activating on paper stays with the site owner.", "info"));
      actions.append(backButton(), shadow, open);
      launch = { shadow };
    } else {
      // R142: what only activation needs opens from here; shadow needs neither.
      const setup = el("section", "quant-launch-setup");
      setup.setAttribute("aria-label", "Before activating on paper");
      const row = el("div", "quant-actions");
      for (const [id, label] of Object.entries(SUBVIEWS)) {
        const opener = button(label, { iconName: "sliders" });
        opener.addEventListener("click", () => openSub(id));
        row.appendChild(opener);
      }
      setup.append(
        el("h4", "quant-subtitle", "Before activating on paper"),
        el("p", "quant-hint", "Set this deployment's dollar limits and risk budget, and review its risk thresholds. Raising a limit or loosening a threshold needs re-authentication."),
        row
      );
      body.appendChild(setup);
      actions.append(backButton(), shadow, activate, open);
      launch = { shadow, activate };
    }
    gateLaunch();
  }

  const RENDER = {
    template: renderTemplate,
    params: renderParams,
    universe: renderUniverse,
    create: renderCreate,
    limits: renderLimits,
    risk: renderRisk,
    prereg: renderPrereg,
    backtest: renderBacktest,
    holdout: renderHoldout,
    launch: renderLaunch,
  };

  /** Opens an existing deployment at its first unfinished step. */
  async function resume(id) {
    const mine = ++seq;
    panel.replaceChildren(loading("Loading the deployment…"));
    const [cat, pre, dep] = await Promise.all([ctx.loadCatalog(), send("/presets"), send(`/deployments/${encodeURIComponent(id)}`)]);
    if (!live(mine)) return;
    const bad = [cat, pre, dep].find((result) => !result.ok);
    if (bad) {
      if (ctx.isDenied(bad)) return ctx.onDenied();
      panel.replaceChildren(failure(describe(bad), () => resume(id)));
      return;
    }
    catalog = cat.data;
    presets = pre.data?.presets || [];
    const d = dep.data;
    state = { ...fresh(), template: d.template, name: d.name, nameEdited: true, deployment: d };
    const index = (key) => STEPS.findIndex((step) => step.id === key);
    if (!d.current_version?.preregistration) state.step = index("prereg");
    else if (!d.latest_backtest) state.step = index("backtest");
    else if (!d.holdout) state.step = index("holdout");
    else state.step = index("launch");
    render();
  }

  return {
    // Refresh: after create, re-read the deployment (readiness may have
    // changed server-side) and keep the step's unsaved inputs.
    load: () => {
      if (!catalog || !state.step) return load();
      if (state.deployment) return refreshDeployment(seq);
      return Promise.resolve(render());
    },
    resume,
    clear() {
      seq += 1;
      catalog = null;
      presets = [];
      state = fresh();
      panel.replaceChildren();
    },
    /** For tests and the page: where the wizard is. */
    get step() {
      return STEPS[state.step].id;
    },
  };
}

