/**
 * More room than it needs before the chain goes back to the first row. The bar's text
 * changes width all the time, and at the limit the chain would jump up and down.
 */
const REJOIN_SLACK_PX = 16;

const pixels = (length: string): number => parseFloat(length) || 0;

/** From the left of the first item to the right of the last one. It is the same in one row and in two. */
function widthOfItems(row: HTMLElement): number {
  const first = row.firstElementChild as HTMLElement;
  const last = row.lastElementChild as HTMLElement;
  return last.offsetLeft + last.offsetWidth - first.offsetLeft;
}

/**
 * Puts the chain on the bar's first row whenever it fits there. The stylesheet stacks a
 * narrow bar unless `data-chain-inline` is set: how much fits depends on the text, so no
 * breakpoint can tell.
 */
export function watchBarFit(bar: HTMLElement): () => void {
  const [identity, chain, refresh] = bar.children as unknown as [HTMLElement, HTMLElement, HTMLElement];
  const pill = identity.lastElementChild as HTMLButtonElement;
  const watched = [bar, identity.firstElementChild, pill, chain.lastElementChild, refresh] as Element[];
  let frame = 0;

  const observer = new ResizeObserver(() => {
    // What scrolls has to be in reach of the keyboard, and what does not is no stop for it.
    if (chain.scrollWidth > chain.clientWidth) chain.tabIndex = 0;
    else chain.removeAttribute("tabindex");
    // It is hidden, or has no visit to name yet: what it will hold cannot be measured.
    if (!bar.clientWidth || pill.disabled) return;
    const barStyle = getComputedStyle(bar);
    const chainStyle = getComputedStyle(chain);
    const room = bar.clientWidth - pixels(barStyle.paddingLeft) - pixels(barStyle.paddingRight);
    const chainFrame = pixels(chainStyle.paddingLeft) + pixels(chainStyle.paddingRight);
    const chainWidth = widthOfItems(chain) + chainFrame + chain.offsetWidth - chain.clientWidth;
    const needed = widthOfItems(identity) + chainWidth + refresh.offsetWidth + 2 * pixels(barStyle.columnGap);

    const isInline = bar.hasAttribute("data-chain-inline");
    const fits = needed <= room - (isInline ? 0 : REJOIN_SLACK_PX);
    if (fits === isInline) return;
    // This changes the bar's height. An observer that sees its own change reports an error.
    observer.disconnect();
    bar.toggleAttribute("data-chain-inline", fits);
    frame = requestAnimationFrame(observe);
  });
  const observe = () => watched.forEach((element) => observer.observe(element));
  observe();
  return () => {
    cancelAnimationFrame(frame);
    observer.disconnect();
  };
}
