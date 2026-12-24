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
}

export const MAIN_PAGES: PageInfo[] = [
  { path: "/", name: "Today", icon: Sunrise },
  { path: "/jobs", name: "Jobs", icon: ListChecks },
  { path: "/searches", name: "Searches", icon: Search },
  { path: "/insights", name: "Insights", icon: ChartNoAxesColumn },
];

export const SETUP_PAGES: PageInfo[] = [
  { path: "/resumes", name: "Resumes", icon: FileText },
  { path: "/profile", name: "Profile", icon: UserRound },
  { path: "/answers", name: "Answers", icon: MessageSquareText },
  { path: "/email", name: "Email", icon: Mail },
  { path: "/vault", name: "Vault", icon: KeyRound },
];
