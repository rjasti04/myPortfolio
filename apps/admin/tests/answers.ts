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
});

/** The same, as the unit tests' stand-in API names them: `GET /admin/…`. */
export const adminRoutes = (): Record<string, unknown> =>
  Object.fromEntries(Object.entries(adminAnswers()).map(([path, json]) => [`GET ${path}`, json]));
