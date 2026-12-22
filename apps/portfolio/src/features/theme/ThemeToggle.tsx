import { useEffect } from "react";
import { Icon } from "@/components/Icon";
import { startTheme, toggleTheme, useThemeMode } from "@/lib/theme/mode";

export default function ThemeToggle() {
  const mode = useThemeMode();
  const label = `Theme: ${mode}. Switch to ${mode === "dark" ? "light" : "dark"}.`;
  useEffect(startTheme, []);
  return (
    <button
      type="button"
      className="header-icon-btn js-only"
      id="theme-toggle"
      title={label}
      aria-label={label}
      onClick={toggleTheme}
    >
      <Icon name={mode === "dark" ? "moon" : "sun"} id="theme-icon" />
    </button>
  );
}
