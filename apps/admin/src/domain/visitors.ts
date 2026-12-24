/**
 * Visitors' rules without React, ported from `frontend/js/admin-visitors.js`: one row per
 * IP address that opened an anonymous session in the window, its sorts, columns, caveats
 * and words. Addresses are shown in full (the owner's recorded decision, in the privacy
 * note); nothing here links an address to an account.
 */
import type { IpActivityReport, IpLocation } from "@/api/types";
import { formatNumber } from "./format";
import { isCustomWindow, type ReportWindow } from "./window";

export const PAGE_SIZE = 25;

export type Sort = IpActivityReport["sort"];

/** `admin-visitors.js`: `SORTS`. */
export const SORTS: readonly (readonly [Sort, string])[] = [
  ["last_seen", "Latest activity"],
  ["first_seen", "Newest addresses"],
  ["sessions", "Most sessions"],
  ["events", "Most events"],
];

export const DEFAULT_SORT: Sort = "last_seen";

export const isSort = (value: string): value is Sort => SORTS.some(([key]) => key === value);

/** `admin-visitors.js`: `COLUMNS`, in order. */
export const COLUMNS = [
  { key: "ip", label: "IP address" },
  { key: "location", label: "Location" },
  { key: "first", label: "First seen" },
  { key: "last", label: "Last seen" },
  { key: "sessions", label: "Sessions", align: "end" },
  { key: "events", label: "Events", align: "end" },
  { key: "signins", label: "Sign-ins", align: "end" },
  { key: "devices", label: "Devices" },
] as const satisfies readonly { key: string; label: string; align?: "start" | "end" }[];

export type ColumnKey = (typeof COLUMNS)[number]["key"];

export const CAVEATS_TITLE = "How to read these figures";

/** `admin-visitors.js`: `caveats()`, word for word. */
export const CAVEATS: readonly string[] = [
  "One address is not one person: an office or a phone network can put many people behind one, and one phone roams across several.",
  "Only browsers that run JavaScript open a session, so crawlers and link previews mostly do not appear.",
  "Sessions recorded before the trusted-proxy fix carry the proxy's loopback address rather than the visitor's; those rows are marked Proxy.",
  "Sign-ins are counted from the day sign-in auditing shipped, and a sign-in is never tied to the session it came from.",
  "Locations are approximate, looked up from GeoJS the first time an address appears here; private and proxy addresses have none.",
];

/** What the search takes: the route's own `q` pattern, at most 64 characters. */
export const PREFIX_PATTERN = "[0-9A-Fa-f:.]+";
export const PREFIX_MAX_LENGTH = 64;

/** The route for one page, its query in the live module's order. */
export function ipActivityPath(
  reportWindow: ReportWindow,
  { sort, offset, q }: { sort: Sort; offset: number; q: string },
): string {
  const params = new URLSearchParams({ sort, offset: String(offset), limit: String(PAGE_SIZE) });
  if (isCustomWindow(reportWindow)) {
    params.set("start_date", reportWindow.startDate);
    params.set("end_date", reportWindow.endDate);
  } else {
    params.set("days", String(typeof reportWindow === "number" ? reportWindow : 30));
  }
  if (q) params.set("q", q);
  return `/admin/analytics/ip-activity?${params}`;
}

/** "Milton Keynes, England, United Kingdom", or "" for none. */
export const locationText = (location: IpLocation | null | undefined): string =>
  location ? [location.city, location.region, location.country].filter(Boolean).join(", ") : "";

/** "1 address", "3 addresses": what a search or a page found, as said once it has arrived. */
export const addressCount = (count: number): string => `${formatNumber(count)} address${count === 1 ? "" : "es"}`;

/**
 * "3 addresses · anonymous sessions only · 48 events". It names this table's population:
 * Overview's Distinct IPs counts every session, so its figure is the larger one.
 */
export const visitorsMeta = (data: Pick<IpActivityReport, "total_ips" | "total_events">): string =>
  `${addressCount(data.total_ips)} · anonymous sessions only · ${formatNumber(data.total_events)} events`;

export const visitorsTitle = (q: string): string => (q ? `Addresses starting ${q}` : "Visitor addresses");

export const visitorsEmpty = (q: string): string =>
  q ? "No address with that prefix opened a session in this window." : "No sessions in this window.";

export const visitorsCaption = (windowDays: number): string => `Visitor IP addresses, last ${windowDays} days`;

/** "desktop ×2". */
export const deviceChip = ({ device, count }: { device: string; count: number }): string =>
  `${device} ×${formatNumber(count)}`;
