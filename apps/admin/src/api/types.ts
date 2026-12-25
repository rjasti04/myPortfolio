/**
 * Wire types of the routes the admin page calls (spec section 2). Source: `server/schemas/`
 * and what the old page's modules read. Each tab adds its own here as it is built.
 */
export type { Role, User } from "@shared/types/auth.ts";

/* ---- Overview (`/admin/analytics/*`, `server/routes/analytics_routes.py`) ---- */

export interface DeviceCount {
  device: string;
  count: number;
}

export interface EventTypeCount {
  type: string;
  count: number;
}

/** A UTC day, `YYYY-MM-DD`. The route leaves out a day with no events. */
export interface DayCount {
  day: string;
  count: number;
}

/** `GET /admin/analytics/overview`. `previous` is there only with `compare=true`. */
export interface OverviewReport {
  window_days: number;
  start_date?: string | null;
  end_date?: string | null;
  sessions: number;
  distinct_ips: number;
  active_sessions: number;
  devices: DeviceCount[];
  event_types: EventTypeCount[];
  daily_events: DayCount[];
  previous?: { sessions: number; distinct_ips: number; events: number } | null;
}

export interface FunnelStep {
  path: string;
  hits: number;
  sessions: number;
  share: number;
}

export interface FunnelTransition {
  from: string;
  to: string;
  weight: number;
}

/** `GET /admin/analytics/funnel`. */
export interface FunnelReport {
  window_days: number;
  total_hits: number;
  steps: FunnelStep[];
  transitions: FunnelTransition[];
}

/** A place and two counts, never an address. GeoJS's text: shown as text. */
export interface LocationCount {
  city: string | null;
  region: string | null;
  country: string | null;
  country_code: string | null;
  visitors: number;
  sessions: number;
}

/** `GET /admin/analytics/locations` (`VisitorLocationsResponse`). */
export interface LocationsReport {
  window_days: number;
  start_date?: string | null;
  end_date?: string | null;
  total_visitors: number;
  located_visitors: number;
  locations: LocationCount[];
}

export interface ModelUse {
  model_id: string | null;
  turns: number;
  input_tokens: number;
  output_tokens: number;
}

/** `GET /admin/analytics/llm`. */
export interface LlmReport {
  window_days: number;
  turns: number;
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  cache_creation_tokens: number;
  cache_hits: number;
  cache_hit_rate: number;
  /** Null until a turn has been measured. */
  mean_latency_ms: number | null;
  by_model: ModelUse[];
}

/** One distinct client error. Every field is what a page posted: text, never markup. */
export interface ClientErrorGroup {
  name: string;
  message: string;
  path: string;
  count: number;
  sessions: number;
  last_seen: string;
  stack_head: string;
}

/** `GET /admin/analytics/errors` (`ClientErrorReport`): at most 50 groups, worst first. */
export interface ClientErrorReport {
  total: number;
  groups: ClientErrorGroup[];
}

/* ---- Visitors (`GET /admin/analytics/ip-activity`) ---- */

/** Approximate, from GeoJS: each field text or null. */
export interface IpLocation {
  city: string | null;
  region: string | null;
  country: string | null;
  country_code: string | null;
}

export interface IpActivityItem {
  ip_address: string;
  first_seen_at: string;
  last_seen_at: string;
  is_new: boolean;
  sessions: number;
  live: boolean;
  devices: DeviceCount[];
  events: number;
  share: number;
  sign_ins: number;
  last_sign_in_at: string | null;
  is_loopback: boolean;
  location?: IpLocation | null;
}

/** `IpActivityResponse`. */
export interface IpActivityReport {
  window_days: number;
  total_events: number;
  total_ips: number;
  offset: number;
  limit: number;
  sort: "last_seen" | "first_seen" | "sessions" | "events";
  items: IpActivityItem[];
}
