/**
 * The Users tab's words, as `admin-users.js` has them. Held to it by
 * `tests/backend/unit/test_admin_app_labels_contract.py` (R9): change one here only
 * with its live twin.
 */
import { PERMISSIONS } from "../permissions";
import { PERMISSION_INFO } from "./permissions";
import type { Tone } from "./shell";

/** `admin-users.js`: `ROLE_OPTIONS`. */
export const ROLE_OPTIONS: readonly (readonly [string, string])[] = [
  ["", "All roles"],
  ["admin", "Admin"],
  ["superuser", "Superuser"],
  ["user", "User"],
];

/** `admin-users.js`: `STATUS_OPTIONS`. */
export const STATUS_OPTIONS: readonly (readonly [string, string])[] = [
  ["", "Any status"],
  ["active", "Active"],
  ["unverified", "Unverified"],
  ["locked", "Locked"],
  ["inactive", "Inactive"],
  ["deleted", "Deleted"],
];

/** `admin-users.js`: `PERMISSION_OPTIONS`. */
export const PERMISSION_OPTIONS: readonly (readonly [string, string])[] = [
  ["", "Any access"],
  ...PERMISSIONS.map((key) => [key, PERMISSION_INFO[key].label] as const),
];

/** `admin-users.js`: `STATUS_BADGES`. */
export const STATUS_BADGES: Record<string, readonly [string, Tone]> = {
  active: ["Active", "good"],
  unverified: ["Unverified", "warn"],
  locked: ["Locked", "bad"],
  inactive: ["Inactive", "neutral"],
  deleted: ["Deleted", "bad"],
};

/** `admin-users.js`: `BLOCKED`, why nothing can be granted, in the words of the server's 409. */
export const BLOCKED: Record<string, string> = {
  deleted: "Deleted accounts can't be granted access",
  inactive: "Inactive accounts can't be granted access",
  unverified: "The address must be verified first",
};
