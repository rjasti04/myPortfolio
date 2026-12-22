/**
 * The Email tab (`/hunter/mail*`): how Hunter reads replies from employers,
 * so it can suggest status changes (R39).
 *
 * Four states, each with its own heading and tone: not connected (the connect
 * options, the first available one marked Recommended), setup not finished
 * (`pending`: Continue or Cancel), connected (`active`) and needs reconnecting
 * (`error`, whatever `connected` says), whose Reconnect restarts the same
 * provider's flow and never disconnects. The operator access notice always
 * comes first. Forwarding reloads the status so its address shows, with Copy
 * and the steps. Recent mail links to its job. Every async button goes through
 * `busy()`; errors stay inline and success goes to `announce()`.
 */

import { API_BASE } from "../analytics.js";
import { el, badge, card, emptyState, failureCard, formatDate, skeleton } from "../admin-ui.js";
import {
  announce,
  busy,
  button,
  confirmFirst,
  field,
  input,
  isDenied,
  message,
  select,
  send,
  showMessage,
} from "./hunter-api.js";
import { OAUTH_REASONS, mailClassLabel, mailProviderLabel, mailStateLabel, mailStateTone } from "./hunter-labels.js";

const GMAIL = "gmail_oauth";
const MICROSOFT = "ms_graph_oauth";
const IMAP = "imap_app_password";
const FORWARD = "forward_inbound";
/* `providers_available` keys: the server sends google/imap/forward and
   ms_graph_oauth (R75). The Microsoft card shows only when that one is true. */
const AVAILABLE_KEYS = {
  [GMAIL]: ["gmail_oauth", "google"],
  [MICROSOFT]: ["ms_graph_oauth", "microsoft"],
  [IMAP]: ["imap_app_password", "imap"],
  [FORWARD]: ["forward_inbound", "forward"],
};
const IMAP_PORT = 993;
const OAUTH_GENERIC = "Something went wrong at sign-in. Try again.";
const DISCONNECT_BODY = "Hunter stops reading this mailbox. Mail it already matched stays.";

/* `last_error_code` from the sync job (`mail_sync.py`): two named codes, else
   an exception's class name, which only earns the generic line. */
const SYNC_ERRORS = {
  grant_revoked: "Access to the mailbox was withdrawn, so Hunter can no longer read it.",
  no_refresh_token: "Google did not grant lasting access.",
  token_refresh_failed: "Hunter could not renew its access to the mailbox.",
  token_revoked: "Microsoft stopped the connection: reconnect.",
  graph_link_refused:
    "Microsoft sent a link to somewhere other than Microsoft Graph, so Hunter stopped. Reconnect to start again.",
};
const SYNC_GENERIC = "Hunter could not reach this mailbox.";

/* The OAuth error left by `consumeMailReturn()`, shown inline on the next render. */
let pendingOauthError = null;

/** Reads `?mail=` left by the OAuth callback, strips it, and returns what to
 *  say - or null. An error is also kept for the tab to show inline. */
export function consumeMailReturn() {
  const params = new URLSearchParams(window.location.search);
  const outcome = params.get("mail");
  if (!outcome) return null;
  const reason = params.get("reason");
  params.delete("mail");
  params.delete("reason");
  const query = params.toString();
  window.history.replaceState(
    null,
    "",
    `${window.location.pathname}${query ? `?${query}` : ""}${window.location.hash}`,
  );
  if (outcome === "connected") {
    pendingOauthError = null;
    return { text: "Mailbox connected.", tone: "ok" };
  }
  const why = reason && Object.hasOwn(OAUTH_REASONS, reason) ? OAUTH_REASONS[reason] : OAUTH_GENERIC;
  pendingOauthError = `Your mailbox was not connected. ${why}`;
  return { text: pendingOauthError, tone: "error" };
}

/** Which of the four states `data` is in: "none", "pending", "active" or "error". */
export function mailView(data) {
  if (data?.state === "error") return "error";
  if (data?.state === "pending") return "pending";
  if (data?.state === "active" || data?.connected) return "active";
  return "none";
}

function syncErrorText(code) {
  return (code && Object.hasOwn(SYNC_ERRORS, code) ? SYNC_ERRORS[code] : null) || SYNC_GENERIC;
}

