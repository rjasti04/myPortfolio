/**
 * The Profile tab's "AI model" section (ADR-030, spec 2026-10-22 R18): which
 * Amazon Bedrock key Hunter's AI features run on.
 *
 * - A radio group: "System key" (the server's model, counted against the
 *   daily AI budget) and one radio per saved key, with its model, region,
 *   last four characters, whether it reads resume files, its last error and
 *   its usage. Changing the radio is `PUT /hunter/ai-keys/active`; a refusal
 *   puts the previous radio back.
 * - Test re-probes a saved key; Delete confirms first.
 * - The add form posts `POST /hunter/ai-keys`, which needs a fresh step-up:
 *   `withStepUp()` asks once and retries once. The key field is blanked on
 *   every submit, before the request leaves, whatever the answer. Nothing
 *   the server returns carries the key.
 * - `configured: false` (no sealing key on the server) keeps the list and
 *   replaces the form with one sentence; at `max_keys` the form is hidden.
 *
 * It is mounted by hunter-profile.js after the profile form, outside it, so
 * none of this is part of the profile's payload or its unsaved-edits guard.
 * Server text reaches the page through `textContent` only.
 */

import { el, badge, card, formatNumber } from "../admin-ui.js";
import {
  announce,
  busy,
  button,
  confirmFirst,
  createAIKey,
  deleteAIKey,
  field,
  input,
  isDenied,
  listAIKeys,
  nextId,
  select,
  setActiveAIKey,
  testAIKey,
} from "./hunter-api.js";
import { aiKeyErrorLabel } from "./hunter-labels.js";
import { withStepUp } from "./hunter-stepup.js";

const SYSTEM = "system";
const RADIO_NAME = "hunter-ai-key";

/** "1 call · 1,200 in / 340 out tokens" */
export function usageText(key) {
  const calls = Number(key.calls) || 0;
  return `${formatNumber(calls)} ${calls === 1 ? "call" : "calls"} · ${formatNumber(key.input_tokens)} in / ${formatNumber(
    key.output_tokens
  )} out tokens`;
}

