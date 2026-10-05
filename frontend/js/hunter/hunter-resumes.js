/**
 * The Resumes tab: the master resumes Hunter tailors from (`GET
 * /hunter/documents`), an upload form (multipart `POST /hunter/documents`
 * with `file`, `label`, `activate`), Activate for any inactive one, and
 * Download through the bearer-authenticated file route - a plain link could
 * not carry the token, so the file is fetched and saved from a Blob.
 */

import { API_BASE } from "../analytics.js";
import { el, badge, card, dataTable, emptyState, failureCard, formatDate, skeleton } from "../admin-ui.js";
import { button, downloadBlob, field, input, isDenied, send, showMessage } from "./hunter-api.js";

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
    form.append(
      field("File (PDF or Word)", file),
      field("Label", label),
      check,
      button("Upload", { variant: "primary", iconName: "plus", type: "submit" })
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
      const result = await send(`${API_BASE}/hunter/documents`, { method: "POST", body: data });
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
    const { node, body } = card({ title: "Your resumes", iconName: "file-lines", className: "admin-card--table" });
    const masters = items.filter((doc) => !doc.archived_at);
    if (!masters.length) {
      body.appendChild(emptyState("No resumes yet. Upload your master resume to start.", "file-lines"));
    } else {
      body.appendChild(
        dataTable({
          caption: "Your resumes",
          columns: [
            { key: "name", label: "Resume" },
            { key: "kind", label: "Kind" },
            { key: "size", label: "Size", align: "end" },
            { key: "added", label: "Added" },
            { key: "actions", label: "Actions" },
          ],
          rows: masters,
          rowKey: (doc) => doc.id,
          cell: (doc, column) => {
            if (column.key === "name") {
              const wrap = el("span", "hunter-doc");
              wrap.append(el("span", "hunter-list-title", doc.label || doc.filename));
              if (doc.label) wrap.appendChild(el("span", "hunter-hint", doc.filename));
              if (doc.active) wrap.appendChild(badge("Active", "ok", "circle-check"));
              if (!doc.parsed) wrap.appendChild(badge("Not parsed", "warn"));
              return wrap;
            }
            if (column.key === "kind") return doc.kind;
            if (column.key === "size") return sizeText(doc.size_bytes);
            if (column.key === "added") return formatDate(doc.created_at, { time: false });
            const actions = el("span", "hunter-action-row");
            const name = doc.label || doc.filename;
            if (!doc.active && doc.kind === "master") {
              const make = button("Activate", { iconName: "check", label: `Make ${name} the active resume` });
              make.classList.add("admin-btn--sm");
              make.addEventListener("click", () => activate(doc));
              actions.appendChild(make);
            }
            const get = button("Download", { iconName: "download", label: `Download ${name}` });
            get.classList.add("admin-btn--sm");
            get.addEventListener("click", () => download(doc));
            actions.appendChild(get);
            return actions;
          },
        })
      );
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
