import { type RefObject, useEffect } from "react";
import { trapTab } from "@/lib/focus";
import { matches } from "@/lib/media";
import { createStore } from "@/lib/store";

/** The header's panels and the bottom bar's. One is open at a time. */
export type PanelName = "menu" | "more" | "customizer" | "account";

const openPanel = createStore<PanelName | null>(null);

function setPanel(next: PanelName | null): void {
  openPanel.set(next);
  // The stylesheet dims the page behind an open panel from these.
  document.body.classList.toggle("nav-open", next === "menu" && matches("compact"));
  document.body.classList.toggle("dropdown-open", next !== null && next !== "menu");
}

export const closePanel = (): void => setPanel(null);
export const togglePanel = (name: PanelName): void => setPanel(openPanel.get() === name ? null : name);
export const useOpenPanel = openPanel.useValue;

/** Closes an open panel on Escape and on a click outside it, and keeps Tab inside unless told not to. */
export function usePanelDismissal(
  isOpen: boolean,
  panel: RefObject<HTMLElement | null>,
  trigger: RefObject<HTMLElement | null>,
  { trapsTab = true } = {},
): void {
  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      // A dialog over the panel has the keyboard, and gives focus back to it.
      if (panel.current?.closest("[inert]")) return;
      if (trapsTab && event.key === "Tab" && panel.current) trapTab(event, panel.current);
      if (event.key !== "Escape" || event.defaultPrevented) return;
      closePanel();
      trigger.current?.focus();
    };
    const onClick = (event: MouseEvent) => {
      // The path as it was at the click: the press may have removed its own button since.
      const path = event.composedPath();
      if (![panel.current, trigger.current].some((element) => element && path.includes(element))) closePanel();
    };
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("click", onClick);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("click", onClick);
    };
  }, [isOpen, panel, trapsTab, trigger]);
}
