/**
 * The admin page's Users tab: every registered account, what each may see,
 * and a side panel where the admin changes it (ADR-037).
 *
 * The table shows each account's access as one chip per held permission. The
 * account cell is a button that opens the panel: the account's details and an
 * "Access" fieldset of five switches, one per permission. A save sends the
 * whole set (`PUT /admin/users/{id}/permissions`); an empty set revokes
 * superuser, the first permission grants it.
 *
 * Admin only. The server enforces it (`require_admin`) and refuses, with a
 * 409, to change the configured admin or to grant anything to an account that
 * is unverified, inactive or deleted. The disabled switches here only say so
 * in advance.
 *
 * At 1024px and below the panel is a full-screen sheet: modal, with a scrim,
 * the page behind it inert (js/modal.js's layer stack) and the scroll locked.
 * Above that it is a card beside the table, and the table stays usable.
 */

import { API_BASE } from "./analytics.js";
import { authenticatedFetch } from "./auth.js";
import { adminSheetViewport } from "./config.js";
import { confirmAction } from "./confirm-dialog.js";
import { lockBodyScroll, pushLayer, removeLayer, unlockBodyScroll } from "./modal.js";
import { PERMISSIONS, PERMISSION_INFO, permissionsOf } from "./permissions.js";
import { showToast } from "./utils.js";
import {
  badge,
  card,
  dataTable,
  el,
  emptyState,
  failureCard,
  formatDate,
  formatNumber,
  icon,
  pager,
  searchField,
  selectField,
  skeleton,
  timeCell,
} from "./admin-ui.js";

const PAGE_SIZE = 50;
const PANEL_ID = "admin-user-panel";
const ROLE_OPTIONS = [
  ["", "All roles"],
  ["admin", "Admin"],
  ["superuser", "Superuser"],
  ["user", "User"],
];
const STATUS_OPTIONS = [
  ["", "Any status"],
  ["active", "Active"],
  ["unverified", "Unverified"],
  ["locked", "Locked"],
  ["inactive", "Inactive"],
  ["deleted", "Deleted"],
];
const PERMISSION_OPTIONS = [["", "Any access"], ...PERMISSIONS.map((key) => [key, PERMISSION_INFO[key].label])];
const ROLE_BADGES = {
  admin: ["Admin", "admin", "crown"],
  superuser: ["Superuser", "superuser", "shield-halved"],
  user: ["User", "user", null],
};
const STATUS_BADGES = {
  active: ["Active", "ok"],
  unverified: ["Unverified", "warn"],
  locked: ["Locked", "danger"],
  inactive: ["Inactive", "muted"],
  deleted: ["Deleted", "danger"],
};
// Why nothing can be granted, in the words the server's 409 would use.
const BLOCKED = {
  deleted: "Deleted accounts can't be granted access",
  inactive: "Inactive accounts can't be granted access",
  unverified: "The address must be verified first",
};
const COLUMNS = [
  { key: "account", label: "Account", className: "admin-cell-account" },
  { key: "role", label: "Role" },
  { key: "access", label: "Access", className: "admin-cell-access" },
  { key: "status", label: "Status" },
  { key: "security", label: "2FA" },
  { key: "last", label: "Last sign-in" },
];

const labelsOf = (keys) => keys.map((key) => PERMISSION_INFO[key].label).join(", ");
const sameSet = (a, b) => a.length === b.length && a.every((key) => b.includes(key));

