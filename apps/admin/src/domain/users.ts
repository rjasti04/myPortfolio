/**
 * Users' rules without React, ported from `frontend/js/admin-users.js`: every registered
 * account, 50 a page, its filters, its columns, and the switch rules of the account panel
 * (ADR-037). The words are the old module's.
 *
 * Admin only. The server enforces it (`require_admin`) and refuses, with a 409, to change the
 * configured admin or to grant anything to an account that is unverified, inactive or
 * deleted. The disabled switches here only say so in advance.
 *
 * Wire types: `server/schemas/admin.py` (`AdminUserItem`, `AdminUserListResponse`,
 * `PermissionsUpdateResponse`).
 */
import type { Role } from "@shared/types/auth.ts";
import { formatDate, formatNumber } from "./format";
import { BLOCKED } from "./labels/users";
import { PERMISSION_INFO } from "./labels/permissions";
import { type Permission, PERMISSIONS, permissionsOf } from "./permissions";

export type AccountStatus = "active" | "unverified" | "locked" | "inactive" | "deleted";

/** `GET /admin/users`, one row: an allowlist, never the stored row. */
export interface AdminUser {
  id: string;
  email: string;
  username: string | null;
  created_at: string;
  last_login: string | null;
  email_verified_at: string | null;
  is_active: boolean;
  deleted_at: string | null;
  role: Role;
  status: AccountStatus;
  is_totp_enabled: boolean;
  /** The later of the two lockouts, while one still holds. */
  locked_until: string | null;
  /** The devices signed in right now. */
  live_sessions: number;
  superuser_granted_at: string | null;
  /** What it holds, in canonical order: the admin all five, a user none. */
  permissions: Permission[];
}

export interface AdminUserList {
  items: AdminUser[];
  total: number;
  offset: number;
  limit: number;
}

/** `PUT /admin/users/{id}/permissions`. */
export interface PermissionsUpdate {
  user_id: string;
  role: Role;
  superuser_granted_at: string | null;
  permissions: Permission[];
  changed: boolean;
}

export const PAGE_SIZE = 50;

/** The panel's id, which each account button controls. */
export const PANEL_ID = "admin-user-panel";

/**
 * `admin-users.js`: `COLUMNS`, in order, its Access as one column per permission, so that who
 * holds what is read down a column. Each short name's full one is its `PERMISSION_INFO` label.
 */
export const COLUMNS = [
  { key: "account", label: "Account" },
  { key: "role", label: "Role" },
  { key: "owner_analytics", label: "Analytics" },
  { key: "client_errors", label: "Errors" },
  { key: "visitor_ips", label: "IPs" },
  { key: "hunter", label: "Hunter" },
  { key: "quant", label: "Quant" },
  { key: "status", label: "Status" },
  { key: "security", label: "2FA" },
  { key: "last", label: "Last sign-in" },
] as const satisfies readonly { key: string; label: string }[];

export type ColumnKey = (typeof COLUMNS)[number]["key"];

/** The role tag: `admin-users.js`'s `ROLE_BADGES`, by meaning. */
export const ROLE_TAGS: Record<Role, { label: string; tone: "accent" | "neutral" }> = {
  admin: { label: "Admin", tone: "accent" },
  superuser: { label: "Superuser", tone: "neutral" },
  user: { label: "User", tone: "neutral" },
};

export interface Filters {
  search: string;
  role: string;
  status: string;
  permission: string;
}

export const NO_FILTERS: Filters = { search: "", role: "", status: "", permission: "" };

export const isFiltered = ({ search, role, status, permission }: Filters): boolean =>
  Boolean(search || role || status || permission);

/** The route for one page, its query in the old module's order. */
export function usersPath({ search, role, status, permission }: Filters, offset: number): string {
  const params = new URLSearchParams({ offset: String(offset), limit: String(PAGE_SIZE) });
  if (search) params.set("search", search);
  if (role) params.set("role", role);
  if (status) params.set("status", status);
  if (permission) params.set("permission", permission);
  return `/admin/users?${params}`;
}

/**
 * Where to go when a page came back empty. A change of access can empty the page being shown:
 * on the last page of a filtered list, the only matching row stops matching. The server then
 * answers with no items and a total at or below the offset, and with no items there is no
 * pager to step back with, so go to the last real page. Null to stay.
 */
export function stepBack(data: Pick<AdminUserList, "items" | "total">, offset: number): number | null {
  const total = Number(data.total) || 0;
  if (data.items?.length || offset <= 0 || total <= 0 || offset < total) return null;
  return Math.floor((total - 1) / PAGE_SIZE) * PAGE_SIZE;
}

/** "5 accounts", "1 account match". */
export const usersMeta = (total: number, filtered: boolean): string =>
  `${formatNumber(total)} account${total === 1 ? "" : "s"}${filtered ? " match" : ""}`;

export const usersEmpty = (filtered: boolean): string =>
  filtered ? "No account matches these filters." : "No accounts yet.";

export const USERS_TITLE = "Registered users";

