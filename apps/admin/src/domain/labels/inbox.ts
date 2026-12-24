/**
 * The Inbox tab's words, ported word for word from the old `admin-inbox.js`, and held by
 * `tests/backend/unit/test_admin_app_labels_contract.py` (R9).
 */
import type { Tone } from "./shell";

/** `admin-inbox.js`: `STATUS_BADGES`, what became of the email that told the owner. */
export const INBOX_STATUSES: Record<string, readonly [string, Tone]> = {
  sent: ["Emailed", "good"],
  pending: ["Sending", "warn"],
  failed: ["Email failed", "bad"],
};
