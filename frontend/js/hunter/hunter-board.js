/**
 * Home's Board view and the applications export (R86).
 *
 * - `renderKanban()` draws the eight columns of `BOARD_COLUMNS`
 *   (hunter-labels.js decides which status sits where). A card shows the
 *   title (else "Job at {host}"), the company, where the job came from
 *   (`provenanceLabel()`: "Job alert email · LinkedIn"), where the employer
 *   match took it (`employerLabel()`: "LinkedIn → Greenhouse (employer site)"),
 *   a status chip and the age, opens the
 *   approval card, and offers a labelled "Move to" <select> filled from the
 *   server's `allowed_moves` with a Move button: no drag and drop, and
 *   nothing happens on a mere change of the select. A move that closes the
 *   application, or un-applies it (Applied back to Applying), confirms first.
 *   Columns stack on phones (hunter.css).
 * - `exportApplications()` fetches `GET /hunter/applications/export` through
 *   `authenticatedFetch` and saves the blob through a temporary
 *   <a download>, named from `Content-Disposition` when it is there.
 *
 * Every string from the server or the user is written with textContent.
 */

import { API_BASE } from "../analytics.js";
import { authenticatedFetch } from "../auth.js";
import { el, badge, pager } from "../admin-ui.js";
import {
  announce,
  busy,
  button,
  confirmFirst,
  describeError,
  downloadBlob,
  field,
  nextId,
  select,
  send,
  showMessage,
} from "./hunter-api.js";
import {
  BOARD_COLUMNS,
  boardColumn,
  employerLabel,
  provenanceLabel,
  statusLabel,
  statusTone,
} from "./hunter-labels.js";
import { fitBadge } from "./hunter-ui.js";

/* Moves that close the application: confirmed, styled as destructive. */
const CLOSING_MOVES = new Set(["rejected", "withdrawn", "skipped"]);

/** Items in the eight columns, in `BOARD_COLUMNS` order. A column's count is
 *  the server's `counts` for its statuses when given, else what is on the page. */
export function columnsOf(items, counts = {}) {
  const columns = BOARD_COLUMNS.map((column) => ({ ...column, items: [], count: 0 }));
  const byId = new Map(columns.map((column) => [column.id, column]));
  for (const item of items) byId.get(boardColumn(item.status)).items.push(item);
  const counted = new Map();
  for (const [status, value] of Object.entries(counts || {})) {
    const id = boardColumn(status);
    counted.set(id, (counted.get(id) || 0) + Number(value || 0));
  }
  for (const column of columns) column.count = counted.has(column.id) ? counted.get(column.id) : column.items.length;
  return columns;
}

/** `hunter-applications-YYYYMMDD.<ext>`, from today's UTC date. */
export function fallbackFilename(format, now = new Date()) {
  const stamp = now.toISOString().slice(0, 10).replace(/-/g, "");
  return `hunter-applications-${stamp}.${format}`;
}

/** The filename a `Content-Disposition` header names, path parts and
 *  control characters stripped, or null. */
export function filenameFrom(disposition) {
  if (typeof disposition !== "string") return null;
  let name = null;
  const star = /filename\*\s*=\s*(?:UTF-8|utf-8)''([^;]+)/.exec(disposition);
  if (star) {
    try {
      name = decodeURIComponent(star[1].trim());
    } catch {
      name = null;
    }
  }
  if (!name) {
    const plain = /filename\s*=\s*"([^"]*)"|filename\s*=\s*([^;]+)/.exec(disposition);
    name = plain ? (plain[1] ?? plain[2] ?? "").trim() : null;
  }
  if (!name) return null;
  // eslint-disable-next-line no-control-regex
  const clean = name
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .split(/[\\/]/)
    .pop()
    .trim();
  return clean || null;
}

/** Downloads the export in `format` ("csv" or "xlsx"); messages go to `slot`
 *  (an error, inline) and the live region (the rest). */
