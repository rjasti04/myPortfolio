import { useEffect, useState } from "react";

type Theme = "light" | "dark";

/** The site's own key: a choice here is the choice on every other page. */
const KEY = "theme";
const system = () => window.matchMedia("(prefers-color-scheme: dark)");

function chosen(): Theme | null {
  try {
    const theme = localStorage.getItem(KEY);
    return theme === "light" || theme === "dark" ? theme : null;
  } catch {
    return null;
  }
}

/** Light or dark: the site's choice, else the system's. `public/theme.js` sets it for the first paint. */
export function useTheme(): { theme: Theme; toggle: () => void } {
  const [theme, setTheme] = useState<Theme>(() => chosen() ?? (system().matches ? "dark" : "light"));

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  useEffect(() => {
    const media = system();
    const update = () => setTheme(chosen() ?? (media.matches ? "dark" : "light"));
    window.addEventListener("storage", update);
    media.addEventListener("change", update);
    return () => {
      window.removeEventListener("storage", update);
      media.removeEventListener("change", update);
    };
  }, []);

  const toggle = () => {
    const next = theme === "dark" ? "light" : "dark";
    try {
      localStorage.setItem(KEY, next);
    } catch {
      // Storage is blocked: the choice lasts as long as the page.
    }
    setTheme(next);
  };
  return { theme, toggle };
}
