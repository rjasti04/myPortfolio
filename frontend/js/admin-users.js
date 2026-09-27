import { API_BASE } from "./analytics.js";
import { authenticatedFetch } from "./auth.js";

const PAGE_SIZE = 25;

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function formatDate(value) {
  if (!value) return "Never";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "Unknown" : date.toLocaleString();
}

export async function initAdminUsers() {
  const section = document.getElementById("admin-user-management");
  const root = document.getElementById("admin-users-root");
  if (!section || !root) return;

  section.hidden = false;
  root.replaceChildren();
  let search = "";
  let offset = 0;
  let requestSequence = 0;

  const form = el("form", "admin-users-search");
  form.setAttribute("role", "search");
  const label = el("label", "sr-only", "Search email or username");
  label.htmlFor = "admin-users-search-input";
  const input = el("input", "admin-users-search-input");
  input.id = label.htmlFor;
  input.type = "search";
  input.name = "search";
  input.maxLength = 100;
  input.placeholder = "Email or username";
  const submit = el("button", "admin-users-search-submit", "Search");
  submit.type = "submit";
  form.append(label, input, submit);

  const status = el("p", "admin-users-status", "Loading users...");
  status.setAttribute("role", "status");
  status.setAttribute("aria-live", "polite");

  const tableWrap = el("div", "admin-users-table-wrap");
  const table = el("table", "admin-users-table");
  const head = document.createElement("thead");
  const headerRow = document.createElement("tr");
  ["Account", "Role", "Registered", "Last login", "Status", "Access"].forEach((text) => {
    const cell = el("th", "", text);
    cell.scope = "col";
    headerRow.appendChild(cell);
  });
  head.appendChild(headerRow);
  const body = document.createElement("tbody");
  table.append(head, body);
  tableWrap.appendChild(table);

  const pager = el("div", "admin-users-pager");
  const previous = el("button", "admin-users-page-btn", "Previous");
  previous.type = "button";
  previous.disabled = true;
  const pageLabel = el("span", "admin-users-page-label", "");
  const next = el("button", "admin-users-page-btn", "Next");
  next.type = "button";
  next.disabled = true;
  pager.append(previous, pageLabel, next);
  root.append(form, status, tableWrap, pager);

  function clearSensitiveContent() {
    section.hidden = true;
    root.replaceChildren();
  }

  function renderRows(users) {
    body.replaceChildren();
    users.forEach((user) => {
      const row = document.createElement("tr");
      const account = document.createElement("td");
      account.append(el("strong", "admin-users-name", user.username || "Unnamed"));
      account.append(el("span", "admin-users-email", user.email));
      const role = el("td", "", user.role === "admin" ? "Admin" : user.role === "superuser" ? "Superuser" : "User");
      const registered = el("td", "", formatDate(user.created_at));
      const lastLogin = el("td", "", formatDate(user.last_login));
      const accountStatus = user.deleted_at
        ? "Deleted"
        : !user.is_active
          ? "Inactive"
          : user.email_verified_at
            ? "Verified"
            : "Unverified";
      const state = el("td", "", accountStatus);
      const access = document.createElement("td");
      const isAdmin = user.role === "admin";
      const disabled = isAdmin || Boolean(user.deleted_at);
      if (disabled) {
        access.appendChild(el("span", "admin-users-protected", isAdmin ? "Protected" : "Unavailable"));
      } else {
        const enabled = user.role === "superuser";
        const button = el("button", "admin-users-role-btn", enabled ? "Revoke" : "Grant");
        button.type = "button";
        button.dataset.userId = user.id;
        button.dataset.enabled = String(enabled);
        button.setAttribute("aria-label", `${enabled ? "Revoke" : "Grant"} superuser access for ${user.email}`);
        access.appendChild(button);
      }
      row.append(account, role, registered, lastLogin, state, access);
      body.appendChild(row);
    });
  }

  async function load() {
    const sequence = ++requestSequence;
    status.textContent = "Loading users...";
    previous.disabled = true;
    next.disabled = true;
    const url = `${API_BASE}/admin/users?search=${encodeURIComponent(search)}&offset=${offset}&limit=${PAGE_SIZE}`;
    try {
      const response = await authenticatedFetch(url);
      if (sequence !== requestSequence) return;
      if (response.status === 403 || response.status === 401) {
        clearSensitiveContent();
        return;
      }
      if (!response.ok) throw new Error("request failed");
      const data = await response.json();
      renderRows(data.items || []);
      const total = Number(data.total) || 0;
      const first = total ? offset + 1 : 0;
      const last = Math.min(offset + PAGE_SIZE, total);
      status.textContent = total ? `Showing ${first}-${last} of ${total} users.` : "No users found.";
      pageLabel.textContent = total ? `${first}-${last} of ${total}` : "0 users";
      previous.disabled = offset === 0;
      next.disabled = offset + PAGE_SIZE >= total;
    } catch {
      if (sequence !== requestSequence) return;
      body.replaceChildren();
      status.textContent = "Could not load users. Try again.";
      status.setAttribute("role", "alert");
    }
  }

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    search = input.value.trim();
    offset = 0;
    status.setAttribute("role", "status");
    await load();
  });
  previous.addEventListener("click", async () => {
    offset = Math.max(0, offset - PAGE_SIZE);
    await load();
  });
  next.addEventListener("click", async () => {
    offset += PAGE_SIZE;
    await load();
  });
  body.addEventListener("click", async (event) => {
    const button = event.target.closest("button[data-user-id]");
    if (!button) return;
    const enabled = button.dataset.enabled !== "true";
    const email = button.dataset.email;
    if (!window.confirm(`${enabled ? "Grant" : "Revoke"} superuser access for ${email}?`)) return;
    button.disabled = true;
    status.setAttribute("role", "status");
    status.textContent = "Updating account access...";
    try {
      const response = await authenticatedFetch(
        `${API_BASE}/admin/users/${button.dataset.userId}/superuser`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ enabled }),
        }
      );
      if (response.status === 403 || response.status === 401) {
        clearSensitiveContent();
        return;
      }
      if (!response.ok) throw new Error("request failed");
      status.textContent = `Superuser access ${enabled ? "granted" : "revoked"}.`;
      await load();
      if (!section.hidden) status.textContent = `Superuser access ${enabled ? "granted" : "revoked"}.`;
    } catch {
      button.disabled = false;
      status.setAttribute("role", "alert");
      status.textContent = "Could not update access. Try again.";
    }
  });

  await load();
}