import { useSyncExternalStore } from "react";

const never = () => () => {};

/** False in the prerendered page and while React takes it over: for what depends on now, or on where the visitor is. */
export const useIsHydrated = (): boolean =>
  useSyncExternalStore(
    never,
    () => true,
    () => false,
  );
