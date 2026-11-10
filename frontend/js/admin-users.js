/**
 * The admin page's Users tab: every registered account, and the one action
 * the admin can take on it - granting or revoking superuser access.
 *
 * Admin only. The server enforces it (`require_admin` on both routes) and
 * refuses, with a 409, to change the configured admin or to grant an account
 * that is unverified, inactive or deleted. The disabled buttons here only say
 * so in advance.
 */

import { API_BASE } from "./analytics.js";
import { authenticatedFetch } from "./auth.js";
import { confirmAction } from "./confirm-dialog.js";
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
const ROLE_OPTIONS = [["", "All roles"], ["admin", "Admin"], ["superuser", "Superuser"], ["user", "User"]];
const STATUS_OPTIONS = [
  ["", "Any status"],
  ["active", "Active"],
  ["unverified", "Unverified"],
  ["locked", "Locked"],
  ["inactive", "Inactive"],
  ["deleted", "Deleted"],
];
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
// Why the action is unavailable, in the words the server's 409 would use.
const BLOCKED = {
  deleted: "Deleted accounts can't be granted access",
  inactive: "Inactive accounts can't be granted access",
  unverified: "The address must be verified first",
};
const COLUMNS = [
  { key: "account", label: "Account", className: "admin-cell-account" },
  { key: "role", label: "Role" },
  { key: "status", label: "Status" },
  { key: "security", label: "2FA" },
  // Live refresh-token sessions: devices the account is signed in on now.
  { key: "devices", label: "Signed-in devices", align: "end" },
  { key: "joined", label: "Joined", className: "admin-nowrap" },
  { key: "last", label: "Last sign-in" },
  { key: "access", label: "Superuser access", className: "admin-cell-action" },
];

