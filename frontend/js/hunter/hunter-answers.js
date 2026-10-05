/**
 * The Answers tab: a one-question-at-a-time wizard over the question catalog
 * (`GET /hunter/catalog?regions=`), filtered to the profile's regions, saving
 * each answer with `PUT /hunter/answers/{question_key}`.
 *
 * Special-category questions (health, ethnicity, orientation and the like)
 * are masked inputs, default to "Decline to answer", and keep their saved
 * value out of sight until "Show" is pressed. The value still has to reach
 * this page to be edited - that is the owner's own data - but it is never
 * painted by default and never stored by the browser.
 */

import { API_BASE } from "../analytics.js";
import { el, badge, card, emptyState, failureCard, skeleton } from "../admin-ui.js";
import { button, field, formatValue, humanize, input, isDenied, select, send, showMessage } from "./hunter-api.js";

const MODES = [
  ["saved", "Use this answer"],
  ["ask", "Ask me each time"],
  ["decline", "Decline to answer"],
];

/** The AnswerIn `value_kind` for a catalog question. */
export function valueKind(question) {
  const type = String(question.answer_type || "").toLowerCase();
  if (type === "boolean" || type === "yes_no") return "boolean";
  if (type === "multi_select") return "multi_select";
  if (question.options && question.options.length) return "select";
  if (type === "number" || type === "integer") return "number";
  if (type === "date") return "date";
  return "text";
}

