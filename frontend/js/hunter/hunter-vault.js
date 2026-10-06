/**
 * The Vault tab: the logins Hunter keeps for employer portals (Workday,
 * Greenhouse and the rest), under `/hunter/vault/*`.
 *
 * - The server's `operator_access_notice` comes first, then a purpose line,
 *   then the account list, then "Add a portal account" in a <details>: nothing
 *   is stored before the user has read who can technically reach it.
 * - Reveal, export and forget need a fresh step-up, and so does saving a
 *   password the user typed (an import, or rotating to one). A 403
 *   `step_up_required` opens a <dialog> asking for the password (and the
 *   6-digit code when /auth/me says 2FA is on), posts it to
 *   `POST /hunter/step-up`, then retries the original request once.
 * - A revealed password is removed from the DOM after 30 seconds - removed,
 *   not hidden, so it is not left in the tree for anything to read later. The
 *   live region hears "shown" once and "hidden again" once; the countdown in
 *   between is visible text, stepped by setTimeout, never announced.
 * - An error from Reveal, Rotate or Forget shows on that account's row, an
 *   export error by the Export button, an add error inside the add form.
 * - A generated password is shown once, masked, with a show toggle.
 *
 * Nothing secret is written to localStorage or sessionStorage; every secret
 * lives in this module's closures and in the DOM node that shows it.
 */

import { API_BASE } from "../analytics.js";
import { el, badge, card, emptyState, failureCard, formatDate, skeleton } from "../admin-ui.js";
import {
  announce,
  busy,
  button,
  confirmFirst,
  downloadBlob,
  field,
  input,
  isDenied,
  select,
  send,
  showMessage,
} from "./hunter-api.js";
import { PORTAL_STATES, label, vendorLabel } from "./hunter-labels.js";

/** How long a revealed password stays in the page. */
export const REMASK_MS = 30_000;
const TICK_MS = 1_000;

const PURPOSE =
  "Keep the logins you create on employer job portals in one place. Passwords are encrypted, " +
  "and showing or exporting one asks for your password and authenticator code.";

/** The vendors `PortalAccountIn.vendor` accepts, labelled by hunter-labels. */
const PORTAL_VENDORS = [
  "workday",
  "greenhouse",
  "lever",
  "ashby",
  "icims",
  "taleo",
  "smartrecruiters",
  "successfactors",
  "other",
].map((key) => [key, vendorLabel(key)]);

const countdownText = (seconds) => `Hides in ${seconds} s`;

function openDialog(dialog) {
  if (typeof dialog.showModal === "function") {
    try {
      dialog.showModal();
      return;
    } catch {
      // Already open, or not connected; fall through to the attribute.
    }
  }
  dialog.setAttribute("open", "");
}

function closeDialog(dialog) {
  if (typeof dialog.close === "function" && dialog.open) dialog.close();
  else dialog.removeAttribute("open");
}