export function createUsers(root, { onDenied = () => {} } = {}) {
  let search = "";
  let role = "";
  let status = "";
  let offset = 0;
  let loadSeq = 0;
  let resultsHost = null;

  function restoreRefresh() {
    const refreshBtn = document.getElementById("admin-refresh");
    const controls = document.getElementById("admin-controls") || document.querySelector(".admin-controls");
    if (refreshBtn && controls && root.contains(refreshBtn)) {
      controls.appendChild(refreshBtn);
    }
  }

  function clear() {
    restoreRefresh();
    loadSeq += 1;
    root.replaceChildren();
    resultsHost = null;
    search = "";
    role = "";
    status = "";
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
    toolbar.append(
      searchForm,
      ...(refreshBtn ? [refreshBtn] : []),
      selectField({
        id: "admin-users-role",
        label: "Role",
        options: ROLE_OPTIONS,
        value: role,
        onChange: (value) => {
          role = value;
          restart();
        },
      }),
      selectField({
        id: "admin-users-status",
        label: "Status",
        options: STATUS_OPTIONS,
        value: status,
        onChange: (value) => {
          status = value;
          restart();
        },
      }),
    );
    root.appendChild(toolbar);
    resultsHost = el("div", "admin-results");
    resultsHost.setAttribute("aria-live", "polite");
    root.appendChild(resultsHost);
  }

  function url() {
    const params = new URLSearchParams({ offset: String(offset), limit: String(PAGE_SIZE) });
    if (search) params.set("search", search);
    if (role) params.set("role", role);
    if (status) params.set("status", status);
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

  function accountCell(user) {
    const wrap = el("div", "admin-account");
    const avatar = el("span", "admin-avatar", (user.username || user.email || "?").charAt(0).toUpperCase());
    avatar.setAttribute("aria-hidden", "true");
    const text = el("div", "admin-stack");
    text.appendChild(el("span", "admin-account-name", user.username || "No display name"));
    // One line with an ellipsis (admin.css); the full address stays on hover.
    const email = el("span", "admin-account-email", user.email);
    if (user.email) email.title = user.email;
    text.appendChild(email);
    wrap.append(avatar, text);
    return wrap;
  }

  function devicesCell(user) {
    const count = Number(user.live_sessions) || 0;
    if (count > 0) return formatNumber(count);
    // A dash reads as "dash" or nothing; role="img" is what makes a screen
    // reader honour the label on a span (ARIA prohibits naming a generic).
    const none = el("span", "admin-muted", "—");
    none.setAttribute("role", "img");
    none.setAttribute("aria-label", "None");
    return none;
  }

  function roleCell(user) {
    const [label, variant, glyph] = ROLE_BADGES[user.role] || ROLE_BADGES.user;
    const wrap = el("div", "admin-stack");
    wrap.appendChild(badge(label, variant, glyph));
    if (user.role === "superuser" && user.superuser_granted_at) {
      const since = el("span", "admin-muted admin-small", `since ${formatDate(user.superuser_granted_at, { time: false })}`);
      wrap.appendChild(since);
    }
    return wrap;
  }

  function statusCell(user) {
    const [label, variant] = STATUS_BADGES[user.status] || STATUS_BADGES.active;
    const wrap = el("div", "admin-stack");
    wrap.appendChild(badge(label, variant));
    if (user.status === "locked" && user.locked_until) {
      wrap.appendChild(el("span", "admin-muted admin-small", `until ${formatDate(user.locked_until, { short: true })}`));
    }
    if (user.status === "deleted" && user.deleted_at) {
      wrap.appendChild(el("span", "admin-muted admin-small", `on ${formatDate(user.deleted_at, { time: false })}`));
    }
    return wrap;
  }

  function accessCell(user) {
    if (user.role === "admin") {
      return el("span", "admin-muted admin-small", "Set by ADMIN_EMAIL");
    }
    const granted = user.role === "superuser" || Boolean(user.superuser_granted_at);
    const blocked = !granted ? BLOCKED[user.status] : null;
    if (blocked) return el("span", "admin-muted admin-small", blocked);
    // Granting is quiet, not an accent: it is a rare, consequential action,
    // and an accent button on every row read as the table's primary action.
    // The ellipsis says a confirmation follows. Revoke keeps its danger tone.
    const button = el("button", `admin-btn admin-btn--sm ${granted ? "admin-btn--danger" : "admin-btn--quiet"}`);
    button.type = "button";
    button.dataset.userId = user.id;
    button.append(
      icon(granted ? "user" : "shield-halved"),
      el("span", "", granted ? "Revoke" : "Make superuser…")
    );
    button.setAttribute(
      "aria-label",
      `${granted ? "Revoke superuser access from" : "Make superuser:"} ${user.email}`
    );
    button.addEventListener("click", () => changeAccess(user, !granted));
    return button;
  }

  async function changeAccess(user, enabled) {
    const who = user.username ? `${user.username} (${user.email})` : user.email;
    const confirmed = await confirmAction(
      enabled
        ? {
            title: "Make this account a superuser?",
            body: `${who} will see the site's traffic and AI usage, the full IP addresses of anonymous visitors on the Visitors tab, and Hunter. They will not see other accounts, and you can revoke this at any time.`,
            confirmLabel: "Make superuser",
            destructive: false,
          }
        : {
            title: "Revoke superuser access?",
            body: `${who} will lose access to this page on their next request.`,
            confirmLabel: "Revoke access",
            destructive: true,
          }
    );
    const buttonFor = () =>
      [...(resultsHost?.querySelectorAll("button[data-user-id]") || [])].find(
        (candidate) => candidate.dataset.userId === String(user.id)
      );
    if (!confirmed) {
      buttonFor()?.focus();
      return;
    }
    const button = buttonFor();
    if (button) button.disabled = true;
    try {
      const response = await authenticatedFetch(`${API_BASE}/admin/users/${user.id}/superuser`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled }),
      });
      if (response.status === 401 || response.status === 403) {
        denied();
        return;
      }
      if (!response.ok) {
        let detail = "Could not update access. Try again.";
        try {
          detail = (await response.json())?.detail || detail;
        } catch {
          /* keep the generic message */
        }
        throw new Error(detail);
      }
      showToast(enabled ? `${user.email} is now a superuser.` : `Superuser access revoked for ${user.email}.`, "success");
      await fetchPage();
      // The row was re-rendered; put focus back where the admin left it.
      buttonFor()?.focus();
    } catch (error) {
      if (button?.isConnected) {
        button.disabled = false;
        button.focus();
      }
      showToast(error.message || "Could not update access. Try again.", "error");
    }
  }

  function paint({ data, error }) {
    resultsHost.replaceChildren();
    if (error || !data) {
      resultsHost.appendChild(failureCard("Registered users", "user", () => fetchPage()));
      return;
    }
    const filtered = Boolean(search || role || status);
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
              case "account": return accountCell(user);
              case "role": return roleCell(user);
              case "status": return statusCell(user);
              case "security":
                return user.is_totp_enabled ? badge("On", "ok", "shield-halved") : badge("Off", "muted");
              case "devices": return devicesCell(user);
              case "joined": return formatDate(user.created_at, { time: false });
              case "last": return user.last_login ? timeCell(user.last_login) : el("span", "admin-muted", "Never");
              default: return accessCell(user);
            }
          },
        })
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
          })
        );
      }
    }
    resultsHost.appendChild(node);
  }

  return { load: () => fetchPage(), clear };
}