/** The permission names, joined: "Visitor IP activity, Hunter". */
export const labelsOf = (keys: readonly Permission[]): string =>
  keys.map((key) => PERMISSION_INFO[key].label).join(", ");

export const sameSet = (a: readonly Permission[], b: readonly Permission[]): boolean =>
  a.length === b.length && a.every((key) => b.includes(key));

/** In the API's order, whatever order they were switched on in. */
export const canonical = (keys: readonly Permission[]): Permission[] => PERMISSIONS.filter((key) => keys.includes(key));

/** "delegate (delegate@example.com)", or the address alone. */
export const who = (user: Pick<AdminUser, "username" | "email">): string =>
  user.username ? `${user.username} (${user.email})` : user.email;

/** The line under a status tag: when a lock ends, when the account was deleted. */
export function statusNote(user: Pick<AdminUser, "status" | "locked_until" | "deleted_at">): string | null {
  if (user.status === "locked" && user.locked_until) return `until ${formatDate(user.locked_until, { short: true })}`;
  if (user.status === "deleted" && user.deleted_at) return `on ${formatDate(user.deleted_at, { time: false })}`;
  return null;
}

export type PanelKind = "admin" | "editable" | "revoke-only" | "blocked";

/**
 * Admin: fixed. A blocked non-superuser: nothing grantable. A blocked superuser: may only lose
 * every area at once, because the server refuses any non-empty set for an unverified,
 * inactive or deleted account. Anyone else: editable.
 */
export function panelMode(user: Pick<AdminUser, "role" | "status" | "permissions">): {
  kind: PanelKind;
  reason: string | null;
} {
  if (user.role === "admin") return { kind: "admin", reason: "Set by ADMIN_EMAIL" };
  const reason = BLOCKED[user.status] ?? null;
  if (!reason) return { kind: "editable", reason: null };
  return permissionsOf(user).length
    ? { kind: "revoke-only", reason: `${reason}. Their access can only be revoked in full.` }
    : { kind: "blocked", reason };
}

/** What the panel starts from: the admin's five are fixed, so there is nothing to edit. */
export const savedOf = (user: Pick<AdminUser, "role" | "permissions">): Permission[] =>
  user.role === "admin" ? [] : permissionsOf(user);

export type SaveLabel = "Make superuser" | "Revoke superuser" | "Save access";

/** Save says what it does: the first permission grants superuser, none revokes it. */
export function saveLabel(saved: readonly Permission[], next: readonly Permission[]): SaveLabel {
  if (!saved.length && next.length) return "Make superuser";
  if (saved.length && !next.length) return "Revoke superuser";
  return "Save access";
}

/** The question before a save, word for word. */
export function saveQuestion(
  user: Pick<AdminUser, "username" | "email">,
  saved: readonly Permission[],
  next: readonly Permission[],
) {
  const added = next.filter((key) => !saved.includes(key));
  const removed = saved.filter((key) => !next.includes(key));
  const label = saveLabel(saved, next);
  const parts: string[] = [];
  if (added.length) parts.push(`Adds: ${labelsOf(added)}.`);
  if (removed.length) parts.push(`Removes: ${labelsOf(removed)}.`);
  if (added.includes("visitor_ips")) {
    parts.push("Visitor IP activity shows them the full IP address of every anonymous visitor.");
  }
  if (label === "Revoke superuser") parts.push("They lose every area on their next request.");
  else if (label === "Make superuser") parts.push("They will not see other accounts or the contact inbox.");
  const title =
    label === "Make superuser"
      ? `Make ${who(user)} a superuser?`
      : label === "Revoke superuser"
        ? `Revoke superuser access from ${who(user)}?`
        : `Change access for ${who(user)}?`;
  return { title, body: parts.join(" "), confirm: label, isDestructive: label === "Revoke superuser" };
}

/** The question before unsaved changes are dropped. */
export const discardQuestion = (user: Pick<AdminUser, "username" | "email">) => ({
  title: "Discard your changes?",
  body: `The access you changed for ${who(user)} has not been saved.`,
  confirm: "Discard changes",
  cancel: "Keep editing",
  isDestructive: true,
});

/** What a save says once the server has it. */
export function savedText(label: SaveLabel, email: string): string {
  if (label === "Make superuser") return `${email} is now a superuser.`;
  if (label === "Revoke superuser") return `Superuser access revoked for ${email}.`;
  return `Access updated for ${email}.`;
}

/** The old module's sentence for a save that failed without a reason from the server. */
export const SAVE_FAILED = "Could not update access. Try again.";

/** The account as the server now has it, after a save. */
export function afterSave(user: AdminUser, result: Partial<PermissionsUpdate> | undefined, sent: Permission[]) {
  const permissions = Array.isArray(result?.permissions) ? canonical(result.permissions) : sent;
  return {
    ...user,
    role: result?.role || (permissions.length ? "superuser" : "user"),
    superuser_granted_at: result?.superuser_granted_at ?? (permissions.length ? user.superuser_granted_at : null),
    permissions,
  } satisfies AdminUser;
}
