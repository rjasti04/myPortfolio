/**
 * Made-up answers of the admin routes, in their own shapes, for the frame's tests and the
 * browser tests. Times are counted from the moment they are made, as the charts count from
 * today. No address or place here is a real visitor's.
 */
import type {
  ClientErrorReport,
  FunnelReport,
  IpActivityItem,
  IpActivityReport,
  LlmReport,
  LocationsReport,
  OverviewReport,
} from "@/api/types";
import { type Permission, PERMISSIONS } from "@/domain/permissions";
import type { AdminUser, AdminUserList, PermissionsUpdate } from "@/domain/users";

const today = () => new Date().toISOString().slice(0, 10);
const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

export const overviewReport = (patch: Partial<OverviewReport> = {}): OverviewReport => ({
  window_days: 30,
  sessions: 12,
  distinct_ips: 9,
  active_sessions: 1,
  devices: [
    { device: "desktop", count: 8 },
    { device: "mobile", count: 4 },
  ],
  event_types: [
    { type: "page_view", count: 40 },
    { type: "click", count: 12 },
  ],
  daily_events: [{ day: today(), count: 20 }],
  previous: { sessions: 10, distinct_ips: 9, events: 40 },
  ...patch,
});

export const funnelReport = (): FunnelReport => ({
  window_days: 30,
  total_hits: 40,
  steps: [{ path: "/#resume", hits: 25, sessions: 8, share: 0.62 }],
  transitions: [{ from: "/#resume", to: "/#contact", weight: 6 }],
});

export const locationsReport = (): LocationsReport => ({
  window_days: 30,
  total_visitors: 9,
  located_visitors: 6,
  locations: [
    {
      city: "Charlotte",
      region: "North Carolina",
      country: "United States",
      country_code: "US",
      visitors: 4,
      sessions: 6,
    },
    { city: null, region: "Virginia", country: "United States", country_code: "US", visitors: 2, sessions: 2 },
  ],
});

export const llmReport = (): LlmReport => ({
  window_days: 30,
  turns: 20,
  input_tokens: 5000,
  output_tokens: 1800,
  cache_read_tokens: 400,
  cache_creation_tokens: 100,
  cache_hits: 15,
  cache_hit_rate: 0.75,
  mean_latency_ms: 812.4,
  by_model: [{ model_id: "test-model", turns: 20, input_tokens: 5000, output_tokens: 1800 }],
});

export const errorsReport = (): ClientErrorReport => ({
  total: 7,
  groups: [
    {
      name: "TypeError",
      message: "Cannot read properties of null (reading 'x')",
      path: "/#resume",
      count: 7,
      sessions: 3,
      last_seen: minutesAgo(5),
      stack_head: "TypeError: x\n    at render (main.js:1:2)",
    },
  ],
});

export const ipRow = (patch: Partial<IpActivityItem> = {}): IpActivityItem => ({
  ip_address: "203.0.113.8",
  first_seen_at: minutesAgo(60 * 24 * 3),
  last_seen_at: minutesAgo(30),
  is_new: false,
  sessions: 3,
  live: false,
  devices: [
    { device: "desktop", count: 2 },
    { device: "mobile", count: 1 },
  ],
  events: 12,
  share: 0.25,
  sign_ins: 0,
  last_sign_in_at: null,
  is_loopback: false,
  location: { city: "Charlotte", region: "North Carolina", country: "United States", country_code: "US" },
  ...patch,
});

export const ipReport = (items: IpActivityItem[] = [ipRow()], patch: Partial<IpActivityReport> = {}) => ({
  window_days: 30,
  total_events: 48,
  total_ips: items.length,
  offset: 0,
  limit: 25,
  sort: "last_seen" as const,
  items,
  ...patch,
});

/** An account as `GET /admin/users` lists it: a verified, active plain user unless told otherwise. */
export const account = (patch: Partial<AdminUser> = {}): AdminUser => ({
  id: "44444444-4444-4444-8444-444444444441",
  email: "delegate@example.com",
  username: "delegate",
  created_at: "2026-09-01T00:00:00Z",
  last_login: minutesAgo(60 * 26),
  email_verified_at: "2026-09-01T00:00:00Z",
  is_active: true,
  deleted_at: null,
  role: "user",
  status: "active",
  is_totp_enabled: false,
  locked_until: null,
  live_sessions: 2,
  superuser_granted_at: null,
  permissions: [],
  ...patch,
});

/** The live test's five: the admin, a plain user, an unverified one, a deleted one, a superuser. */
export const accounts = (): AdminUser[] => [
  account({
    id: "44444444-4444-4444-8444-444444444440",
    email: "owner@example.com",
    username: "owner",
    role: "admin",
    is_totp_enabled: true,
    permissions: ["owner_analytics", "client_errors", "visitor_ips", "hunter", "quant"],
  }),
  account(),
  account({
    id: "44444444-4444-4444-8444-444444444442",
    email: "new@example.com",
    username: null,
    status: "unverified",
    email_verified_at: null,
  }),
  account({
    id: "44444444-4444-4444-8444-444444444443",
    email: "gone@example.com",
    username: "gone",
    status: "deleted",
    deleted_at: "2026-09-20T00:00:00Z",
    is_active: false,
  }),
  account({
    id: "44444444-4444-4444-8444-444444444444",
    email: "su@example.com",
    username: "su",
    role: "superuser",
    superuser_granted_at: "2026-09-02T00:00:00Z",
    permissions: ["visitor_ips", "hunter"],
  }),
];

export const usersPage = (items: AdminUser[] = accounts(), patch: Partial<AdminUserList> = {}): AdminUserList => ({
  items,
  total: items.length,
  offset: 0,
  limit: 50,
  ...patch,
});

