/**
 * The Theme tab's saved themes: named palettes an admin keeps to compare and
 * reuse, stored by `/api/admin/theme/presets` (admin only, `require_admin`).
 *
 * A preset is a draft, never the published default. Loading one fills the
 * editor and stops there - only the editor's Save writes `/api/admin/theme`.
 *
 * Nothing from the server reaches the document as markup: names go in through
 * `textContent` (and `aria-label`, an attribute), and a colour reaches `style`
 * only after `isHexColor`. A preset whose colours fail it is not rendered.
 */

import { API_BASE } from "./analytics.js";
import { authenticatedFetch } from "./auth.js";
import { confirmAction } from "./confirm-dialog.js";
import { showToast } from "./utils.js";
import { isHexColor } from "./theme-palette.js";
import { badge, card, el, emptyState, failureCard, icon, skeleton } from "./admin-ui.js";

const KEYS = ["primary", "secondary", "accent"];
const MODE_LABELS = { "": "System", light: "Light", dark: "Dark" };
const NAME_MAX = 40;
const DEFAULT_LIMIT = 24;
const TITLE = "Saved themes";
const ICON = "layer-group";

function presetsUrl(id = null) {
  const base = `${API_BASE}/admin/theme/presets`;
  return id ? `${base}/${encodeURIComponent(id)}` : base;
}

/** A preset as the server sent it, or null when any field is unusable. */
function parsePreset(item) {
  if (!item || typeof item !== "object") return null;
  const { id, name, mode = null } = item;
  if (typeof id !== "string" || !id || typeof name !== "string" || !name) return null;
  if (mode !== null && mode !== "light" && mode !== "dark") return null;
  if (!KEYS.every((key) => isHexColor(item[key]))) return null;
  return { id, name, mode, primary: item.primary, secondary: item.secondary, accent: item.accent };
}

