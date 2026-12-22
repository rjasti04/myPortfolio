import { useSyncExternalStore } from "react";

const never = () => () => {};

/** False in the prerendered page and while React takes it over: for what only works, or only shows, with JavaScript. */
export const useIsHydrated = (): boolean =>
  useSyncExternalStore(
    never,
    () => true,
    () => false,
  );
