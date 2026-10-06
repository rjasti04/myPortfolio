/**
 * The Vault tab: the logins Hunter keeps for employer portals (Workday,
 * Greenhouse and the rest), under `/hunter/vault/*`.
 *
 * - The server's `operator_access_notice` is shown above the add form, so
 *   nothing is stored before the user has read who can technically reach it.
 * - Reveal, export and forget need a fresh step-up, and so does saving a
 *   password the user typed (an import, or rotating to one). A 403
 *   `step_up_required` opens a <dialog> asking for the password (and the
 *   6-digit code when /auth/me says 2FA is on), posts it to
 *   `POST /hunter/step-up`, then retries the original request once.
 * - A revealed password is removed from the DOM after 30 seconds - removed,
 *   not hidden, so it is not left in the tree for anything to read later.
 * - A generated password is shown once, masked, with a show toggle.
 *
 * Nothing secret is written to localStorage or sessionStorage; every secret
 * lives in this module's closures and in the DOM node that shows it.
 */

import { API_BASE } from "../analytics.js";
import { el, badge, card, emptyState, failureCard, skeleton } from "../admin-ui.js";
import { confirmAction } from "../confirm-dialog.js";
import {
  armedButton,
  button,
  downloadBlob,
  field,
  humanize,
  input,
  isDenied,
  select,
  send,
  showMessage,
} from "./hunter-api.js";
import { vendorLabel } from "./hunter-labels.js";

/** How long a revealed password stays in the page. */
export const REMASK_MS = 30_000;

