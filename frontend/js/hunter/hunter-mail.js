/**
 * The Email tab (`/hunter/mail*`): how Hunter reads replies from employers,
 * so it can suggest status changes. Three ways in, whichever the server says
 * is available (`providers_available`):
 *
 * - **Gmail.** `POST /hunter/mail/google/start` with `credentials: 'include'`
 *   - the response sets the OAuth transaction cookie the callback checks -
 *   then the page navigates to Google's consent screen. The callback comes
 *   back to `/hunter.html?mail=connected` or `?mail=error&reason=...`, which
 *   `consumeMailReturn()` announces and strips.
 * - **IMAP** with an app password, to a host from `imap_allowed_hosts` only.
 * - **Forward-only**: Hunter issues an inbound address to forward mail to.
 *
 * The server's `operator_access_notice` is shown before any of them.
 */

import { API_BASE } from "../analytics.js";
import { el, badge, card, emptyState, failureCard, skeleton, timeCell } from "../admin-ui.js";
import { button, field, humanize, input, isDenied, select, send, showMessage } from "./hunter-api.js";

const REASONS = {
  access_denied: "Google access was not granted.",
  email_mismatch: "The Google account does not match this account's email.",
  state_mismatch: "The sign-in took too long or was opened in another browser. Start again.",
};

/** Reads `?mail=` left by the OAuth callback, strips it, and returns what to
 *  say - or null when there is nothing to report. */
export function consumeMailReturn() {
  const params = new URLSearchParams(window.location.search);
  const outcome = params.get("mail");
  if (!outcome) return null;
  const reason = params.get("reason");
  params.delete("mail");
  params.delete("reason");
  const query = params.toString();
  window.history.replaceState(null, "", `${window.location.pathname}${query ? `?${query}` : ""}${window.location.hash}`);
  if (outcome === "connected") return { text: "Gmail connected.", tone: "ok" };
  const why = reason ? REASONS[reason] || humanize(reason) : "";
  return { text: `Gmail was not connected${why ? `: ${why}` : "."}`, tone: "error" };
}

/** `ctx`: { announce, onDenied }. `navigate` is the page change to Google -
 *  a seam for the tests, which cannot follow a real navigation. */
