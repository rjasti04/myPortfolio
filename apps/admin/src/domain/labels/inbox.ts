/**
 * The Inbox tab's words, as `admin-inbox.js` has them. Held to it by
 * `tests/backend/unit/test_admin_app_labels_contract.py` (R9): change one here only
 * with its live twin.
 */
import type { Tone } from "./shell";

/** `admin-inbox.js`: `STATUS_BADGES`, what became of the email that told the owner. */
export const INBOX_STATUSES: Record<string, readonly [string, Tone]> = {
  sent: ["Emailed", "good"],
  pending: ["Sending", "warn"],
  failed: ["Email failed", "bad"],
};