const VENDORS = [
  ["workday", "Workday"],
  ["greenhouse", "Greenhouse"],
  ["lever", "Lever"],
  ["ashby", "Ashby"],
  ["icims", "iCIMS"],
  ["taleo", "Taleo"],
  ["smartrecruiters", "SmartRecruiters"],
  ["successfactors", "SuccessFactors"],
  ["other", "Other"],
];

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
  const revealed = new Map(); // account id -> { node, slot, timer }
  const status = el("div", "hunter-msg-slot");
  const secretHost = el("div", "hunter-secret-host");

  // --- step-up -----------------------------------------------------------------

  function stepUp() {
    return new Promise((resolve) => {
      dialog?.remove();
      dialog = el("dialog", "hunter-dialog");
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
        closeDialog(dialog);
        dialog.remove();
        dialog = null;
        resolve(ok);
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
        confirm.disabled = true;
        const result = await send(`${API_BASE}/hunter/step-up`, { method: "POST", json: body });
        confirm.disabled = false;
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

  function handled(result) {
    if (result === null) return true;
    if (isDenied(result)) {
      clear();
      ctx.onDenied?.();
      return true;
    }
    if (!result.ok) {
      showMessage(status, result.message, "error");
      return true;
    }
    return false;
  }

  // --- secrets in the page ---------------------------------------------------------

  function remask(id) {
    const entry = revealed.get(id);
    if (!entry) return;
    clearTimeout(entry.timer);
    entry.node.remove();
    revealed.delete(id);
    if (entry.slot.isConnected) {
      entry.slot.replaceChildren(el("span", "hunter-masked", "••••••"));
      entry.slot.removeAttribute("data-revealed");
    }
  }

  function copyButton(getText, label) {
    const copy = button("Copy", { iconName: "copy", label });
    copy.classList.add("admin-btn--sm");
    copy.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(getText());
        ctx.announce?.("Copied.", "ok");
      } catch {
        ctx.announce?.("Copy is not available here; select the text instead.", "warn");
      }
    });
    return copy;
  }

  async function reveal(account, slot) {
    const result = await withStepUp(() =>
      send(`${API_BASE}/hunter/vault/accounts/${account.id}/reveal`, { method: "POST" })
    );
    if (handled(result)) return;
    remask(account.id);
    let secret = result.data.password;
    const node = el("span", "hunter-secret");
    node.append(el("code", "hunter-secret-value", secret), copyButton(() => secret, "Copy the password"));
    const hide = button("Hide", { iconName: "eye-slash", label: "Hide the password" });
    hide.classList.add("admin-btn--sm");
    hide.addEventListener("click", () => remask(account.id));
    node.appendChild(hide);
    slot.replaceChildren(node);
    slot.dataset.revealed = "true";
    const timer = setTimeout(() => {
      secret = null;
      remask(account.id);
    }, REMASK_MS);
    revealed.set(account.id, { node, slot, timer });
    ctx.announce?.("Password shown for 30 seconds.", "info");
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

  async function exportCsv() {
    const confirmed = await confirmAction({
      title: "Export decrypted credentials?",
      body: "This downloads a plaintext CSV file of your saved portal credentials. Keep this file secure and delete it when done.",
      confirmLabel: "Export plaintext",
      destructive: true,
    });
    if (!confirmed) return;
    const result = await withStepUp(() => send(`${API_BASE}/hunter/vault/export`, { method: "POST", as: "text" }));
    if (handled(result)) return;
    downloadBlob(new Blob([result.data || ""], { type: "text/csv" }), "hunter-portal-accounts.csv");
    ctx.announce?.("Export downloaded. It holds passwords in plain text: delete it when done.", "warn");
  }

  async function forget(account) {
    const result = await withStepUp(() =>
      send(`${API_BASE}/hunter/vault/accounts/${account.id}`, { method: "DELETE" })
    );
    if (handled(result)) return;
    ctx.announce?.("Account forgotten.", "ok");
    await load();
  }

  function rotateForm(account, host) {
    const form = el("form", "hunter-form hunter-form--inline");
    form.noValidate = true;
    const mode = select([["generate", "Generate a new password"], ["import", "I changed it myself"]], "generate");
    const password = input("password", { autocomplete: "new-password", maxlength: 256 });
    const passwordField = field("New password", password);
    passwordField.hidden = true;
    mode.addEventListener("change", () => {
      passwordField.hidden = mode.value !== "import";
    });
    const cancel = button("Cancel", { iconName: "times" });
    cancel.addEventListener("click", () => host.replaceChildren());
    form.append(field("Rotate", mode), passwordField, button("Rotate", { variant: "primary", iconName: "rotate-right", type: "submit" }), cancel);
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const body = { mode: mode.value };
      if (mode.value === "import") {
        if (!password.value) {
          showMessage(status, "Enter the new password.", "error");
          password.focus();
          return;
        }
        body.password = password.value;
      }
      const result = await withStepUp(() =>
        send(`${API_BASE}/hunter/vault/accounts/${account.id}/rotate`, { method: "POST", json: body })
      );
      password.value = "";
      if (handled(result)) return;
      host.replaceChildren();
      await load();
      if (result.data?.generated_password) showOnce(result.data.generated_password, "New password");
      ctx.announce?.("Password rotated.", "ok");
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
    const vendor = select(VENDORS, "workday", { name: "vendor" });
    const loginUrl = input("url", { name: "login_url", required: true, autocomplete: "off", placeholder: "Portal sign-in address" });
    const email = input("email", { name: "login_email", required: true, autocomplete: "off" });
    const username = input("text", { name: "username", autocomplete: "off", maxlength: 255 });
    const company = input("text", { name: "company_name", autocomplete: "off", maxlength: 200 });
    const password = input("password", { name: "password", autocomplete: "new-password", maxlength: 256 });
    const passwordField = field("Password", password);
    mode.addEventListener("change", () => {
      passwordField.hidden = mode.value !== "import";
    });
    form.append(
      field("How", mode),
      field("Portal", vendor),
      field("Sign-in address", loginUrl, { hint: "Must be https." }),
      field("Sign-in email", email),
      field("Username (if different)", username),
      field("Company", company),
      passwordField,
      button("Save account", { variant: "primary", iconName: "lock", type: "submit" })
    );
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      let url = null;
      try {
        url = new URL(loginUrl.value.trim());
      } catch {
        url = null;
      }
      if (!url || url.protocol !== "https:") {
        showMessage(status, "The sign-in address must be a full https link.", "error");
        loginUrl.focus();
        return;
      }
      if (!email.value.trim()) {
        showMessage(status, "Enter the sign-in email.", "error");
        email.focus();
        return;
      }
      const body = { mode: mode.value, vendor: vendor.value, login_url: url.href, login_email: email.value.trim() };
      if (username.value.trim()) body.username = username.value.trim();
      if (company.value.trim()) body.company_name = company.value.trim();
      if (mode.value === "import") {
        if (!password.value) {
          showMessage(status, "Enter the portal password, or choose to generate one.", "error");
          password.focus();
          return;
        }
        body.password = password.value;
      }
      const result = await withStepUp(() => send(`${API_BASE}/hunter/vault/accounts`, { method: "POST", json: body }));
      password.value = "";
      if (handled(result)) return;
      form.reset();
      passwordField.hidden = false;
      await load();
      if (result.data?.generated_password) showOnce(result.data.generated_password, "Generated password");
      ctx.announce?.("Portal account saved.", "ok");
    });
    details.appendChild(form);
    return details;
  }

  function accountRow(account) {
    const row = el("li", "hunter-list-item hunter-account");
    row.dataset.id = account.id;
    const text = el("div", "hunter-list-text");
    const title = el("span", "hunter-list-title", account.company_name || account.tenant_host || vendorLabel(account.vendor));
    title.appendChild(badge(vendorLabel(account.vendor), "info"));
    if (account.rotation_recommended) title.appendChild(badge("Rotate soon", "warn"));
    if (account.state && account.state !== "active") title.appendChild(badge(humanize(account.state), "muted"));
    text.append(title, el("span", "hunter-hint", account.username ? `${account.login_email} · ${account.username}` : account.login_email));
    const slot = el("span", "hunter-secret-slot");
    slot.appendChild(el("span", "hunter-masked", account.has_password ? "••••••" : "No password stored"));
    text.appendChild(slot);
    const rowStatus = el("div", "hunter-msg-slot");
    const actions = el("div", "hunter-action-row");
    const name = account.company_name || account.login_email;
    if (account.has_password) {
      const show = button("Reveal", { iconName: "eye", label: `Reveal the password for ${name}` });
      show.classList.add("admin-btn--sm", "hunter-reveal");
      show.addEventListener("click", () => reveal(account, slot));
      actions.appendChild(show);
    }
    const rotateHost = el("div", "hunter-rotate-host");
    const rotate = button("Rotate", { iconName: "rotate-right", label: `Rotate the password for ${name}` });
    rotate.classList.add("admin-btn--sm");
    rotate.addEventListener("click", () => rotateForm(account, rotateHost));
    const del = armedButton("Forget", "Confirm forget", () => forget(account), { label: `Forget ${name}` });
    del.classList.add("admin-btn--sm");
    actions.append(rotate, del);
    row.append(text, actions, rowStatus, rotateHost);
    return row;
  }

  function render(data) {
    for (const id of [...revealed.keys()]) remask(id);
    const notice = el("div", "hunter-notice");
    notice.id = "hunter-vault-notice";
    notice.setAttribute("role", "note");
    notice.append(el("strong", "", "Who can see these: "), el("span", "", data.operator_access_notice));

    const { node, body } = card({ title: "Portal accounts", iconName: "key", meta: String(data.items.length) });
    const exportBtn = button("Export CSV", { iconName: "download" });
    exportBtn.addEventListener("click", exportCsv);
    body.appendChild(exportBtn);
    const live = data.items.filter((account) => !account.purged_at);
    if (!live.length) body.appendChild(emptyState("No portal accounts saved.", "key"));
    else {
      const list = el("ul", "hunter-list");
      for (const account of live) list.appendChild(accountRow(account));
      body.appendChild(list);
    }
    root.replaceChildren(notice, status, secretHost, node, addForm());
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
    for (const id of [...revealed.keys()]) remask(id);
    if (dialog) {
      closeDialog(dialog);
      dialog.remove();
      dialog = null;
    }
    secretHost.replaceChildren();
    showMessage(status, "");
    root.replaceChildren();
  }

  return { load, clear };
}