async function readJson(response) {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

function detailOf(data, fallback) {
  return typeof data?.detail === "string" ? data.detail : fallback;
}

/** True when a preset matches what visitors are shown: mode and all three colours. */
function samePalette(preset, published) {
  if (!published) return false;
  if ((preset.mode || null) !== (published.mode || null)) return false;
  return KEYS.every((key) => String(preset[key]).toLowerCase() === String(published[key]).toLowerCase());
}

/**
 * @param {object} options
 * @param {() => ({mode, primary, secondary, accent} | null)} options.getDraft
 *   The editor's current values, or null (having marked the field) if a hex is invalid.
 * @param {(preset: object) => void} options.loadDraft  Fills the editor.
 * @param {() => ({mode, primary, secondary, accent} | null)} options.getPublished
 *   What visitors are shown now, for the "Live" badge.
 * @param {() => void} options.onDenied  A 401/403 from any preset call.
 */
export function createThemeLibrary({ getDraft, loadDraft, getPublished, onDenied = () => {} }) {
  const node = el("div", "admin-theme-library-slot");
  let presets = [];
  let limit = DEFAULT_LIMIT;
  let ready = false;
  let loadSeq = 0;
  // Bumped by clear(): a write still in flight then must not touch the tab.
  let epoch = 0;

  // "Save as theme" lives in the editor card (admin-theme.js places it), but
  // its state and its requests are the library's.
  const saveAs = el("form", "admin-theme-saveas");
  saveAs.noValidate = true;
  const nameField = el("div", "admin-theme-field");
  const nameLabel = el("label", "admin-theme-label", "Theme name");
  nameLabel.htmlFor = "admin-theme-preset-name";
  const nameInput = el("input", "admin-theme-name");
  nameInput.type = "text";
  nameInput.id = "admin-theme-preset-name";
  nameInput.name = "preset-name";
  nameInput.maxLength = NAME_MAX;
  nameInput.autocomplete = "off";
  nameInput.setAttribute("aria-describedby", "admin-theme-preset-name-error");
  const nameError = el("p", "admin-theme-error");
  nameError.id = "admin-theme-preset-name-error";
  nameError.hidden = true;
  nameField.append(nameLabel, nameInput, nameError);
  const saveAsBtn = el("button", "admin-btn admin-btn--accent");
  saveAsBtn.type = "submit";
  saveAsBtn.id = "admin-theme-saveas";
  saveAsBtn.append(icon("plus"), el("span", "", "Save as theme"));
  saveAs.append(nameField, saveAsBtn);

  function setNameError(text) {
    nameError.textContent = text;
    nameError.hidden = !text;
    if (text) nameInput.setAttribute("aria-invalid", "true");
    else nameInput.removeAttribute("aria-invalid");
  }
  nameInput.addEventListener("input", () => {
    if (nameInput.value.trim()) setNameError("");
  });
  saveAs.addEventListener("submit", (event) => {
    event.preventDefault();
    save();
  });

  function denied() {
    onDenied();
  }

  function isDenied(response) {
    return response.status === 401 || response.status === 403;
  }

  // --- Rendering -----------------------------------------------------------

  function item(preset, published) {
    const row = el("li", "admin-theme-preset");
    row.dataset.presetId = preset.id;

    const head = el("div", "admin-theme-preset-head");
    const name = el("span", "admin-theme-preset-name", preset.name);
    name.title = preset.name;
    head.appendChild(name);
    if (samePalette(preset, published)) head.appendChild(badge("Live", "ok", "circle-check"));

    const info = el("div", "admin-theme-preset-info");
    const swatches = el("span", "admin-theme-swatches");
    swatches.setAttribute("aria-hidden", "true");
    for (const key of KEYS) {
      const swatch = el("span", "admin-theme-swatch");
      if (isHexColor(preset[key])) swatch.style.backgroundColor = preset[key];
      swatches.appendChild(swatch);
    }
    info.append(
      swatches,
      el("span", "admin-theme-preset-mode", MODE_LABELS[preset.mode || ""]),
      el("span", "sr-only", `Primary ${preset.primary}, secondary ${preset.secondary}, accent ${preset.accent}.`),
    );

    const actions = el("div", "admin-theme-preset-actions");
    const loadBtn = el("button", "admin-btn");
    loadBtn.type = "button";
    loadBtn.dataset.action = "load";
    loadBtn.setAttribute("aria-label", `Load "${preset.name}" into the editor`);
    loadBtn.append(icon("pen"), el("span", "", "Load"));
    loadBtn.addEventListener("click", () => loadDraft(preset));
    const deleteBtn = el("button", "admin-btn admin-btn--danger");
    deleteBtn.type = "button";
    deleteBtn.dataset.action = "delete";
    deleteBtn.setAttribute("aria-label", `Delete "${preset.name}"`);
    deleteBtn.append(icon("trash-can"), el("span", "", "Delete"));
    deleteBtn.addEventListener("click", () => remove(preset, deleteBtn));
    actions.append(loadBtn, deleteBtn);

    row.append(head, info, actions);
    return row;
  }

  function button(id, action) {
    for (const row of node.querySelectorAll(".admin-theme-preset")) {
      if (row.dataset.presetId === id) return row.querySelector(`[data-action="${action}"]`);
    }
    return null;
  }

  function render() {
    // A re-render must not drop keyboard focus that sat on one of the rows.
    const focused = node.contains(document.activeElement) ? document.activeElement : null;
    const focusId = focused?.closest(".admin-theme-preset")?.dataset.presetId;
    const focusAction = focused?.dataset.action;

    const meta = el("span", "admin-card-meta", `${presets.length} of ${limit}`);
    const { node: cardNode, body } = card({ title: TITLE, iconName: ICON, meta, className: "admin-theme-library" });
    cardNode.id = "admin-theme-library";
    if (!presets.length) {
      body.appendChild(emptyState("No saved themes yet.", ICON));
    } else {
      const published = getPublished();
      const list = el("ul", "admin-theme-presets");
      list.setAttribute("aria-label", TITLE);
      for (const preset of presets) list.appendChild(item(preset, published));
      body.appendChild(list);
    }
    node.replaceChildren(cardNode);
    if (focusId && focusAction) button(focusId, focusAction)?.focus();
  }

  // --- Requests ------------------------------------------------------------

  async function load() {
    const seq = ++loadSeq;
    if (!ready) node.replaceChildren(skeleton(3));
    let result;
    try {
      const response = await authenticatedFetch(presetsUrl(), { cache: "no-store" });
      if (isDenied(response)) {
        result = { denied: true };
      } else if (!response.ok) {
        result = { error: response.status };
      } else {
        const data = await readJson(response);
        result = Array.isArray(data?.items) ? { data } : { error: "invalid" };
      }
    } catch {
      result = { error: "network" };
    }
    if (seq !== loadSeq) return false;
    if (result.denied) {
      denied();
      return false;
    }
    if (result.error) {
      ready = false;
      presets = [];
      const failure = failureCard(TITLE, ICON, () => load());
      failure.id = "admin-theme-library";
      node.replaceChildren(failure);
      return true;
    }
    presets = result.data.items.map(parsePreset).filter(Boolean);
    limit = Number.isInteger(result.data.limit) && result.data.limit > 0 ? result.data.limit : DEFAULT_LIMIT;
    ready = true;
    render();
    return true;
  }

  /** Puts a fresh copy of `preset` in the list: in place if it is there, else at the end. */
  function upsert(preset) {
    const index = presets.findIndex((entry) => entry.id === preset.id);
    if (index >= 0) presets[index] = preset;
    else presets.push(preset);
    ready = true;
    render();
  }

  async function write(url, method, body) {
    return authenticatedFetch(url, {
      method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  }

  async function save() {
    if (saveAsBtn.getAttribute("aria-busy") === "true") return;
    const name = nameInput.value.trim();
    if (!name) {
      setNameError("Enter a name for this theme.");
      nameInput.focus();
      return;
    }
    setNameError("");
    const draft = getDraft();
    if (!draft) return;
    const body = {
      name,
      mode: draft.mode || null,
      primary: draft.primary,
      secondary: draft.secondary,
      accent: draft.accent,
    };
    const started = epoch;
    // aria-busy rather than `disabled`, as the editor's Save: disabling the
    // focused button would drop keyboard focus to the page.
    saveAsBtn.setAttribute("aria-busy", "true");
    try {
      let response = await write(presetsUrl(), "POST", body);
      if (started !== epoch) return;
      if (isDenied(response)) {
        denied();
        return;
      }
      let replaced = false;
      if (response.status === 409) {
        const data = await readJson(response);
        if (data?.code !== "preset_exists" || typeof data.preset_id !== "string" || !data.preset_id) {
          showToast(detailOf(data, "Could not save the theme. Try again."), "error");
          return;
        }
        const confirmed = await confirmAction({
          title: `Replace "${name}"?`,
          body: "A saved theme already has this name. Replacing it keeps the name and takes the editor's mode and colours. The published site theme does not change.",
          confirmLabel: "Replace",
          destructive: true,
        });
        if (started !== epoch) return;
        if (!confirmed) {
          nameInput.focus();
          return;
        }
        response = await write(presetsUrl(data.preset_id), "PUT", body);
        if (started !== epoch) return;
        if (isDenied(response)) {
          denied();
          return;
        }
        replaced = true;
        if (response.status === 404) {
          // Deleted elsewhere between the two calls: show the list as it is.
          load();
          throw new Error("That saved theme no longer exists. Try saving again.");
        }
        if (!response.ok)
          throw new Error(detailOf(await readJson(response), "Could not replace the theme. Try again."));
        upsert(parsePreset(await readJson(response)) || { id: data.preset_id, ...body });
      } else {
        if (!response.ok) throw new Error(detailOf(await readJson(response), "Could not save the theme. Try again."));
        const preset = parsePreset(await readJson(response));
        if (preset) upsert(preset);
        else load();
      }
      nameInput.value = "";
      showToast(replaced ? `Replaced "${name}".` : `Saved "${name}".`, "success");
    } catch (error) {
      if (started === epoch) showToast(error.message || "Could not save the theme. Try again.", "error");
    } finally {
      saveAsBtn.removeAttribute("aria-busy");
    }
  }

  async function remove(preset, deleteBtn) {
    if (deleteBtn.getAttribute("aria-busy") === "true") return;
    const started = epoch;
    const confirmed = await confirmAction({
      title: `Delete "${preset.name}"?`,
      body: "The saved theme is removed. The published site theme does not change.",
      confirmLabel: "Delete",
      destructive: true,
    });
    if (started !== epoch) return;
    if (!confirmed) {
      deleteBtn.focus();
      return;
    }
    deleteBtn.setAttribute("aria-busy", "true");
    try {
      const response = await authenticatedFetch(presetsUrl(preset.id), { method: "DELETE" });
      if (started !== epoch) return;
      if (isDenied(response)) {
        denied();
        return;
      }
      // 204 whether or not it existed, so a 404 here means the same thing.
      if (!response.ok && response.status !== 404) {
        throw new Error(detailOf(await readJson(response), "Could not delete the theme. Try again."));
      }
      const index = presets.findIndex((entry) => entry.id === preset.id);
      if (index >= 0) presets.splice(index, 1);
      render();
      // Focus goes to the next row's Load, else the previous row's, else the
      // name field: never to a node that was just removed.
      const neighbour = presets[index] || presets[index - 1];
      const target = neighbour ? button(neighbour.id, "load") : null;
      (target || nameInput).focus();
      showToast(`Deleted "${preset.name}".`, "success");
    } catch (error) {
      if (started !== epoch) return;
      deleteBtn.focus();
      showToast(error.message || "Could not delete the theme. Try again.", "error");
    } finally {
      deleteBtn.removeAttribute("aria-busy");
    }
  }

  /** Re-marks the "Live" badge after the published default changed. */
  function markLive() {
    if (ready) render();
  }

  function clear() {
    loadSeq += 1;
    epoch += 1;
    ready = false;
    presets = [];
    node.replaceChildren();
    nameInput.value = "";
    setNameError("");
    saveAsBtn.removeAttribute("aria-busy");
  }

  return { node, saveAs, load: () => load(), clear, markLive };
}
