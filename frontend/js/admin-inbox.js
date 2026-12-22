/**
 * The admin page's Inbox tab: what visitors sent through the contact form.
 *
 * Admin only. The server enforces it (`require_admin` on every
 * /admin/contact route); a superuser never gets the tab (admin.js).
 *
 * Every field here was typed by an anonymous visitor, so all of it reaches the
 * page through `textContent`. The one attribute built from it is the reply
 * link's `href`, and that has a fixed `mailto:` scheme with the address and
 * subject percent-encoded, so no value can change the scheme or add a header.
 */

import { API_BASE } from "./analytics.js";
import { authenticatedFetch } from "./auth.js";
import { confirmAction } from "./confirm-dialog.js";
import { showToast } from "./utils.js";
import {
  badge,
  card,
  el,
  emptyState,
  failureCard,
  formatDate,
  formatNumber,
  icon,
  pager,
  skeleton,
  timeCell,
} from "./admin-ui.js";

const PAGE_SIZE = 50;
const PREVIEW_CHARS = 90;
const REPLY_SUBJECT = "Re: your message on rjasti.com";
// What became of the email that notified the owner. The message is stored
// whichever it is; "failed" is the one that is only here.
const STATUS_BADGES = {
  sent: ["Emailed", "ok", "circle-check"],
  pending: ["Sending", "warn", null],
  failed: ["Email failed", "danger", "triangle-exclamation"],
};

/** `mailto:` plus the encoded address, so the href's scheme is never the data's. */
export function replyHref(email) {
  return `mailto:${encodeURIComponent(String(email))}?subject=${encodeURIComponent(REPLY_SUBJECT)}`;
}