/** `ctx`: { announce, onDenied, user } - `user` is /auth/me's body. */
export function createVault(root, ctx) {
  let seq = 0;
  let dialog = null;
  const revealed = new Map(); // account id -> { node, slot, timer, ticks, drop }
  const secretHost = el("div", "hunter-secret-host");

  // --- step-up -----------------------------------------------------------------

  function stepUp() {
    const mine = seq;
    return new Promise((resolve) => {
      dialog?.remove();
      dialog = el("dialog", "hunter-dialog");
      // This call's own dialog: a later step-up or a sign-out replaces
      // `dialog`, and finishing must never close or answer for that one.
      const own = dialog;
      dialog.id = "hunter-stepup";
      dialog.setAttribute("aria-labelledby", "hunter-stepup-title");
      const form = el("form", "hunter-form");
      form.noValidate = true;
      const title = el("h2", "hunter-dialog-title", "Confirm it is you");
      title.id = "hunter-stepup-title";
      const needsCode = Boolean(ctx.user?.is_totp_enabled);
      const intro = el(
        "p",
        "hunter-hint",
        needsCode
          ? "Enter your account password and the 6-digit code from your authenticator app."
          : "Enter your account password to continue."
      );
      const password = input("password", { name: "password", required: true, autocomplete: "current-password", maxlength: 256 });
      password.id = "hunter-stepup-password";
      form.append(title, intro, field("Password", password));
      let code = null;
      if (needsCode) {
        code = input("text", {
          name: "code",
          required: true,
          inputmode: "numeric",
          pattern: "\\d{6}",
          maxlength: 6,
          autocomplete: "one-time-code",
        });
        code.id = "hunter-stepup-code";
        form.appendChild(field("6-digit code", code));
      }
      const error = el("div", "hunter-msg-slot");
      const actions = el("div", "hunter-action-row");
      const cancel = button("Cancel", { iconName: "times" });
      const confirm = button("Confirm", { variant: "primary", iconName: "lock", type: "submit" });
      actions.append(cancel, confirm);
      form.append(error, actions);
      dialog.appendChild(form);
      document.body.appendChild(dialog);

      let settled = false;
      const finish = (ok) => {
        if (settled) return;
        settled = true;
        password.value = "";
        if (code) code.value = "";
        closeDialog(own);
        own.remove();
        if (dialog === own) dialog = null;
        resolve(ok && mine === seq);
      };
      cancel.addEventListener("click", () => finish(false));
      dialog.addEventListener("cancel", (event) => {
        event.preventDefault();
        finish(false);
      });
      dialog.addEventListener("keydown", (event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          finish(false);
        }
      });
      form.addEventListener("submit", async (event) => {
        event.preventDefault();
        if (!password.value) {
          showMessage(error, "Enter your password.", "error");
          password.focus();
          return;
        }
        if (code && !/^\d{6}$/.test(code.value.trim())) {
          showMessage(error, "Enter the 6-digit code.", "error");
          code.focus();
          return;
        }
        const body = { password: password.value };
        if (code) body.code = code.value.trim();
        const result = await busy(confirm, () =>
          send(`${API_BASE}/hunter/step-up`, { method: "POST", json: body, form })
        );
        if (result.ok) {
          finish(true);
          return;
        }
        password.value = "";
        showMessage(
          error,
          // The server answers a wrong password or code with 400 - deliberately not
          // 401, which authenticatedFetch would treat as a dead session.
          [400, 401, 403].includes(result.status) ? "That password or code was not accepted." : result.message,
          "error"
        );
        password.focus();
      });
      openDialog(dialog);
      password.focus();
    });
  }

  /** Runs `request`; on a step-up refusal asks once and retries once.
   *  Resolves null if the user cancels. */
  async function withStepUp(request) {
    let result = await request();
    if (result.status === 403 && result.code === "step_up_required") {
      if (!(await stepUp())) return null;
      result = await request();
    }
    return result;
  }

  /** True when `result` needs no more handling: cancelled, denied, or an
   *  error, which is written inline into `host` (role="alert"). */
  function handled(result, host) {
    if (result === null) return true;
    if (isDenied(result)) {
      clear();
      ctx.onDenied?.();
      return true;
    }
    if (!result.ok) {
      showMessage(host, result.message, "error");
      return true;
    }
    return false;
  }

  // --- secrets in the page ---------------------------------------------------------

  /** Removes a revealed password from the page. `quiet` skips the "hidden
   *  again" announcement, for a re-render, a re-reveal or sign-out. */
  function remask(id, { quiet = false } = {}) {
    const entry = revealed.get(id);
    if (!entry) return;
    clearTimeout(entry.timer);
    entry.ticks.forEach(clearTimeout);
    entry.drop();
    entry.node.remove();
    revealed.delete(id);
    if (entry.slot.isConnected) {
      entry.slot.replaceChildren(el("span", "hunter-masked", "••••••"));
      entry.slot.removeAttribute("data-revealed");
    }
    if (!quiet) announce("Password hidden again.");
  }

  function copyButton(getText, label) {
    const copy = button("Copy", { iconName: "copy", label });
    copy.classList.add("admin-btn--sm");
    copy.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(getText());
        announce("Copied.", "ok");
      } catch {
        announce("Copy is not available here; select the text instead.", "warn");
      }
    });
    return copy;
  }

  async function reveal(account, slot, host) {
    const mine = seq;
    showMessage(host, "");
    const result = await withStepUp(() =>
      send(`${API_BASE}/hunter/vault/accounts/${account.id}/reveal`, { method: "POST" })
    );
    // Signed out or re-gated while the request was in flight: the password
    // must not be written anywhere, announced or kept for 30 s.
    if (mine !== seq) return;
    if (handled(result, host)) return;
    remask(account.id, { quiet: true });
    let secret = result.data.password;
    const seconds = Math.round(REMASK_MS / TICK_MS);
    const node = el("span", "hunter-secret");
    node.append(el("code", "hunter-secret-value", secret), copyButton(() => secret || "", "Copy the password"));
    const hide = button("Hide", { iconName: "eye-slash", label: "Hide the password" });
    hide.classList.add("admin-btn--sm");
    hide.addEventListener("click", () => remask(account.id));
    // Visible only: the live region hears the start and the end, not each second.
    const countdown = el("span", "hunter-countdown", countdownText(seconds));
    node.append(hide, countdown);
    slot.replaceChildren(node);
    slot.dataset.revealed = "true";
    const entry = {
      node,
      slot,
      // One timer removes the value at exactly REMASK_MS.
      timer: setTimeout(() => remask(account.id), REMASK_MS),
      // The countdown's steps are all timed from the reveal, not chained, so
      // they cannot drift from the timer above. The last one reads "1 s".
      ticks: Array.from({ length: seconds - 1 }, (_, index) =>
        setTimeout(() => {
          countdown.textContent = countdownText(seconds - index - 1);
        }, (index + 1) * TICK_MS)
      ),
      drop: () => {
        secret = null;
      },
    };
    revealed.set(account.id, entry);
    announce("Password shown for 30 seconds.");
  }

  /** A password the server generated, shown once, masked until asked. */
  function showOnce(password, heading) {
    let value = password;
    const box = el("div", "hunter-once");
    box.setAttribute("role", "group");
    box.setAttribute("aria-label", heading);
    const out = input("password", { readonly: "", autocomplete: "off" });
    out.value = value;
    out.id = "hunter-generated-password";
    const toggle = button("Show", { iconName: "eye", label: "Show the generated password" });
    toggle.classList.add("admin-btn--sm");
    toggle.setAttribute("aria-pressed", "false");
    toggle.addEventListener("click", () => {
      const hidden = out.type === "password";
      out.type = hidden ? "text" : "password";
      toggle.setAttribute("aria-pressed", String(hidden));
      toggle.querySelector("span").textContent = hidden ? "Hide" : "Show";
    });
    const done = button("I have saved it", { variant: "primary", iconName: "check" });
    done.addEventListener("click", () => {
      value = null;
      out.value = "";
      box.remove();
    });
    box.append(
      el("p", "hunter-subtitle", heading),
      el("p", "hunter-hint", "Set this on the portal now. It is shown once; after that it is only revealed through step-up."),
      field("Generated password", out),
      el("span", "hunter-action-row")
    );
    box.lastChild.append(toggle, copyButton(() => value || "", "Copy the generated password"), done);
    secretHost.replaceChildren(box);
    out.focus();
  }

  // --- the screens ---------------------------------------------------------------

  /** Confirm, then step-up, then the download. Cancelling either sends nothing
   *  past that point. */
  async function exportCsv(host) {
    showMessage(host, "");
    const confirmed = await confirmFirst({
      title: "Export your portal passwords?",
      body:
        "The file holds every saved portal password in plain text. Anyone who opens it can sign in " +
        "to those portals. Keep it somewhere safe and delete it when you are done.",
      confirmLabel: "Export passwords",
      destructive: true,
    });
    if (!confirmed) return;
    const mine = seq;
    const result = await withStepUp(() => send(`${API_BASE}/hunter/vault/export`, { method: "POST", as: "text" }));
    if (mine !== seq) return; // signed out meanwhile: never download the plaintext file
    if (handled(result, host)) return;
    downloadBlob(new Blob([result.data || ""], { type: "text/csv" }), "hunter-portal-accounts.csv");
    announce("Export downloaded. It holds passwords in plain text: delete it when done.", "warn");
  }

  async function forget(account, host) {
    const result = await withStepUp(() =>
      send(`${API_BASE}/hunter/vault/accounts/${account.id}`, { method: "DELETE" })
    );
    if (handled(result, host)) return;
    announce("Account forgotten.", "ok");
    await load();
  }

  function rotateForm(account, host, rowStatus) {
    const form = el("form", "hunter-form hunter-form--inline");
    form.noValidate = true;
    const mode = select([["generate", "Generate a new password"], ["import", "I changed it myself"]], "generate", {
      name: "mode",
    });
    const password = input("password", { name: "password", autocomplete: "new-password", maxlength: 256 });
    const passwordField = field("New password", password);
    passwordField.hidden = true;
    mode.addEventListener("change", () => {
      passwordField.hidden = mode.value !== "import";
    });
    const cancel = button("Cancel", { iconName: "times" });
    cancel.addEventListener("click", () => {
      showMessage(rowStatus, "");
      host.replaceChildren();
    });
    const save = button("Rotate", { variant: "primary", iconName: "rotate-right", type: "submit" });
    form.append(field("Rotate", mode), passwordField, save, cancel);
    async function submitRotate() {
      showMessage(rowStatus, "");
      const body = { mode: mode.value };
      if (mode.value === "import") {
        if (!password.value) {
          showMessage(rowStatus, "Enter the new password.", "error");
          password.focus();
          return;
        }
        body.password = password.value;
      }
      const result = await withStepUp(() =>
        send(`${API_BASE}/hunter/vault/accounts/${account.id}/rotate`, { method: "POST", json: body, form })
      );
      password.value = "";
      if (handled(result, rowStatus)) return;
      host.replaceChildren();
      await load();
      if (result.data?.generated_password) showOnce(result.data.generated_password, "New password");
      announce("Password rotated.", "ok");
    }
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      void busy(save, submitRotate);
    });
    host.replaceChildren(form);
    mode.focus();
  }

  function addForm() {
    const details = el("details", "hunter-details hunter-vault-add-details");
    details.appendChild(el("summary", "", "Add a portal account"));
    const form = el("form", "hunter-form hunter-grid");
    form.noValidate = true;
    form.id = "hunter-vault-add";
    const mode = select([["import", "I have a password"], ["generate", "Generate one for me"]], "import", { name: "mode" });
    const vendor = select(PORTAL_VENDORS, "workday", { name: "vendor" });
    const loginUrl = input("url", { name: "login_url", required: true, autocomplete: "off", placeholder: "Portal sign-in address" });
    const email = input("email", { name: "login_email", required: true, autocomplete: "off" });
    const username = input("text", { name: "username", autocomplete: "off", maxlength: 255 });
    const company = input("text", { name: "company_name", autocomplete: "off", maxlength: 200 });
    const password = input("password", { name: "password", autocomplete: "new-password", maxlength: 256 });
    const passwordField = field("Password", password);
    mode.addEventListener("change", () => {
      passwordField.hidden = mode.value !== "import";
    });
    const addStatus = el("div", "hunter-msg-slot hunter-vault-add-msg");
    const save = button("Save account", { variant: "primary", iconName: "lock", type: "submit" });
    form.append(
      field("How", mode),
      field("Portal", vendor),
      field("Sign-in address", loginUrl, { hint: "Must be https." }),
      field("Sign-in email", email),
      field("Username (if different)", username),
      field("Company", company),
      passwordField,
      addStatus,
      save
    );
    async function submitAdd() {
      showMessage(addStatus, "");
      let url = null;
      try {
        url = new URL(loginUrl.value.trim());
      } catch {
        url = null;
      }
      if (!url || url.protocol !== "https:") {
        showMessage(addStatus, "The sign-in address must be a full https link.", "error");
        loginUrl.focus();
        return;
      }
      if (!email.value.trim()) {
        showMessage(addStatus, "Enter the sign-in email.", "error");
        email.focus();
        return;
      }
      const body = { mode: mode.value, vendor: vendor.value, login_url: url.href, login_email: email.value.trim() };
      if (username.value.trim()) body.username = username.value.trim();
      if (company.value.trim()) body.company_name = company.value.trim();
      if (mode.value === "import") {
        if (!password.value) {
          showMessage(addStatus, "Enter the portal password, or choose to generate one.", "error");
          password.focus();
          return;
        }
        body.password = password.value;
      }
      const result = await withStepUp(() =>
        send(`${API_BASE}/hunter/vault/accounts`, { method: "POST", json: body, form })
      );
      password.value = "";
      if (handled(result, addStatus)) return;
      form.reset();
      passwordField.hidden = false;
      await load();
      if (result.data?.generated_password) showOnce(result.data.generated_password, "Generated password");
      announce("Portal account saved.", "ok");
    }
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      void busy(save, submitAdd);
    });
    details.appendChild(form);
    return details;
  }

  function accountRow(account) {
    const row = el("li", "hunter-list-item hunter-account");
    row.dataset.id = account.id;
    const text = el("div", "hunter-list-text");
    const vendor = vendorLabel(account.vendor);
    const title = el("span", "hunter-list-title", account.company_name || account.tenant_host || vendor);
    title.appendChild(badge(vendor, "info"));
    const state = PORTAL_STATES[account.state];
    if (account.state) title.appendChild(badge(label(PORTAL_STATES, account.state), state?.tone || "muted"));
    if (account.rotation_recommended) title.appendChild(badge("Rotate recommended", "warn"));
    const meta = el("span", "hunter-account-meta");
    if (account.tenant_host) meta.appendChild(el("span", "hunter-account-host", account.tenant_host));
    meta.appendChild(
      el("span", "", account.username ? `${account.login_email} · ${account.username}` : account.login_email)
    );
    meta.appendChild(
      el(
        "span",
        "",
        account.last_login_at
          ? `Last login ${formatDate(account.last_login_at, { time: false })}`
          : "No login recorded"
      )
    );
    text.append(title, meta);
    const slot = el("span", "hunter-secret-slot");
    slot.appendChild(el("span", "hunter-masked", account.has_password ? "••••••" : "No password stored"));
    text.appendChild(slot);
    const rowStatus = el("div", "hunter-msg-slot hunter-account-msg");
    const actions = el("div", "hunter-action-row");
    const name = account.company_name || account.login_email;
    if (account.has_password) {
      const show = button("Reveal", { iconName: "eye", label: `Reveal the password for ${name}` });
      show.classList.add("admin-btn--sm", "hunter-reveal");
      show.addEventListener("click", () => busy(show, () => reveal(account, slot, rowStatus)));
      actions.appendChild(show);
    }
    const rotateHost = el("div", "hunter-rotate-host");
    const rotate = button("Rotate", { iconName: "rotate-right", label: `Rotate the password for ${name}` });
    rotate.classList.add("admin-btn--sm");
    rotate.addEventListener("click", () => rotateForm(account, rotateHost, rowStatus));
    const del = button("Forget", { variant: "danger", iconName: "trash-can", label: `Forget ${name}` });
    del.addEventListener("click", () =>
      busy(del, async () => {
        showMessage(rowStatus, "");
        const confirmed = await confirmFirst({
          title: `Forget ${name}?`,
          body: "Hunter deletes this portal account and its stored password. The account on the employer's site is not touched.",
          confirmLabel: "Forget account",
        });
        if (confirmed) await forget(account, rowStatus);
      })
    );
    del.classList.add("admin-btn--sm");
    actions.append(rotate, del);
    row.append(text, actions, rowStatus, rotateHost);
    return row;
  }

  function render(data) {
    for (const id of [...revealed.keys()]) remask(id, { quiet: true });
    const notice = el("div", "hunter-notice");
    notice.id = "hunter-vault-notice";
    notice.setAttribute("role", "note");
    notice.append(el("strong", "", "Who can see these: "), el("span", "", data.operator_access_notice));
    const purpose = el("p", "hunter-hint hunter-vault-purpose", PURPOSE);

    const live = data.items.filter((account) => !account.purged_at);
    const { node, body } = card({ title: "Portal accounts", iconName: "key", meta: String(live.length) });
    if (!live.length) body.appendChild(emptyState("No portal accounts saved.", "key"));
    else {
      const list = el("ul", "hunter-list hunter-vault-list");
      for (const account of live) list.appendChild(accountRow(account));
      body.appendChild(list);
    }
    const exportRow = el("div", "hunter-action-row");
    const exportStatus = el("div", "hunter-msg-slot");
    const exportBtn = button("Export CSV", { iconName: "download" });
    exportBtn.addEventListener("click", () => busy(exportBtn, () => exportCsv(exportStatus)));
    exportRow.appendChild(exportBtn);
    body.append(exportRow, exportStatus);
    root.replaceChildren(notice, purpose, secretHost, node, addForm());
  }

  async function load() {
    const mine = ++seq;
    if (!root.childNodes.length) root.replaceChildren(skeleton(3));
    const result = await send(`${API_BASE}/hunter/vault/accounts`);
    if (mine !== seq) return false;
    if (isDenied(result)) {
      clear();
      ctx.onDenied?.();
      return false;
    }
    if (!result.ok) {
      root.replaceChildren(failureCard("Portal accounts", "key", () => load()));
      return false;
    }
    render({ items: result.data?.items || [], operator_access_notice: result.data?.operator_access_notice || "" });
    return true;
  }

  function clear() {
    seq += 1;
    for (const id of [...revealed.keys()]) remask(id, { quiet: true });
    if (dialog) {
      closeDialog(dialog);
      dialog.remove();
      dialog = null;
    }
    secretHost.replaceChildren();
    root.replaceChildren();
  }

  return { load, clear };
}
