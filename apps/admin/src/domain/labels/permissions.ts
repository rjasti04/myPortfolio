/**
 * What each permission is called and what it grants, as `js/permissions.js` has them. Held to
 * it by `tests/backend/unit/test_admin_app_labels_contract.py` (R9): change one here only with
 * its live twin.
 *
 * Only the Users tab shows these, so they live here and not in `../permissions.ts`, which the
 * first load imports (R23).
 */
import type { Permission } from "../permissions";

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
