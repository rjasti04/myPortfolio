export interface NavItem {
  to: string;
  label: string;
  keywords: readonly string[];
  /** Pathname prefixes that keep this masthead item current. Defaults to `to`. */
  matchPrefixes?: readonly string[];
}

/** The masthead, in the order the work happens: look, build, judge, watch, protect, check. */
export const NAV_ITEMS: readonly NavItem[] = [
  {
    to: "/",
    label: "Overview",
    keywords: ["home", "dashboard", "kill switch", "stop trading", "summary", "pipeline"],
  },
  {
    to: "/deployments",
    label: "Strategies",
    keywords: ["deployments", "versions", "lifecycle", "shadow", "paper", "setup"],
    matchPrefixes: ["/deployments", "/new"],
  },
  {
    to: "/backtests",
    label: "Results",
    keywords: ["backtests", "runs", "queue", "tests", "walk-forward", "combined"],
    matchPrefixes: ["/backtests", "/validation", "/compare"],
  },
  {
    to: "/paper",
    label: "Paper book",
    keywords: ["paper trading", "nav", "equity", "positions", "exposure", "orders", "fills", "alpaca"],
  },
  {
    to: "/risk",
    label: "Limits",
    keywords: ["caps", "risk", "portfolio limits", "budgets", "risk events"],
  },
  {
    to: "/data",
    label: "Data and alerts",
    keywords: ["snapshots", "heartbeat", "worker", "tickers", "instruments", "sharadar"],
    matchPrefixes: ["/data", "/alerts"],
  },
];

/** Every destination quick jump can reach by name. */
export const COMMAND_NAV_ITEMS: readonly NavItem[] = [
  ...NAV_ITEMS,
  { to: "/new", label: "New strategy", keywords: ["wizard", "create", "add", "template", "catalog"] },
  {
    to: "/validation",
    label: "Latest report",
    keywords: ["validation", "report", "verdict", "tearsheet", "sensitivity", "heatmap", "diagnostics", "holdout"],
  },
  { to: "/compare", label: "Compare runs", keywords: ["overlay", "diff", "benchmark", "side by side"] },
  { to: "/alerts", label: "Alerts", keywords: ["p1", "p2", "p3", "incidents", "acknowledge"] },
];

export function isNavItemActive(item: NavItem, pathname: string): boolean {
  if (item.to === "/") return pathname === "/" || pathname === "";
  return (item.matchPrefixes ?? [item.to]).some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`));
}
