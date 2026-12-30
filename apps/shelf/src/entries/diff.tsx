import "@/shell/base.css";
import "@/apps/diff/theme.css";
import { DiffPage } from "@/apps/diff/DiffPage.tsx";
import { mount } from "@/shell/mount.tsx";

mount("diff", <DiffPage />);
