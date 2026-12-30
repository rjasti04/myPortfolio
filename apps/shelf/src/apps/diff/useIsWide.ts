import { useSyncExternalStore } from "react";

/** From here on there is room for two sides. threads.module.css has the same number. */
const WIDE = "(width >= 900px)";

const subscribe = (listener: () => void) => {
  const query = window.matchMedia(WIDE);
  query.addEventListener("change", listener);
  return () => query.removeEventListener("change", listener);
};

/** Null while prerendering, where nobody knows yet and the stylesheet has to choose. */
export const useIsWide = (): boolean | null =>
  useSyncExternalStore(
    subscribe,
    () => window.matchMedia(WIDE).matches,
    () => null,
  );
