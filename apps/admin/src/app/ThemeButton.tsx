import { Moon, Sun } from "lucide-react";
import { Button } from "@/ui/Button";
import { useTheme } from "./theme";

export function ThemeButton() {
  const { theme, toggle } = useTheme();
  const isDark = theme === "dark";
  return (
    <Button
      isIcon
      look="quiet"
      icon={isDark ? Sun : Moon}
      aria-label={isDark ? "Use the light theme" : "Use the dark theme"}
      onClick={toggle}
    />
  );
}
