import { useSyncExternalStore } from "react";

/** Up to here one match fills the screen (R13). worldcup.module.css has the same number. */
const PHONE = "(width <= 640px)";

const subscribe = (listener: () => void) => {
  const query = window.matchMedia(PHONE);
  query.addEventListener("change", listener);
  return () => query.removeEventListener("change", listener);
};

/** Null while prerendering, where nobody knows yet and the stylesheet has to choose. */
export const useIsPhone = (): boolean | null =>
  useSyncExternalStore(
    subscribe,
    () => window.matchMedia(PHONE).matches,
    () => null,
  );
