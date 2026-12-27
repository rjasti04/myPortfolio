import type { ComponentType } from "react";
import {
  Activity,
  AlertTriangle,
  BarChart3,
  CheckCircle2,
  Database,
  GitCompare,
  Layers,
  LayoutDashboard,
  PlusCircle,
  Send,
  ShieldAlert,
} from "lucide-react";

export type NavGroup = "Desk" | "Research" | "Execution" | "Ops";

export interface NavItem {
  to: string;
  label: string;
  group: NavGroup;
  icon: ComponentType<{ className?: string }>;
  keywords: string[];
  badgeKey?: "alerts";
  /** Extra pathname prefixes that keep this masthead item active. */
  matchPrefixes?: readonly string[];
}

/** 7 primary stage-ordered masthead destinations (Research -> Validate -> Deploy -> Monitor). */
export const NAV_ITEMS: readonly NavItem[] = [
  {
    to: "/",
    label: "Overview",
    group: "Desk",
    icon: LayoutDashboard,
    keywords: ["home", "dashboard", "kill switch", "kpi", "summary", "pipeline"],
  },
  {
    to: "/deployments",
    label: "Strategies",
    group: "Research",
    icon: Layers,
    keywords: ["deployments", "strategies", "versions", "lifecycle", "launchpad", "shadow", "paper"],
    matchPrefixes: ["/deployments"],
  },
  {
    to: "/backtests",
    label: "Backtests & Compare",
    group: "Research",
    icon: BarChart3,
    keywords: ["runs", "queue", "walk-forward", "combined", "compare", "overlay", "diff"],
    matchPrefixes: ["/backtests", "/compare"],
  },
  {
    to: "/validation",
    label: "Validation",
    group: "Research",
    icon: CheckCircle2,
    keywords: ["report", "tearsheet", "sensitivity", "heatmap", "diagnostics", "holdout"],
    matchPrefixes: ["/validation"],
  },
  {
    to: "/paper",
    label: "Paper",
    group: "Execution",
    icon: Send,
    keywords: ["paper trading", "nav", "positions", "exposure", "orders", "fills", "alpaca"],
    matchPrefixes: ["/paper"],
  },
  {
    to: "/risk",
    label: "Risk & Limits",
    group: "Execution",
    icon: ShieldAlert,
    keywords: ["caps", "portfolio limits", "c2", "budgets", "risk events"],
    matchPrefixes: ["/risk"],
  },
  {
    to: "/data",
    label: "Data & Alerts",
    group: "Ops",
    icon: Database,
    keywords: ["snapshots", "heartbeat", "worker", "tickers", "sharadar", "alerts", "p1", "p2", "p3", "incidents"],
    badgeKey: "alerts",
    matchPrefixes: ["/data", "/alerts"],
  },
];

export const NAV_GROUPS: readonly NavGroup[] = ["Desk", "Research", "Execution", "Ops"];

/** Full direct-route list for Cmd+K Quick Jump and mobile drawer deep links. */
export const COMMAND_NAV_ITEMS: readonly NavItem[] = [
  ...NAV_ITEMS,
  {
    to: "/new",
    label: "New strategy",
    group: "Research",
    icon: PlusCircle,
    keywords: ["wizard", "create", "new deployment", "template", "catalog"],
  },
  {
    to: "/compare",
    label: "Compare runs",
    group: "Research",
    icon: GitCompare,
    keywords: ["overlay", "diff", "benchmark", "strategies"],
  },
  {
    to: "/alerts",
    label: "Alerts",
    group: "Ops",
    icon: AlertTriangle,
    keywords: ["p1", "p2", "p3", "incidents", "acknowledge"],
    badgeKey: "alerts",
  },
];

export function isNavItemActive(item: NavItem, pathname: string): boolean {
  if (item.to === "/") {
    return pathname === "/" || pathname === "";
  }
  const prefixes = item.matchPrefixes ?? [item.to];
  return prefixes.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`));
}

export { Activity };
