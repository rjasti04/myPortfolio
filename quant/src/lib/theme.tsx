import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";

export type QuantTheme = "dark" | "light";
export type QuantDensity = "comfortable" | "compact";
export type QuantSidebarMode = "expanded" | "collapsed" | "hover";

export const QUANT_THEME_KEY = "quant_theme";
export const QUANT_DENSITY_KEY = "quant_density";
export const QUANT_SIDEBAR_MODE_KEY = "quant_sidebar_mode";

interface PreferencesContextValue {
  theme: QuantTheme;
  setTheme: (theme: QuantTheme) => void;
  toggleTheme: () => void;
  density: QuantDensity;
  setDensity: (density: QuantDensity) => void;
  toggleDensity: () => void;
  sidebarMode: QuantSidebarMode;
  setSidebarMode: (mode: QuantSidebarMode) => void;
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

function readInitialSidebarMode(): QuantSidebarMode {
  if (typeof window === "undefined") return "hover";
  try {
    const stored = window.localStorage.getItem(QUANT_SIDEBAR_MODE_KEY);
    if (stored === "expanded" || stored === "collapsed" || stored === "hover") {
      return stored;
    }
  } catch {
    // Ignore restricted storage.
  }
  return "hover";
}

function applyThemeToDocument(theme: QuantTheme): void {
  if (typeof document === "undefined") return;
  document.documentElement.setAttribute("data-quant-theme", theme);
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) {
    meta.setAttribute("content", theme === "light" ? "#F8FAFC" : "#090D16");
  }
}

export function PreferencesProvider({ children }: { children: ReactNode }) {
  const [theme, setThemeState] = useState<QuantTheme>(readInitialTheme);
  const [density, setDensityState] = useState<QuantDensity>(readInitialDensity);
  const [sidebarMode, setSidebarModeState] = useState<QuantSidebarMode>(readInitialSidebarMode);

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

  const setSidebarMode = useCallback((next: QuantSidebarMode) => {
    setSidebarModeState(next);
    try {
      window.localStorage.setItem(QUANT_SIDEBAR_MODE_KEY, next);
    } catch {
      // Ignore storage quota errors.
    }
  }, []);

  const value = useMemo(
    () => ({
      theme,
      setTheme,
      toggleTheme,
      density,
      setDensity,
      toggleDensity,
      sidebarMode,
      setSidebarMode,
    }),
    [theme, setTheme, toggleTheme, density, setDensity, toggleDensity, sidebarMode, setSidebarMode]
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
