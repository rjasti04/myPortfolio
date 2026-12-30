import { useEffect, useEffectEvent, useLayoutEffect } from "react";

/** The part of the address after the #, without it. Typed by hand it may have capitals. */
export const currentHash = () => window.location.hash.slice(1).toLowerCase();

/**
 * The page is prerendered as a first visit sees it, so what the address and this
 * browser hold is put in once React has taken over, before the next paint.
 */
export function useAddress(onOpen: () => void, onHash: (hash: string) => void): void {
  const open = useEffectEvent(onOpen);
  const follow = useEffectEvent(onHash);
  useLayoutEffect(() => {
    open();
    delete document.documentElement.dataset.pending;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the rule does not know effect events yet
  }, []);
  useEffect(() => {
    const onChange = () => follow(currentHash());
    window.addEventListener("hashchange", onChange);
    return () => window.removeEventListener("hashchange", onChange);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- as above
  }, []);
}

/** Names the open view in the address, without a step in the history. */
export const showHash = (hash: string) =>
  window.history.replaceState(null, "", `${window.location.pathname}${window.location.search}#${hash}`);

/** Once something is changed, a shared link's own settings no longer say what is on the page. */
export function dropSearch(): void {
  if (window.location.search) window.history.replaceState(null, "", window.location.pathname + window.location.hash);
}
