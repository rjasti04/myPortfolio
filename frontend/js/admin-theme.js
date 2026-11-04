/**
 * The admin page's Theme tab: the site default palette and light/dark mode,
 * which every visitor wears until they choose their own (ADR-033).
 *
 * Admin only. The server enforces it (`require_admin` on `PUT` and `DELETE
 * /api/admin/theme`) and validates every colour against `^#[0-9a-fA-F]{6}$`;
 * the same check runs here, live, so a bad value is marked before Save rather
 * than refused after it. Colours reach CSS - the preview, the swatches - only
 * after passing it, and all text goes in through `textContent`.
 *
 * The mode control is a custom combobox over a hidden native <select>
 * (design-system rule 2): the admin page does not load hunter.css, so it
 * cannot borrow Hunter's `select()`.
 *
 * Saved themes (admin-theme-library.js) render as a second card below the
 * editor. Loading one only fills this form; Save is still what publishes.
 */

import { API_BASE } from "./analytics.js";
import { authenticatedFetch } from "./auth.js";
import { confirmAction } from "./confirm-dialog.js";
import { showToast } from "./utils.js";
import { DEFAULT_COLORS, getDerivedPalette, isHexColor, randomPalette } from "./theme-customizer.js";
import { applySiteTheme, parseSiteTheme } from "./site-theme.js";
import { card, el, failureCard, formatDate, icon, skeleton } from "./admin-ui.js";
import { createThemeLibrary } from "./admin-theme-library.js";

const MODE_OPTIONS = [
  ["", "System"],
  ["light", "Light"],
  ["dark", "Dark"],
];
const COLORS = [
  ["primary", "Primary"],
  ["secondary", "Secondary"],
  ["accent", "Accent"],
];
const HEX_ERROR = "Enter # and six hex digits, for example #D88D31.";

/**
 * A labelled combobox over a hidden native <select>, kept in two-way sync.
 * `signal` removes the document listener when the panel is cleared.
 */
function combobox({ id, label, options, value, signal, onChange }) {
  const field = el("div", "admin-theme-field");
  const labelNode = el("label", "admin-theme-label", label);
  labelNode.id = `${id}-label`;
  labelNode.htmlFor = id;

  const wrap = el("div", "admin-combo");
  const native = el("select", "sr-only");
  native.id = id;
  native.name = id;
  native.tabIndex = -1;
  native.setAttribute("aria-hidden", "true");

  const trigger = el("div", "admin-combo-trigger");
  trigger.id = `${id}-trigger`;
  trigger.tabIndex = 0;
  trigger.setAttribute("role", "combobox");
  trigger.setAttribute("aria-haspopup", "listbox");
  trigger.setAttribute("aria-expanded", "false");
  trigger.setAttribute("aria-controls", `${id}-listbox`);
  trigger.setAttribute("aria-labelledby", labelNode.id);
  const current = el("span", "admin-combo-value");
  trigger.append(current, icon("chevron-down", "admin-combo-arrow"));

  const menu = el("div", "admin-combo-menu");
  menu.id = `${id}-listbox`;
  menu.setAttribute("role", "listbox");
  menu.setAttribute("aria-labelledby", labelNode.id);
  menu.hidden = true;

  for (const [optionValue, text] of options) {
    const option = el("option", "", text);
    option.value = optionValue;
    native.appendChild(option);
    const item = el("div", "admin-combo-item");
    item.tabIndex = -1;
    item.setAttribute("role", "option");
    item.dataset.value = optionValue;
    item.append(el("span", "", text), icon("check", "admin-combo-check"));
    menu.appendChild(item);
  }
  const items = () => [...menu.querySelectorAll("[role=option]")];

  function sync() {
    for (const item of items()) {
      const selected = item.dataset.value === native.value;
      item.setAttribute("aria-selected", String(selected));
      if (selected) current.textContent = item.textContent;
    }
  }

  function close({ restoreFocus = false } = {}) {
    if (menu.hidden) return;
    menu.hidden = true;
    trigger.setAttribute("aria-expanded", "false");
    if (restoreFocus) trigger.focus();
  }

  function open() {
    if (!menu.hidden) return;
    menu.hidden = false;
    trigger.setAttribute("aria-expanded", "true");
    (menu.querySelector('[aria-selected="true"]') || items()[0])?.focus();
  }

  function choose(next) {
    const changed = next !== native.value;
    native.value = next;
    sync();
    close({ restoreFocus: true });
    if (changed) native.dispatchEvent(new Event("change", { bubbles: true }));
  }

  // The label points at the hidden <select>; a click on it belongs to the trigger.
  labelNode.addEventListener("click", (event) => {
    event.preventDefault();
    trigger.focus();
  });
  trigger.addEventListener("click", () => (menu.hidden ? open() : close()));
  trigger.addEventListener("keydown", (event) => {
    if (["Enter", " ", "ArrowDown", "ArrowUp"].includes(event.key)) {
      event.preventDefault();
      open();
    }
  });
  menu.addEventListener("click", (event) => {
    const item = event.target.closest("[role=option]");
    if (item) choose(item.dataset.value);
  });
  menu.addEventListener("keydown", (event) => {
    const list = items();
    const index = list.indexOf(document.activeElement);
    let next = null;
    if (event.key === "ArrowDown") next = list[(index + 1) % list.length];
    else if (event.key === "ArrowUp") next = list[(index - 1 + list.length) % list.length];
    else if (event.key === "Home") next = list[0];
    else if (event.key === "End") next = list[list.length - 1];
    else if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      if (index >= 0) choose(list[index].dataset.value);
      return;
    } else if (event.key === "Escape") {
      event.preventDefault();
      close({ restoreFocus: true });
      return;
    } else if (event.key === "Tab") {
      close();
      return;
    }
    if (!next) return;
    event.preventDefault();
    next.focus();
  });
  document.addEventListener(
    "pointerdown",
    (event) => {
      if (!wrap.contains(event.target)) close();
    },
    { signal }
  );
  // The other direction of the sync: a programmatic change to the native control.
  native.addEventListener("change", () => {
    sync();
    onChange?.(native.value);
  });

  native.value = value;
  sync();
  wrap.append(native, trigger, menu);
  field.append(labelNode, wrap);
  return {
    node: field,
    get value() {
      return native.value;
    },
    set(next) {
      native.value = next;
      sync();
    },
  };
}

