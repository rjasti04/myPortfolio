/**
 * Resumes' "Translate & LinkedIn" card (R119-R121, R124).
 *
 * - Translate: a base resume or pasted text into one of `LANGUAGES`
 *   (`POST /hunter/translations`). The consistency check reads in words -
 *   "Check passed", or each issue listed - and never blocks: the user decides.
 *   Translated text sits in a read-only textarea with Copy; a translated
 *   resume offers "Download Word file" (`GET .../{id}/docx` through
 *   `authenticatedFetch`, saved as a blob).
 * - LinkedIn: a headline and an About section from a base resume
 *   (`POST /hunter/linkedin-text`), each in a textarea with a live character
 *   count against its limit (220 / 2,600) and Copy, the English rendering when
 *   another language was asked for, and the check in words. Hunter never posts
 *   to LinkedIn: the user copies the text.
 *
 * Model output is written only as text (`textContent` / a textarea's value).
 */

import { API_BASE } from "../analytics.js";
import { el, badge, card } from "../admin-ui.js";
import {
  announce,
  busy,
  button,
  downloadBlob,
  field,
  isDenied,
  message,
  nextId,
  select,
  send,
  showMessage,
} from "./hunter-api.js";
import { LANGUAGES, LINKEDIN_TONES, label } from "./hunter-labels.js";

const TEXT_MAX = 20000;
const HEADLINE_MAX = 220;
const ABOUT_MAX = 2600;
const DENSE = new Set(["ja", "ko", "zh"]);

const nameOf = (doc) => doc.label || doc.filename || "Untitled resume";
const chars = (text) => Array.from(String(text ?? "")).length;
const list = (value) => (Array.isArray(value) ? value : []);
const quoted = (value) => `‘${value}’`;

/** A translation check (R120) as a list of issues in words; empty when it passed. */
export function translationIssues(check, lang = "") {
  if (!check) return [];
  const issues = [];
  for (const number of list(check.numbers?.missing)) issues.push(`Number ${number} is missing from the translation`);
  for (const number of list(check.numbers?.extra)) issues.push(`Number ${number} was added in the translation`);
  for (const entity of list(check.entities?.missing)) issues.push(`${quoted(entity)} was changed`);
  const untranslated = list(check.untranslated).length;
  if (untranslated) {
    issues.push(untranslated === 1 ? "1 section was not translated" : `${untranslated} sections were not translated`);
  }
  const ratio = Number(check.length_ratio);
  if (check.passed === false && Number.isFinite(ratio)) {
    // The latin-script band is 0.5-2.5; a denser script has its own, so a
    // failure nothing else explains is put down to length.
    const outside = DENSE.has(lang) ? !issues.length : ratio < 0.5 || ratio > 2.5;
    if (outside)
      issues.push(
        ratio < 1
          ? "The translation is much shorter than the original"
          : "The translation is much longer than the original",
      );
  }
  if (check.passed === false && !issues.length) issues.push("The check found a difference from the original");
  return issues;
}

/** A LinkedIn text's check (R121) as a list of issues in words. */
export function linkedinIssues(check, which, lang = "") {
  if (!check) return [];
  const issues = [];
  for (const number of list(check.numbers?.invented)) issues.push(`Number ${number} is not in your resume`);
  for (const entity of list(check.entities?.invented)) issues.push(`${quoted(entity)} is not in your resume`);
  if (check.length?.truncated) {
    issues.push(
      `The ${which} was too long and was cut to ${Number(check.length.limit).toLocaleString("en-US")} characters`,
    );
  }
  if (check.consistency) issues.push(...translationIssues(check.consistency, lang));
  if (check.passed === false && !issues.length) issues.push(`The ${which} differs from your resume`);
  return issues;
}

/** "Check passed", or a warning with each issue listed. */
function checkView(passed, issues) {
  const wrap = el("div", "hunter-check-result");
  if (passed && !issues.length) {
    wrap.appendChild(badge("Check passed", "ok", "circle-check"));
    return wrap;
  }
  wrap.appendChild(badge("Check found issues", "warn", "triangle-exclamation"));
  const items = el("ul", "hunter-check-issues");
  for (const issue of issues) items.appendChild(el("li", "", `${issue}.`));
  wrap.append(items, el("p", "hunter-hint", "Nothing is blocked: read the text, fix what needs fixing, and decide."));
  return wrap;
}

function copyButton(getText, text) {
  const copy = button("Copy", { iconName: "copy", label: text });
  copy.classList.add("admin-btn--sm");
  copy.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(getText());
      announce("Copied.", "ok");
    } catch {
      announce("Copy is not available here; select the text instead.", "warn");
    }
  });
  return copy;
}

function textArea(name, value, { readOnly = false, max = null } = {}) {
  const node = el("textarea", "hunter-input hunter-textarea");
  node.name = name;
  node.value = value ?? "";
  node.readOnly = readOnly;
  if (max) node.maxLength = max;
  return node;
}

