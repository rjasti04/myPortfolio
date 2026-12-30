import "@/shell/base.css";
import "@/apps/cron/theme.css";
import { CronPage } from "@/apps/cron/CronPage.tsx";
import { mount } from "@/shell/mount.tsx";

mount("cron", <CronPage />);
