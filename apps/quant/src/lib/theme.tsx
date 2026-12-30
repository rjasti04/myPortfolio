import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";

export type QuantTheme = "dark" | "light";
export type QuantDensity = "comfortable" | "compact";

export const QUANT_THEME_KEY = "quant_theme";
export const QUANT_DENSITY_KEY = "quant_density";

export const QUANT_THEME_COLORS: Record<QuantTheme, string> = {
  dark: "#070D0A",
  light: "#121C17",
};

interface PreferencesContextValue {
  theme: QuantTheme;
  setTheme: (theme: QuantTheme) => void;
  toggleTheme: () => void;
  density: QuantDensity;
  setDensity: (density: QuantDensity) => void;
  toggleDensity: () => void;
}

const PreferencesContext = createContext<PreferencesContextValue | null>(null);

function readInitialTheme(): QuantTheme {
  if (typeof window === "undefined") return "dark";
  try {
    const stored = window.localStorage.getItem(QUANT_THEME_KEY);
    if (stored === "light" || stored === "dark") return stored;
  } catch {
    // Ignore restricted storage.
  }
  const attr = document.documentElement.getAttribute("data-quant-theme");
  return attr === "light" ? "light" : "dark";
}

function readInitialDensity(): QuantDensity {
  if (typeof window === "undefined") return "comfortable";
  try {
    const stored = window.localStorage.getItem(QUANT_DENSITY_KEY);
    if (stored === "compact" || stored === "comfortable") return stored;
  } catch {
    // Ignore restricted storage.
  }
  return "comfortable";
}

function applyThemeToDocument(theme: QuantTheme): void {
  if (typeof document === "undefined") return;
  document.documentElement.setAttribute("data-quant-theme", theme);
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) {
    meta.setAttribute("content", QUANT_THEME_COLORS[theme]);
  }
}

export function PreferencesProvider({ children }: { children: ReactNode }) {
  const [theme, setThemeState] = useState<QuantTheme>(readInitialTheme);
  const [density, setDensityState] = useState<QuantDensity>(readInitialDensity);

  useEffect(() => {
    applyThemeToDocument(theme);
  }, [theme]);

  const setTheme = useCallback((next: QuantTheme) => {
    setThemeState(next);
    applyThemeToDocument(next);
    try {
      window.localStorage.setItem(QUANT_THEME_KEY, next);
    } catch {
      // Ignore storage quota errors.
    }
  }, []);

  const toggleTheme = useCallback(() => {
    setTheme(theme === "dark" ? "light" : "dark");
  }, [theme, setTheme]);

  const setDensity = useCallback((next: QuantDensity) => {
    setDensityState(next);
    try {
      window.localStorage.setItem(QUANT_DENSITY_KEY, next);
    } catch {
      // Ignore storage quota errors.
    }
  }, []);

  const toggleDensity = useCallback(() => {
    setDensity(density === "comfortable" ? "compact" : "comfortable");
  }, [density, setDensity]);

  const value = useMemo(
    () => ({
      theme,
      setTheme,
      toggleTheme,
      density,
      setDensity,
      toggleDensity,
    }),
    [theme, setTheme, toggleTheme, density, setDensity, toggleDensity],
  );

  return <PreferencesContext.Provider value={value}>{children}</PreferencesContext.Provider>;
}

export function usePreferences(): PreferencesContextValue {
  const ctx = useContext(PreferencesContext);
  if (!ctx) {
    throw new Error("usePreferences must be used within PreferencesProvider");
  }
  return ctx;
}
