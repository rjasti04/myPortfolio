/**
 * The Alerts tab: the inbox (`GET /quant/alerts?state=open|all`) and
 * acknowledging one with a note (`POST /quant/alerts/{id}/ack`). Severity is
 * printed (P1, P2, P3) as well as tinted; titles, details and notes are text.
 */

import { describe, send } from "./api.js";
import {
  announce,
  badge,
  busy,
  button,
  el,
  emptyState,
  facts,
  failure,
  field,
  formatDate,
  humanize,
  keyValue,
  loading,
  message,
  textarea,
} from "./dom.js";

const SEVERITY = { P1: ["danger", "triangle-exclamation"], P2: ["warn", "circle-exclamation"], P3: ["muted", "circle-info"] };

export function createAlerts(panel, ctx) {
  let seq = 0;
  let filter = "open";
  let openCount = 0;
  let openButton = null;

  /** The open count, on the tab's badge and the "Open (n)" toggle alike. */
  function setOpenCount(count) {
    openCount = Math.max(0, Number(count) || 0);
    ctx.setTabBadge?.("alerts", openCount);
    if (openButton) openButton.textContent = `Open (${openCount})`;
  }
  const live = (mine) => mine === seq && ctx.current();

  function alertCard(alert, mine) {
    const node = el("article", `quant-alert${alert.acknowledged_at ? " is-acked" : ""}`);
    const head = el("div", "quant-dep-head");
    const [tone, glyph] = SEVERITY[alert.severity] || ["muted", "circle-info"];
    head.append(badge(alert.severity, tone, glyph), el("h3", "quant-dep-name", alert.title));
    node.appendChild(head);
    node.appendChild(
      facts([
        ["Kind", humanize(alert.kind)],
        ["Source", humanize(alert.source)],
        ["First seen", formatDate(alert.first_seen_at)],
        ["Last seen", formatDate(alert.last_seen_at)],
        ["Occurrences", String(alert.occurrences ?? 1)],
      ])
    );
    if (alert.detail !== null && alert.detail !== undefined) {
      const details = el("details", "quant-diagnostics");
      details.appendChild(el("summary", "", "Detail"));
      details.appendChild(keyValue(alert.detail));
      node.appendChild(details);
    }
    if (alert.acknowledged_at) {
      node.appendChild(badge(`Acknowledged ${formatDate(alert.acknowledged_at)}`, "ok", "check"));
      if (alert.note) node.appendChild(el("p", "quant-note", alert.note));
      return node;
    }
    // Acknowledging is the admin's (ADR-037): research access reads alerts only.
    if (ctx.research?.()) return node;
    const note = textarea({ name: "note", rows: 2, maxLength: 1000 });
    const ack = button("Acknowledge", { variant: "primary", iconName: "check", label: `Acknowledge: ${alert.title}` });
    const slot = el("div", "quant-msg-slot");
    ack.addEventListener("click", async () => {
      const json = note.value.trim() ? { note: note.value.trim() } : {};
      const result = await busy(ack, () => send(`/alerts/${encodeURIComponent(alert.id)}/ack`, { method: "POST", json }));
      if (!live(mine) || !result) return;
      if (!result.ok) {
        if (ctx.isDenied(result)) return ctx.onDenied();
        slot.replaceChildren(message(describe(result), "error"));
        return;
      }
      announce("Alert acknowledged.");
      ctx.invalidate?.("overview");
      node.replaceWith(alertCard(result.data, mine));
      // The open count drops now, not at the next load (R89).
      if (!alert.acknowledged_at && result.data?.acknowledged_at) setOpenCount(openCount - 1);
    });
    node.append(field("Note (optional)", note), ack, slot);
    return node;
  }

  async function load() {
    const mine = ++seq;
    panel.replaceChildren(loading());
    const result = await send(`/alerts?state=${filter}`);
    if (!live(mine)) return;
    if (!result.ok) {
      if (ctx.isDenied(result)) return ctx.onDenied();
      panel.replaceChildren(failure(describe(result), load));
      return;
    }
    const data = result.data || {};
    const toggle = el("div", "admin-window quant-filter");
    toggle.setAttribute("role", "group");
    toggle.setAttribute("aria-label", "Which alerts");
    for (const [value, label] of [
      ["open", "Open"],
      ["all", "All"],
    ]) {
      const btn = el("button", "admin-window-btn", label);
      if (value === "open") openButton = btn;
      btn.type = "button";
      btn.setAttribute("aria-pressed", String(filter === value));
      btn.addEventListener("click", () => {
        if (filter === value) return;
        filter = value;
        load();
      });
      toggle.appendChild(btn);
    }
    setOpenCount(data.open_count);
    const list = el("div", "quant-alerts");
    const alerts = data.alerts || [];
    if (!alerts.length) list.appendChild(emptyState(filter === "open" ? "No open alerts." : "No alerts yet."));
    for (const alert of alerts) list.appendChild(alertCard(alert, mine));
    panel.replaceChildren(toggle, list);
  }

  return {
    load,
    clear() {
      seq += 1;
      filter = "open";
      openCount = 0;
      openButton = null;
      panel.replaceChildren();
    },
  };
}