/** `ctx`: { announce, onDenied, getRegions() } */
export function createAnswers(root, ctx) {
  let seq = 0;
  let questions = [];
  let answers = new Map();
  let index = 0;
  const status = el("div", "hunter-msg-slot");

  function questionText(question) {
    return (question.typical_phrasings && question.typical_phrasings[0]) || humanize(question.key);
  }

  function control(question, existing, kind) {
    const special = question.sensitivity === "special_category";
    const value = existing && existing.value !== undefined && existing.value !== null ? existing.value : "";
    if (kind === "boolean") return select([["", "Choose"], ["true", "Yes"], ["false", "No"]], value === "" ? "" : String(value));
    if (kind === "select") {
      return select([["", "Choose"], ...question.options.map((option) => [option, option])], value);
    }
    if (kind === "multi_select" && question.options) {
      const node = select(question.options.map((option) => [option, option]), "");
      node.multiple = true;
      const chosen = new Set(Array.isArray(value) ? value : []);
      for (const option of node.options) option.selected = chosen.has(option.value);
      return node;
    }
    const type = special ? "password" : kind === "number" ? "number" : kind === "date" ? "date" : "text";
    return input(type, { value: formatValue(value) === "—" ? "" : String(value), autocomplete: "off", maxlength: 2000 });
  }

  function readValue(node, kind) {
    if (kind === "boolean") return node.value === "" ? null : node.value === "true";
    if (kind === "multi_select") return [...node.selectedOptions].map((option) => option.value);
    if (kind === "number") return node.value === "" ? null : Number(node.value);
    return node.value.trim() || null;
  }

  function renderStep() {
    if (!questions.length) {
      const { node, body } = card({ title: "Answers", iconName: "pen" });
      body.appendChild(emptyState("No catalog questions for these regions.", "circle-info"));
      root.replaceChildren(node);
      return;
    }
    index = Math.max(0, Math.min(index, questions.length - 1));
    const question = questions[index];
    const existing = answers.get(question.key);
    const special = question.sensitivity === "special_category";
    const kind = valueKind(question);
    const answered = questions.filter((item) => answers.has(item.key)).length;

    const { node, body } = card({
      title: "Answers",
      iconName: "pen",
      meta: `${answered} of ${questions.length} answered`,
    });
    const form = el("form", "hunter-form hunter-wizard");
    form.noValidate = true;
    const progress = el("p", "hunter-hint", `Question ${index + 1} of ${questions.length} · ${humanize(question.category)}`);
    progress.id = "hunter-wizard-progress";
    const heading = el("h3", "hunter-subtitle hunter-wizard-question", questionText(question));
    heading.tabIndex = -1;
    const tags = el("p", "hunter-facts");
    if (special) tags.appendChild(badge("Special category", "warn", "lock"));
    if (question.voluntary) tags.appendChild(badge("Voluntary", "muted"));
    if (question.truth_critical) tags.appendChild(badge("Must be true", "info"));
    if (existing) tags.appendChild(badge(`Saved · ${humanize(existing.answer_mode)}`, "ok"));

    const defaultMode = existing?.answer_mode || (special ? "decline" : question.default_mode || "ask");
    const mode = select(MODES, defaultMode, { name: "answer_mode" });
    const value = control(question, existing, kind);
    value.name = "value";
    const valueField = field("Answer", value, {
      hint: special ? "Hidden as you type. Hunter never sends this to the AI." : question.notes || null,
    });
    if (special) {
      const show = button("Show", { iconName: "eye", label: "Show the answer" });
      show.classList.add("admin-btn--sm");
      show.setAttribute("aria-pressed", "false");
      show.addEventListener("click", () => {
        const hidden = value.type === "password";
        value.type = hidden ? "text" : "password";
        show.setAttribute("aria-pressed", String(hidden));
        show.querySelector("span").textContent = hidden ? "Hide" : "Show";
      });
      valueField.appendChild(show);
    }
    const syncValue = () => {
      valueField.hidden = mode.value !== "saved";
    };
    mode.addEventListener("change", syncValue);
    syncValue();

    const nav = el("div", "hunter-action-row");
    const back = button("Back", { iconName: "chevron-left" });
    back.disabled = index === 0;
    back.addEventListener("click", () => {
      index -= 1;
      renderStep();
    });
    const skip = button("Skip", { iconName: "chevron-right" });
    skip.disabled = index >= questions.length - 1;
    skip.addEventListener("click", () => {
      index += 1;
      renderStep();
    });
    nav.append(back, button("Save and next", { variant: "primary", iconName: "check", type: "submit" }), skip);

    form.append(progress, heading, tags, field("How to answer", mode), valueField, nav);
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const body = { scope: "global", answer_mode: mode.value, value_kind: kind };
      if (mode.value === "saved") {
        body.value = readValue(value, kind);
        if (body.value === null || (Array.isArray(body.value) && !body.value.length)) {
          showMessage(status, "Enter an answer, or choose another way to answer.", "error");
          value.focus();
          return;
        }
      }
      const result = await send(`${API_BASE}/hunter/answers/${encodeURIComponent(question.key)}`, { method: "PUT", json: body });
      if (isDenied(result)) {
        ctx.onDenied?.();
        return;
      }
      if (!result.ok) {
        showMessage(status, result.message, "error");
        return;
      }
      answers.set(question.key, result.data || { ...body, question_key: question.key });
      ctx.announce?.("Answer saved.", "ok");
      if (index < questions.length - 1) index += 1;
      renderStep();
      showMessage(status, "Answer saved.", "ok");
      root.querySelector(".hunter-wizard-question")?.focus();
    });
    body.append(form, status);
    root.replaceChildren(node);
  }

  async function regions() {
    const known = ctx.getRegions?.();
    if (known && known.length) return known;
    const result = await send(`${API_BASE}/hunter/profile`);
    return result.ok ? result.data?.regions || [] : [];
  }

  async function load() {
    const mine = ++seq;
    if (!root.childNodes.length) root.replaceChildren(skeleton(4));
    const list = (await regions()).join(",");
    const [catalog, saved] = await Promise.all([
      send(`${API_BASE}/hunter/catalog?regions=${encodeURIComponent(list)}`),
      send(`${API_BASE}/hunter/answers`),
    ]);
    if (mine !== seq) return false;
    if (isDenied(catalog) || isDenied(saved)) {
      clear();
      ctx.onDenied?.();
      return false;
    }
    if (!catalog.ok) {
      root.replaceChildren(failureCard("Answers", "pen", () => load()));
      return false;
    }
    questions = catalog.data?.questions || [];
    answers = new Map();
    for (const answer of saved.ok ? saved.data?.items || [] : []) {
      if (answer.scope === "global") answers.set(answer.question_key, answer);
    }
    // Start at the first question without an answer.
    const firstOpen = questions.findIndex((question) => !answers.has(question.key));
    index = firstOpen === -1 ? 0 : firstOpen;
    showMessage(status, "");
    renderStep();
    return true;
  }

  function clear() {
    seq += 1;
    questions = [];
    answers = new Map();
    index = 0;
    root.replaceChildren();
  }

  return { load, clear };
}