export function createMail(root, ctx, { navigate = (url) => window.location.assign(url) } = {}) {
  let seq = 0;
  const status = el("div", "hunter-msg-slot");

  function done(result, text) {
    if (isDenied(result)) {
      clear();
      ctx.onDenied?.();
      return false;
    }
    if (!result.ok) {
      showMessage(status, result.message, "error");
      return false;
    }
    if (text) ctx.announce?.(text, "ok");
    return true;
  }

  async function startGoogle() {
    const result = await send(`${API_BASE}/hunter/mail/google/start`, { method: "POST", credentials: "include" });
    if (!done(result)) return;
    let target = null;
    try {
      target = new URL(result.data?.auth_url);
    } catch {
      target = null;
    }
    if (!target || target.protocol !== "https:") {
      showMessage(status, "The server did not return a usable sign-in link.", "error");
      return;
    }
    navigate(target.href);
  }

  function providerCard({ key, title, iconName, available, body }) {
    const { node, body: content } = card({ title, iconName, className: "hunter-provider" });
    node.dataset.provider = key;
    if (!available) {
      content.appendChild(el("p", "admin-muted", "Not available on this server."));
      for (const control of body.querySelectorAll("button, input, select")) control.disabled = true;
    }
    content.appendChild(body);
    return node;
  }

  function gmail(available) {
    const body = el("div", "hunter-provider-body");
    body.appendChild(el("p", "hunter-hint", "Read-only access to your inbox. You can disconnect at any time."));
    const go = button("Connect Gmail", { variant: "primary", iconName: "envelope" });
    go.id = "hunter-mail-google";
    go.addEventListener("click", startGoogle);
    body.appendChild(go);
    return providerCard({ key: "google", title: "Gmail", iconName: "envelope", available, body });
  }

  function imap(available, hosts) {
    const form = el("form", "hunter-form hunter-grid");
    form.noValidate = true;
    form.id = "hunter-mail-imap";
    const host = select(hosts.map((name) => [name, name]), hosts[0] || "", { name: "host" });
    const port = input("number", { name: "port", value: 993, min: 1, max: 65535 });
    const username = input("text", { name: "username", autocomplete: "off", maxlength: 255 });
    const password = input("password", { name: "app_password", autocomplete: "new-password", maxlength: 256 });
    form.append(
      field("Server", host),
      field("Port", port),
      field("Username", username),
      field("App password", password, { hint: "An app-specific password, not your main one." }),
      button("Connect IMAP", { variant: "primary", iconName: "lock", type: "submit" })
    );
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (!host.value || !username.value.trim() || !password.value) {
        showMessage(status, "Choose a server and enter the username and app password.", "error");
        return;
      }
      const result = await send(`${API_BASE}/hunter/mail/imap`, {
        method: "POST",
        json: { host: host.value, port: Number(port.value) || 993, username: username.value.trim(), app_password: password.value },
      });
      password.value = "";
      if (done(result, "Mailbox connected.")) await load();
    });
    if (!hosts.length) host.disabled = true;
    return providerCard({ key: "imap", title: "IMAP", iconName: "server", available: available && hosts.length > 0, body: form });
  }

  function forward(available) {
    const body = el("div", "hunter-provider-body");
    body.appendChild(el("p", "hunter-hint", "Hunter gives you an address; set a filter that forwards employer mail to it."));
    const go = button("Get a forwarding address", { iconName: "paper-plane" });
    go.id = "hunter-mail-forward";
    const out = el("p", "hunter-forward-address");
    go.addEventListener("click", async () => {
      const result = await send(`${API_BASE}/hunter/mail/forward`, { method: "POST" });
      if (!done(result, "Forwarding address issued.")) return;
      out.replaceChildren(el("span", "", "Forward to: "), el("code", "", result.data?.inbound_address || ""));
    });
    body.append(go, out);
    return providerCard({ key: "forward", title: "Forward only", iconName: "paper-plane", available, body });
  }

  async function disconnect() {
    const result = await send(`${API_BASE}/hunter/mail`, { method: "DELETE" });
    if (done(result, "Mail disconnected.")) await load();
  }

  function connected(data) {
    const { node, body } = card({ title: "Connected mailbox", iconName: "envelope" });
    const facts = el("p", "hunter-facts");
    facts.append(badge(humanize(data.provider), "ok", "circle-check"));
    if (data.address) facts.appendChild(el("span", "", data.address));
    if (data.state && data.state !== "active") facts.appendChild(badge(humanize(data.state), "warn"));
    body.appendChild(facts);
    if (data.inbound_address) {
      body.appendChild(el("p", "hunter-forward-address", `Forwarding address: ${data.inbound_address}`));
    }
    const sync = el("p", "hunter-hint");
    sync.append(el("span", "", "Last checked: "), timeCell(data.last_sync_at));
    body.appendChild(sync);
    if (data.last_error_code) body.appendChild(el("p", "hunter-msg hunter-msg--warn", `Last error: ${humanize(data.last_error_code)}`));
    const off = button("Disconnect", { variant: "danger", iconName: "times" });
    off.id = "hunter-mail-disconnect";
    off.addEventListener("click", disconnect);
    body.appendChild(off);
    return node;
  }

  function messagesCard(result) {
    const { node, body } = card({ title: "Recent mail", iconName: "envelope", className: "hunter-mail-list" });
    if (!result.ok) {
      body.appendChild(emptyState(result.message, "triangle-exclamation"));
      return node;
    }
    const items = result.data?.items || [];
    if (!items.length) {
      body.appendChild(emptyState("No employer mail read yet.", "envelope"));
      return node;
    }
    const list = el("ul", "hunter-list");
    for (const item of items) {
      const row = el("li", "hunter-list-item");
      const text = el("div", "hunter-list-text");
      const head = el("span", "hunter-list-title", item.subject_redacted || "(no subject)");
      head.appendChild(badge(humanize(item.message_class), "info"));
      if (!item.dkim_aligned) head.appendChild(badge("Unverified sender", "warn"));
      text.append(head, el("span", "hunter-hint", item.from_domain || "unknown sender"));
      if (item.excerpt_redacted) text.appendChild(el("span", "hunter-hint", item.excerpt_redacted));
      row.append(text, timeCell(item.received_at));
      list.appendChild(row);
    }
    body.appendChild(list);
    return node;
  }

  function render(data, messages) {
    const notice = el("div", "hunter-notice");
    notice.id = "hunter-mail-notice";
    notice.setAttribute("role", "note");
    notice.append(el("strong", "", "Who can see this: "), el("span", "", data.operator_access_notice || ""));
    const nodes = [notice, status];
    if (data.connected) nodes.push(connected(data));
    else {
      const available = data.providers_available || {};
      const providers = el("div", "hunter-providers");
      providers.append(
        gmail(available.google !== false),
        imap(available.imap !== false, data.imap_allowed_hosts || []),
        forward(available.forward !== false)
      );
      nodes.push(providers);
    }
    nodes.push(messagesCard(messages));
    root.replaceChildren(...nodes);
  }

  async function load() {
    const mine = ++seq;
    if (!root.childNodes.length) root.replaceChildren(skeleton(3));
    const [statusResult, messages] = await Promise.all([
      send(`${API_BASE}/hunter/mail`),
      send(`${API_BASE}/hunter/mail/messages`),
    ]);
    if (mine !== seq) return false;
    if (isDenied(statusResult)) {
      clear();
      ctx.onDenied?.();
      return false;
    }
    if (!statusResult.ok) {
      root.replaceChildren(failureCard("Email", "envelope", () => load()));
      return false;
    }
    render(statusResult.data, messages);
    return true;
  }

  function clear() {
    seq += 1;
    showMessage(status, "");
    root.replaceChildren();
  }

  return { load, clear };
}
