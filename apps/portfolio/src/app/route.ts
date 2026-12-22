import { useSyncExternalStore } from "react";
import { SECTIONS, type SectionId } from "@/content/sections";

/**
 * The section a fragment names. Anything after a slash is state for that
 * section ("#apps/dev-tools"), and an unknown name is Home, which is also what
 * the inline script in index.html decides before this module loads.
 */
export function sectionFromHash(hash: string): SectionId {
  const name = hash.replace(/^#/, "").split("/")[0]?.trim();
  return SECTIONS.find((section) => section.id === name)?.id ?? "home";
}

let navigated = false;

function subscribe(onChange: () => void): () => void {
  const onHashChange = () => {
    navigated = true;
    onChange();
  };
  window.addEventListener("hashchange", onHashChange);
  return () => window.removeEventListener("hashchange", onHashChange);
}

/** The section on show. The page is prerendered, and hydrates, as Home. */
export function useSection(): SectionId {
  return useSyncExternalStore(
    subscribe,
    () => sectionFromHash(window.location.hash),
    () => "home",
  );
}

/** True until the first navigation: the section a visitor landed on does not animate in. */
export function useIsLandingView(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => !navigated,
    () => true,
  );
}
