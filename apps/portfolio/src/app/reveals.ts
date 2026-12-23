import { matches } from "@/lib/media";

const STAGGER_MS = 80;
const STAGGERED_GRIDS = ".stats-grid, .skills-grid, .hobbies-grid, .app-grid";

/** Hiding what the visitor is already looking at, only to fade it back in, would be a flash. */
function isOnScreen(element: Element): boolean {
  const { top, bottom, height } = element.getBoundingClientRect();
  return height > 0 && top < window.innerHeight && bottom > 0;
}

/**
 * Fades each `.reveal` element in as it is first scrolled to. The stylesheet
 * hides them only under `reveals-armed`, set here once each one is watched, so a
 * failure leaves the page readable.
 */
export function startReveals(): () => void {
  const reveal = (element: Element) => element.classList.add("active");
  if (matches("reducedMotion")) {
    document.querySelectorAll(".reveal").forEach(reveal);
    return () => {};
  }

  const viewport = new IntersectionObserver(
    (entries) => {
      for (const { isIntersecting, target } of entries) {
        if (!isIntersecting) continue;
        reveal(target);
        viewport.unobserve(target);
      }
    },
    { threshold: 0.1, rootMargin: "0px 0px -40px 0px" },
  );

  const watched = new WeakSet<Element>();
  function watch(): void {
    for (const element of document.querySelectorAll(".reveal:not(.active)")) {
      if (watched.has(element)) continue;
      watched.add(element);
      if (isOnScreen(element)) reveal(element);
      else viewport.observe(element);
    }
    for (const grid of document.querySelectorAll(STAGGERED_GRIDS)) {
      grid.querySelectorAll<HTMLElement>(".reveal").forEach((child, index) => {
        child.style.setProperty("--reveal-delay", `${index * STAGGER_MS}ms`);
      });
    }
  }

  watch();
  document.documentElement.classList.add("reveals-armed");
  // React replaces a view's content when it cannot use the prerendered one, and
  // the dev server prerenders none.
  const views = new MutationObserver(watch);
  for (const view of document.querySelectorAll("section")) views.observe(view, { childList: true });

  return () => {
    views.disconnect();
    viewport.disconnect();
    document.documentElement.classList.remove("reveals-armed");
  };
}
