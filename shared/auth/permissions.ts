/**
 * The five permissions a superuser can hold (ADR-037), in the API's order.
 *
 * These checks decide what a page offers, never what is allowed: the server
 * asks the same question on every route.
 */
import type { User } from "../types/auth.ts";

export const PERMISSIONS = ["owner_analytics", "client_errors", "visitor_ips", "hunter", "quant"] as const;
export type Permission = (typeof PERMISSIONS)[number];

/** The ones that open something on the admin page itself. */
export const ADMIN_PAGE_PERMISSIONS: readonly Permission[] = ["owner_analytics", "client_errors", "visitor_ips"];

type Holder = Pick<User, "role" | "permissions"> | null | undefined;

export function permissionsOf(user: Holder): Permission[] {
  if (user?.role === "admin") return [...PERMISSIONS];
  if (user?.role !== "superuser" || !Array.isArray(user.permissions)) return [];
  return PERMISSIONS.filter((key) => user.permissions.includes(key));
}

export function holds(user: Holder, key: Permission): boolean {
  return permissionsOf(user).includes(key);
}

export function holdsAny(user: Holder, keys: readonly Permission[]): boolean {
  return keys.some((key) => holds(user, key));
}