export async function exportApplications(format, btn, slot, { onDenied = null } = {}) {
  return busy(btn, async () => {
    showMessage(slot, "");
    let response;
    try {
      response = await authenticatedFetch(`${API_BASE}/hunter/applications/export?format=${format}`);
    } catch {
      showMessage(slot, describeError({ status: 0 }), "error");
      return false;
    }
    if (!response.ok) {
      let detail = null;
      try {
        detail = (await response.json())?.detail ?? null;
      } catch {
        detail = null;
      }
      if (response.status === 401 || (response.status === 403 && detail !== "step_up_required")) {
        onDenied?.();
        return false;
      }
      showMessage(slot, describeError({ status: response.status, detail }), "error");
      return false;
    }
    const blob = await response.blob();
    const filename = filenameFrom(response.headers?.get?.("Content-Disposition")) || fallbackFilename(format);
    downloadBlob(blob, filename);
    const truncated = response.headers?.get?.("X-Hunter-Truncated") === "true";
    if (truncated) {
      showMessage(slot, "Export cut at 5,000 rows. Narrow it down to get the rest.", "warn");
      announce(`Downloaded ${filename}. Export cut at 5,000 rows.`);
    } else {
      announce(`Downloaded ${filename}.`, "ok");
    }
    return true;
  });
}

/** The "Download CSV" and "Download XLSX" row, with its message slot. */
export function exportRow({ onDenied = null } = {}) {
  const wrap = el("div", "hunter-export");
  const row = el("div", "hunter-action-row");
  const slot = el("div", "hunter-msg-slot");
  for (const [format, text] of [
    ["csv", "Download CSV"],
    ["xlsx", "Download XLSX"],
  ]) {
    const btn = button(text, { iconName: "download" });
    btn.dataset.format = format;
    btn.addEventListener("click", () => exportApplications(format, btn, slot, { onDenied }));
    row.appendChild(btn);
  }
  wrap.append(row, slot);
  return wrap;
}

export const KANBAN_COLUMN_LIMIT = 5;
const columnOffsets = new Map();

export function resetColumnOffsets() {
  columnOffsets.clear();
}

function renderColumn(column, options) {
  const section = el("section", "hunter-column");
  section.dataset.column = column.id;
  const headingId = nextId("hunter-kanban-col");
  const head = el("h3", "hunter-column-title");
  head.id = headingId;
  head.append(el("span", "", column.title), el("span", "hunter-count", String(column.count)));
  section.setAttribute("aria-labelledby", headingId);
  const list = el("ul", "hunter-column-list");

  const total = column.items.length;
  let offset = columnOffsets.get(column.id) || 0;
  if (offset >= total && total > 0) {
    offset = Math.max(0, Math.floor((total - 1) / KANBAN_COLUMN_LIMIT) * KANBAN_COLUMN_LIMIT);
  } else if (!total) {
    offset = 0;
  }
  columnOffsets.set(column.id, offset);

  const pagedItems = column.items.slice(offset, offset + KANBAN_COLUMN_LIMIT);
  for (const item of pagedItems) list.appendChild(renderCard(item, options));
  if (!column.items.length) list.appendChild(el("li", "hunter-hint", "Nothing here."));
  section.append(head, list);

  if (total > KANBAN_COLUMN_LIMIT) {
    section.appendChild(
      pager({
        offset,
        limit: KANBAN_COLUMN_LIMIT,
        total,
        noun: `${column.title} cards`,
        compact: true,
        onChange: (next) => {
          columnOffsets.set(column.id, next);
          section.replaceWith(renderColumn(column, options));
        },
      }),
    );
  }
  return section;
}

/**
 * The board. `options`: { name(item), age(item), onOpen(id),
 * onMoved(text, id, detail), onDenied(), quick(item) }; `detail` is the move's
 * `ApplicationDetailOut`, whose `allowed_actions` says whether Undo is offered.
 * `quick(item)` returns the card's one-click Skip or Reopen, or null, and is
 * drawn between the open button and "Move to".
 */
export function renderKanban(data, options) {
  const board = el("div", "hunter-board hunter-kanban");
  const grid = el("div", "hunter-board-columns");
  for (const column of columnsOf(data.items || [], data.counts || {})) {
    grid.appendChild(renderColumn(column, options));
  }
  board.appendChild(grid);
  return board;
}