/** `ctx`: { user, onDenied } */
export function createAIKeys(container, ctx = {}) {
  let seq = 0;
  let switchSeq = 0;
  let state = null;
  let listHost = null;
  let formHost = null;
  let listStatus = null;

  /** A message in a `role="status"` slot: polite, and never a nested alert. */
  function say(slot, text, tone = "info") {
    if (!slot) return;
    slot.replaceChildren(text ? el("p", `hunter-msg hunter-msg--${tone}`, text) : "");
  }

  /** True when `result` needs no more handling: denied (the section goes),
   *  or an error, written into `slot`. */
  function handled(result, slot) {
    if (isDenied(result)) {
      clear();
      ctx.onDenied?.();
      return true;
    }
    if (!result.ok) {
      say(slot, result.message, "error");
      return true;
    }
    return false;
  }

  function activeValue() {
    return state.active_key_id ? String(state.active_key_id) : SYSTEM;
  }

  function radioFor(value) {
    return [...(listHost?.querySelectorAll(`input[name="${RADIO_NAME}"]`) || [])].find((radio) => radio.value === value) || null;
  }

  function radioRow(value, checked) {
    const row = el("div", "hunter-mode hunter-ai-key");
    const radio = el("input");
    radio.type = "radio";
    radio.name = RADIO_NAME;
    radio.value = value;
    radio.id = nextId("hunter-ai-key");
    radio.checked = checked;
    const text = el("label", "hunter-mode-label");
    text.htmlFor = radio.id;
    row.append(radio, text);
    return { row, text };
  }

  function systemRow() {
    const { row, text } = radioRow(SYSTEM, activeValue() === SYSTEM);
    text.append(
      el("span", "hunter-mode-name", "System key"),
      el("span", "hunter-hint", state.system_model_id || ""),
      el("span", "hunter-hint", "Counts against your daily AI budget")
    );
    return row;
  }

  function keyRow(key) {
    const id = String(key.id);
    const { row, text } = radioRow(id, activeValue() === id);
    row.dataset.keyId = id;
    const name = el("span", "hunter-mode-name", key.label);
    name.appendChild(key.reads_documents ? badge("Reads resumes", "ok") : badge("Can't read resume files", "warn"));
    if (key.last_error) name.appendChild(badge(aiKeyErrorLabel(key.last_error), "warn"));
    text.append(
      name,
      el("span", "hunter-hint", `${key.model_id} · ${key.region} · …${key.key_hint}`),
      el("span", "hunter-hint", usageText(key))
    );
    const actions = el("div", "hunter-action-row");
    const test = button("Test", { iconName: "rotate-right", label: `Test ${key.label}` });
    test.classList.add("admin-btn--sm", "hunter-ai-key-test");
    test.addEventListener("click", () => runTest(key, test));
    const remove = button("Delete", { iconName: "trash", label: `Delete ${key.label}` });
    remove.classList.add("admin-btn--sm", "hunter-ai-key-delete");
    remove.addEventListener("click", () => runDelete(key));
    actions.append(test, remove);
    row.appendChild(actions);
    return row;
  }

  function renderList() {
    const group = el("div", "hunter-modes hunter-ai-keys-list");
    group.setAttribute("role", "radiogroup");
    group.setAttribute("aria-labelledby", "hunter-ai-keys-title");
    group.appendChild(systemRow());
    for (const key of state.keys) group.appendChild(keyRow(key));
    group.addEventListener("change", onSwitch);
    listHost.replaceChildren(group);
  }

  /** The add form, or why there is none. */
  function renderForm() {
    if (state.configured === false) {
      formHost.replaceChildren(el("p", "hunter-hint hunter-ai-keys-off", "Personal keys are not set up on this server yet."));
      return;
    }
    if (state.keys.length >= state.max_keys) {
      formHost.replaceChildren(
        el("p", "hunter-hint", `You have saved ${formatNumber(state.max_keys)} keys, the most allowed. Delete one to add another.`)
      );
      return;
    }
    if (formHost.querySelector("form")) return;
    formHost.replaceChildren(addForm());
  }

  // --- switching -------------------------------------------------------------

  async function onSwitch(event) {
    const radio = event.target;
    if (radio?.name !== RADIO_NAME || !radio.checked) return;
    const previous = activeValue();
    if (radio.value === previous) return;
    const mine = seq;
    const turn = ++switchSeq;
    say(listStatus, "");
    const result = await setActiveAIKey(radio.value === SYSTEM ? null : radio.value);
    if (mine !== seq) return;
    if (result.ok) {
      // Applied even when a later change overtook it: it is the server's state now.
      const data = result.data || {};
      state.active_key_id = data.active_key_id !== undefined ? data.active_key_id : radio.value === SYSTEM ? null : radio.value;
      for (const key of state.keys) key.active = String(key.id) === String(state.active_key_id);
    }
    if (turn !== switchSeq) return;
    if (handled(result, listStatus)) {
      if (mine === seq) {
        const back = radioFor(activeValue());
        if (back) back.checked = true;
      }
      return;
    }
    const chosen = state.keys.find((key) => key.active);
    announce(chosen ? `Hunter now uses your key ${chosen.label}.` : "Hunter now uses the System key.", "ok");
  }

  // --- test and delete -------------------------------------------------------

  async function runTest(key, btn) {
    const mine = seq;
    say(listStatus, "");
    const result = await busy(btn, () => testAIKey(key.id));
    if (mine !== seq) return;
    if (handled(result, listStatus)) return;
    const updated = result.data || key;
    state.keys = state.keys.map((item) => (String(item.id) === String(key.id) ? updated : item));
    renderList();
    [...listHost.querySelectorAll(".hunter-ai-key")]
      .find((row) => row.dataset.keyId === String(key.id))
      ?.querySelector(".hunter-ai-key-test")
      ?.focus();
    if (updated.last_error) {
      say(listStatus, `${updated.label} failed its test: ${aiKeyErrorLabel(updated.last_error)}.`, "error");
    } else {
      say(
        listStatus,
        updated.reads_documents
          ? `${updated.label} works, and it can read resume files.`
          : `${updated.label} works, but it can't read resume files.`,
        "ok"
      );
    }
  }

  async function runDelete(key) {
    const confirmed = await confirmFirst({
      title: "Delete this AI key?",
      body: `Delete "${key.label}"? Hunter forgets it for good. If it is the active key, Hunter goes back to the System key.`,
      confirmLabel: "Delete key",
      cancelLabel: "Keep it",
    });
    if (!confirmed) return;
    const mine = seq;
    say(listStatus, "");
    const result = await deleteAIKey(key.id);
    if (mine !== seq) return;
    if (handled(result, listStatus)) return;
    state.keys = state.keys.filter((item) => String(item.id) !== String(key.id));
    if (String(state.active_key_id) === String(key.id)) state.active_key_id = null;
    renderList();
    renderForm();
    radioFor(activeValue())?.focus();
    announce(`Deleted ${key.label}.`, "ok");
  }

  // --- adding ----------------------------------------------------------------

  function addForm() {
    const details = el("details", "hunter-details");
    details.open = state.keys.length === 0;
    details.appendChild(el("summary", "", "Add your own Bedrock API key"));
    const form = el("form", "hunter-form");
    form.noValidate = true;
    form.id = "hunter-ai-key-add";
    const grid = el("div", "hunter-grid");
    const name = input("text", { name: "label", required: true, maxlength: 60, autocomplete: "off" });
    const regions = state.regions || [];
    const region = select(
      regions.map((code) => [code, code]),
      regions.includes("us-east-1") ? "us-east-1" : regions[0],
      { name: "region" }
    );
    const listId = nextId("hunter-ai-models");
    const models = el("datalist");
    models.id = listId;
    for (const suggestion of state.model_suggestions || []) {
      const option = el("option");
      option.value = suggestion;
      models.appendChild(option);
    }
    const model = input("text", {
      name: "model_id",
      required: true,
      maxlength: 128,
      list: listId,
      autocomplete: "off",
      spellcheck: "false",
      autocapitalize: "off",
    });
    const secret = input("password", {
      name: "api_key",
      required: true,
      maxlength: 4096,
      autocomplete: "off",
      spellcheck: "false",
      autocapitalize: "off",
    });
    grid.append(
      field("Name", name, { hint: "Up to 60 characters, e.g. \"Personal account\"." }),
      field("Region", region),
      field("Model ID", model, { hint: "Pick a suggestion or paste a Bedrock model or inference profile ID." }),
      field("Bedrock API key", secret, {
        hint:
          "Sent to AWS Bedrock in the region you chose, stored encrypted and never shown again. " +
          "The site operator can technically decrypt it.",
      })
    );
    const activate = el("input");
    activate.type = "checkbox";
    activate.name = "activate";
    const activateRow = el("label", "hunter-check");
    activateRow.append(activate, el("span", "hunter-check-label", "Make it active"));
    const save = button("Save key", { variant: "primary", iconName: "plus", type: "submit" });
    const status = el("div", "hunter-msg-slot");
    status.setAttribute("role", "status");
    form.append(grid, models, activateRow, save, status);

    async function submitKey() {
      say(status, "");
      for (const node of form.querySelectorAll('[aria-invalid="true"]')) node.removeAttribute("aria-invalid");
      const body = {
        label: name.value.trim(),
        region: region.value,
        model_id: model.value.trim(),
        api_key: secret.value,
        activate: activate.checked,
      };
      // Every submit blanks the field, before the request leaves.
      secret.value = "";
      const missing = [
        [!body.label, name, "Enter a name for this key."],
        [!body.model_id, model, "Enter the model ID."],
        [!body.api_key, secret, "Paste the Bedrock API key."],
      ].find(([empty]) => empty);
      if (missing) {
        missing[1].setAttribute("aria-invalid", "true");
        missing[1].focus();
        say(status, missing[2], "error");
        return;
      }
      const mine = seq;
      const result = await withStepUp(ctx.user, () => createAIKey(body, form), { current: () => mine === seq });
      body.api_key = "";
      if (mine !== seq) return;
      if (result === null) {
        say(status, "Nothing was saved: the confirmation was cancelled.", "info");
        return;
      }
      if (handled(result, status)) return;
      const created = result.data;
      state.keys = [...state.keys, created];
      if (created.active) {
        state.active_key_id = created.id;
        for (const key of state.keys) key.active = key === created;
      }
      name.value = "";
      model.value = "";
      activate.checked = false;
      renderList();
      const ready = created.reads_documents ? "It can read resume files." : "It can't read resume files.";
      const now = created.active ? " Hunter now uses it." : "";
      const text = `Saved ${created.label}. ${ready}${now}`;
      if (state.keys.length >= state.max_keys) {
        renderForm();
        say(listStatus, text, "ok");
      } else {
        say(status, text, "ok");
      }
      announce(text, "ok");
    }

    form.addEventListener("submit", (event) => {
      event.preventDefault();
      void busy(save, submitKey);
    });
    details.appendChild(form);
    return details;
  }

  // --- lifecycle -------------------------------------------------------------

  function render() {
    const { node, body } = card({ title: "AI model", iconName: "robot", className: "hunter-ai-keys" });
    node.querySelector(".admin-card-title").id = "hunter-ai-keys-title";
    listStatus = el("div", "hunter-msg-slot");
    listStatus.setAttribute("role", "status");
    listHost = el("div");
    formHost = el("div");
    body.append(
      el(
        "p",
        "hunter-hint",
        "Hunter's AI features run on the System key unless you choose one of your own Amazon Bedrock API keys."
      ),
      listHost,
      listStatus,
      formHost
    );
    renderList();
    renderForm();
    container.replaceChildren(node);
  }

  async function load() {
    const mine = ++seq;
    const result = await listAIKeys();
    if (mine !== seq) return false;
    if (isDenied(result)) {
      clear();
      ctx.onDenied?.();
      return false;
    }
    if (!result.ok || !result.data) {
      const { node, body } = card({ title: "AI model", iconName: "robot", className: "hunter-ai-keys" });
      const retry = button("Retry", { iconName: "rotate-right" });
      retry.addEventListener("click", () => load());
      body.append(el("p", "hunter-msg hunter-msg--warn", "Could not load your AI keys. The System key keeps working."), retry);
      container.replaceChildren(node);
      return false;
    }
    const data = result.data;
    state = {
      ...data,
      keys: Array.isArray(data.keys) ? [...data.keys] : [],
      regions: Array.isArray(data.regions) ? data.regions : [],
      model_suggestions: Array.isArray(data.model_suggestions) ? data.model_suggestions : [],
      max_keys: Number(data.max_keys) || 10,
    };
    render();
    return true;
  }

  /** Sign-out or a lost role: nothing typed or loaded stays. */
  function clear() {
    seq += 1;
    state = null;
    listHost = formHost = listStatus = null;
    container.replaceChildren();
  }

  return { load, clear };
}
