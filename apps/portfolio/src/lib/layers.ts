import { focusableIn, trapTab } from "./focus";

/**
 * Everything that covers the page while it is open, in the order it opened. The
 * top one, and only it, answers Escape and Tab, and everything outside it is
 * inert: a focus trap alone does not hold a screen reader's browse cursor.
 */
interface Layer {
  element: HTMLElement;
  onEscape: () => void;
}

const layers: Layer[] = [];

/** What syncInert marked, so it never clears an `inert` that belongs to something else. */
const markedInert = new Set<Element>();

function syncInert(): void {
  for (const element of markedInert) element.removeAttribute("inert");
  markedInert.clear();

  let node: Element | null = layers.at(-1)?.element ?? null;
  while (node && node !== document.body) {
    for (const sibling of node.parentElement?.children ?? []) {
      // A toast raised over a dialog still has to be announced.
      if (sibling === node || sibling.hasAttribute("aria-live") || sibling.hasAttribute("inert")) continue;
      sibling.setAttribute("inert", "");
      markedInert.add(sibling);
    }
    node = node.parentElement;
  }
}

/** Bubble phase, so a control inside the layer can keep Escape for itself with preventDefault(). */
function onKeyDown(event: KeyboardEvent): void {
  const top = layers.at(-1);
  if (!top) return;
  if (event.key === "Tab") trapTab(event, top.element);
  if (event.key === "Escape" && !event.defaultPrevented) {
    event.preventDefault();
    top.onEscape();
  }
}

export function pushLayer(element: HTMLElement, onEscape: () => void): void {
  if (layers.length === 0) document.addEventListener("keydown", onKeyDown);
  layers.push({ element, onEscape });
  syncInert();
}

/** Takes the layer out wherever it is: layers do not have to close in order. */
export function removeLayer(element: HTMLElement): void {
  const index = layers.findIndex((layer) => layer.element === element);
  if (index === -1) return;
  layers.splice(index, 1);
  if (layers.length === 0) document.removeEventListener("keydown", onKeyDown);
  syncInert();
}

export const hasOpenLayer = (): boolean => layers.length > 0;

/** Gives focus back to `opener`, or keeps it in the top layer when the opener cannot take it. */
export function restoreFocus(opener: Element | null): void {
  if (opener instanceof HTMLElement && opener.isConnected && !opener.closest("[inert]")) {
    opener.focus();
    return;
  }
  const top = layers.at(-1)?.element;
  if (top && !top.contains(document.activeElement)) (focusableIn(top)[0] ?? top).focus();
}

let locks = 0;
let lockedAt = 0;

/** Counted, because layers nest: only the last one to close lets the page scroll again. */
export function lockScroll(): void {
  if (locks++ > 0) return;
  lockedAt = window.scrollY;
  // `position: fixed` with this offset is what stops iOS scrolling the page behind.
  document.body.style.top = `-${lockedAt}px`;
  document.body.classList.add("modal-scroll-locked");
}

export function unlockScroll(): void {
  if (locks === 0 || --locks > 0) return;
  document.body.classList.remove("modal-scroll-locked");
  document.body.style.top = "";
  window.scrollTo(0, lockedAt);
}
