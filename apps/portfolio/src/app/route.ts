import { flushSync } from "react-dom";
import { SECTIONS, sectionLabel, type SectionId } from "@/content/sections";
import { matches } from "@/lib/media";
import { createStore } from "@/lib/store";
import { announcement } from "./announcer";
import { closePanel } from "./panels";

const SITE = "https://rjasti.com/";

export interface View {
  section: SectionId;
  /** False until the first navigation: the section a visitor landed on does not animate in. */
  navigated: boolean;
  /** Set when a view transition brought the section in, which then replaces its own entrance animation. */
  transitioned: boolean;
}

const view = createStore<View>({ section: "home", navigated: false, transitioned: false });

export const useView = view.useValue;
export const currentView = view.get;
export const currentSection = (): SectionId => view.get().section;

/** What the browser tab and a screen reader call a view. */
export const viewName = (section: SectionId): string => (section === "ai" ? "Ask my AI" : sectionLabel(section));

/**
 * The section a fragment names, or null. None at all is Home, so Back from the
 * first section opened leads there. Anything after a slash is state for the
 * section ("#apps/dev-tools").
 */
export function sectionFromHash(hash: string): SectionId | null {
  const name = hash.replace(/^#/, "").split("/")[0]?.trim() || "home";
  return SECTIONS.find((section) => section.id === name)?.id ?? null;
}

/** Each view is a page to the visitor, so a tab, a bookmark and a shared link name the one on show. */
function describePage(section: SectionId): void {
  const isHome = section === "home";
  document.title = isHome ? "Rajeev Jasti | Principal Data Engineer" : `${viewName(section)} | Rajeev Jasti`;
  const url = isHome ? SITE : `${SITE}#${section}`;
  document.querySelector('link[rel="canonical"]')?.setAttribute("href", url);
  document.querySelector('meta[property="og:url"]')?.setAttribute("content", url);
}

function show(section: SectionId, transitioned: boolean): void {
  // The DOM has to be final before focus moves and before a transition takes its picture.
  flushSync(() => {
    view.set({ section, navigated: true, transitioned });
    // Only a new view is announced, not the one the visitor landed on.
    announcement.set(viewName(section));
  });
  describePage(section);
  document.getElementById(section)?.focus({ preventScroll: true });
}

let transitions = 0;

/**
 * Slides from one view to the next with the View Transitions API. The two carry
 * different names on purpose: under one name the browser would morph the
 * scrolled old view into the new one, a long vertical fly-in.
 */
function transitionTo(section: SectionId, onShown?: () => void): void {
  const current = view.get();
  const outgoing = document.getElementById(current.section);
  const incoming = document.getElementById(section);
  const canSlide = "startViewTransition" in document && !matches("reducedMotion");
  if (section === current.section || !canSlide || !outgoing || !incoming) {
    show(section, section === current.section && current.transitioned);
    onShown?.();
    return;
  }

  const root = document.documentElement;
  const id = ++transitions;
  const position = (target: SectionId) => SECTIONS.findIndex((candidate) => candidate.id === target);
  root.dataset.routeDirection = position(section) > position(current.section) ? "forward" : "back";
  outgoing.style.viewTransitionName = "route-out";

  const transition = document.startViewTransition(() => {
    outgoing.style.viewTransitionName = "";
    incoming.style.viewTransitionName = "route-in";
    show(section, true);
    onShown?.();
  });
  // It rejects when the next navigation cuts this one short, which is no error.
  transition.ready.catch(() => {});
  void transition.finished.finally(() => {
    incoming.style.viewTransitionName = "";
    if (id === transitions) delete root.dataset.routeDirection;
  });
}

/** Goes to a section. `onShown` runs once it is on screen, for a caller that then moves focus further in. */
export function navigate(section: SectionId, onShown?: () => void): void {
  closePanel();
  transitionTo(section, () => {
    // Instant: this is a new page, not a scroll through the old one.
    window.scrollTo({ top: 0, behavior: "instant" });
    onShown?.();
  });
  if (window.location.hash !== `#${section}`) window.history.pushState(null, "", `#${section}`);
}

/** Goes to the next section in reading order, or the previous. */
export function navigateBy(step: 1 | -1): void {
  const next = SECTIONS[SECTIONS.findIndex(({ id }) => id === currentSection()) + step];
  if (next) navigate(next.id);
}

/** Opens the page at its fragment and follows the address from then on. Call once, before React hydrates. */
export function startRouter(): void {
  const section = sectionFromHash(window.location.hash) ?? "home";
  view.set({ ...view.get(), section });
  describePage(section);
  if (!window.location.hash || window.location.hash === "#about") window.scrollTo(0, 0);

  // Back, forward and typed addresses. A fragment that names no section, such
  // as the skip link's, moves focus into the view without changing it.
  window.addEventListener("hashchange", () => {
    transitionTo(sectionFromHash(window.location.hash) ?? currentSection());
  });
}