/** What to tell the user on disconnect when the provider keeps its grant
 *  (`provider_revoked_on_disconnect` false: Microsoft), else null. */
function keptGrantNotice(data) {
  if (data?.provider_revoked_on_disconnect !== false) return null;
  return data.disconnect_notice || "Also remove Hunter from your account's connected apps at your mail provider.";
}

function isAvailable(available, provider) {
  return AVAILABLE_KEYS[provider].some((key) => available?.[key] === true);
}

/** A card's h2 demoted to h3, for a card nested inside another. */
function demoteHeading(node) {
  const heading = node.querySelector("h2");
  if (!heading) return;
  const sub = el("h3", heading.className);
  sub.append(...heading.childNodes);
  heading.replaceWith(sub);
}

/** A <time> showing the full date, or "Not yet". */
function dateCell(value) {
  const text = formatDate(value);
  if (text === "—") return el("span", "admin-muted", "Not yet");
  const node = el("time", "", text);
  node.dateTime = new Date(value).toISOString();
  return node;
}

function selectText(node) {
  try {
    const range = document.createRange();
    range.selectNodeContents(node);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
  } catch {
    /* Nothing more to offer: the address is on screen as text. */
  }
}

/** `ctx`: { onDenied, invalidate, openApplication }. `navigate` is a seam for tests. */
export function createMail(root, ctx, { navigate = (url) => window.location.assign(url) } = {}) {
  let seq = 0;
  /* After disconnecting a provider that keeps its grant (Microsoft): what the
     user still has to do there. Shown once, on the next render. */
  let disconnectNotice = null;

  function done(result, slot) {
    if (isDenied(result)) {
      clear();
      ctx.onDenied?.();
      return false;
    }
    if (!result.ok) {
      showMessage(slot, result.message, "error");
      return false;
    }
    showMessage(slot, "");
    return true;
  }

  /* After a connect or disconnect: Home's setup checklist shows email. */
  async function changed(text) {
    announce(text, "ok");
    ctx.invalidate?.("pipeline");
    await load({ focus: true });
  }

  /** POSTs to the provider's start route and goes to the https sign-in it
   *  returns. The URLs stay literal for the API contract test. */
  function startOAuth(provider, btn, slot) {
    return busy(btn, async () => {
      const result =
        provider === MICROSOFT
          ? await send(`${API_BASE}/hunter/mail/microsoft/start`, { method: "POST", credentials: "include" })
          : await send(`${API_BASE}/hunter/mail/google/start`, { method: "POST", credentials: "include" });
      if (!done(result, slot)) return;
      let target = null;
      try {
        target = new URL(result.data?.auth_url);
      } catch {
        target = null;
      }
      if (!target || target.protocol !== "https:") {
        showMessage(slot, "The server did not return a usable sign-in link. Try again.", "error");
        return;
      }
      navigate(target.href);
    });
  }

  const startGoogle = (btn, slot) => startOAuth(GMAIL, btn, slot);
  const startMicrosoft = (btn, slot) => startOAuth(MICROSOFT, btn, slot);

  function requestForward(btn, slot) {
    return busy(btn, async () => {
      const result = await send(`${API_BASE}/hunter/mail/forward`, { method: "POST" });
      if (!done(result, slot)) return;
      await changed("Forwarding address ready.");
    });
  }

  function disconnect(
    btn,
    slot,
    { confirm = true, text = "Mailbox disconnected.", onlyIfState = null, notice = null } = {},
  ) {
    return busy(btn, async () => {
      if (confirm) {
        const ok = await confirmFirst({
          title: "Disconnect this mailbox?",
          body: DISCONNECT_BODY,
          confirmLabel: "Disconnect",
        });
        if (!ok) return;
      }
      if (onlyIfState) {
        // An unconfirmed cancel acts only on the state it was offered for: a
        // stale "setup not finished" view must not disconnect a mailbox that
        // finished connecting meanwhile, in another tab say.
        const current = await send(`${API_BASE}/hunter/mail`);
        if (!done(current, slot)) return;
        if (current.data?.state !== onlyIfState) {
          announce("This mailbox finished connecting meanwhile, so nothing was cancelled.");
          await load({ focus: true });
          return;
        }
      }
      const result = await send(`${API_BASE}/hunter/mail`, { method: "DELETE" });
      if (!done(result, slot)) return;
      disconnectNotice = notice;
      await changed(notice ? `${text} ${notice}` : text);
    });
  }

  function imapForm(hosts, { host = null, username = "", disabled = false } = {}) {
    const form = el("form", "hunter-form hunter-grid");
    form.noValidate = true;
    form.id = "hunter-mail-imap";
    const chosen = host && hosts.includes(host) ? host : hosts[0] || "";
    const hostSelect = select(
      hosts.map((name) => [name, name]),
      chosen,
      { name: "host" },
    );
    const user = input("text", { name: "username", value: username || "", autocomplete: "off", maxlength: 255 });
    const password = input("password", { name: "app_password", autocomplete: "new-password", maxlength: 256 });
    const submitBtn = button("Connect IMAP", { variant: "primary", iconName: "lock", type: "submit" });
    const slot = el("div", "hunter-msg-slot");
    form.append(
      field("Mail server", hostSelect),
      field("Username", user, { hint: "Usually your full email address." }),
      field("App password", password, { hint: "An app-specific password, not your main account password." }),
      submitBtn,
      slot,
    );
    if (disabled || !hosts.length) {
      for (const control of form.querySelectorAll("button, input, select")) control.disabled = true;
    }
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      if (!hostSelect.value || !user.value.trim() || !password.value) {
        showMessage(slot, "Choose a server and enter the username and app password.", "error");
        (user.value.trim() ? password : user).focus();
        return;
      }
      busy(submitBtn, async () => {
        const result = await send(`${API_BASE}/hunter/mail/imap`, {
          method: "POST",
          form,
          json: { host: hostSelect.value, port: IMAP_PORT, username: user.value.trim(), app_password: password.value },
        });
        password.value = "";
        if (!done(result, slot)) return;
        await changed("Mailbox connected.");
      });
    });
    return form;
  }

  /* Restarts `provider`'s own flow: Continue (pending) and Reconnect (error).
     `MailStatusOut` carries no IMAP host, so the form starts on the first
     allowed one; the username is the connection's address. */
  function resume(data, btn, slot, formHost) {
    if (data.provider === GMAIL) return startGoogle(btn, slot);
    if (data.provider === MICROSOFT) return startMicrosoft(btn, slot);
    if (data.provider === FORWARD) return requestForward(btn, slot);
    if (data.provider === IMAP) {
      const form = imapForm(data.imap_allowed_hosts || [], { username: data.address || "" });
      formHost.replaceChildren(form);
      form.querySelector('input[name="app_password"]').focus();
    }
    return Promise.resolve();
  }

  function providerCard({ key, title, iconName, available, recommended, why, body }) {
    const { node, body: content } = card({ title, iconName, className: "hunter-provider" });
    demoteHeading(node);
    node.dataset.provider = key;
    if (recommended) node.querySelector(".admin-card-head")?.appendChild(badge("Recommended", "ok", "circle-check"));
    if (!available) {
      node.classList.add("hunter-provider--off");
      content.appendChild(el("p", "hunter-hint", why));
      for (const control of body.querySelectorAll("button, input, select")) control.disabled = true;
    }
    content.appendChild(body);
    return node;
  }

  function gmailCard(available, recommended) {
    const body = el("div", "hunter-provider-body");
    const slot = el("div", "hunter-msg-slot");
    const go = button("Connect Gmail", { variant: "primary", iconName: "envelope" });
    go.id = "hunter-mail-google";
    go.addEventListener("click", () => startGoogle(go, slot));
    body.append(
      el(
        "p",
        "hunter-hint",
        "Sign in with Google and allow read-only access. Hunter reads replies from employers and never sends mail.",
      ),
      go,
      slot,
    );
    return providerCard({
      key: GMAIL,
      title: "Gmail or Google Workspace",
      iconName: "envelope",
      available,
      recommended,
      why: "Gmail sign-in is not set up on this server.",
      body,
    });
  }

  function microsoftCard(recommended) {
    const body = el("div", "hunter-provider-body");
    const slot = el("div", "hunter-msg-slot");
    const go = button("Connect Outlook", { variant: recommended ? "primary" : "quiet", iconName: "envelope" });
    go.id = "hunter-mail-microsoft";
    go.addEventListener("click", () => startMicrosoft(go, slot));
    body.append(
      el(
        "p",
        "hunter-hint",
        "Sign in with Microsoft and allow read-only mail access. Hunter reads replies from employers and never sends mail.",
      ),
      go,
      slot,
    );
    return providerCard({
      key: MICROSOFT,
      title: "Outlook or Microsoft 365",
      iconName: "envelope",
      available: true,
      recommended,
      why: "",
      body,
    });
  }

  function imapCard(available, recommended, hosts) {
    const body = el("div", "hunter-provider-body");
    body.append(el("p", "hunter-hint", "Any mailbox on a listed server, with an app password."), imapForm(hosts));
    const why = available ? "No mail servers are allowed on this server yet." : "IMAP is not set up on this server.";
    return providerCard({
      key: IMAP,
      title: "IMAP mailbox",
      iconName: "server",
      available: available && hosts.length > 0,
      recommended,
      why,
      body,
    });
  }

  function forwardCard(available, recommended) {
    const body = el("div", "hunter-provider-body");
    const slot = el("div", "hunter-msg-slot");
    const go = button("Get a forwarding address", {
      variant: recommended ? "primary" : "quiet",
      iconName: "paper-plane",
    });
    go.id = "hunter-mail-forward";
    go.addEventListener("click", () => requestForward(go, slot));
    body.append(
      el("p", "hunter-hint", "Hunter gives you an address; you forward job mail to it. Nothing reads your inbox."),
      go,
      slot,
    );
    return providerCard({
      key: FORWARD,
      title: "Forwarding only",
      iconName: "paper-plane",
      available,
      recommended,
      why: "Forwarding is not set up on this server.",
      body,
    });
  }

  function forwardBox(address) {
    const box = el("div", "hunter-forward-box");
    const line = el("p", "hunter-forward-address");
    const code = el("code", "", address);
    line.append(el("span", "", "Forwarding address: "), code);
    const copyBtn = button("Copy", { iconName: "copy", label: "Copy forwarding address" });
    copyBtn.id = "hunter-mail-copy";
    const slot = el("div", "hunter-msg-slot");
    copyBtn.addEventListener("click", () =>
      busy(copyBtn, async () => {
        try {
          const clipboard = globalThis.navigator?.clipboard;
          if (!clipboard?.writeText) throw new Error("clipboard unavailable");
          await clipboard.writeText(address);
          showMessage(slot, "");
          announce("Forwarding address copied.", "ok");
        } catch {
          selectText(code);
          showMessage(slot, "Press Ctrl+C to copy.", "info");
          announce("Address selected. Press Ctrl+C to copy.", "info");
        }
      }),
    );
    const steps = el("ol", "hunter-mail-steps");
    steps.append(
      el("li", "", "In your mail settings, forward job mail to this address."),
      el("li", "", "Hunter reads what arrives and matches it to your applications."),
    );
    const row = el("div", "hunter-forward-row");
    row.append(line, copyBtn);
    box.append(row, slot, steps);
    return box;
  }

  function stateCard(view, data) {
    const titles = {
      none: "Connect your email",
      pending: "Setup not finished",
      active: "Email connected",
      error: "Needs reconnecting",
    };
    const tone = view === "none" ? "muted" : mailStateTone(data.state || (view === "active" ? "active" : null));
    const stateText = view === "none" ? "Not connected" : mailStateLabel(data.state || "active");
    const { node, body } = card({
      title: titles[view],
      iconName: { none: "envelope", pending: "circle-info", active: "circle-check", error: "triangle-exclamation" }[
        view
      ],
      meta: badge(stateText, tone),
      className: `hunter-mail-state hunter-mail-state--${tone}`,
    });
    node.id = "hunter-mail-state";
    node.dataset.state = view;
    node.querySelector("h2").tabIndex = -1;
    return { node, body };
  }

  function renderNone(data) {
    const { node, body } = stateCard("none", data);
    const available = data.providers_available || {};
    const hosts = data.imap_allowed_hosts || [];
    const on = {
      [GMAIL]: isAvailable(available, GMAIL),
      [MICROSOFT]: isAvailable(available, MICROSOFT),
      [IMAP]: isAvailable(available, IMAP) && hosts.length > 0,
      [FORWARD]: isAvailable(available, FORWARD),
    };
    // Microsoft is listed only when the server offers it; the rest always
    // show, an unavailable one disabled with its reason.
    const order = [GMAIL, ...(on[MICROSOFT] ? [MICROSOFT] : []), IMAP, FORWARD];
    const recommended = order.find((key) => on[key]) || null;
    const ranked = [...order.filter((key) => on[key]), ...order.filter((key) => !on[key])];
    const make = {
      [GMAIL]: () => gmailCard(on[GMAIL], recommended === GMAIL),
      [MICROSOFT]: () => microsoftCard(recommended === MICROSOFT),
      [IMAP]: () => imapCard(isAvailable(available, IMAP), recommended === IMAP, hosts),
      [FORWARD]: () => forwardCard(on[FORWARD], recommended === FORWARD),
    };
    body.appendChild(
      el(
        "p",
        "hunter-hint",
        "Hunter reads replies from employers so it can suggest status changes. Choose one way to connect.",
      ),
    );
    const providers = el("div", "hunter-providers");
    providers.append(...ranked.map((key) => make[key]()));
    body.appendChild(providers);
    return node;
  }

  function actionRow(...buttons) {
    const row = el("div", "hunter-mail-actions");
    row.append(...buttons);
    return row;
  }

  function renderPending(data) {
    const { node, body } = stateCard("pending", data);
    const name = mailProviderLabel(data.provider);
    const slot = el("div", "hunter-msg-slot");
    const formHost = el("div", "hunter-mail-form-host");
    body.appendChild(
      el(
        "p",
        "",
        `You started connecting ${name} but did not finish. Continue where you left off, or cancel and choose another way.`,
      ),
    );
    const go = button("Continue", { variant: "primary", iconName: "rotate-right" });
    go.id = "hunter-mail-continue";
    go.addEventListener("click", () => resume(data, go, slot, formHost));
    const stop = button("Cancel setup", { iconName: "times" });
    stop.id = "hunter-mail-cancel";
    stop.addEventListener("click", () =>
      disconnect(stop, slot, { confirm: false, text: "Setup cancelled.", onlyIfState: "pending" }),
    );
    body.append(actionRow(go, stop), slot, formHost);
    return node;
  }

  function factList(rows) {
    const list = el("dl", "hunter-mail-facts");
    for (const [term, value] of rows) {
      const item = el("div", "hunter-mail-fact");
      const dd = el("dd");
      dd.append(value);
      item.append(el("dt", "", term), dd);
      list.appendChild(item);
    }
    return list;
  }

  function renderActive(data) {
    const { node, body } = stateCard("active", data);
    const slot = el("div", "hunter-msg-slot");
    const rows = [["Connected through", mailProviderLabel(data.provider)]];
    if (data.address) rows.unshift(["Mailbox", data.address]);
    if (data.provider !== FORWARD) {
      rows.push(
        ["Last checked", dateCell(data.last_sync_at)],
        ["Last successful check", dateCell(data.last_success_at)],
      );
    }
    body.appendChild(factList(rows));
    if (data.inbound_address) body.appendChild(forwardBox(data.inbound_address));
    if (data.last_error_code) {
      body.appendChild(
        message(
          `The last check did not finish. ${syncErrorText(data.last_error_code)} Hunter tries again on its own.`,
          "warn",
        ),
      );
    }
    const off = button("Disconnect", { variant: "danger", iconName: "times" });
    off.id = "hunter-mail-disconnect";
    off.addEventListener("click", () => disconnect(off, slot, { notice: keptGrantNotice(data) }));
    body.append(actionRow(off), slot);
    return node;
  }

  function renderError(data) {
    const { node, body } = stateCard("error", data);
    const slot = el("div", "hunter-msg-slot");
    const formHost = el("div", "hunter-mail-form-host");
    const which = data.address
      ? `${data.address} (${mailProviderLabel(data.provider)})`
      : mailProviderLabel(data.provider);
    body.appendChild(el("p", "", `Hunter lost access to ${which}. ${syncErrorText(data.last_error_code)}`));
    const buttons = [];
    if ([GMAIL, MICROSOFT, IMAP, FORWARD].includes(data.provider)) {
      body.appendChild(el("p", "hunter-hint", "Reconnect to pick up where it stopped. Mail already matched stays."));
      const again = button("Reconnect", { variant: "primary", iconName: "rotate-right" });
      again.id = "hunter-mail-reconnect";
      again.addEventListener("click", () => resume(data, again, slot, formHost));
      buttons.push(again);
    } else {
      body.appendChild(el("p", "hunter-hint", "Disconnect it, then connect again."));
    }
    const off = button("Disconnect", { variant: "danger", iconName: "times" });
    off.id = "hunter-mail-disconnect";
    off.addEventListener("click", () => disconnect(off, slot, { notice: keptGrantNotice(data) }));
    buttons.push(off);
    body.append(actionRow(...buttons), slot, formHost);
    return node;
  }

  function messagesCard(result) {
    const { node, body } = card({ title: "Recent mail", iconName: "envelope", className: "hunter-mail-list" });
    node.id = "hunter-mail-messages";
    if (!result.ok) {
      body.appendChild(message(result.message || "Could not load recent mail.", "error"));
      const retry = button("Retry", { iconName: "rotate-right" });
      retry.id = "hunter-mail-retry";
      retry.addEventListener("click", () => busy(retry, reloadMessages));
      body.appendChild(retry);
      return node;
    }
    const items = result.data?.items || [];
    if (!items.length) {
      body.appendChild(emptyState("No mail from employers yet.", "envelope"));
      return node;
    }
    const list = el("ul", "hunter-list");
    for (const item of items) {
      const subject = item.subject_redacted || "(no subject)";
      const row = el("li", "hunter-list-item");
      const text = el("div", "hunter-list-text");
      const head = el("div", "hunter-list-head");
      head.append(el("span", "hunter-list-title", subject), badge(mailClassLabel(item.message_class), "info"));
      if (!item.dkim_aligned) head.appendChild(badge("Sender not verified", "warn"));
      const meta = el("span", "hunter-hint hunter-mail-meta");
      meta.append(el("span", "", item.from_domain || "Unknown sender"), " · ", dateCell(item.received_at));
      text.append(head, meta);
      if (item.excerpt_redacted) text.appendChild(el("span", "hunter-hint", item.excerpt_redacted));
      row.appendChild(text);
      if (item.application_id && ctx.openApplication) {
        const open = button("View job", { iconName: "chevron-right", label: `View job for "${subject}"` });
        open.classList.add("hunter-mail-open");
        open.addEventListener("click", () => ctx.openApplication(item.application_id));
        row.appendChild(open);
      }
      list.appendChild(row);
    }
    body.appendChild(list);
    return node;
  }

  async function reloadMessages() {
    const mine = seq;
    const result = await send(`${API_BASE}/hunter/mail/messages`);
    if (mine !== seq) return;
    if (isDenied(result)) {
      clear();
      ctx.onDenied?.();
      return;
    }
    const fresh = messagesCard(result);
    root.querySelector("#hunter-mail-messages")?.replaceWith(fresh);
    if (result.ok) announce("Recent mail loaded.", "info");
    else fresh.querySelector("#hunter-mail-retry")?.focus();
  }

  function render(data, messages) {
    const notice = el("div", "hunter-notice");
    notice.id = "hunter-mail-notice";
    notice.setAttribute("role", "note");
    notice.append(el("strong", "", "Privacy and access: "), el("span", "", data.operator_access_notice || ""));
    const returned = el("div", "hunter-msg-slot");
    returned.id = "hunter-mail-return";
    if (pendingOauthError) {
      showMessage(returned, pendingOauthError, "error");
      pendingOauthError = null;
    } else if (disconnectNotice) {
      showMessage(returned, disconnectNotice, "warn");
      disconnectNotice = null;
    }
    const view = mailView(data);
    const state = { none: renderNone, pending: renderPending, active: renderActive, error: renderError }[view](data);
    root.replaceChildren(notice, returned, state, messagesCard(messages));
  }

  async function load({ focus = false } = {}) {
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
    if (focus) root.querySelector("#hunter-mail-state h2")?.focus();
    return true;
  }

  function clear() {
    seq += 1;
    disconnectNotice = null;
    root.replaceChildren();
  }

  return { load, clear };
}