export function createInbox(root, { onDenied = () => {} } = {}) {
  let includeArchived = false;
  let offset = 0;
  let loadSeq = 0;
  let resultsHost = null;
  let archivedBtn = null;
  // Messages left open survive the repaint after an archive or a delete.
  const open = new Set();

  function clear() {
    loadSeq += 1;
    root.replaceChildren();
    resultsHost = null;
    archivedBtn = null;
    includeArchived = false;
    offset = 0;
    open.clear();
  }

  function denied() {
    clear();
    onDenied();
  }

  function build() {
    root.replaceChildren();
    const toolbar = el("div", "admin-toolbar admin-inbox-toolbar");
    archivedBtn = el("button", "admin-btn admin-btn--quiet admin-inbox-archived");
    archivedBtn.type = "button";
    archivedBtn.setAttribute("aria-pressed", String(includeArchived));
    archivedBtn.append(icon("eye"), el("span", "", "Show archived"));
    archivedBtn.addEventListener("click", () => {
      includeArchived = !includeArchived;
      archivedBtn.setAttribute("aria-pressed", String(includeArchived));
      offset = 0;
      fetchPage();
    });
    toolbar.appendChild(archivedBtn);
    root.appendChild(toolbar);
    resultsHost = el("div", "admin-results");
    resultsHost.setAttribute("aria-live", "polite");
    root.appendChild(resultsHost);
  }

  function url() {
    const params = new URLSearchParams({
      include_archived: String(includeArchived),
      limit: String(PAGE_SIZE),
      offset: String(offset),
    });
    return `${API_BASE}/admin/contact?${params}`;
  }

  async function fetchPage() {
    const seq = ++loadSeq;
    if (!resultsHost) build();
    if (!resultsHost.childElementCount) resultsHost.appendChild(skeleton(5));
    root.dataset.busy = "true";
    let result;
    try {
      const response = await authenticatedFetch(url());
      result = response.ok ? { data: await response.json() } : { error: response.status };
    } catch {
      result = { error: "network" };
    }
    if (seq !== loadSeq) return false;
    root.dataset.busy = "false";
    if (result.error === 401 || result.error === 403) {
      denied();
      return false;
    }
    // Archiving or deleting the last message on a later page empties it, and
    // an empty page has no pager to step back with: go to the last real page.
    const total = Number(result.data?.total) || 0;
    if (result.data && !result.data.items?.length && offset > 0 && total > 0 && offset >= total) {
      offset = Math.floor((total - 1) / PAGE_SIZE) * PAGE_SIZE;
      return fetchPage();
    }
    paint(result);
    return true;
  }

  function controlFor(id, action) {
    return [...(resultsHost?.querySelectorAll(`[data-action="${action}"]`) || [])].find(
      (candidate) => candidate.dataset.messageId === String(id),
    );
  }

  /** After a repaint the row may be gone; focus its control, else the panel. */
  function restoreFocus(id, action) {
    const target = controlFor(id, action);
    if (target) target.focus();
    else root.focus();
  }

  async function mutate(message, request, { failure, success }) {
    const button = controlFor(message.id, request.action);
    if (button) button.disabled = true;
    try {
      const response = await authenticatedFetch(`${API_BASE}/admin/contact/${message.id}`, request.init);
      if (response.status === 401 || response.status === 403) {
        denied();
        return;
      }
      // 404: it was already deleted (another tab, or the retention purge).
      // Either way the list is stale, so repaint rather than complain.
      if (!response.ok && response.status !== 404) throw new Error(failure);
      if (response.ok) showToast(success, "success");
      if (request.action === "delete") open.delete(String(message.id));
      await fetchPage();
      restoreFocus(message.id, request.action);
    } catch {
      if (button?.isConnected) {
        button.disabled = false;
        button.focus();
      }
      showToast(failure, "error");
    }
  }

  function setArchived(message, archived) {
    return mutate(
      message,
      {
        action: "archive",
        init: {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ archived }),
        },
      },
      {
        failure: archived ? "Could not archive the message. Try again." : "Could not restore the message. Try again.",
        success: archived ? "Message archived." : "Message moved back to the inbox.",
      },
    );
  }

  async function remove(message) {
    const from = message.name ? `${message.name} (${message.email})` : message.email;
    const confirmed = await confirmAction({
      title: "Delete this message?",
      body: `The message from ${from} will be deleted for good. This can't be undone.`,
      confirmLabel: "Delete message",
      destructive: true,
    });
    if (!confirmed) {
      controlFor(message.id, "delete")?.focus();
      return;
    }
    await mutate(
      message,
      { action: "delete", init: { method: "DELETE" } },
      { failure: "Could not delete the message. Try again.", success: "Message deleted." },
    );
  }

  function statusBadge(message) {
    const [label, variant, glyph] = STATUS_BADGES[message.status] || STATUS_BADGES.pending;
    return badge(label, variant, glyph);
  }

  function messageBody(message) {
    const id = String(message.id);
    const text = String(message.message || "");
    const details = el("details", "admin-inbox-details");
    details.open = open.has(id);
    details.addEventListener("toggle", () => {
      if (details.open) open.add(id);
      else open.delete(id);
    });
    const summary = el("summary", "admin-inbox-summary");
    summary.append(icon("chevron-right"), el("span", "admin-inbox-summary-label", "Message"));
    const preview = text.length > PREVIEW_CHARS ? `${text.slice(0, PREVIEW_CHARS).trimEnd()}…` : text;
    summary.appendChild(el("span", "admin-inbox-preview", preview));
    details.append(summary, el("p", "admin-inbox-message", text));
    return details;
  }

  function actionButton(message, action, glyph, label, accessibleName, variant) {
    const button = el("button", `admin-btn admin-btn--sm ${variant}`);
    button.type = "button";
    button.dataset.action = action;
    button.dataset.messageId = String(message.id);
    button.append(icon(glyph), el("span", "", label));
    button.setAttribute("aria-label", accessibleName);
    return button;
  }

  function row(message) {
    const item = el("li", "admin-inbox-item");
    if (message.archived_at) item.classList.add("is-archived");
    const who = message.name || "No name given";

    const head = el("div", "admin-inbox-head");
    const sender = el("div", "admin-inbox-sender");
    sender.appendChild(el("h3", "admin-inbox-name", who));
    const email = el("span", "admin-inbox-email", message.email);
    if (message.email) email.title = message.email;
    sender.appendChild(email);
    const meta = el("div", "admin-inbox-meta");
    meta.append(timeCell(message.created_at), statusBadge(message));
    if (message.archived_at) {
      const archived = badge("Archived", "muted");
      archived.title = `Archived ${formatDate(message.archived_at)}`;
      meta.appendChild(archived);
    }
    head.append(sender, meta);

    const actions = el("div", "admin-inbox-actions");
    if (message.email) {
      const reply = el("a", "admin-btn admin-btn--sm admin-btn--accent");
      reply.href = replyHref(message.email);
      reply.append(icon("paper-plane"), el("span", "", "Reply"));
      reply.setAttribute("aria-label", `Reply to ${who} by email`);
      actions.appendChild(reply);
    }
    const archived = Boolean(message.archived_at);
    const archiveBtn = archived
      ? actionButton(
          message,
          "archive",
          "rotate-left",
          "Unarchive",
          `Move the message from ${who} back to the inbox`,
          "admin-btn--quiet",
        )
      : actionButton(message, "archive", "eye-slash", "Archive", `Archive the message from ${who}`, "admin-btn--quiet");
    archiveBtn.addEventListener("click", () => setArchived(message, !archived));
    const deleteBtn = actionButton(
      message,
      "delete",
      "trash-can",
      "Delete…",
      `Delete the message from ${who}`,
      "admin-btn--danger",
    );
    deleteBtn.addEventListener("click", () => remove(message));
    actions.append(archiveBtn, deleteBtn);

    item.append(head, messageBody(message), actions);
    return item;
  }

  function paint({ data, error }) {
    resultsHost.replaceChildren();
    if (error || !data) {
      resultsHost.appendChild(failureCard("Contact messages", "envelope", () => fetchPage()));
      return;
    }
    const total = Number(data.total) || 0;
    const { node, body } = card({
      title: includeArchived ? "Contact messages, with archived" : "Contact messages",
      iconName: "envelope",
      meta: `${formatNumber(total)} message${total === 1 ? "" : "s"}`,
      className: "admin-card--inbox",
    });
    const items = Array.isArray(data.items) ? data.items : [];
    if (!items.length) {
      body.appendChild(
        emptyState(includeArchived ? "No contact messages yet." : "No messages in the inbox.", "envelope"),
      );
    } else {
      const list = el("ul", "admin-inbox-list");
      list.setAttribute("aria-label", "Contact messages, newest first");
      for (const message of items) list.appendChild(row(message));
      body.appendChild(list);
      if (total > PAGE_SIZE) {
        body.appendChild(
          pager({
            offset,
            limit: PAGE_SIZE,
            total,
            noun: "messages",
            compact: true,
            onChange: (next) => {
              offset = next;
              fetchPage();
            },
          }),
        );
      }
    }
    resultsHost.appendChild(node);
  }

  return { load: () => fetchPage(), clear };
}
