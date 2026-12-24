/**
 * The frame's words, as the live modules have them. Held to those modules by
 * `tests/backend/unit/test_admin_app_labels_contract.py` (R9): change one here only
 * with its live twin. The entry imports this file, so it holds only what the frame shows:
 * a tab's words go beside that tab, in this folder.
 */
import type { Role } from "@shared/types/auth.ts";
import type { Tab } from "../permissions";

/** `admin.html`'s tab buttons. */
export const TAB_LABELS: Record<Tab, string> = {
  overview: "Overview",
  visitors: "Visitors",
  users: "Users",
  inbox: "Inbox",
  theme: "Theme",
  logs: "Logs",
};

/** `admin.js`'s role badge. */
export const ROLE_BADGES: Record<Exclude<Role, "user">, string> = {
  admin: "Admin",
  superuser: "Superuser",
};

/** A status tone, for a tag. The live page's badge variants, by meaning. */
export type Tone = "neutral" | "accent" | "good" | "warn" | "bad";
