/**
 * Who may see what on the admin page (ADR-037), ported from `frontend/js/permissions.js`
 * and the tab rules of `frontend/js/admin.js`.
 *
 * The rule itself (`PERMISSIONS`, `ADMIN_PAGE_PERMISSIONS`, the admin holding all five) is
 * `shared/`'s, so that no two apps can differ on it. The words are the live page's, held to
 * it by `tests/backend/unit/test_admin_app_labels_contract.py`.
 *
 * These checks decide what the page offers, never what is allowed: the server asks the same
 * question on every route (`require_permission`, `require_admin`).
 */
import { ADMIN_PAGE_PERMISSIONS, holds, holdsAny, PERMISSIONS, type Permission } from "@shared/auth/permissions.ts";
import type { User } from "@shared/types/auth.ts";

export { ADMIN_PAGE_PERMISSIONS, holds, holdsAny, PERMISSIONS, type Permission };
export { permissionsOf } from "@shared/auth/permissions.ts";

export interface PermissionInfo {
  label: string;
  description: string;
  /** Shown with a warning wherever it is granted. */
  sensitive?: boolean;
}

/** Word for word `js/permissions.js`'s `PERMISSION_INFO`, without its Font Awesome glyphs. */
export const PERMISSION_INFO: Record<Permission, PermissionInfo> = {
  owner_analytics: {
    label: "Owner analytics",
    description: "Traffic, paths, visitor cities and AI usage on the Overview tab.",
  },
  client_errors: {
    label: "Client error report",
    description: "Grouped JavaScript errors visitors hit, with stack heads.",
  },
  visitor_ips: {
    label: "Visitor IP activity",
    description: "Sensitive: the full IP address of every anonymous visitor, with an approximate location.",
    sensitive: true,
  },
  hunter: {
    label: "Hunter",
    description: "The job-search copilot, with their own profile, mailbox and applications.",
  },
  quant: {
    label: "Quant (research)",
    description: "Deployments, backtests and shadow runs. Paper-trading controls stay yours.",
  },
};

/** The tabs, in the live page's order. */
export const TABS = ["overview", "visitors", "users", "inbox", "theme", "logs"] as const;
export type Tab = (typeof TABS)[number];

/** The Inbox holds what anonymous visitors typed, so it is the admin's alone, like the account list. */
const ADMIN_ONLY_TABS: ReadonlySet<Tab> = new Set(["users", "inbox", "theme", "logs"]);

/** The tabs whose figures depend on the reporting window. */
export const WINDOWED_TABS: ReadonlySet<Tab> = new Set(["overview", "visitors"]);

type Account = Pick<User, "role" | "permissions"> | null | undefined;

/** Whether the account may be on the page at all: the admin and superusers. */
export const isStaff = (user: Account): boolean => user?.role === "admin" || user?.role === "superuser";

/** A superuser whose access is all on other pages (Hunter, Quant) gets "nothing here". */
export const hasAdminPage = (user: Account): boolean =>
  user?.role === "admin" || holdsAny(user, ADMIN_PAGE_PERMISSIONS);

/**
 * The tabs this account may open, in order: Overview for owner analytics or the client
 * error report, Visitors for visitor IP activity, the rest for the admin alone.
 */
export function allowedTabs(user: Account): Tab[] {
  if (!isStaff(user)) return [];
  if (user?.role === "admin") return [...TABS];
  return TABS.filter((tab) => {
    if (ADMIN_ONLY_TABS.has(tab)) return false;
    if (tab === "overview") return holdsAny(user, ["owner_analytics", "client_errors"]);
    return holds(user, "visitor_ips");
  });
}

/** The first tab this account may open: Visitors for an IP-only superuser. */
export const firstTab = (user: Account): Tab => allowedTabs(user)[0] ?? "overview";

/** Overview's panels. Only those the account holds are requested at all. */
export type OverviewPanel = "overview" | "funnel" | "locations" | "llm" | "errors";

/** The four aggregates come with owner analytics, the errors with the client error report. */
export const includesPanel = (user: Account, panel: OverviewPanel): boolean =>
  holds(user, panel === "errors" ? "client_errors" : "owner_analytics");

/** The other staff pages an account holds, for the menu and for "nothing here". */
export function otherPages(user: Account): { href: string; label: string; permission: Permission }[] {
  const pages: { href: string; label: string; permission: Permission }[] = [];
  if (holds(user, "hunter")) pages.push({ href: "/hunter.html", label: "Hunter", permission: "hunter" });
  if (holds(user, "quant")) pages.push({ href: "/quant/", label: "Quant", permission: "quant" });
  return pages;
}