const languageOptions = () => Object.keys(LANGUAGES).map((code) => [code, label(LANGUAGES, code)]);

/** `ctx`: { onDenied } */
export function createTranslate(ctx = {}) {
  let masters = [];
  const { node, body } = card({ title: "Translate & LinkedIn", iconName: "pen", className: "hunter-translate-card" });
  const translateHost = el("div", "hunter-translate");
  const linkedinHost = el("div", "hunter-linkedin");
  body.append(translateHost, linkedinHost);

  function denied() {
    clear();
    ctx.onDenied?.();
  }

  function resumeSelect(name, { allowDefault = false } = {}) {
    const active = masters.find((doc) => doc.active);
    const options = masters.map((doc) => [doc.id, nameOf(doc)]);
    if (allowDefault) options.unshift(["", "Your default resume"]);
    return select(options, allowDefault ? "" : active?.id || masters[0]?.id || "", { name });
  }

  async function downloadDocx(row, slot, btn) {
    const result = await busy(btn, send(`${API_BASE}/hunter/translations/${row.id}/docx`, { as: "blob" }));
    if (isDenied(result)) return denied();
    if (!result.ok) return showMessage(slot, result.message, "error");
    showMessage(slot, "");
    downloadBlob(result.data, `resume-${row.target_lang || "translated"}.docx`);
  }

  function translationResult(row, host) {
    const lang = label(LANGUAGES, row.target_lang);
    const out = el("div", "hunter-translate-result");
    const heading = el("h4", "hunter-subheading", `Translation into ${lang}`);
    heading.tabIndex = -1;
    out.append(
      heading,
      checkView(row.check_result?.passed ?? row.passed, translationIssues(row.check_result, row.target_lang)),
    );
    const slot = el("div", "hunter-msg-slot");
    const actions = el("div", "hunter-action-row");
    if (row.output && typeof row.output.text === "string") {
      const area = textArea("translation", row.output.text, { readOnly: true });
      area.lang = row.target_lang || "";
      out.appendChild(field(`Translated text (${lang})`, area));
      actions.appendChild(copyButton(() => area.value, `Copy the ${lang} translation`));
    } else {
      out.appendChild(
        el("p", "hunter-hint", "Your resume was translated section by section. Download it to read and edit it."),
      );
      const get = button("Download Word file", {
        variant: "primary",
        iconName: "download",
        label: `Download the ${lang} resume as a Word file`,
      });
      get.classList.add("hunter-translate-docx");
      get.addEventListener("click", () => downloadDocx(row, slot, get));
      actions.appendChild(get);
    }
    out.append(actions, slot);
    host.replaceChildren(out);
    heading.focus();
  }

  function translateForm() {
    const idBase = nextId("hunter-translate");
    const form = el("form", "hunter-form hunter-grid hunter-translate-form");
    form.noValidate = true;
    const sourceSet = el("fieldset", "hunter-fieldset hunter-inline-checks");
    sourceSet.appendChild(el("legend", "hunter-label", "What to translate"));
    const radios = [
      ["document", "A base resume"],
      ["text", "Text I paste"],
    ].map(([value, text], index) => {
      const radio = el("input", "hunter-input");
      radio.type = "radio";
      radio.name = "source";
      radio.value = value;
      radio.id = `${idBase}-${value}`;
      radio.checked = masters.length ? index === 0 : value === "text";
      const labelNode = el("label", "hunter-check-label", text);
      labelNode.htmlFor = radio.id;
      const row = el("span", "hunter-check");
      row.append(radio, labelNode);
      sourceSet.appendChild(row);
      return radio;
    });
    const docSelect = resumeSelect("document_id");
    const docField = field("Resume", docSelect);
    const text = textArea("text", "", { max: TEXT_MAX });
    const textField = field("Text to translate", text, { hint: "Up to 20,000 characters." });
    const lang = select(languageOptions(), "es", { name: "target_lang" });
    const errors = el("div", "hunter-msg-slot");
    const go = button("Translate", { variant: "outline", iconName: "pen", type: "submit" });
    const result = el("div", "hunter-translate-output");
    const sync = () => {
      const fromText = radios[1].checked;
      docField.hidden = fromText;
      textField.hidden = !fromText;
    };
    for (const radio of radios) radio.addEventListener("change", sync);
    sync();
    form.append(sourceSet, docField, textField, field("Language", lang), errors, go);
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      showMessage(errors, "");
      text.removeAttribute("aria-invalid");
      const fromText = radios[1].checked;
      const json = { source: fromText ? "text" : "document", target_lang: lang.value };
      if (fromText) {
        if (!text.value.trim()) {
          text.setAttribute("aria-invalid", "true");
          showMessage(errors, "Paste the text to translate.", "error");
          text.focus();
          return;
        }
        json.text = text.value;
      } else {
        if (!docSelect.value) {
          showMessage(errors, "Upload a base resume first, or paste text instead.", "error");
          radios[1].focus();
          return;
        }
        json.document_id = docSelect.value;
      }
      const answer = await busy(go, send(`${API_BASE}/hunter/translations`, { method: "POST", json, form }));
      if (isDenied(answer)) return denied();
      if (!answer.ok) return showMessage(errors, answer.message, "error");
      announce(`Translated into ${label(LANGUAGES, lang.value)}.`, "ok");
      translationResult(answer.data || {}, result);
    });
    return [form, result];
  }

  function linkedinPart(row, which, max, lang) {
    const part = el("div", "hunter-linkedin-part");
    part.dataset.part = which;
    const id = nextId(`hunter-linkedin-${which}`);
    const area = textArea(which, row?.output?.text || "", { max: max * 2 });
    area.id = id;
    const count = el("p", "hunter-hint hunter-char-count");
    count.id = `${id}-count`;
    count.setAttribute("aria-live", "polite");
    const update = () => {
      const used = chars(area.value);
      count.textContent = `${used.toLocaleString("en-US")} of ${max.toLocaleString("en-US")} characters`;
      count.classList.toggle("is-over", used > max);
      if (used > max) area.setAttribute("aria-invalid", "true");
      else area.removeAttribute("aria-invalid");
    };
    area.addEventListener("input", update);
    update();
    const title = which === "headline" ? "Headline" : "About";
    const wrap = field(title, area, { action: copyButton(() => area.value, `Copy the LinkedIn ${title}`) });
    area.setAttribute("aria-describedby", count.id);
    wrap.appendChild(count);
    part.append(
      wrap,
      checkView(
        row?.check_result?.passed ?? row?.passed,
        linkedinIssues(row?.check_result, which === "headline" ? "headline" : "About section", lang),
      ),
    );
    const english = row?.output?.english;
    if (english && lang !== "en") {
      const details = el("details", "hunter-details hunter-linkedin-english");
      details.appendChild(el("summary", "", `${title} in English`));
      const text = el("p", "hunter-linkedin-english-text", english);
      text.lang = "en";
      details.appendChild(text);
      part.appendChild(details);
    }
    return part;
  }

  function linkedinForm() {
    const form = el("form", "hunter-form hunter-grid hunter-linkedin-form");
    form.noValidate = true;
    const docSelect = resumeSelect("document_id", { allowDefault: true });
    const lang = select([["en", "English"], ...languageOptions()], "en", { name: "target_lang" });
    const tone = select(Object.entries(LINKEDIN_TONES), "neutral", { name: "tone" });
    const errors = el("div", "hunter-msg-slot");
    const go = button("Write LinkedIn text", { variant: "outline", iconName: "wand-magic-sparkles", type: "submit" });
    const result = el("div", "hunter-linkedin-output");
    form.append(field("Resume", docSelect), field("Language", lang), field("Tone", tone), errors, go);
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      showMessage(errors, "");
      const json = { target_lang: lang.value, tone: tone.value };
      if (docSelect.value) json.document_id = docSelect.value;
      const answer = await busy(go, send(`${API_BASE}/hunter/linkedin-text`, { method: "POST", json, form }));
      if (isDenied(answer)) return denied();
      if (!answer.ok) return showMessage(errors, answer.message, "error");
      const heading = el("h4", "hunter-subheading", "Your LinkedIn text");
      heading.tabIndex = -1;
      result.replaceChildren(
        heading,
        linkedinPart(answer.data?.headline, "headline", HEADLINE_MAX, lang.value),
        linkedinPart(answer.data?.about, "about", ABOUT_MAX, lang.value),
      );
      announce("Your LinkedIn headline and About are ready to copy.", "ok");
      heading.focus();
    });
    return [form, result];
  }

  function render() {
    translateHost.replaceChildren(
      el("h3", "hunter-subheading", "Translate"),
      el(
        "p",
        "hunter-hint",
        "Hunter keeps employers, schools, dates and skills as written and checks every number came across.",
      ),
      ...translateForm(),
    );
    const note = el("p", "hunter-hint hunter-linkedin-note");
    note.setAttribute("role", "note");
    note.textContent = "Hunter never posts to LinkedIn or reads it. Copy the text into your profile yourself.";
    linkedinHost.replaceChildren(el("h3", "hunter-subheading", "LinkedIn headline and About"), note, ...linkedinForm());
    if (!masters.length) {
      linkedinHost.appendChild(message("Upload a base resume first: the LinkedIn text is written from it.", "info"));
    }
  }

  /** `list`: the base resumes that are not archived. Redraws the forms only
   *  when the choice of resumes changed, so a result on screen stays. */
  function update(list = []) {
    const key = (docs) => docs.map((doc) => `${doc.id}:${nameOf(doc)}:${doc.active ? 1 : 0}`).join("|");
    const changed = key(list) !== key(masters) || !translateHost.childNodes.length;
    masters = list;
    if (changed) render();
  }

  function clear() {
    masters = [];
    translateHost.replaceChildren();
    linkedinHost.replaceChildren();
  }

  return { node, update, clear };
}
