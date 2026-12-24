import { ChartLine, FileText, Inbox, type LucideIcon, Network, Palette, Users } from "lucide-react";
import { type ComponentType, lazy, type LazyExoticComponent } from "react";
import type { Tab } from "@/domain/permissions";

/** Each tab's icon beside its name in the tab list. */
export const TAB_ICONS: Record<Tab, LucideIcon> = {
  overview: ChartLine,
  visitors: Network,
  users: Users,
  inbox: Inbox,
  theme: Palette,
  logs: FileText,
};

/** Each tab is its own file, loaded when it is first opened (R23). */
export const TAB_PAGES: Record<Tab, LazyExoticComponent<ComponentType>> = {
  overview: lazy(() => import("@/tabs/overview/Overview")),
  visitors: lazy(() => import("@/tabs/visitors/Visitors")),
  users: lazy(() => import("@/tabs/users/Users")),
  inbox: lazy(() => import("@/tabs/inbox/Inbox")),
  theme: lazy(() => import("@/tabs/theme/Theme")),
  logs: lazy(() => import("@/tabs/logs/Logs")),
};