export function createUsers(root, { onDenied = () => {} } = {}) {
  let search = "";
  let role = "";
  let status = "";
  let permission = "";
  let offset = 0;
  let loadSeq = 0;
  let resultsHost = null;
  let layout = null;
  let drawerHost = null;
  // The panel's account, the set the server last confirmed, and the edits.
  let selected = null;
  let saved = [];
  let draft = [];
  let sheet = false;
  let saving = false;

  function restoreRefresh() {
    const refreshBtn = document.getElementById("admin-refresh");
    const controls = document.getElementById("admin-controls") || document.querySelector(".admin-controls");
    if (refreshBtn && controls && root.contains(refreshBtn)) {
      controls.appendChild(refreshBtn);
    }
  }

  function clear() {
    closePanel({ restoreFocus: false });
    restoreRefresh();
    loadSeq += 1;
    root.replaceChildren();
    resultsHost = null;
    layout = null;
    drawerHost = null;
    search = "";
    role = "";
    status = "";
    permission = "";
    offset = 0;
  }

  function denied() {
    clear();
    onDenied();
  }

  function build() {
    restoreRefresh();
    root.replaceChildren();
    const toolbar = el("div", "admin-toolbar");
    const restart = () => {
      offset = 0;
      fetchPage();
    };
    const searchForm = searchField({
      id: "admin-users-search",
      label: "Search email or username",
      placeholder: "Email or username",
      value: search,
      onSubmit: (value) => {
        search = value;
        restart();
      },
    });
    const refreshBtn = document.getElementById("admin-refresh");
    const filter = (id, label, options, value, set) =>
      selectField({
        id,
        label,
        options,
        value,
        onChange: (next) => {
          set(next);
          restart();
        },
      });
    toolbar.append(
      searchForm,
      ...(refreshBtn ? [refreshBtn] : []),
      filter("admin-users-role", "Role", ROLE_OPTIONS, role, (next) => {
        role = next;
      }),
      filter("admin-users-status", "Status", STATUS_OPTIONS, status, (next) => {
        status = next;
      }),
      filter("admin-users-permission", "Access", PERMISSION_OPTIONS, permission, (next) => {
        permission = next;
      }),
    );
    root.appendChild(toolbar);
    layout = el("div", "admin-users-layout");
    resultsHost = el("div", "admin-results");
    resultsHost.setAttribute("aria-live", "polite");
    drawerHost = el("div", "admin-drawer-host");
    drawerHost.hidden = true;
    layout.append(resultsHost, drawerHost);
    root.appendChild(layout);
  }

  function url() {
    const params = new URLSearchParams({ offset: String(offset), limit: String(PAGE_SIZE) });
    if (search) params.set("search", search);
    if (role) params.set("role", role);
    if (status) params.set("status", status);
    if (permission) params.set("permission", permission);
    return `${API_BASE}/admin/users?${params}`;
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
    // A change of access can empty the page being shown: on the last page of
    // a filtered list, the only matching row stops matching. The server then
    // answers with no items and a total at or below the offset, and with no
    // items there is no pager to step back with, so go to the last real page.
    const total = Number(result.data?.total) || 0;
    if (result.data && !result.data.items?.length && offset > 0 && total > 0 && offset >= total) {
      offset = Math.floor((total - 1) / PAGE_SIZE) * PAGE_SIZE;
      return fetchPage();
    }
    paint(result);
    return true;
  }

  // --- Table cells ----------------------------------------------------------

  const accountButtons = () => [...(resultsHost?.querySelectorAll("button[data-user-id]") || [])];
  const buttonFor = (id) => accountButtons().find((button) => button.dataset.userId === String(id));

  function accountCell(user) {
    // The whole cell opens the panel: a button, so it is one tab stop with a
    // name (the account's own text) and says whether its panel is open.
    const button = el("button", "admin-account admin-account-btn");
    button.type = "button";
    button.dataset.userId = user.id;
    button.setAttribute("aria-controls", PANEL_ID);
    button.setAttribute("aria-expanded", String(Boolean(selected && String(selected.id) === String(user.id))));
    const avatar = el("span", "admin-avatar", (user.username || user.email || "?").charAt(0).toUpperCase());
    avatar.setAttribute("aria-hidden", "true");
    const text = el("span", "admin-stack");
    text.appendChild(el("span", "admin-account-name", user.username || "No display name"));
    // One line with an ellipsis (admin.css); the full address stays on hover.
    const email = el("span", "admin-account-email", user.email);
    if (user.email) email.title = user.email;
    text.appendChild(email);
    button.append(avatar, text);
    button.addEventListener("click", () => {
      if (selected && String(selected.id) === String(user.id)) requestClose();
      else openPanel(user, button);
    });
    return button;
  }

  function roleCell(user) {
    const [label, variant, glyph] = ROLE_BADGES[user.role] || ROLE_BADGES.user;
    return badge(label, variant, glyph);
  }

  /** One chip per held permission, each named for assistive tech; the admin
   *  reads "All access" and a plain user "None". */
  function accessCell(user) {
    if (user.role === "admin") return badge("All access", "admin", "crown");
    const held = permissionsOf(user);
    if (!held.length) {
      const none = el("span", "admin-muted", "None");
      return none;
    }
    const list = el("ul", "admin-perm-chips");
    list.setAttribute("aria-label", `Access: ${labelsOf(held)}`);
    for (const key of held) {
      const { label, glyph, sensitive } = PERMISSION_INFO[key];
      const chip = el("li", `admin-perm-chip${sensitive ? " admin-perm-chip--sensitive" : ""}`);
      chip.title = label;
      chip.dataset.permission = key;
      chip.append(icon(glyph), el("span", "sr-only", label));
      list.appendChild(chip);
    }
    return list;
  }

  function statusCell(user) {
    const [label, variant] = STATUS_BADGES[user.status] || STATUS_BADGES.active;
    const wrap = el("div", "admin-stack");
    wrap.appendChild(badge(label, variant));
    if (user.status === "locked" && user.locked_until) {
      wrap.appendChild(
        el("span", "admin-muted admin-small", `until ${formatDate(user.locked_until, { short: true })}`),
      );
    }
    if (user.status === "deleted" && user.deleted_at) {
      wrap.appendChild(el("span", "admin-muted admin-small", `on ${formatDate(user.deleted_at, { time: false })}`));
    }
    return wrap;
  }

  // --- The side panel -------------------------------------------------------

  const isOpen = () => Boolean(selected) && Boolean(drawerHost) && !drawerHost.hidden;
  const dirty = () => isOpen() && !sameSet(saved, draft);
  const canonical = (keys) => PERMISSIONS.filter((key) => keys.includes(key));
  const who = (user) => (user.username ? `${user.username} (${user.email})` : user.email);

  /** Admin: fixed. A blocked non-superuser: nothing grantable. A blocked
   *  superuser: may only lose every area at once, because the server refuses
   *  any non-empty set for an unverified, inactive or deleted account (R11).
   *  Anyone else: editable. */
  function panelMode(user) {
    if (user.role === "admin") return { kind: "admin", reason: "Set by ADMIN_EMAIL" };
    const reason = BLOCKED[user.status] || null;
    if (!reason) return { kind: "editable", reason: null };
    return permissionsOf(user).length
      ? { kind: "revoke-only", reason: `${reason}. Their access can only be revoked in full.` }
      : { kind: "blocked", reason };
  }

  function saveLabel(next = draft) {
    if (!saved.length && next.length) return "Make superuser";
    if (saved.length && !next.length) return "Revoke superuser";
    return "Save access";
  }

  function setSheet(next) {
    if (next === sheet || !drawerHost) return;
    sheet = next;
    const panel = drawerHost.querySelector(".admin-drawer");
    drawerHost.classList.toggle("is-sheet", sheet);
    if (sheet) {
      panel?.setAttribute("aria-modal", "true");
      pushLayer(drawerHost, { trap: panel || drawerHost, onEscape: () => requestClose() });
      lockBodyScroll();
    } else {
      panel?.removeAttribute("aria-modal");
      removeLayer(drawerHost);
      unlockBodyScroll();
    }
  }

  function syncSheet() {
    if (isOpen()) setSheet(Boolean(adminSheetViewport?.matches));
  }
  adminSheetViewport?.addEventListener?.("change", syncSheet);

  function detailsList(user) {
    const list = el("dl", "admin-facts");
    const row = (term, value) => {
      list.append(el("dt", "", term));
      const dd = el("dd");
      if (value && typeof value === "object" && value.nodeType) dd.appendChild(value);
      else dd.textContent = value ?? "—";
      list.appendChild(dd);
    };
    row("Role", roleCell(user));
    row("Status", statusCell(user));
    if (user.role === "superuser" && user.superuser_granted_at) {
      row("Superuser since", formatDate(user.superuser_granted_at, { time: false }));
    }
    row("2FA", user.is_totp_enabled ? badge("On", "ok", "shield-halved") : badge("Off", "muted"));
    row("Signed-in devices", formatNumber(Number(user.live_sessions) || 0));
    row("Joined", formatDate(user.created_at, { time: false }));
    row("Last sign-in", user.last_login ? timeCell(user.last_login) : "Never");
    return list;
  }

  function renderPanel() {
    const user = selected;
    const mode = panelMode(user);
    const panel = el("section", "admin-drawer");
    panel.id = PANEL_ID;
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-labelledby", `${PANEL_ID}-title`);
    if (sheet) panel.setAttribute("aria-modal", "true");

    const head = el("div", "admin-drawer-head");
    const titles = el("div", "admin-stack");
    const title = el("h2", "admin-drawer-title", user.username || user.email);
    title.id = `${PANEL_ID}-title`;
    title.tabIndex = -1;
    titles.appendChild(title);
    if (user.username) titles.appendChild(el("p", "admin-drawer-sub", user.email));
    const close = el("button", "admin-btn admin-btn--quiet admin-btn--icon admin-drawer-close");
    close.type = "button";
    close.setAttribute("aria-label", "Close account panel");
    close.title = "Close";
    close.appendChild(icon("times"));
    close.addEventListener("click", () => requestClose());
    head.append(titles, close);

    const access = el("fieldset", "admin-access");
    const legend = el("legend", "admin-access-legend", "Access");
    access.appendChild(legend);
    if (mode.reason) {
      const note = el("p", "admin-access-note", mode.reason);
      note.id = `${PANEL_ID}-note`;
      access.appendChild(note);
      access.setAttribute("aria-describedby", note.id);
    }
    for (const key of PERMISSIONS) {
      const info = PERMISSION_INFO[key];
      const id = `${PANEL_ID}-${key}`;
      const label = el("label", `admin-switch${info.sensitive ? " admin-switch--sensitive" : ""}`);
      label.htmlFor = id;
      const input = el("input", "admin-switch-input");
      input.type = "checkbox";
      input.id = id;
      input.name = key;
      input.setAttribute("role", "switch");
      input.checked = mode.kind === "admin" || draft.includes(key);
      input.disabled = mode.kind !== "editable";
      const text = el("span", "admin-switch-text");
      const name = el("span", "admin-switch-name");
      name.append(icon(info.glyph), el("span", "", info.label));
      const desc = el("span", "admin-switch-desc", info.description);
      desc.id = `${id}-desc`;
      input.setAttribute("aria-describedby", desc.id);
      text.append(name, desc);
      label.append(input, text);
      input.addEventListener("change", () => {
        draft = canonical(input.checked ? [...draft, key] : draft.filter((item) => item !== key));
        syncSave();
      });
      access.appendChild(label);
    }

    const actions = el("div", "admin-drawer-actions");
    if (mode.kind !== "admin" && mode.kind !== "blocked") {
      const save = el("button", "admin-btn admin-btn--primary admin-drawer-save");
      save.type = "button";
      save.addEventListener("click", () => saveAccess(mode.kind === "revoke-only" ? [] : draft));
      actions.appendChild(save);
    }
    panel.append(head, detailsList(user), access, actions);
    panel.addEventListener("keydown", (event) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      requestClose();
    });

    const scrim = el("div", "admin-drawer-scrim");
    scrim.addEventListener("click", () => requestClose());
    drawerHost.replaceChildren(scrim, panel);
    syncSave();
    return title;
  }

  function syncSave() {
    const save = drawerHost?.querySelector(".admin-drawer-save");
    if (!save) return;
    const revokeOnly = Boolean(selected) && panelMode(selected).kind === "revoke-only";
    const text = revokeOnly ? "Revoke superuser" : saveLabel();
    save.replaceChildren(icon(text === "Revoke superuser" ? "user" : "check"), el("span", "", text));
    save.classList.toggle("admin-btn--primary", text !== "Revoke superuser");
    save.classList.toggle("admin-btn--danger", text === "Revoke superuser");
    save.disabled = saving || (!revokeOnly && sameSet(saved, draft));
  }

  function syncExpanded() {
    for (const button of accountButtons()) {
      button.setAttribute("aria-expanded", String(Boolean(isOpen() && String(selected.id) === button.dataset.userId)));
    }
  }

  async function openPanel(user, opener) {
    if (dirty() && !(await confirmDiscard())) return;
    closePanel({ restoreFocus: false });
    if (!drawerHost) return;
    selected = user;
    saved = permissionsOf(user).filter(() => user.role !== "admin");
    draft = [...saved];
    drawerHost.hidden = false;
    layout?.classList.add("has-drawer");
    setSheet(Boolean(adminSheetViewport?.matches));
    renderPanel().focus();
    syncExpanded();
    opener?.setAttribute("aria-expanded", "true");
  }

  function closePanel({ restoreFocus = true } = {}) {
    if (!selected) return;
    const id = selected.id;
    setSheet(false);
    selected = null;
    saved = [];
    draft = [];
    if (drawerHost) {
      drawerHost.hidden = true;
      drawerHost.replaceChildren();
    }
    layout?.classList.remove("has-drawer");
    syncExpanded();
    if (restoreFocus) buttonFor(id)?.focus();
  }

  function confirmDiscard() {
    return confirmAction({
      title: "Discard your changes?",
      body: `The access you changed for ${who(selected)} has not been saved.`,
      confirmLabel: "Discard changes",
      cancelLabel: "Keep editing",
      destructive: true,
    });
  }

  async function requestClose() {
    if (!isOpen() || saving) return;
    if (dirty() && !(await confirmDiscard())) {
      // Cancelled: the panel and its edits stay, and focus goes back into it.
      if (isOpen()) drawerHost.querySelector(".admin-drawer-title")?.focus();
      return;
    }
    closePanel();
  }

  async function saveAccess(next = draft) {
    const user = selected;
    if (!user || saving || sameSet(saved, next)) return;
    const added = next.filter((key) => !saved.includes(key));
    const removed = saved.filter((key) => !next.includes(key));
    const label = saveLabel(next);
    const parts = [];
    if (added.length) parts.push(`Adds: ${labelsOf(added)}.`);
    if (removed.length) parts.push(`Removes: ${labelsOf(removed)}.`);
    if (added.includes("visitor_ips")) {
      parts.push("Visitor IP activity shows them the full IP address of every anonymous visitor.");
    }
    if (label === "Revoke superuser") parts.push("They lose every area on their next request.");
    else if (label === "Make superuser") parts.push("They will not see other accounts or the contact inbox.");
    const confirmed = await confirmAction({
      title:
        label === "Make superuser"
          ? `Make ${who(user)} a superuser?`
          : label === "Revoke superuser"
            ? `Revoke superuser access from ${who(user)}?`
            : `Change access for ${who(user)}?`,
      body: parts.join(" "),
      confirmLabel: label,
      destructive: label === "Revoke superuser",
    });
    if (!confirmed || selected !== user) return;
    const body = canonical(next);
    saving = true;
    syncSave();
    let response;
    try {
      response = await authenticatedFetch(`${API_BASE}/admin/users/${user.id}/permissions`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ permissions: body }),
      });
    } catch {
      response = null;
    }
    saving = false;
    if (response && (response.status === 401 || response.status === 403)) {
      denied();
      return;
    }
    if (!response?.ok) {
      let detail = "Could not update access. Try again.";
      try {
        detail = (await response.json())?.detail || detail;
      } catch {
        /* keep the generic message */
      }
      // The edits stay, so the admin can fix and retry.
      syncSave();
      drawerHost?.querySelector(".admin-drawer-save")?.focus();
      showToast(typeof detail === "string" ? detail : "Could not update access. Try again.", "error");
      return;
    }
    let result = {};
    try {
      result = (await response.json()) || {};
    } catch {
      /* the list reload below shows the saved state */
    }
    const nextPermissions = Array.isArray(result.permissions) ? canonical(result.permissions) : body;
    if (selected === user) {
      selected = {
        ...user,
        role: result.role || (nextPermissions.length ? "superuser" : "user"),
        superuser_granted_at:
          result.superuser_granted_at ?? (nextPermissions.length ? user.superuser_granted_at : null),
        permissions: nextPermissions,
      };
      saved = [...nextPermissions];
      draft = [...nextPermissions];
      renderPanel();
    }
    showToast(
      label === "Make superuser"
        ? `${user.email} is now a superuser.`
        : label === "Revoke superuser"
          ? `Superuser access revoked for ${user.email}.`
          : `Access updated for ${user.email}.`,
      "success",
    );
    await fetchPage();
    // The panel keeps the saved state; focus stays on its Save control.
    drawerHost?.querySelector(".admin-drawer-save, .admin-drawer-title")?.focus();
  }

  // --- The list -------------------------------------------------------------

  function paint({ data, error }) {
    resultsHost.replaceChildren();
    if (error || !data) {
      resultsHost.appendChild(failureCard("Registered users", "user", () => fetchPage()));
      return;
    }
    const filtered = Boolean(search || role || status || permission);
    const { node, body } = card({
      title: "Registered users",
      iconName: "user",
      meta: `${formatNumber(data.total)} account${data.total === 1 ? "" : "s"}${filtered ? " match" : ""}`,
      className: "admin-card--table",
    });
    if (!data.items?.length) {
      body.appendChild(emptyState(filtered ? "No account matches these filters." : "No accounts yet."));
    } else {
      body.appendChild(
        dataTable({
          caption: "Registered users",
          columns: COLUMNS,
          rows: data.items,
          rowKey: (user) => String(user.id),
          cell: (user, column) => {
            switch (column.key) {
              case "account":
                return accountCell(user);
              case "role":
                return roleCell(user);
              case "access":
                return accessCell(user);
              case "status":
                return statusCell(user);
              case "security":
                return user.is_totp_enabled ? badge("On", "ok", "shield-halved") : badge("Off", "muted");
              default:
                return user.last_login ? timeCell(user.last_login) : el("span", "admin-muted", "Never");
            }
          },
        }),
      );
      if (data.total > data.limit) {
        body.appendChild(
          pager({
            offset: data.offset,
            limit: data.limit,
            total: data.total,
            noun: "accounts",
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
