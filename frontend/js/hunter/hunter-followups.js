/**
 * Home's "Follow-ups due" card (R81, R86): `GET /hunter/follow-ups`, one row
 * per application whose follow-up date has come, each with a Draft button.
 *
 * The draft dialog shows the server's subject and body as text, a `mailto:`
 * link built by the server (used verbatim, and only if it is a mailto: URL),
 * Copy, "Mark as sent" and Dismiss. Hunter sends nothing: the user sends the
 * mail from their own client. The card is hidden when nothing is due, and a
 * failed request hides it too - it is a reminder, not the page.
 */

import { API_BASE } from "../analytics.js";
import { el, card, formatDate } from "../admin-ui.js";
import { announce, busy, button, isDenied, send, showMessage } from "./hunter-api.js";
import { createModal } from "./hunter-stepup.js";

function nameOf(item) {
  const title = (item.title || "").trim();
  const company = (item.company || "").trim();
  if (title && company) return `${title} · ${company}`;
  return title || (company ? `Job at ${company}` : "An application");
}

/** The server's `mailto:` value, or null for anything else. */
export function safeMailto(value) {
  return typeof value === "string" && /^mailto:/i.test(value) ? value : null;
}

/** `ctx`: { announce, onDenied, onDue(count) }. `load()` resolves to the
 *  number of follow-ups due (0 included) and calls `onDue` with it, or to
 *  false when the request failed or was refused. */
export function createFollowups(host, ctx = {}) {
  let seq = 0;
  let modal = null;

  async function act(item, verb, btn, slot) {
    const result = await busy(btn, () =>
      send(
        verb === "sent"
          ? `${API_BASE}/hunter/follow-ups/${item.application_id}/sent`
          : `${API_BASE}/hunter/follow-ups/${item.application_id}/dismiss`,
        { method: "POST" },
      ),
    );
    if (isDenied(result)) {
      clear();
      ctx.onDenied?.();
      return;
    }
    if (!result.ok) {
      showMessage(slot, result.message, "error");
      return;
    }
    const at = rowIndex(item);
    modal?.close();
    (ctx.announce || announce)(verb === "sent" ? "Marked as sent." : "Follow-up dismissed.", "ok");
    await load();
    keepFocus(at);
  }

  function rowIndex(item) {
    const rows = [...host.querySelectorAll(".hunter-list-item")];
    return Math.max(
      0,
      rows.findIndex((row) => row.dataset.applicationId === String(item.application_id)),
    );
  }

  /** The list is redrawn after an action, which removes the button the user had: put focus on the
      Draft button now where theirs was, or on the card's place when nothing is left (WCAG 2.4.3). */
  function keepFocus(at) {
    const rows = [...host.querySelectorAll(".hunter-list-item")];
    const target = rows[Math.min(at, rows.length - 1)]?.querySelector("button");
    if (target) {
      target.focus();
      return;
    }
    host.tabIndex = -1;
    host.focus();
  }

  async function copyDraft(draft, slot) {
    const text = `Subject: ${draft.subject}\n\n${draft.body}`;
    try {
      await navigator.clipboard.writeText(text);
      (ctx.announce || announce)("Draft copied.", "ok");
      showMessage(slot, "");
    } catch {
      showMessage(slot, "Copying is not available here. Select the text and copy it instead.", "error");
    }
  }

  function openDraft(item) {
    modal?.close();
    const draft = item.draft || {};
    modal = createModal({
      id: "hunter-followup-draft",
      title: "Follow-up draft",
      className: "hunter-dialog--wide",
      onClose: () => {
        modal = null;
      },
    });
    const body = modal.body;
    body.appendChild(el("p", "hunter-hint", nameOf(item)));
    const subjectLabel = el("p", "hunter-label", "Subject");
    const subject = el("p", "hunter-draft-subject", draft.subject || "");
    const bodyLabel = el("p", "hunter-label", "Message");
    const text = el("div", "hunter-draft-body", draft.body || "");
    body.append(subjectLabel, subject, bodyLabel, text);
    body.appendChild(el("p", "hunter-hint", "Hunter sends nothing. Add the recipient in your mail app."));

    const slot = el("div", "hunter-msg-slot");
    const actions = el("div", "hunter-action-row");
    const href = safeMailto(draft.mailto);
    if (href) {
      const link = el("a", "admin-btn admin-btn--primary hunter-mailto", "Open in your mail app");
      link.href = href;
      actions.appendChild(link);
    }
    const copy = button("Copy", { iconName: "copy" });
    copy.addEventListener("click", () => copyDraft(draft, slot));
    const sent = button("Mark as sent", { iconName: "check" });
    sent.addEventListener("click", () => act(item, "sent", sent, slot));
    const dismiss = button("Dismiss", { iconName: "times" });
    dismiss.addEventListener("click", () => act(item, "dismiss", dismiss, slot));
    const close = button("Close");
    close.addEventListener("click", () => modal?.close());
    actions.append(copy, sent, dismiss, close);
    body.append(actions, slot);
    modal.show();
    (actions.querySelector("a, button") || close).focus();
  }

  function render(items) {
    if (!items.length) {
      host.replaceChildren();
      return;
    }
    const { node, body } = card({ title: "Follow-ups due", iconName: "paper-plane", meta: String(items.length) });
    node.id = "hunter-followups";
    const list = el("ul", "hunter-list");
    for (const item of items) {
      const name = nameOf(item);
      const row = el("li", "hunter-list-item");
      row.dataset.applicationId = item.application_id;
      const text = el("div", "hunter-list-text");
      const when = item.submitted_at ? `Applied ${formatDate(item.submitted_at, { time: false })}` : "Applied";
      const count = Number(item.follow_up_count || 0);
      text.append(
        el("span", "hunter-list-title", name),
        el("span", "hunter-hint", count ? `${when} · ${count} follow-up${count === 1 ? "" : "s"} sent` : when),
      );
      const draft = button("Draft", { iconName: "envelope", label: `Draft a follow-up for ${name}` });
      draft.addEventListener("click", () => openDraft(item));
      row.append(text, draft);
      list.appendChild(row);
    }
    body.appendChild(list);
    host.replaceChildren(node);
  }

  async function load() {
    const mine = ++seq;
    const result = await send(`${API_BASE}/hunter/follow-ups`);
    if (mine !== seq) return false;
    if (isDenied(result)) {
      clear();
      ctx.onDenied?.();
      return false;
    }
    const items = result.ok ? result.data?.items || [] : [];
    render(items);
    if (!result.ok) return false;
    ctx.onDue?.(items.length);
    return items.length;
  }

  function clear() {
    seq += 1;
    modal?.close();
    modal = null;
    host.replaceChildren();
  }

  return { load, clear };
}
