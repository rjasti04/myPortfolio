/**
 * The five permissions a superuser can hold (ADR-037), in the canonical
 * order the API uses. The admin holds all five, a plain user none, and a
 * superuser at least one; `/auth/me` and the admin's user list carry them as
 * `permissions`.
 *
 * Every page asks this module "does this account hold X?" rather than "is
 * this account staff?". The server answers the same question on every route
 * (`require_permission` in server/auth/dependencies.py); these checks only
 * decide what is offered, never what is allowed.
 *
 * Glyphs are names the vendored Font Awesome subset already ships
 * (fonts.css).
 */

export const PERMISSIONS = ["owner_analytics", "client_errors", "visitor_ips", "hunter", "quant"];

export const PERMISSION_INFO = {
  owner_analytics: {
    label: "Owner analytics",
    description: "Traffic, paths, visitor cities and AI usage on the Overview tab.",
    glyph: "chart-line",
  },
  client_errors: {
    label: "Client error report",
    description: "Grouped JavaScript errors visitors hit, with stack heads.",
    glyph: "triangle-exclamation",
  },
  visitor_ips: {
    label: "Visitor IP activity",
    description: "Sensitive: the full IP address of every anonymous visitor, with an approximate location.",
    glyph: "network-wired",
    sensitive: true,
  },
  hunter: {
    label: "Hunter",
    description: "The job-search copilot, with their own profile, mailbox and applications.",
    glyph: "briefcase",
  },
  quant: {
    label: "Quant (research)",
    description: "Deployments, backtests and shadow runs. Paper-trading controls stay yours.",
    glyph: "scale-balanced",
  },
};

/** What the Admin itself shows a superuser: Overview and Visitors (the React
 *  Admin's shared copy carries the same list). */
export const ADMIN_PAGE_PERMISSIONS = ["owner_analytics", "client_errors", "visitor_ips"];

/** The permissions `user` holds, in canonical order. */
export function permissionsOf(user) {
  if (user?.role === "admin") return [...PERMISSIONS];
  if (user?.role !== "superuser" || !Array.isArray(user.permissions)) return [];
  return PERMISSIONS.filter((key) => user.permissions.includes(key));
}

export function holds(user, key) {
  return permissionsOf(user).includes(key);
}

export function holdsAny(user, keys) {
  return keys.some((key) => holds(user, key));
}