/** What `PUT /admin/users/{id}/permissions` answers for `account` given `permissions`. */
export const permissionsSaved = (target: AdminUser, permissions: Permission[]): PermissionsUpdate => ({
  user_id: target.id,
  role: permissions.length ? "superuser" : "user",
  superuser_granted_at: permissions.length ? target.superuser_granted_at || new Date().toISOString() : null,
  permissions,
  changed: target.permissions.join() !== permissions.join(),
});

/** `GET /admin/contact`, one message (`server/schemas/contact.py`, `ContactMessageOut`). */
export interface ContactMessage {
  id: string;
  name: string;
  email: string;
  message: string;
  status: "sent" | "pending" | "failed";
  created_at: string;
  delivered_at: string | null;
  archived_at: string | null;
}

export const contactMessage = (patch: Partial<ContactMessage> = {}): ContactMessage => ({
  id: "55555555-5555-4555-8555-555555555551",
  name: "Ada Example",
  email: "ada@example.com",
  message: "Hello, I saw your portfolio and would like to talk about a role on our team next month.",
  status: "sent",
  created_at: minutesAgo(90),
  delivered_at: minutesAgo(89),
  archived_at: null,
  ...patch,
});

/** Three messages, one of each email status; the second's text and name carry markup, which must stay text. */
export const contactMessages = (): ContactMessage[] => [
  contactMessage(),
  contactMessage({
    id: "55555555-5555-4555-8555-555555555552",
    name: "<b>Grace</b> Example",
    email: "grace@example.com",
    message: '<img src=x onerror="alert(1)"> Could we meet? <script>alert(2)</script>',
    status: "pending",
    created_at: minutesAgo(60 * 5),
    delivered_at: null,
  }),
  contactMessage({
    id: "55555555-5555-4555-8555-555555555553",
    name: "Linus Example",
    email: "linus@example.com",
    message: "A short note.",
    status: "failed",
    created_at: minutesAgo(60 * 24 * 3),
    delivered_at: null,
  }),
];

/** `GET /admin/contact` (`ContactMessageList`): the total and the page, no offset or limit. */
export const contactPage = (items: ContactMessage[] = contactMessages()) => ({ total: items.length, items });

/** Why a grant is refused, by account status (`admin_routes.py`, `_GRANT_REFUSALS`). A revoke always passes. */
const GRANT_REFUSALS: Partial<Record<AdminUser["status"], string>> = {
  deleted: "Deleted accounts cannot be granted superuser access.",
  inactive: "Inactive accounts cannot be granted superuser access.",
  unverified: "Unverified accounts cannot be granted superuser access.",
};

/**
 * What the admin routes that write answer, for the browser tests: `PUT
 * /admin/users/{id}/permissions`, `PATCH /admin/contact/{id}` (`{ archived }`) and `DELETE
 * /admin/contact/{id}`. Null for a request that is none of them, or names no known row.
 */
export function adminWrite(method: string, path: string, json: unknown): { status: number; json?: unknown } | null {
  const permissions = path.match(/^\/admin\/users\/([^/]+)\/permissions$/);
  if (method === "PUT" && permissions) {
    // `PermissionsUpdate`: validated before the route runs, so a bad body is a 422 first.
    const body = json as Record<string, unknown> | null;
    const sent = body?.permissions;
    const isWhole =
      typeof body === "object" &&
      body !== null &&
      !Array.isArray(body) &&
      Object.keys(body).join() === "permissions" &&
      Array.isArray(sent) &&
      sent.every((key) => (PERMISSIONS as readonly unknown[]).includes(key)) &&
      new Set(sent).size === sent.length;
    if (!isWhole) return { status: 422, json: { detail: [{ loc: ["body", "permissions"], msg: "is not valid" }] } };
    const target = accounts().find(({ id }) => id === decodeURIComponent(permissions[1] ?? ""));
    if (!target) return { status: 404, json: { detail: "User not found." } };
    if (target.role === "admin")
      return { status: 409, json: { detail: "The configured admin account cannot be changed." } };
    const refusal = GRANT_REFUSALS[target.status];
    if (sent.length && refusal) return { status: 409, json: { detail: refusal } };
    return { status: 200, json: permissionsSaved(target, sent as Permission[]) };
  }
  const contact = path.match(/^\/admin\/contact\/([^/]+)$/);
  if (contact) {
    const row = contactMessages().find(({ id }) => id === decodeURIComponent(contact[1] ?? ""));
    if (!row) return { status: 404, json: { detail: "Message not found." } };
    if (method === "DELETE") return { status: 204 };
    if (method === "PATCH") {
      const isArchived = Boolean((json as { archived?: boolean } | null)?.archived);
      return { status: 200, json: { ...row, archived_at: isArchived ? new Date().toISOString() : null } };
    }
  }
  return null;
}

/** The Overview panels, by their path under `/admin/analytics/`. */
export const OVERVIEW_PANELS = ["overview", "funnel", "locations", "llm", "errors"] as const;

/** Every admin route the built tabs call, by its path without the query. */
export const adminAnswers = (): Record<string, unknown> => ({
  "/admin/analytics/overview": overviewReport(),
  "/admin/analytics/funnel": funnelReport(),
  "/admin/analytics/locations": locationsReport(),
  "/admin/analytics/llm": llmReport(),
  "/admin/analytics/errors": errorsReport(),
  "/admin/analytics/ip-activity": ipReport(),
  "/admin/users": usersPage(),
  "/admin/contact": contactPage(),
});

/** The same, as the unit tests' stand-in API names them: `GET /admin/…`. */
export const adminRoutes = (): Record<string, unknown> =>
  Object.fromEntries(Object.entries(adminAnswers()).map(([path, json]) => [`GET ${path}`, json]));
