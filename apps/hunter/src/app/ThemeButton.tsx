import { Moon, Sun } from "lucide-react";
import { Button } from "@/ui/Button";
import { useTheme } from "./theme";

export function ThemeButton({ look = "onRail" }: { look?: "onRail" | "quiet" }) {
  const { theme, toggle } = useTheme();
  const isDark = theme === "dark";
  return (
    <Button
      isIcon
      look={look}
      icon={isDark ? Sun : Moon}
      aria-label={isDark ? "Use light colours" : "Use dark colours"}
      onClick={toggle}
    />
  );
}
