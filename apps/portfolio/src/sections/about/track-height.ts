import { type RefObject, useLayoutEffect } from "react";

/** Room between a card's last line and the dots over its foot. */
const SPARE_PX = 30;

/**
 * The carousel's cards lie on top of each other, so the track cannot take its
 * height from them. This gives it the tallest one's, again whenever `ruler`
 * changes size: an element as wide as the track whose own height does not follow
 * from it. That includes the view being shown, before which nothing has a size.
 */
export function useTrackHeight(
  ruler: RefObject<HTMLElement | null>,
  track: RefObject<HTMLElement | null>,
  isCarousel: boolean,
): void {
  useLayoutEffect(() => {
    const element = track.current;
    if (!isCarousel || !element || !ruler.current) return;
    const observer = new ResizeObserver(() => {
      // First back to the stylesheet's minimum. The cards stretch to the track,
      // so they would report its own height, and it would grow every time.
      element.style.height = "";
      const tallest = Math.max(...[...element.children].map((card) => card.scrollHeight));
      if (tallest > 0) element.style.height = `${tallest + SPARE_PX}px`;
    });
    observer.observe(ruler.current);
    return () => {
      observer.disconnect();
      element.style.height = "";
    };
  }, [isCarousel, ruler, track]);
}
