/**
 * The Resumes tab (R31, R32): the base resumes Hunter tailors from, each a
 * card from `GET /hunter/documents`, with Make default (`POST .../activate`),
 * an inline Rename (`PATCH /hunter/documents/{id}` with `{label}`), Download
 * and a confirmed Delete. Tailored copies sit under the base resume they came
 * from, in a closed <details>; only a draft copy can be deleted. An upload
 * form (multipart `POST /hunter/documents`) adds a base resume.
 *
 * The list-only fields (`application`, `state`, `tailored_count`, `deletable`,
 * `delete_blocked`) come only from the list, so every change reloads it. Each
 * change also marks Home stale (`ctx.invalidate("pipeline")`), whose setup
 * checklist counts resumes and names the default.
 *
 * Below the list sit "Experiments" (hunter-experiments.js) and "Translate &
 * LinkedIn" (hunter-translate.js), both given the base resumes that are not
 * archived after each load (R124).
 */

import { API_BASE } from "../analytics.js";
import { el, badge, card, emptyState, failureCard, formatDate, skeleton } from "../admin-ui.js";
import {
  announce,
  button,
  busy,
  confirmFirst,
  downloadBlob,
  field,
  input,
  isDenied,
  message,
  send,
  showMessage,
} from "./hunter-api.js";
import { createExperiments } from "./hunter-experiments.js";
import { createTranslate } from "./hunter-translate.js";
import { dismissibleNote } from "./hunter-ui.js";
import { COPY_STATES, DELETE_BLOCKED, label, rewriteLevelLabel, statusLabel, statusTone } from "./hunter-labels.js";

const ACCEPT =
  ".pdf,.docx,.PDF,.DOCX,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/octet-stream";
const NAME_MAX = 120;