export function createTheme(root, { onDenied = () => {} } = {}) {
  let loadSeq = 0;
  let listeners = null;
  // The saved record, or null when the site runs on the built-in theme.
  let saved = null;
  let form = null;

  const library = createThemeLibrary({
    getDraft: () => readDraft(),
    loadDraft: (preset) => loadDraft(preset),
    // What visitors see now: the saved default, or the built-in one.
    getPublished: () => (saved ? { mode: saved.mode, ...saved.raw } : { mode: null, ...DEFAULT_COLORS }),
    onDenied: () => denied(),
  });

  function clear() {
    loadSeq += 1;
    listeners?.abort();
    listeners = null;
    library.clear();
    root.replaceChildren();
    saved = null;
    form = null;
  }

  function denied() {
    clear();
    onDenied();
  }

  async function errorDetail(response, fallback) {
    try {
      const detail = (await response.json())?.detail;
      return typeof detail === "string" ? detail : fallback;
    } catch {
      return fallback;
    }
  }

  function savedLabel() {
    return saved
      ? `Saved ${saved.updated_at ? formatDate(saved.updated_at) : ""}`.trim()
      : "Built-in theme";
  }

  function build() {
    listeners?.abort();
    listeners = new AbortController();
    const { signal } = listeners;
    const values = saved ? saved.raw : DEFAULT_COLORS;

    const meta = el("span", "admin-card-meta", savedLabel());
    const { node, body } = card({ title: "Site default theme", iconName: "palette", meta });
    body.appendChild(
      el(
        "p",
        "admin-theme-intro",
        "Visitors who have not chosen their own colours or light/dark mode see these. A visitor's own choice always wins."
      )
    );

    const formNode = el("form", "admin-theme-form");
    formNode.noValidate = true;

    // Fields and preview side by side on a desktop (.admin-theme-editor).
    const editor = el("div", "admin-theme-editor");
    const fieldsNode = el("div", "admin-theme-fields");
    const mode = combobox({
      id: "admin-theme-mode",
      label: "Mode",
      options: MODE_OPTIONS,
      value: saved?.mode || "",
      signal,
    });
    fieldsNode.appendChild(mode.node);

    const colours = el("fieldset", "admin-theme-colors");
    colours.appendChild(el("legend", "admin-theme-label", "Colours"));
    const fields = {};
    for (const [key, label] of COLORS) {
      const id = `admin-theme-${key}`;
      const row = el("div", "admin-theme-field");
      const labelNode = el("label", "admin-theme-label", label);
      labelNode.htmlFor = id;
      const controls = el("div", "admin-theme-color-row");
      const picker = el("input", "admin-theme-picker");
      picker.type = "color";
      picker.id = `${id}-picker`;
      picker.setAttribute("aria-label", `${label} colour picker`);
      const hex = el("input", "admin-theme-hex");
      hex.type = "text";
      hex.id = id;
      hex.name = key;
      hex.maxLength = 7;
      hex.autocomplete = "off";
      hex.spellcheck = false;
      hex.required = true;
      hex.setAttribute("inputmode", "text");
      hex.setAttribute("aria-describedby", `${id}-error`);
      const error = el("p", "admin-theme-error");
      error.id = `${id}-error`;
      error.hidden = true;
      controls.append(picker, hex);
      row.append(labelNode, controls, error);
      colours.appendChild(row);
      fields[key] = { hex, picker, error };

      hex.value = values[key].toUpperCase();
      picker.value = values[key].toLowerCase();
      hex.addEventListener("input", () => {
        if (validate(key)) picker.value = hex.value.trim().toLowerCase();
        preview();
      });
      picker.addEventListener("input", () => {
        hex.value = picker.value.toUpperCase();
        validate(key);
        preview();
      });
    }
    fieldsNode.appendChild(colours);

    const previewNode = el("section", "admin-theme-preview");
    previewNode.setAttribute("aria-label", "Preview");
    const caption = el("p", "admin-theme-preview-caption");
    const sample = el("div", "admin-theme-sample");
    sample.append(
      el("span", "admin-theme-sample-title", "Rajeev Jasti"),
      el("span", "admin-theme-sample-btn", "Primary action"),
      el("span", "admin-theme-sample-secondary", "Secondary"),
      el("span", "admin-theme-sample-data", "Highlight")
    );
    const swatches = el("div", "admin-theme-swatches");
    swatches.setAttribute("aria-hidden", "true");
    const swatch = {};
    for (const [key] of COLORS) {
      swatch[key] = el("span", "admin-theme-swatch");
      swatches.appendChild(swatch[key]);
    }
    previewNode.append(caption, sample, swatches);
    editor.append(fieldsNode, previewNode);
    formNode.appendChild(editor);

    const actions = el("div", "admin-theme-actions");
    const randomize = el("button", "admin-btn");
    randomize.type = "button";
    randomize.id = "admin-theme-randomize";
    randomize.append(icon("wand-magic-sparkles"), el("span", "", "Randomize"));
    const reset = el("button", "admin-btn admin-btn--danger");
    reset.type = "button";
    reset.append(icon("rotate-left"), el("span", "", "Reset to built-in"));
    reset.disabled = !saved;
    const save = el("button", "admin-btn admin-btn--primary");
    save.type = "submit";
    save.append(icon("check"), el("span", "", "Save"));
    actions.append(randomize, reset, save);
    formNode.appendChild(actions);

    const status = el("p", "sr-only");
    status.id = "admin-theme-status";
    status.setAttribute("role", "status");
    formNode.appendChild(status);

    function validate(key) {
      const { hex, error } = fields[key];
      const ok = isHexColor(hex.value.trim());
      if (ok) hex.removeAttribute("aria-invalid");
      else hex.setAttribute("aria-invalid", "true");
      error.textContent = ok ? "" : HEX_ERROR;
      error.hidden = ok;
      return ok;
    }

    // The preview wears the page's own mode: its ink is the page's --text, so
    // painting the other mode's background behind it would misreport contrast.
    function preview() {
      const isDark = document.body.classList.contains("dark-theme");
      caption.textContent = `As it looks in ${isDark ? "dark" : "light"} mode`;
      const raw = {};
      for (const [key] of COLORS) {
        const value = fields[key].hex.value.trim();
        if (!isHexColor(value)) return;
        raw[key] = value;
        swatch[key].style.backgroundColor = value;
      }
      const palette = getDerivedPalette(raw.primary, raw.secondary, raw.accent);
      for (const [name, value] of Object.entries(isDark ? palette.dark : palette.light)) {
        previewNode.style.setProperty(name, value);
      }
    }

    function randomizeColours() {
      const current = fields.primary.hex.value.trim();
      const next = randomPalette(isHexColor(current) ? current : DEFAULT_COLORS.primary);
      for (const [key] of COLORS) {
        fields[key].hex.value = next[key].toUpperCase();
        fields[key].picker.value = next[key].toLowerCase();
        validate(key);
      }
      preview();
      status.textContent =
        `Randomised colours: primary ${next.primary}, secondary ${next.secondary}, accent ${next.accent}.`;
    }

    formNode.addEventListener("submit", (event) => {
      event.preventDefault();
      submit();
    });
    randomize.addEventListener("click", () => randomizeColours());
    reset.addEventListener("click", () => removeTheme());

    body.append(formNode, library.saveAs);
    root.replaceChildren(node, library.node);
    form = { mode, fields, validate, preview, meta, randomize, reset, save, status };
    preview();
  }

  /**
   * The editor's values for a write, or null when a colour is invalid - then
   * the first bad field takes focus and a toast says so, for Save and for
   * "Save as theme" alike.
   */
  function readDraft() {
    if (!form) return null;
    const invalid = COLORS.map(([key]) => key).filter((key) => !form.validate(key));
    if (invalid.length) {
      form.fields[invalid[0]].hex.focus();
      showToast("Fix the highlighted colour before saving.", "error");
      return null;
    }
    const draft = { mode: form.mode.value || null };
    for (const [key] of COLORS) draft[key] = form.fields[key].hex.value.trim().toLowerCase();
    return draft;
  }

  /** A saved theme into the form. Nothing is sent: Save publishes it. */
  function loadDraft(preset) {
    if (!form) return;
    form.mode.set(preset.mode || "");
    for (const [key] of COLORS) {
      if (!isHexColor(preset[key])) continue;
      form.fields[key].hex.value = preset[key].toUpperCase();
      form.fields[key].picker.value = preset[key].toLowerCase();
      form.validate(key);
    }
    form.preview();
    form.status.textContent = `Loaded "${preset.name}" — Save to publish it.`;
  }

  async function load() {
    const seq = ++loadSeq;
    if (!root.childElementCount) root.replaceChildren(skeleton(4));
    root.dataset.busy = "true";
    let result;
    try {
      // `no-store`: the public answer is cacheable for five minutes, and the
      // admin must see what was saved, not what was cached.
      const response = await fetch(`${API_BASE}/theme`, { cache: "no-store" });
      if (!response.ok) {
        result = { error: response.status };
      } else {
        const data = await response.json();
        const record = parseSiteTheme(data);
        result = record === undefined ? { error: "invalid" } : { data, record };
      }
    } catch {
      result = { error: "network" };
    }
    if (seq !== loadSeq) return false;
    root.dataset.busy = "false";
    if (result.error) {
      listeners?.abort();
      form = null;
      root.replaceChildren(failureCard("Site default theme", "palette", () => load()));
      return true;
    }
    // The freshest answer there is - this browser's cache takes it too.
    applySiteTheme(result.data);
    saved = result.record;
    build();
    library.load();
    return true;
  }

  async function submit() {
    if (!form || form.save.getAttribute("aria-busy") === "true") return;
    const body = readDraft();
    if (!body) return;
    // aria-busy rather than `disabled`: disabling the focused button would
    // drop keyboard focus to the page.
    const { save } = form;
    save.setAttribute("aria-busy", "true");
    try {
      const response = await authenticatedFetch(`${API_BASE}/admin/theme`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (response.status === 401 || response.status === 403) {
        denied();
        return;
      }
      if (!response.ok) throw new Error(await errorDetail(response, "Could not save the theme. Try again."));
      let data = null;
      try {
        data = await response.json();
      } catch {
        /* fall back to what was sent */
      }
      if (!parseSiteTheme(data)) data = { ...body, updated_at: new Date().toISOString() };
      applySiteTheme(data);
      saved = parseSiteTheme(data);
      if (form) {
        form.meta.textContent = savedLabel();
        form.reset.disabled = false;
        form.preview();
      }
      library.markLive();
      showToast("Site theme saved.", "success");
    } catch (error) {
      showToast(error.message || "Could not save the theme. Try again.", "error");
    } finally {
      save.removeAttribute("aria-busy");
    }
  }

  async function removeTheme() {
    const confirmed = await confirmAction({
      title: "Reset the site theme to built-in?",
      body: "Visitors without their own theme go back to the shipped colours and their system's light or dark setting. Visitors who saved their own colours keep them.",
      confirmLabel: "Reset to built-in",
      destructive: true,
    });
    if (!form) return;
    if (!confirmed) {
      form.reset.focus();
      return;
    }
    try {
      const response = await authenticatedFetch(`${API_BASE}/admin/theme`, { method: "DELETE" });
      if (response.status === 401 || response.status === 403) {
        denied();
        return;
      }
      if (!response.ok && response.status !== 404) {
        throw new Error(await errorDetail(response, "Could not reset the theme. Try again."));
      }
      applySiteTheme({ theme: null });
      saved = null;
      build();
      library.markLive();
      // Reset is disabled now there is nothing to reset; Save is where focus goes.
      form?.save.focus();
      showToast("Site theme reset to built-in.", "success");
    } catch (error) {
      form?.reset.focus();
      showToast(error.message || "Could not reset the theme. Try again.", "error");
    }
  }

  return { load: () => load(), clear };
}
