import { useCallback, useSyncExternalStore } from "react";

/** The stylesheet's breakpoints and the visitor's preferences, for code that has to agree with them. */
export const QUERIES = {
  reducedMotion: "(prefers-reduced-motion: reduce)",
  darkScheme: "(prefers-color-scheme: dark)",
  highContrast: "(prefers-contrast: more), (prefers-contrast: high)",
  /** The header collapses into a menu. */
  compact: "(max-width: 1150px)",
  /** The bar at the foot of an upright phone or tablet takes over from that menu. */
  bottomNav: "(orientation: portrait) and (max-width: 1150px)",
  /** The terminal can be folded away. */
  tablet: "(max-width: 768px)",
  /** The skills become a carousel. */
  narrow: "(max-width: 640px)",
  hover: "(hover: hover) and (pointer: fine)",
  /** Touch as well as narrow: a small laptop window is not a phone. */
  phone: "(pointer: coarse) and (max-width: 768px)",
} as const;

export type MediaName = keyof typeof QUERIES;

export const matches = (name: MediaName): boolean => window.matchMedia(QUERIES[name]).matches;

export function onMediaChange(name: MediaName, listener: (matches: boolean) => void): () => void {
  const query = window.matchMedia(QUERIES[name]);
  const onChange = () => listener(query.matches);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}

/** False while prerendering and hydrating. */
export function useMedia(name: MediaName): boolean {
  const subscribe = useCallback((onChange: () => void) => onMediaChange(name, onChange), [name]);
  return useSyncExternalStore(
    subscribe,
    () => matches(name),
    () => false,
  );
}