function renderCard(item, { name, age, onOpen, onMoved, onDenied, quick = null }) {
  const entry = el("li", "hunter-tile hunter-kanban-card");
  entry.dataset.status = item.status;
  const open = el("button", "hunter-tile-btn");
  open.type = "button";
  open.dataset.applicationId = item.id;
  const title = (item.title || "").trim() || name({ ...item, title: null, company: null });
  const titleNode = el("span", "hunter-tile-title", title);
  titleNode.id = nextId("hunter-kanban-title");
  open.appendChild(titleNode);
  if (item.company) open.appendChild(el("span", "hunter-tile-meta", item.company));
  const provenance = provenanceLabel(item);
  if (provenance) open.appendChild(el("span", "hunter-tile-meta hunter-tile-source", provenance));
  const employer = employerLabel(item);
  if (employer) open.appendChild(el("span", "hunter-tile-meta hunter-tile-employer", employer));
  const tags = el("span", "hunter-tile-tags");
  tags.appendChild(badge(statusLabel(item.status), statusTone(item.status)));
  const when = age(item);
  if (when) {
    const stamp = el("time", "hunter-tile-age");
    stamp.dateTime = when.iso;
    const short = el("span", "", when.short);
    short.setAttribute("aria-hidden", "true");
    stamp.append(short, el("span", "sr-only", when.long));
    tags.appendChild(stamp);
  }
  const fit = fitBadge(item.fit_score);
  if (fit) tags.appendChild(fit);
  open.appendChild(tags);
  open.addEventListener("click", () => onOpen(item.id));
  entry.appendChild(open);
  const shortcut = quick?.(item);
  if (shortcut) {
    const row = el("div", "hunter-action-row");
    row.appendChild(shortcut);
    entry.appendChild(row);
  }

  const moves = Array.isArray(item.allowed_moves) ? item.allowed_moves : [];
  if (!moves.length) return entry;
  const form = el("form", "hunter-form hunter-form--inline hunter-move");
  const choice = select([["", "Choose a status"], ...moves.map((to) => [to, statusLabel(to)])], "", { name: "to" });
  const go = button("Move", { iconName: "chevron-right", type: "submit", label: `Move ${title}` });
  // The visible label stays "Move to"; the job it moves is its description.
  choice.setAttribute("aria-describedby", titleNode.id);
  const slot = el("div", "hunter-msg-slot");
  form.append(field("Move to", choice, { action: go }), slot);
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const to = choice.value;
    if (!to) {
      choice.setAttribute("aria-invalid", "true");
      showMessage(slot, "Choose a status to move it to.", "error");
      choice.focus();
      return;
    }
    choice.removeAttribute("aria-invalid");
    if (item.status === "submitted" && to === "awaiting_submission") {
      // Un-apply (R13): the server drops the submission record and the
      // sealed answers snapshot, so it asks first.
      const ok = await confirmFirst({
        title: "Move back to Applying?",
        body: "This removes the record that you applied and the saved copy of the answers. The tailored resume stays.",
        confirmLabel: "Move back",
      });
      if (!ok) return;
    } else if (CLOSING_MOVES.has(to)) {
      const ok = await confirmFirst({
        title: `Move to ${statusLabel(to)}?`,
        body: "This closes the application. It moves to Closed.",
        confirmLabel: `Move to ${statusLabel(to)}`,
      });
      if (!ok) return;
    }
    const result = await busy(go, () =>
      send(`${API_BASE}/hunter/applications/${item.id}/move`, { method: "POST", json: { to, version: item.version } }),
    );
    if (result.status === 401 || (result.status === 403 && result.code !== "step_up_required")) {
      onDenied?.();
      return;
    }
    if (!result.ok) {
      showMessage(slot, result.message, "error");
      return;
    }
    await onMoved(`Moved ${title} to ${statusLabel(to)}.`, item.id, result.data);
  });
  entry.appendChild(form);
  return entry;
}
