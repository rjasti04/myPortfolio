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

export interface NavItem {
  to: string;
  label: string;
  group: "Desk" | "Research" | "Execution" | "Operations";
  icon: ComponentType<{ className?: string }>;
  keywords: string[];
  badgeKey?: "alerts";
}

export const NAV_ITEMS: readonly NavItem[] = [
  {
    to: "/",
    label: "Overview",
    group: "Desk",
    icon: LayoutDashboard,
    keywords: ["home", "dashboard", "kill switch", "kpi", "summary"],
  },
  {
    to: "/deployments",
    label: "Deployments",
    group: "Desk",
    icon: Layers,
    keywords: ["strategies", "versions", "lifecycle", "shadow", "paper"],
  },
  {
    to: "/new",
    label: "New deployment",
    group: "Desk",
    icon: PlusCircle,
    keywords: ["wizard", "create", "template", "catalog"],
  },
  {
    to: "/backtests",
    label: "Backtests",
    group: "Research",
    icon: BarChart3,
    keywords: ["runs", "queue", "walk-forward", "combined"],
  },
  {
    to: "/validation",
    label: "Validation",
    group: "Research",
    icon: CheckCircle2,
    keywords: ["report", "tearsheet", "sensitivity", "heatmap", "diagnostics", "holdout"],
  },
  {
    to: "/compare",
    label: "Compare runs",
    group: "Research",
    icon: GitCompare,
    keywords: ["overlay", "diff", "benchmark", "strategies"],
  },
  {
    to: "/paper",
    label: "Paper trading",
    group: "Execution",
    icon: Send,
    keywords: ["nav", "positions", "exposure", "orders", "fills", "alpaca"],
  },
  {
    to: "/risk",
    label: "Risk & limits",
    group: "Execution",
    icon: ShieldAlert,
    keywords: ["caps", "portfolio limits", "c2", "budgets", "risk events"],
  },
  {
    to: "/data",
    label: "Data & instruments",
    group: "Operations",
    icon: Database,
    keywords: ["snapshots", "heartbeat", "worker", "tickers", "sharadar"],
  },
  {
    to: "/alerts",
    label: "Alerts",
    group: "Operations",
    icon: AlertTriangle,
    keywords: ["p1", "p2", "p3", "incidents", "acknowledge"],
    badgeKey: "alerts",
  },
];

export const NAV_GROUPS: readonly NavItem["group"][] = [
  "Desk",
  "Research",
  "Execution",
  "Operations",
];

export { Activity };
