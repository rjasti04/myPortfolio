/**
 * The Resumes tab: base resumes Hunter tailors from (`GET /hunter/documents`),
 * an upload form (multipart `POST /hunter/documents` with `file`, `label`, `activate`),
 * Make active for any inactive base resume, Rename (`PATCH /hunter/documents/{id}`),
 * Delete (`DELETE /hunter/documents/{id}`) with confirmations, Download, and
 * collapsible tailored copies grouped under their base resume (R31, R32).
 */

import { API_BASE } from "../analytics.js";
import { el, badge, card, emptyState, failureCard, formatDate, skeleton } from "../admin-ui.js";
import { button, busy, downloadBlob, field, humanize, input, isDenied, send, showMessage } from "./hunter-api.js";
import { confirmAction } from "../confirm-dialog.js";

const ACCEPT = ".pdf,.docx,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document";

function sizeText(bytes) {
  const value = Number(bytes) || 0;
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(0)} KB`;
  return `${(value / 1024 / 1024).toFixed(1)} MB`;
}

/** `ctx`: { announce, onDenied } */
export function createResumes(root, ctx) {
  let seq = 0;
  const status = el("div", "hunter-msg-slot");

  async function activate(doc) {
    const result = await send(`${API_BASE}/hunter/documents/${doc.id}/activate`, { method: "POST" });
    if (isDenied(result)) return ctx.onDenied?.();
    if (!result.ok) return showMessage(status, result.message, "error");
    ctx.announce?.(`${doc.label || doc.filename} is now the active resume.`, "ok");
    return load();
  }

  async function download(doc) {
    const result = await send(`${API_BASE}/hunter/documents/${doc.id}/file`, { as: "blob" });
    if (isDenied(result)) return ctx.onDenied?.();
    if (!result.ok) return showMessage(status, result.message, "error");
    downloadBlob(result.data, doc.filename || "resume");
  }

  async function rename(doc, newLabel) {
    const result = await send(`${API_BASE}/hunter/documents/${doc.id}`, {
      method: "PATCH",
      json: { label: newLabel },
    });
    if (isDenied(result)) return ctx.onDenied?.();
    if (!result.ok) return showMessage(status, result.message, "error");
    ctx.announce?.("Resume renamed.", "ok");
    return load();
  }

  async function removeDoc(doc) {
    const name = doc.label || doc.filename;
    const isTailored = doc.kind === "tailored_resume" || Boolean(doc.parent_id);
    const confirmed = await confirmAction({
      title: isTailored ? `Delete draft resume for ${name}?` : `Delete resume “${name}”?`,
      body: isTailored
        ? "The application will lose its tailored resume package."
        : "This will remove the base resume and any associated draft copies.",
      confirmLabel: "Delete",
      destructive: true,
    });
    if (!confirmed) return;
    const result = await send(`${API_BASE}/hunter/documents/${doc.id}`, { method: "DELETE" });
    if (isDenied(result)) return ctx.onDenied?.();
    if (!result.ok) return showMessage(status, result.message, "error");
    ctx.announce?.(`Deleted “${name}”.`, "ok");
    return load();
  }

  function uploadForm() {
    const { node, body } = card({ title: "Upload a resume", iconName: "plus" });
    const form = el("form", "hunter-form hunter-grid");
    form.noValidate = true;
    const file = input("file", { name: "file", accept: ACCEPT, required: true });
    const label = input("text", { name: "label", maxlength: 100, autocomplete: "off", placeholder: "e.g. Data engineering" });
    const activateBox = el("input");
    activateBox.type = "checkbox";
    activateBox.name = "activate";
    activateBox.id = "hunter-resume-activate";
    activateBox.checked = true;
    const check = el("div", "hunter-check");
    const checkLabel = el("label", "hunter-check-label", "Make it the active resume");
    checkLabel.htmlFor = activateBox.id;
    check.append(activateBox, checkLabel);
    const submitBtn = button("Upload", { variant: "primary", iconName: "plus", type: "submit" });
    form.append(
      field("File (PDF or Word)", file),
      field("Label", label),
      check,
      submitBtn
    );
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const chosen = file.files && file.files[0];
      if (!chosen) {
        showMessage(status, "Choose a PDF or Word file first.", "error");
        file.focus();
        return;
      }
      const data = new FormData();
      data.append("file", chosen, chosen.name);
      if (label.value.trim()) data.append("label", label.value.trim());
      data.append("activate", activateBox.checked ? "true" : "false");

      const uploadPromise = send(`${API_BASE}/hunter/documents`, { method: "POST", body: data });
      const result = await busy(submitBtn, uploadPromise);
      if (isDenied(result)) return ctx.onDenied?.();
      if (!result.ok) return showMessage(status, result.message, "error");
      form.reset();
      activateBox.checked = true;
      ctx.announce?.("Resume uploaded.", "ok");
      await load();
      showMessage(status, "Resume uploaded.", "ok");
    });
    body.append(form);
    return node;
  }

  function render(items) {
    const { node, body } = card({ title: "Your resumes", iconName: "file-lines" });
    const intro = el(
      "p",
      "hunter-hint",
      "Upload base resumes that Hunter uses to tailor applications. The active base resume is used for new tailor jobs."
    );
    body.appendChild(intro);

    const masters = items.filter((doc) => !doc.archived_at && (doc.kind === "master_resume" || (!doc.parent_id && doc.kind !== "tailored_resume")));
    const tailored = items.filter((doc) => doc.kind === "tailored_resume" || Boolean(doc.parent_id));
    const tailoredByMaster = new Map();
    for (const t of tailored) {
      const pid = t.parent_id || "unlinked";
      if (!tailoredByMaster.has(pid)) tailoredByMaster.set(pid, []);
      tailoredByMaster.get(pid).push(t);
    }

    if (!masters.length) {
      body.appendChild(emptyState("No resumes yet. Upload your master resume to start.", "file-lines"));
    } else {
      const cardsList = el("div", "hunter-resume-cards");
      for (const doc of masters) {
        const cardEl = el("article", "hunter-resume-card");
        cardEl.dataset.id = doc.id;
        const name = doc.label || doc.filename;

        const head = el("div", "hunter-resume-card-head");
        const titleWrap = el("div", "hunter-list-text");
        const title = el("h4", "hunter-list-title", name);
        if (doc.active) {
          title.appendChild(badge("Used for tailoring", "ok", "circle-check"));
        }
        if (!doc.parsed) {
          title.appendChild(badge("Not parsed", "warn"));
        }
        const meta = el("span", "hunter-hint");
        const metaParts = [];
        if (doc.label) metaParts.push(doc.filename);
        metaParts.push(sizeText(doc.size_bytes));
        if (doc.created_at) metaParts.push(formatDate(doc.created_at, { time: false }));
        meta.textContent = metaParts.join(" · ");
        titleWrap.append(title, meta);
        head.appendChild(titleWrap);

        const actions = el("div", "hunter-action-row");
        if (!doc.active) {
          const make = button("Activate", { iconName: "check", label: `Make ${name} the active resume` });
          make.classList.add("admin-btn--sm");
          make.addEventListener("click", () => activate(doc));
          actions.appendChild(make);
        }

        // Rename toggle/form
        const renameBtn = button("Rename", { iconName: "pen", label: `Rename ${name}` });
        renameBtn.classList.add("admin-btn--sm");
        const renameSlot = el("div", "hunter-rename-slot");
        renameBtn.addEventListener("click", () => {
          if (renameSlot.childNodes.length) {
            renameSlot.replaceChildren();
            return;
          }
          const renameForm = el("form", "hunter-form hunter-form--inline");
          const renameInput = input("text", { value: doc.label || "", placeholder: "Resume label", maxlength: 120 });
          const saveRename = button("Save", { variant: "primary", iconName: "check", type: "submit" });
          saveRename.classList.add("admin-btn--sm");
          renameForm.append(renameInput, saveRename);
          renameForm.addEventListener("submit", async (e) => {
            e.preventDefault();
            await rename(doc, renameInput.value.trim());
          });
          renameSlot.replaceChildren(renameForm);
          renameInput.focus();
        });
        actions.appendChild(renameBtn);

        const get = button("Download", { iconName: "download", label: `Download ${name}` });
        get.classList.add("admin-btn--sm");
        get.addEventListener("click", () => download(doc));
        actions.appendChild(get);

        if (doc.deletable === false) {
          const blockedReason =
            doc.delete_blocked === "has_sent_copies"
              ? "Kept as record for submitted applications"
              : doc.delete_blocked === "kept_as_record"
              ? "Kept as record"
              : "Active resume cannot be deleted";
          const blockedBadge = el("span", "hunter-hint", blockedReason);
          actions.appendChild(blockedBadge);
        } else {
          const del = button("Delete", { variant: "danger", iconName: "trash", label: `Delete ${name}` });
          del.classList.add("admin-btn--sm");
          del.addEventListener("click", () => removeDoc(doc));
          actions.appendChild(del);
        }

        cardEl.append(head, renameSlot, actions);

        // Collapsible tailored copies
        const copies = tailoredByMaster.get(doc.id) || [];
        if (copies.length > 0) {
          const details = el("details", "hunter-details hunter-tailored-group");
          details.appendChild(el("summary", "", `Tailored copies (${copies.length})`));
          const list = el("ul", "hunter-list");
          for (const copy of copies) {
            const row = el("li", "hunter-list-item hunter-tailored-item");
            const text = el("div", "hunter-list-text");
            const copyTitle = copy.application?.title
              ? `${copy.application.title}${copy.application.company ? ` at ${copy.application.company}` : ""}`
              : copy.label || copy.filename;
            const copyState = copy.state || (copy.locked_at ? "approved" : "draft");
            const copyHead = el("div", "hunter-list-head");
            copyHead.append(
              el("span", "hunter-list-title", copyTitle),
              badge(humanize(copyState), copyState === "sent" ? "ok" : copyState === "approved" ? "info" : "muted")
            );
            text.append(
              copyHead,
              el("span", "hunter-hint", `Rewrite L${copy.rewrite_level ?? 2} · ${sizeText(copy.size_bytes)}`)
            );

            const copyActions = el("div", "hunter-action-row");
            const copyDl = button("Download", { iconName: "download", label: `Download tailored resume for ${copyTitle}` });
            copyDl.classList.add("admin-btn--sm");
            copyDl.addEventListener("click", () => download(copy));
            copyActions.appendChild(copyDl);

            if (copyState === "draft" && copy.deletable !== false) {
              const copyDel = button("Delete draft", { variant: "danger", iconName: "trash", label: `Delete draft for ${copyTitle}` });
              copyDel.classList.add("admin-btn--sm");
              copyDel.addEventListener("click", () => removeDoc(copy));
              copyActions.appendChild(copyDel);
            }
            row.append(text, copyActions);
            list.appendChild(row);
          }
          details.appendChild(list);
          cardEl.appendChild(details);
        }

        cardsList.appendChild(cardEl);
      }
      body.appendChild(cardsList);
    }
    root.replaceChildren(uploadForm(), status, node);
  }

  async function load() {
    const mine = ++seq;
    if (!root.childNodes.length) root.replaceChildren(skeleton(3));
    const result = await send(`${API_BASE}/hunter/documents`);
    if (mine !== seq) return false;
    if (isDenied(result)) {
      clear();
      ctx.onDenied?.();
      return false;
    }
    if (!result.ok) {
      root.replaceChildren(failureCard("Your resumes", "file-lines", () => load()));
      return false;
    }
    render(result.data?.items || []);
    return true;
  }

  function clear() {
    seq += 1;
    showMessage(status, "");
    root.replaceChildren();
  }

  return { load, clear };
}
