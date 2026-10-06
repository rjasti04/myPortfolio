/**
 * The Email tab (`/hunter/mail*`): how Hunter reads replies from employers,
 * so it can suggest status changes. Three distinct states (never connected,
 * connected, failed with Reconnect), Google OAuth recommended first, all 8
 * OAuth return codes mapped, forwarding address copy button, confirmed
 * disconnect, and mail items linked to applications (R39).
 */

import { API_BASE } from "../analytics.js";
import { el, badge, card, emptyState, failureCard, skeleton, timeCell } from "../admin-ui.js";
import { button, field, humanize, input, isDenied, select, send, showMessage } from "./hunter-api.js";
import { oauthReasonLabel, mailClassLabel, mailStateLabel, mailStateTone } from "./hunter-labels.js";
import { confirmAction } from "../confirm-dialog.js";

/** Reads `?mail=` left by the OAuth callback, strips it, and returns what to say - or null. */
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
  const why = reason ? oauthReasonLabel(reason) : "Could not connect to Google.";
  return { text: `Mail was not connected: ${why}`, tone: "error" };
}

/** `ctx`: { announce, onDenied, openReview }. `navigate` is a seam for tests. */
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

  function providerCard({ key, title, iconName, available, recommended, body }) {
    const { node, body: content } = card({ title, iconName, className: "hunter-provider" });
    node.dataset.provider = key;
    if (recommended) {
      const head = node.querySelector(".admin-card-head");
      head?.appendChild(badge("Recommended", "ok"));
    }
    if (!available) {
      content.appendChild(el("p", "admin-muted", "Not available on this server."));
      for (const control of body.querySelectorAll("button, input, select")) control.disabled = true;
    }
    content.appendChild(body);
    return node;
  }

  function gmail(available) {
    const body = el("div", "hunter-provider-body");
    body.appendChild(
      el("p", "hunter-hint", "Read-only access to your inbox to detect interview requests and employer responses. Disconnect at any time.")
    );
    const go = button("Connect Gmail", { variant: "primary", iconName: "envelope" });
    go.id = "hunter-mail-google";
    go.addEventListener("click", startGoogle);
    body.appendChild(go);
    return providerCard({ key: "google", title: "Gmail / Google Workspace", iconName: "envelope", available, recommended: true, body });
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
      field("App password", password, { hint: "An app-specific password, not your main account password." }),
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
    return providerCard({ key: "imap", title: "Custom IMAP", iconName: "server", available: available && hosts.length > 0, body: form });
  }

  function forward(available) {
    const body = el("div", "hunter-provider-body");
    body.appendChild(el("p", "hunter-hint", "Forward employer replies to your custom Hunter inbox alias."));
    const go = button("Get a forwarding address", { iconName: "paper-plane" });
    go.id = "hunter-mail-forward";
    const out = el("div", "hunter-forward-slot");
    go.addEventListener("click", async () => {
      const result = await send(`${API_BASE}/hunter/mail/forward`, { method: "POST" });
      if (!done(result, "Forwarding address issued.")) return;
      const addr = result.data?.inbound_address || "";
      const copyBtn = button("Copy address", { iconName: "copy" });
      copyBtn.classList.add("admin-btn--sm");
      copyBtn.addEventListener("click", () => {
        if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
          navigator.clipboard.writeText(addr);
          ctx.announce?.("Forwarding address copied.", "ok");
        }
      });
      out.replaceChildren(
        el("p", "hunter-forward-address", `Forward to: ${addr} `),
        copyBtn,
        el("p", "hunter-hint", "Add an auto-forwarding rule in your email settings for employer domains.")
      );
    });
    body.append(go, out);
    return providerCard({ key: "forward", title: "Forward only", iconName: "paper-plane", available, body });
  }

  async function disconnect() {
    const confirmed = await confirmAction({
      title: "Disconnect mailbox?",
      body: "Hunter will stop syncing and reading employer emails.",
      confirmLabel: "Disconnect",
      destructive: true,
    });
    if (!confirmed) return;
    const result = await send(`${API_BASE}/hunter/mail`, { method: "DELETE" });
    if (done(result, "Mail disconnected.")) await load();
  }

  function renderConnected(data) {
    const { node, body } = card({ title: "Connected mailbox", iconName: "envelope" });
    const facts = el("p", "hunter-facts");
    facts.append(badge(humanize(data.provider), "ok", "circle-check"));
    if (data.address) facts.appendChild(el("span", "", data.address));
    facts.appendChild(badge(mailStateLabel(data.state), mailStateTone(data.state)));
    body.appendChild(facts);

    if (data.inbound_address) {
      const forwardWrap = el("div", "hunter-forward-box");
      const forwardText = el("span", "hunter-forward-address", `Forwarding address: ${data.inbound_address}`);
      const copyBtn = button("Copy", { iconName: "copy", label: "Copy forwarding address" });
      copyBtn.classList.add("admin-btn--sm");
      copyBtn.addEventListener("click", () => {
        if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
          navigator.clipboard.writeText(data.inbound_address);
          ctx.announce?.("Address copied.", "ok");
        }
      });
      forwardWrap.append(forwardText, copyBtn);
      body.appendChild(forwardWrap);
    }

    const sync = el("p", "hunter-hint");
    sync.append(el("span", "", "Last checked: "), timeCell(data.last_sync_at));
    body.appendChild(sync);

    if (data.state === "error" || data.last_error_code) {
      body.appendChild(el("p", "hunter-msg hunter-msg--warn", `Connection error: ${humanize(data.last_error_code || "Connection failed")}`));
      const reconnectBtn = button("Reconnect", { variant: "primary", iconName: "rotate-right" });
      reconnectBtn.addEventListener("click", () => {
        if (data.provider === "google") startGoogle();
        else disconnect();
      });
      body.appendChild(reconnectBtn);
    }

    const off = button("Disconnect", { variant: "danger", iconName: "times" });
    off.id = "hunter-mail-disconnect";
    off.addEventListener("click", disconnect);
    body.appendChild(off);
    return node;
  }

  function messagesCard(result) {
    const { node, body } = card({ title: "Recent mail", iconName: "envelope", className: "hunter-mail-list" });
    if (!result.ok) {
      const errWrap = el("div", "");
      errWrap.appendChild(emptyState(result.message, "triangle-exclamation"));
      const retryBtn = button("Retry", { iconName: "rotate-right" });
      retryBtn.addEventListener("click", () => load());
      errWrap.appendChild(retryBtn);
      body.appendChild(errWrap);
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
      const head = el("div", "hunter-list-head");
      head.append(
        el("span", "hunter-list-title", item.subject_redacted || "(no subject)"),
        badge(mailClassLabel(item.message_class), "info")
      );
      if (!item.dkim_aligned) head.appendChild(badge("Unverified sender", "warn"));
      text.append(head, el("span", "hunter-hint", item.from_domain || "unknown sender"));
      if (item.excerpt_redacted) text.appendChild(el("span", "hunter-hint", item.excerpt_redacted));
      row.append(text, timeCell(item.received_at));

      if (item.application_id && ctx.openReview) {
        const openBtn = button("View application", { iconName: "arrow-right", label: `View application for ${item.subject_redacted}` });
        openBtn.classList.add("admin-btn--sm");
        openBtn.addEventListener("click", () => ctx.openReview(item.application_id));
        row.appendChild(openBtn);
      }
      list.appendChild(row);
    }
    body.appendChild(list);
    return node;
  }

  function render(data, messages) {
    const notice = el("div", "hunter-notice");
    notice.id = "hunter-mail-notice";
    notice.setAttribute("role", "note");
    notice.append(el("strong", "", "Privacy & access: "), el("span", "", data.operator_access_notice || ""));
    const nodes = [notice, status];

    if (data.connected) {
      nodes.push(renderConnected(data));
    } else {
      const available = data.providers_available || {};
      const providers = el("div", "hunter-providers");
      // Recommended Google first (R39)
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
