/**
 * The Answers tab: a wizard over the question catalog (`GET /hunter/catalog?regions=`),
 * prioritizing core questions first (R37), showing category progress chips, keeping
 * answer inputs visible immediately, handling multi-select via checkbox groups,
 * masking special-category answers, using textareas for multi-line answers, and
 * saving with `PUT /hunter/answers/{question_key}`.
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
  if (type === "textarea" || type === "long_text" || (question.max_length && question.max_length > 200)) return "textarea";
  return "text";
}

/** `ctx`: { announce, onDenied, getRegions(), selectTab } */
export function createAnswers(root, ctx) {
  let seq = 0;
  let questions = [];
  let answers = new Map();
  let index = 0;
  const status = el("div", "hunter-msg-slot");

  function questionText(question) {
    return (question.typical_phrasings && question.typical_phrasings[0]) || humanize(question.key);
  }

  function control(question, existing, kind, onUserChange) {
    const special = question.sensitivity === "special_category";
    const value = existing && existing.value !== undefined && existing.value !== null ? existing.value : "";

    if (kind === "boolean") {
      const node = select([["", "Choose"], ["true", "Yes"], ["false", "No"]], value === "" ? "" : String(value));
      node.setAttribute("aria-label", questionText(question));
      node.addEventListener("change", onUserChange);
      return node;
    }

    if (kind === "select") {
      const node = select([["", "Choose"], ...question.options.map((option) => [option, option])], value);
      node.setAttribute("aria-label", questionText(question));
      node.addEventListener("change", onUserChange);
      return node;
    }

    if (kind === "multi_select" && question.options) {
      const group = el("fieldset", "hunter-check-group hunter-fieldset");
      const legend = el("legend", "sr-only", questionText(question));
      group.appendChild(legend);
      const chosen = new Set(Array.isArray(value) ? value : []);
      for (const option of question.options) {
        const row = el("div", "hunter-check");
        const box = el("input");
        box.type = "checkbox";
        box.value = option;
        box.id = `hunter-ans-${question.key}-${String(option).replace(/[^a-zA-Z0-9]/g, "_")}`;
        box.checked = chosen.has(option);
        box.addEventListener("change", onUserChange);
        const label = el("label", "hunter-check-label", option);
        label.htmlFor = box.id;
        row.append(box, label);
        group.appendChild(row);
      }
      return group;
    }

    if (kind === "textarea") {
      const node = el("textarea", "hunter-input hunter-textarea");
      node.rows = 4;
      node.value = formatValue(value) === "—" ? "" : String(value);
      node.maxLength = 5000;
      node.setAttribute("aria-label", questionText(question));
      node.addEventListener("input", onUserChange);
      return node;
    }

    const type = special ? "password" : kind === "number" ? "number" : kind === "date" ? "date" : "text";
    const node = input(type, {
      value: formatValue(value) === "—" ? "" : String(value),
      autocomplete: "off",
      maxlength: 2000,
    });
    node.setAttribute("aria-label", questionText(question));
    node.addEventListener("input", onUserChange);
    return node;
  }

  function readValue(node, kind) {
    if (kind === "boolean") return node.value === "" ? null : node.value === "true";
    if (kind === "multi_select") {
      return [...node.querySelectorAll("input[type=checkbox]:checked")].map((box) => box.value);
    }
    if (kind === "number") return node.value === "" ? null : Number(node.value);
    return node.value.trim() || null;
  }

  function renderCategoryChips(activeCategory) {
    const chipsWrap = el("div", "hunter-chips");
    const counts = new Map();
    for (const q of questions) {
      const cat = q.category || "general";
      if (!counts.has(cat)) counts.set(cat, { total: 0, answered: 0 });
      const entry = counts.get(cat);
      entry.total += 1;
      if (answers.has(q.key)) entry.answered += 1;
    }
    for (const [cat, data] of counts) {
      const isCurrent = cat === (activeCategory || "general");
      const chip = el(
        "button",
        `hunter-chip${isCurrent ? " is-active" : ""}`,
        `${humanize(cat)} · ${data.answered}/${data.total}`
      );
      chip.type = "button";
      chip.addEventListener("click", () => {
        const nextIdx = questions.findIndex((q) => (q.category || "general") === cat);
        if (nextIdx !== -1) {
          index = nextIdx;
          renderStep();
        }
      });
      chipsWrap.appendChild(chip);
    }
    return chipsWrap;
  }

  function renderStep() {
    if (!questions.length) {
      const { node, body } = card({ title: "Answers", iconName: "pen" });
      body.appendChild(emptyState("No catalog questions for these regions.", "circle-info"));
      root.replaceChildren(node);
      return;
    }

    const answeredCount = questions.filter((item) => answers.has(item.key)).length;
    if (index >= questions.length && answeredCount === questions.length) {
      const { node, body } = card({ title: "Answers complete", iconName: "circle-check" });
      body.appendChild(
        emptyState("All questions answered! Hunter can now answer application forms accurately.", "circle-check")
      );
      const actionRow = el("div", "hunter-action-row");
      const reviewFirst = button("Review answers", { iconName: "pen" });
      reviewFirst.addEventListener("click", () => {
        index = 0;
        renderStep();
      });
      const goHome = button("Back to Home", { variant: "primary", iconName: "arrow-right" });
      goHome.addEventListener("click", () => ctx.selectTab?.("pipeline"));
      actionRow.append(reviewFirst, goHome);
      body.appendChild(actionRow);
      root.replaceChildren(node);
      return;
    }

    index = Math.max(0, Math.min(index, questions.length - 1));
    const question = questions[index];
    const existing = answers.get(question.key);
    const special = question.sensitivity === "special_category";
    const kind = valueKind(question);

    const { node, body } = card({
      title: "Answers",
      iconName: "pen",
      meta: `${answeredCount} of ${questions.length} answered`,
    });

    const categoryChips = renderCategoryChips(question.category);
    const form = el("form", "hunter-form hunter-wizard");
    form.noValidate = true;

    const progress = el("p", "hunter-hint", `Question ${index + 1} of ${questions.length} · ${humanize(question.category)}`);
    progress.id = "hunter-wizard-progress";

    const heading = el("h3", "hunter-subtitle hunter-wizard-question", questionText(question));
    heading.tabIndex = -1;

    const tags = el("p", "hunter-facts");
    if (question.core) tags.appendChild(badge("Core question", "info"));
    if (special) tags.appendChild(badge("Special category", "warn", "lock"));
    if (question.voluntary) tags.appendChild(badge("Voluntary", "muted"));
    if (question.truth_critical) tags.appendChild(badge("Must be true", "info"));
    if (existing) tags.appendChild(badge(`Saved · ${humanize(existing.answer_mode)}`, "ok"));

    const defaultMode = existing?.answer_mode || (special ? "decline" : question.default_mode || "saved");
    const mode = select(MODES, defaultMode, { name: "answer_mode" });

    const onUserChange = () => {
      mode.value = "saved";
    };

    const value = control(question, existing, kind, onUserChange);
    const valueField = field("Answer", value, {
      hint: special ? "Hidden as you type. Hunter never sends this to the AI." : question.notes || null,
    });

    if (special) {
      const show = button("Show", { iconName: "eye", label: "Show the answer" });
      show.classList.add("admin-btn--sm");
      show.setAttribute("aria-pressed", "false");
      show.addEventListener("click", () => {
        const isPassword = value.type === "password";
        value.type = isPassword ? "text" : "password";
        show.setAttribute("aria-pressed", String(isPassword));
        show.querySelector("span").textContent = isPassword ? "Hide" : "Show";
      });
      valueField.appendChild(show);
    }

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
      const bodyPayload = { scope: "global", answer_mode: mode.value, value_kind: kind };
      if (mode.value === "saved") {
        bodyPayload.value = readValue(value, kind);
        if (bodyPayload.value === null || (Array.isArray(bodyPayload.value) && !bodyPayload.value.length)) {
          showMessage(status, "Enter an answer, or choose another way to answer.", "error");
          value.focus?.();
          return;
        }
      }
      const result = await send(`${API_BASE}/hunter/answers/${encodeURIComponent(question.key)}`, {
        method: "PUT",
        json: bodyPayload,
      });
      if (isDenied(result)) {
        ctx.onDenied?.();
        return;
      }
      if (!result.ok) {
        showMessage(status, result.message, "error");
        return;
      }
      answers.set(question.key, result.data || { ...bodyPayload, question_key: question.key });
      ctx.announce?.("Answer saved.", "ok");
      index += 1;
      renderStep();
      showMessage(status, "Answer saved.", "ok");
      root.querySelector(".hunter-wizard-question")?.focus();
    });

    body.append(categoryChips, form, status);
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

    // Core questions first (R37)
    questions = (catalog.data?.questions || []).sort((a, b) => {
      if (Boolean(a.core) !== Boolean(b.core)) return a.core ? -1 : 1;
      return 0;
    });

    answers = new Map();
    for (const answer of saved.ok ? saved.data?.items || [] : []) {
      if (answer.scope === "global") answers.set(answer.question_key, answer);
    }

    // Start at the first open core question, or first open question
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
