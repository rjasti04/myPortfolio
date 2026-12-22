/**
 * The Answers tab (R37): the question catalog for the profile's regions
 * (`GET /hunter/catalog?regions=`) with the saved answers (`GET /hunter/answers`),
 * each saved with `PUT /hunter/answers/{question_key}`.
 *
 * The key questions (`core`) come first with their progress and a done state;
 * the rest sit under category chips. Every question shows its control at once,
 * named by the question: a `<label for>` for one control, a `<legend>` for a
 * radio or checkbox group. A special-category question renders no control and
 * no value until Show, and Hide takes both out of the DOM again.
 *
 * What a control sends is what the server stores and returns (answers.py
 * `canonical_option`): a question with options sends the option text, so a
 * stored "Yes" reloads checked; a multi-select sends a list.
 */

import { API_BASE } from "../analytics.js";
import { el, badge, card, emptyState, failureCard, icon, skeleton } from "../admin-ui.js";
import { announce, busy, button, field, humanize, input, isDenied, select, send, showMessage } from "./hunter-api.js";
import { ANSWER_MODES, ANSWER_SOURCES, label } from "./hunter-labels.js";

/* The catalog's categories (question_catalog.json), in the order shown. */
const CATEGORIES = {
  identity_contact: "Identity and contact",
  work_authorization: "Work authorization",
  compensation: "Compensation",
  logistics_availability: "Location and availability",
  experience_skills: "Experience and skills",
  education_credentials: "Education and credentials",
  links_documents: "Links and documents",
  consent_attestation: "Consents and acknowledgements",
  compliance_legal: "Background and legal",
  eeo_self_id: "Voluntary self-identification",
  region_specific: "Region-specific",
  company_specific: "Company-specific",
};

/* Yes/no answer types; with options they show the option text. */
const BOOLEAN_TYPES = new Set([
  "boolean",
  "yes_no",
  "consent_checkbox",
  "boolean_plus_text",
  "boolean_plus_file",
  "boolean_pair",
]);
/* Free lists with no options: a textarea, one item per line. */
const LIST_TYPES = new Set(["text_list", "ranked_list", "structured_list"]);
const LONG_TYPES = new Set(["long_text", "textarea", "text_or_audio", "structured_object"]);
const RADIO_LIMIT = 4;
const YES_NO = [
  ["true", "Yes"],
  ["false", "No"],
];

/**
 * How a catalog question is answered: `control` is what renders, `kind` the
 * AnswerIn `value_kind` sent with it.
 */
export function questionControl(question) {
  const type = String(question.answer_type || "").toLowerCase();
  const options = Array.isArray(question.options) && question.options.length ? question.options : null;
  if (type === "multi_select") return { control: options ? "checkboxes" : "lines", kind: "multi_select" };
  if (options) {
    const radios = BOOLEAN_TYPES.has(type) || options.length <= RADIO_LIMIT;
    return { control: radios ? "radios" : "select", kind: "select" };
  }
  if (BOOLEAN_TYPES.has(type)) return { control: "yesno", kind: "boolean" };
  if (LIST_TYPES.has(type)) return { control: "lines", kind: "multi_select" };
  if (LONG_TYPES.has(type)) return { control: "textarea", kind: "text" };
  if (type === "number" || type === "integer") return { control: "number", kind: "number" };
  if (type === "date") return { control: "date", kind: "date" };
  if (type === "url") return { control: "url", kind: "text" };
  return { control: "text", kind: "text" };
}

/** The option a stored value names, folded the way the server folds it. */
function matchOption(value, options) {
  if (value === null || value === undefined) return null;
  let wanted = (typeof value === "boolean" ? (value ? "yes" : "no") : String(value)).trim().toLowerCase();
  const exact = options.find((option) => option.toLowerCase() === wanted);
  if (exact) return exact;
  if (wanted === "true") wanted = "yes";
  if (wanted === "false") wanted = "no";
  return options.find((option) => option.toLowerCase().startsWith(wanted)) ?? null;
}

