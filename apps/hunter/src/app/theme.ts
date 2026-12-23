import { useEffect, useState } from "react";

type Theme = "light" | "dark";

/** The site's own key: a choice here is the choice there. */
const KEY = "theme";
const system = () => window.matchMedia("(prefers-color-scheme: dark)");

function chosen(): Theme | null {
  const theme = localStorage.getItem(KEY);
  return theme === "light" || theme === "dark" ? theme : null;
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
    localStorage.setItem(KEY, next);
    setTheme(next);
  };
  return { theme, toggle };
}