function sizeText(bytes) {
  const value = Number(bytes) || 0;
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(0)} KB`;
  return `${(value / 1024 / 1024).toFixed(1)} MB`;
}

function plural(count, one, many) {
  return `${count} ${count === 1 ? one : many}`;
}

function nameOf(doc) {
  return doc.label || doc.filename || "Untitled resume";
}

function jobOf(copy) {
  if (copy.application) {
    return [copy.application.title, copy.application.company].filter(Boolean).join(" · ") || "Untitled job";
  }
  return copy.kind === "cover_letter" ? "Cover letter" : "Job removed";
}

/** `ctx`: { onDenied, invalidate, openApplication } */
export function createResumes(root, ctx) {
  let seq = 0;
  // After a reload rebuilds the cards, focus returns to this selector.
  let focusAfter = null;

  const intro = el("div", "hunter-lede hunter-resumes-purpose");
  intro.appendChild(
    el(
      "p",
      "hunter-note-text",
      "Hunter tailors your default resume for each job. Keep a few base versions; tailored copies are listed under the one they came from.",
    ),
  );
  dismissibleNote(intro, "resumes");
  const notice = el("div", "hunter-msg-slot");
  const listHost = el("div", "hunter-resumes-list");
  const upload = uploadForm();
  const onDenied = () => {
    clear();
    ctx.onDenied?.();
  };
  const experiments = createExperiments({ onDenied, onAdopted: (text) => changed(text) });
  const translate = createTranslate({ onDenied });

  function mount() {
    if (!root.contains(listHost))
      root.replaceChildren(intro, notice, listHost, upload.node, experiments.node, translate.node);
  }

  function changed(text, nextFocus = null) {
    announce(text, "ok");
    ctx.invalidate?.("pipeline");
    focusAfter = nextFocus;
    return load();
  }

  async function activate(doc, slot, btn) {
    const result = await busy(btn, send(`${API_BASE}/hunter/documents/${doc.id}/activate`, { method: "POST" }));
    if (isDenied(result)) return ctx.onDenied?.();
    if (!result.ok) return showMessage(slot, result.message, "error");
    return changed(`${nameOf(doc)} is now your default resume.`, `[data-id="${doc.id}"] .hunter-resume-name`);
  }

  async function retryParse(doc, slot, btn) {
    const result = await busy(btn, send(`${API_BASE}/hunter/documents/${doc.id}/parse`, { method: "POST" }));
    if (isDenied(result)) return ctx.onDenied?.();
    if (!result.ok) return showMessage(slot, result.message, "error");
    return changed(`${nameOf(doc)} was parsed successfully.`, `[data-id="${doc.id}"] .hunter-resume-name`);
  }

  async function download(doc, slot, btn) {
    const result = await busy(btn, send(`${API_BASE}/hunter/documents/${doc.id}/file`, { as: "blob" }));
    if (isDenied(result)) return ctx.onDenied?.();
    if (!result.ok) return showMessage(slot, result.message, "error");
    showMessage(slot, "");
    downloadBlob(result.data, doc.filename || "resume");
  }

  async function removeMaster(doc, drafts, slot, btn) {
    const name = nameOf(doc);
    // Name each draft by its job, so the confirm says exactly what goes (R31).
    const jobs = drafts.map(jobOf).join("; ");
    const confirmed = await confirmFirst({
      title: `Delete “${name}”?`,
      body: drafts.length
        ? `${plural(drafts.length, "draft tailored copy is", "draft tailored copies are")} deleted with it: ${jobs}. ` +
          `${drafts.length === 1 ? "Its job goes" : "Their jobs go"} back to the queue, to be tailored again.`
        : "It has no draft tailored copies, so only this file is deleted.",
      confirmLabel: "Delete resume",
    });
    if (!confirmed) return;
    const result = await busy(btn, send(`${API_BASE}/hunter/documents/${doc.id}`, { method: "DELETE" }));
    if (isDenied(result)) return ctx.onDenied?.();
    if (!result.ok) return showMessage(slot, result.message, "error");
    return changed(`Deleted “${name}”.`, ".hunter-resumes-heading");
  }

  async function removeCopy(copy, slot, btn) {
    const confirmed = await confirmFirst({
      title: `Delete the draft copy for ${jobOf(copy)}?`,
      body: "The job goes back to the queue, to be tailored again.",
      confirmLabel: "Delete draft",
    });
    if (!confirmed) return;
    const result = await busy(btn, send(`${API_BASE}/hunter/documents/${copy.id}`, { method: "DELETE" }));
    if (isDenied(result)) return ctx.onDenied?.();
    if (!result.ok) return showMessage(slot, result.message, "error");
    const parent = copy.parent_id ? `[data-id="${copy.parent_id}"] .hunter-tailored-group > summary` : null;
    return changed("Draft copy deleted. Its job is back in the queue.", parent || ".hunter-resumes-heading");
  }

  /** The inline rename form, opened in `slot` under the card's actions. */
  function renameForm(doc, slot, toggle) {
    const name = nameOf(doc);
    const close = () => {
      slot.replaceChildren();
      toggle.setAttribute("aria-expanded", "false");
      toggle.focus();
    };
    const form = el("form", "hunter-form hunter-form--inline hunter-rename-form");
    form.noValidate = true;
    const box = input("text", {
      name: "label",
      value: doc.label || "",
      required: true,
      maxlength: NAME_MAX,
      autocomplete: "off",
    });
    const save = button("Save", {
      variant: "primary",
      iconName: "check",
      type: "submit",
      label: `Save the new name for ${name}`,
    });
    const cancel = button("Cancel", { label: `Cancel renaming ${name}` });
    cancel.addEventListener("click", close);
    const errors = el("div", "hunter-msg-slot hunter-rename-error");
    form.append(field(`New name for ${name}`, box), save, cancel, errors);
    form.addEventListener("keydown", (event) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      close();
    });
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const value = box.value.trim();
      if (!value) {
        box.setAttribute("aria-invalid", "true");
        showMessage(errors, "Enter a name for this resume.", "error");
        box.focus();
        return;
      }
      box.removeAttribute("aria-invalid");
      const result = await busy(
        save,
        send(`${API_BASE}/hunter/documents/${doc.id}`, { method: "PATCH", json: { label: value }, form }),
      );
      if (isDenied(result)) return ctx.onDenied?.();
      if (!result.ok) return showMessage(errors, result.message, "error");
      return changed(`Renamed to “${value}”.`, `[data-id="${doc.id}"] .hunter-rename-toggle`);
    });
    slot.replaceChildren(form);
    toggle.setAttribute("aria-expanded", "true");
    box.focus();
    box.select?.();
  }

  function copyRow(copy) {
    const row = el("li", "hunter-tailored-item");
    row.dataset.id = copy.id;
    const job = jobOf(copy);
    const text = el("div", "hunter-tailored-text");
    const head = el("div", "hunter-tailored-head");
    head.appendChild(el("span", "hunter-tailored-job", job));
    const state = copy.state ? COPY_STATES[copy.state] : null;
    if (state) head.appendChild(badge(state.label, state.tone));
    if (copy.application?.status) {
      head.appendChild(badge(statusLabel(copy.application.status), statusTone(copy.application.status)));
    }
    text.appendChild(head);
    const meta = [];
    if (copy.kind === "cover_letter" || !copy.application) meta.push(nameOf(copy));
    if (copy.rewrite_level !== null && copy.rewrite_level !== undefined)
      meta.push(rewriteLevelLabel(copy.rewrite_level));
    if (copy.created_at) meta.push(`Made ${formatDate(copy.created_at, { time: false })}`);
    if (meta.length) text.appendChild(el("span", "hunter-hint", meta.join(" · ")));

    const slot = el("div", "hunter-msg-slot");
    const actions = el("div", "hunter-action-row");
    if (copy.application?.id) {
      const open = button("Open job", { iconName: "arrow-up-right-from-square", label: `Open the job ${job}` });
      open.classList.add("admin-btn--sm");
      open.addEventListener("click", () => ctx.openApplication?.(copy.application.id));
      actions.appendChild(open);
    }
    const get = button("Download", {
      iconName: "download",
      label:
        copy.kind === "cover_letter" ? `Download cover letter ${nameOf(copy)}` : `Download tailored resume for ${job}`,
    });
    get.classList.add("admin-btn--sm");
    get.addEventListener("click", () => download(copy, slot, get));
    actions.appendChild(get);
    if (copy.state === "draft" && copy.deletable !== false) {
      const del = button("Delete", { variant: "danger", iconName: "trash", label: `Delete the draft copy for ${job}` });
      del.classList.add("admin-btn--sm");
      del.addEventListener("click", () => removeCopy(copy, slot, del));
      actions.appendChild(del);
    }
    row.append(text, actions, slot);
    return row;
  }

  function copiesGroup(summaryText, copies) {
    const details = el("details", "hunter-details hunter-tailored-group");
    details.appendChild(el("summary", "", summaryText));
    const list = el("ul", "hunter-tailored-list");
    for (const copy of copies) list.appendChild(copyRow(copy));
    details.appendChild(list);
    return details;
  }

  function masterCard(doc, copies) {
    const name = nameOf(doc);
    const node = el("article", `hunter-resume-card${doc.active ? " is-active" : ""}`);
    node.dataset.id = doc.id;

    const header = el("div", "hunter-resume-header");
    const titleWrap = el("div", "hunter-resume-title-wrap");
    const title = el("h3", "hunter-resume-name", name);
    title.tabIndex = -1;
    const chips = el("div", "hunter-resume-chips");
    if (doc.active) chips.appendChild(badge("Default", "ok", "circle-check"));
    if (doc.archived_at) chips.appendChild(badge("Archived", "muted"));
    if (doc.parsed === false) chips.appendChild(badge("Could not be read", "warn"));
    const meta = [];
    if (doc.label && doc.filename) meta.push(doc.filename);
    if (doc.created_at) meta.push(`Uploaded ${formatDate(doc.created_at, { time: false })}`);
    meta.push(sizeText(doc.size_bytes));
    const count = Number(doc.tailored_count) || 0;
    titleWrap.append(
      title,
      el("span", "hunter-hint", meta.join(" · ")),
      el(
        "span",
        "hunter-resume-count",
        count ? plural(count, "tailored copy", "tailored copies") : "No tailored copies yet",
      ),
    );
    header.append(titleWrap);
    if (chips.childNodes.length) header.appendChild(chips);

    const slot = el("div", "hunter-msg-slot");
    const renameSlot = el("div", "hunter-rename-slot");
    renameSlot.id = `hunter-rename-${doc.id}`;
    const actions = el("div", "hunter-resume-actions");

    if (!doc.active && !doc.archived_at) {
      // R25: Upload is the tab's one primary action.
      const make = button("Make default", { variant: "outline", iconName: "check", label: `Make default: ${name}` });
      make.classList.add("admin-btn--sm", "hunter-make-default");
      make.addEventListener("click", () => activate(doc, slot, make));
      actions.appendChild(make);
    }

    if (doc.parsed === false) {
      const retry = button("Retry reading", {
        variant: "outline",
        iconName: "rotate-right",
        label: `Retry reading: ${name}`,
      });
      retry.classList.add("admin-btn--sm", "hunter-retry-parse");
      retry.addEventListener("click", () => retryParse(doc, slot, retry));
      actions.appendChild(retry);
    }

    const renameBtn = button("Rename", { iconName: "pen", label: `Rename ${name}` });
    renameBtn.classList.add("admin-btn--sm", "hunter-rename-toggle");
    renameBtn.setAttribute("aria-expanded", "false");
    renameBtn.setAttribute("aria-controls", renameSlot.id);
    renameBtn.addEventListener("click", () => {
      if (renameSlot.childNodes.length) {
        renameSlot.replaceChildren();
        renameBtn.setAttribute("aria-expanded", "false");
        return;
      }
      renameForm(doc, renameSlot, renameBtn);
    });
    actions.appendChild(renameBtn);

    const get = button("Download", { iconName: "download", label: `Download ${name}` });
    get.classList.add("admin-btn--sm");
    get.addEventListener("click", () => download(doc, slot, get));
    actions.appendChild(get);

    if (doc.deletable === false) {
      const why = doc.delete_blocked ? label(DELETE_BLOCKED, doc.delete_blocked) : "Cannot be deleted";
      actions.appendChild(el("span", "hunter-hint hunter-delete-blocked", why));
    } else {
      const drafts = copies.filter((copy) => copy.state === "draft");
      const del = button("Delete", { variant: "danger", iconName: "trash", label: `Delete ${name}` });
      del.classList.add("admin-btn--sm");
      del.addEventListener("click", () => removeMaster(doc, drafts, slot, del));
      actions.appendChild(del);
    }

    node.append(header, actions, renameSlot, slot);
    if (copies.length) node.appendChild(copiesGroup(`Tailored copies (${copies.length})`, copies));
    return node;
  }

  function render(items) {
    const masters = items.filter((doc) => doc.kind === "master_resume");
    const masterIds = new Set(masters.map((doc) => doc.id));
    const byParent = new Map();
    const orphans = [];
    for (const doc of items) {
      if (doc.kind === "master_resume") continue;
      if (doc.parent_id && masterIds.has(doc.parent_id)) {
        if (!byParent.has(doc.parent_id)) byParent.set(doc.parent_id, []);
        byParent.get(doc.parent_id).push(doc);
      } else {
        orphans.push(doc);
      }
    }

    notice.replaceChildren(
      masters.length && !masters.some((doc) => doc.active)
        ? message("Choose a default resume: Hunter tailors from it.", "warn")
        : "",
    );

    const { node, body } = card({
      title: "Your base resumes",
      iconName: "file-lines",
      className: "hunter-resumes-card",
    });
    node.querySelector(".admin-card-title")?.classList.add("hunter-resumes-heading");
    node.querySelector(".admin-card-title")?.setAttribute("tabindex", "-1");
    if (!masters.length) {
      body.appendChild(emptyState("No base resumes yet. Upload one below and Hunter tailors from it.", "file-lines"));
    } else {
      const list = el("div", "hunter-resume-cards");
      for (const doc of masters) list.appendChild(masterCard(doc, byParent.get(doc.id) || []));
      body.appendChild(list);
    }
    if (orphans.length) {
      const other = el("div", "hunter-resumes-other");
      other.append(
        el("h3", "hunter-resume-name", "Other tailored copies"),
        el("p", "hunter-hint", "Their base resume is gone."),
        copiesGroup(`Other tailored copies (${orphans.length})`, orphans),
      );
      body.appendChild(other);
    }
    listHost.replaceChildren(node);
  }

  function uploadForm() {
    const { node, body } = card({ title: "Add a base resume", iconName: "plus", className: "hunter-upload-card" });
    const form = el("form", "hunter-form hunter-grid");
    form.id = "hunter-upload-form";
    form.noValidate = true;
    const file = input("file", { name: "file", accept: ACCEPT, required: true });
    const name = input("text", {
      name: "label",
      maxlength: NAME_MAX,
      autocomplete: "off",
      placeholder: "Shown instead of the file name",
    });
    const activateBox = el("input");
    activateBox.type = "checkbox";
    activateBox.name = "activate";
    activateBox.id = "hunter-resume-activate";
    activateBox.checked = true;
    const check = el("div", "hunter-check");
    const checkLabel = el("label", "hunter-check-label", "Make it the default resume");
    checkLabel.htmlFor = activateBox.id;
    check.append(activateBox, checkLabel);
    const submitBtn = button("Upload", { variant: "primary", iconName: "plus", type: "submit" });
    const errors = el("div", "hunter-msg-slot hunter-upload-error");
    form.append(field("File (PDF or Word)", file), field("Name (optional)", name), check, submitBtn);
    node.addEventListener("dragover", (event) => {
      event.preventDefault();
      node.classList.add("is-dragover");
    });
    node.addEventListener("dragleave", () => node.classList.remove("is-dragover"));
    node.addEventListener("drop", (event) => {
      event.preventDefault();
      node.classList.remove("is-dragover");
      if (event.dataTransfer?.files?.length) {
        try {
          file.files = event.dataTransfer.files;
          file.dispatchEvent(new Event("change", { bubbles: true }));
        } catch {
          // jsdom or security restriction fallback
        }
      }
    });
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const chosen = file.files && file.files[0];
      if (!chosen) {
        file.setAttribute("aria-invalid", "true");
        showMessage(errors, "Choose a PDF or Word file first.", "error");
        file.focus();
        return;
      }
      file.removeAttribute("aria-invalid");
      const data = new FormData();
      data.append("file", chosen, chosen.name);
      if (name.value.trim()) data.append("label", name.value.trim());
      data.append("activate", activateBox.checked ? "true" : "false");
      const result = await busy(submitBtn, send(`${API_BASE}/hunter/documents`, { method: "POST", body: data, form }));
      if (isDenied(result)) return ctx.onDenied?.();
      if (!result.ok) return showMessage(errors, result.message, "error");
      const uploaded = name.value.trim() || chosen.name;
      showMessage(errors, "");
      form.reset();
      activateBox.checked = true;
      return changed(`Uploaded “${uploaded}”.`);
    });
    body.append(form, errors);
    return {
      node,
      reset() {
        form.reset();
        activateBox.checked = true;
        showMessage(errors, "");
      },
    };
  }

  async function load() {
    const mine = ++seq;
    mount();
    if (!listHost.childNodes.length) listHost.replaceChildren(skeleton(3));
    const result = await send(`${API_BASE}/hunter/documents`);
    if (mine !== seq) return false;
    if (isDenied(result)) {
      clear();
      ctx.onDenied?.();
      return false;
    }
    if (!result.ok) {
      notice.replaceChildren();
      listHost.replaceChildren(failureCard("Your base resumes", "file-lines", () => load()));
      return false;
    }
    const items = result.data?.items || [];
    render(items);
    const masters = items.filter((doc) => doc.kind === "master_resume" && !doc.archived_at);
    translate.update(masters);
    void experiments.load(masters);
    if (focusAfter) {
      root.querySelector(focusAfter)?.focus();
      focusAfter = null;
    }
    return true;
  }

  function clear() {
    seq += 1;
    focusAfter = null;
    upload.reset();
    experiments.clear();
    translate.clear();
    notice.replaceChildren();
    listHost.replaceChildren();
    root.replaceChildren();
  }

  return { load, clear };
}