/** A stored yes/no as "true" or "false", else "". */
function yesNoValue(value) {
  const folded = String(value ?? "")
    .trim()
    .toLowerCase();
  if (value === true || folded === "true" || folded === "yes") return "true";
  if (value === false || folded === "false" || folded === "no") return "false";
  return "";
}

/** Lines of a textarea, trimmed, empties dropped. Not `splitList`: an item
 *  such as "Austin, TX" holds a comma. */
function splitLines(text) {
  return String(text || "")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}

function asText(value) {
  if (value === null || value === undefined) return "";
  if (Array.isArray(value)) return value.join("\n");
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

function categoryLabel(code) {
  return CATEGORIES[code] || humanize(code);
}

/** `ctx`: { onDenied, getRegions(), invalidate(tabId) } */
export function createAnswers(root, ctx) {
  let seq = 0;
  let questions = [];
  let answers = new Map();
  let revealed = new Set();
  let activeCategory = null;
  let view = null;

  const questionText = (question) =>
    (question.typical_phrasings && question.typical_phrasings[0]) || humanize(question.key);
  const isSpecial = (question) => question.sensitivity === "special_category";
  const coreQuestions = () => questions.filter((question) => question.core);
  // As /hunter/setup counts them: a special-category question declines by
  // default, so leaving it unanswered is a complete answer.
  const keyAnswered = (question) => answers.has(question.key) || isSpecial(question);

  function categories() {
    const grouped = new Map();
    for (const question of questions) {
      if (question.core) continue;
      const code = question.category || "company_specific";
      if (!grouped.has(code)) grouped.set(code, []);
      grouped.get(code).push(question);
    }
    const order = Object.keys(CATEGORIES);
    const rank = (code) => (order.includes(code) ? order.indexOf(code) : order.length);
    return [...grouped.entries()].sort((a, b) => rank(a[0]) - rank(b[0]));
  }

  // --- controls ---------------------------------------------------------------

  /** A radio or checkbox group: a fieldset whose legend is the question. */
  function choiceGroup(question, type, choices, isChecked, onUserInput) {
    const group = el("fieldset", "hunter-fieldset hunter-answer-choices");
    group.appendChild(el("legend", "hunter-label", questionText(question)));
    const boxes = choices.map(([value, text], i) => {
      const row = el("div", "hunter-check");
      const box = el("input");
      box.type = type;
      box.name = "value";
      box.value = value;
      box.id = `hunter-ans-${question.key}-${i}`;
      box.checked = isChecked(value);
      box.addEventListener("change", onUserInput);
      const optionLabel = el("label", "hunter-check-label", text);
      optionLabel.htmlFor = box.id;
      row.append(box, optionLabel);
      group.appendChild(row);
      return box;
    });
    return { group, boxes };
  }

  /**
   * The control for `question`, filled from `value`: `{ node, read, focus,
   * setInvalid }`. `read()` is null when nothing is entered.
   */
  function buildControl(question, value, onUserInput) {
    const { control } = questionControl(question);
    const options = question.options || [];
    const hint = isSpecial(question) ? "Hunter never sends this answer to the AI." : null;

    if (control === "radios" || control === "yesno" || control === "checkboxes") {
      let choices;
      let isChecked;
      if (control === "yesno") {
        const current = yesNoValue(value);
        choices = YES_NO;
        isChecked = (choice) => choice === current;
      } else if (control === "radios") {
        const current = matchOption(Array.isArray(value) ? value[0] : value, options);
        choices = options.map((option) => [option, option]);
        isChecked = (choice) => choice === current;
      } else {
        const chosen = new Set(
          (Array.isArray(value) ? value : value ? [value] : []).map((item) => matchOption(item, options)),
        );
        choices = options.map((option) => [option, option]);
        isChecked = (choice) => chosen.has(choice);
      }
      const type = control === "checkboxes" ? "checkbox" : "radio";
      const { group, boxes } = choiceGroup(question, type, choices, isChecked, onUserInput);
      if (hint) {
        const note = el("p", "hunter-hint", hint);
        note.id = `hunter-ans-${question.key}-hint`;
        group.setAttribute("aria-describedby", note.id);
        group.appendChild(note);
      }
      const checked = () => boxes.filter((box) => box.checked).map((box) => box.value);
      return {
        node: group,
        read() {
          const picked = checked();
          if (control === "checkboxes") return picked.length ? picked : null;
          if (!picked.length) return null;
          return control === "yesno" ? picked[0] === "true" : picked[0];
        },
        focus: () => (boxes.find((box) => box.checked) || boxes[0])?.focus(),
        setInvalid(on) {
          for (const box of boxes) {
            if (on) box.setAttribute("aria-invalid", "true");
            else box.removeAttribute("aria-invalid");
          }
        },
      };
    }

    let node;
    let fieldHint = hint;
    if (control === "select") {
      const current = matchOption(Array.isArray(value) ? value[0] : value, options) ?? "";
      node = select([["", "Choose…"], ...options.map((option) => [option, option])], current, { name: "value" });
      node.addEventListener("change", onUserInput);
    } else if (control === "lines" || control === "textarea") {
      node = el("textarea", "hunter-input hunter-textarea");
      node.name = "value";
      node.rows = control === "lines" ? 5 : 4;
      node.maxLength = 5000;
      node.value = asText(value);
      node.addEventListener("input", onUserInput);
      if (control === "lines") fieldHint = hint ? `One per line. ${hint}` : "One per line.";
    } else {
      const type = control === "number" ? "number" : control === "date" ? "date" : control === "url" ? "url" : "text";
      node = input(type, {
        name: "value",
        value: asText(value),
        autocomplete: "off",
        maxlength: type === "text" || type === "url" ? 2000 : null,
      });
      node.addEventListener("input", onUserInput);
    }
    node.id = `hunter-ans-${question.key}`;
    const wrap = field(questionText(question), node, { hint: fieldHint });
    return {
      node: wrap,
      read() {
        if (control === "lines") {
          const items = splitLines(node.value);
          return items.length ? items : null;
        }
        if (control === "number") {
          const number = node.value === "" ? NaN : Number(node.value);
          return Number.isFinite(number) ? number : null;
        }
        return node.value.trim() || null;
      },
      focus: () => node.focus(),
      setInvalid(on) {
        if (on) node.setAttribute("aria-invalid", "true");
        else node.removeAttribute("aria-invalid");
      },
    };
  }

  // --- one question -----------------------------------------------------------

  function tags(question, existing) {
    const row = el("p", "hunter-facts");
    if (isSpecial(question)) row.appendChild(badge("Special category", "warn", "lock"));
    if (question.voluntary) row.appendChild(badge("Voluntary", "muted"));
    if (question.truth_critical) row.appendChild(badge("Must be true", "info"));
    if (existing) {
      row.appendChild(badge(`Saved · ${label(ANSWER_MODES, existing.answer_mode)}`, "ok"));
      if (existing.source && existing.source !== "user") {
        row.appendChild(
          badge(label(ANSWER_SOURCES, existing.source), ANSWER_SOURCES[existing.source]?.tone || "muted"),
        );
      }
    }
    return row.childNodes.length ? [row] : [];
  }

  function modeText(question, existing) {
    if (existing) return label(ANSWER_MODES, existing.answer_mode);
    return `${label(ANSWER_MODES, question.default_mode || "ask")} (default)`;
  }

  /** A special-category question before Show: a line, never the value. */
  function renderSealed(item, question) {
    const existing = answers.get(question.key);
    const text = questionText(question);
    const name = el("p", "hunter-label", text);
    const state = el(
      "p",
      "hunter-hint hunter-answer-sealed",
      `${existing ? "Answered — hidden" : "Not answered"} · ${modeText(question, existing)}`,
    );
    const show = button("Show", { iconName: "eye", label: `Show answer: ${text}` });
    show.classList.add("hunter-answer-toggle");
    show.addEventListener("click", () => {
      revealed.add(question.key);
      replaceItem(question)?.querySelector("input, select, textarea")?.focus();
    });
    const actions = el("div", "hunter-action-row");
    actions.appendChild(show);
    item.append(name, ...tags(question, existing), state, actions);
  }

  function renderForm(item, question) {
    const existing = answers.get(question.key);
    const text = questionText(question);
    const { kind } = questionControl(question);
    const form = el("form", "hunter-form hunter-answer-form");
    form.noValidate = true;

    const initialMode = existing?.answer_mode || question.default_mode || "saved";
    const mode = select(Object.entries(ANSWER_MODES), initialMode, { name: "answer_mode" });
    mode.id = `hunter-ans-${question.key}-mode`;
    const slot = el("div", "hunter-msg-slot");

    const value = existing && existing.value !== undefined ? existing.value : null;
    const control = buildControl(question, value, () => {
      mode.value = "saved";
      control.setInvalid(false);
    });

    const modeField = field("How to answer", mode);
    modeField.querySelector("label").appendChild(el("span", "sr-only", `: ${text}`));

    // R24: a quiet Save per row, live only while the row differs from what is saved.
    const save = button("Save", { variant: "quiet", iconName: "check", type: "submit", label: `Save answer: ${text}` });
    const actions = el("div", "hunter-action-row");
    actions.appendChild(save);
    if (isSpecial(question)) {
      const hide = button("Hide", { iconName: "eye-slash", label: `Hide answer: ${text}` });
      hide.classList.add("hunter-answer-toggle");
      hide.addEventListener("click", () => {
        revealed.delete(question.key);
        replaceItem(question)?.querySelector("button")?.focus();
      });
      actions.appendChild(hide);
    }

    form.append(control.node, ...tags(question, existing), modeField, actions, slot);
    const snapshot = () => JSON.stringify([mode.value, mode.value === "saved" ? control.read() : null]);
    const saved = snapshot();
    const sync = () => {
      save.disabled = snapshot() === saved;
    };
    sync();
    form.addEventListener("input", sync);
    form.addEventListener("change", sync);
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      if (save.disabled) return;
      void busy(save, () => saveAnswer(question, { form, mode, control, slot, kind }));
    });
    item.appendChild(form);
  }

  async function saveAnswer(question, { form, mode, control, slot, kind }) {
    showMessage(slot, "");
    control.setInvalid(false);
    const body = { scope: "global", answer_mode: mode.value, value_kind: kind };
    if (mode.value === "saved") {
      const value = control.read();
      if (value === null) {
        control.setInvalid(true);
        showMessage(slot, "Enter an answer, or choose another way to answer.", "error");
        control.focus();
        return;
      }
      body.value = value;
    }
    const result = await send(`${API_BASE}/hunter/answers/${encodeURIComponent(question.key)}`, {
      method: "PUT",
      json: body,
      form,
    });
    if (isDenied(result)) {
      ctx.onDenied?.();
      return;
    }
    if (!result.ok) {
      if (result.status === 422) control.setInvalid(true);
      showMessage(slot, result.message, "error");
      return;
    }
    answers.set(question.key, result.data || { ...body, question_key: question.key });
    ctx.invalidate?.("pipeline");
    announce("Answer saved.");
    const next = replaceItem(question);
    refreshProgress();
    // The redrawn Save is disabled again (nothing differs), so focus the answer.
    (
      next?.querySelector("input:checked, input, select, textarea") || next?.querySelector("button:not(:disabled)")
    )?.focus();
  }

  function renderQuestion(question) {
    const item = el("li", "hunter-question");
    item.dataset.key = question.key;
    if (isSpecial(question) && !revealed.has(question.key)) renderSealed(item, question);
    else renderForm(item, question);
    return item;
  }

  /** Re-renders one question in place, leaving every other form as typed. */
  function replaceItem(question) {
    const current = view?.items.get(question.key);
    if (!current || !current.isConnected) return null;
    const next = renderQuestion(question);
    current.replaceWith(next);
    view.items.set(question.key, next);
    return next;
  }

  function questionList(list) {
    const ol = el("ol", "hunter-question-list");
    for (const question of list) {
      const item = renderQuestion(question);
      view.items.set(question.key, item);
      ol.appendChild(item);
    }
    return ol;
  }

  // --- progress and categories ------------------------------------------------

  function refreshProgress() {
    if (view.keyMeta) {
      const core = coreQuestions();
      const answered = core.filter(keyAnswered).length;
      view.keyMeta.textContent = `${answered} of ${core.length} answered`;
      if (answered === core.length) {
        const done = el("p", "hunter-answers-done");
        done.append(
          icon("circle-check"),
          el("span", "", "All key questions answered. Hunter can fill these in on every application."),
        );
        view.keyIntro.replaceChildren(done);
      } else {
        view.keyIntro.replaceChildren(
          el("p", "hunter-hint", "The questions nearly every application asks. Answer these first."),
        );
      }
    }
    for (const [code, chip] of view.chips) {
      const list = view.groups.get(code);
      const answered = list.filter((question) => answers.has(question.key)).length;
      chip.querySelector(".hunter-chip-count").textContent = `${answered}/${list.length}`;
    }
  }

  function panelFor(code) {
    if (!view.panels.has(code)) {
      const panel = el("div", "hunter-category-panel");
      panel.append(el("h3", "hunter-subtitle", categoryLabel(code)), questionList(view.groups.get(code)));
      view.panels.set(code, panel);
    }
    return view.panels.get(code);
  }

  function chooseCategory(code) {
    activeCategory = code;
    for (const [chipCode, chip] of view.chips) {
      const current = chipCode === code;
      chip.classList.toggle("is-active", current);
      chip.setAttribute("aria-pressed", String(current));
    }
    view.panelHost.replaceChildren(panelFor(code));
  }

  function render() {
    if (!questions.length) {
      const { node, body } = card({ title: "Answers", iconName: "pen" });
      body.appendChild(emptyState("No questions for these regions.", "circle-info"));
      root.replaceChildren(node);
      return;
    }
    view = {
      items: new Map(),
      chips: new Map(),
      panels: new Map(),
      groups: new Map(),
      keyMeta: null,
      keyIntro: null,
      panelHost: null,
    };
    const cards = [];

    const core = coreQuestions();
    if (core.length) {
      view.keyMeta = el("span", "admin-card-meta");
      view.keyIntro = el("div", "hunter-answers-intro");
      const { node, body } = card({
        title: "Key questions",
        iconName: "circle-check",
        meta: view.keyMeta,
        className: "hunter-answers-key",
      });
      body.append(view.keyIntro, questionList(core));
      cards.push(node);
    }

    const groups = categories();
    if (groups.length) {
      const { node, body } = card({ title: "More questions", iconName: "pen", className: "hunter-answers-more" });
      const chipRow = el("div", "hunter-chips");
      chipRow.setAttribute("role", "group");
      chipRow.setAttribute("aria-label", "Question categories");
      for (const [code, list] of groups) {
        view.groups.set(code, list);
        const chip = el("button", "hunter-chip");
        chip.type = "button";
        chip.dataset.category = code;
        chip.append(el("span", "", categoryLabel(code)), " ", el("span", "hunter-chip-count", ""));
        chip.addEventListener("click", () => chooseCategory(code));
        view.chips.set(code, chip);
        chipRow.appendChild(chip);
      }
      view.panelHost = el("div", "hunter-category-host");
      body.append(chipRow, view.panelHost);
      cards.push(node);
      const open = groups.find(([, list]) => list.some((question) => !answers.has(question.key)));
      const keep = groups.find(([code]) => code === activeCategory);
      activeCategory = (keep || open || groups[0])[0];
    }

    root.replaceChildren(...cards);
    refreshProgress();
    if (activeCategory && view.groups.has(activeCategory)) chooseCategory(activeCategory);
  }

  // --- loading ----------------------------------------------------------------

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
    revealed = new Set();
    render();
    return true;
  }

  function clear() {
    seq += 1;
    questions = [];
    answers = new Map();
    revealed = new Set();
    activeCategory = null;
    view = null;
    root.replaceChildren();
  }

  return { load, clear };
}
