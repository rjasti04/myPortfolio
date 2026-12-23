import {
  ChartNoAxesColumn,
  FileText,
  KeyRound,
  ListChecks,
  type LucideIcon,
  Mail,
  MessageSquareText,
  Search,
  Sunrise,
  UserRound,
} from "lucide-react";

export interface PageInfo {
  path: string;
  name: string;
  icon: LucideIcon;
  /** The live page's tab, while this one is still to come. */
  liveTab?: string;
}

export const MAIN_PAGES: PageInfo[] = [
  { path: "/", name: "Today", icon: Sunrise },
  { path: "/jobs", name: "Jobs", icon: ListChecks },
  { path: "/searches", name: "Searches", icon: Search, liveTab: "searches" },
  { path: "/insights", name: "Insights", icon: ChartNoAxesColumn, liveTab: "dashboard" },
];

export const SETUP_PAGES: PageInfo[] = [
  { path: "/resumes", name: "Resumes", icon: FileText, liveTab: "resumes" },
  { path: "/profile", name: "Profile", icon: UserRound, liveTab: "profile" },
  { path: "/answers", name: "Answers", icon: MessageSquareText, liveTab: "answers" },
  { path: "/email", name: "Email", icon: Mail, liveTab: "mail" },
  { path: "/vault", name: "Vault", icon: KeyRound, liveTab: "vault" },
];
