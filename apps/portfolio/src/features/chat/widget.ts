/** Whether the chat in the corner is open. */
import { currentView, useView, type View } from "@/app/route";
import { createStore } from "@/lib/store";

/** The view it was opened in. Going anywhere makes another one, and so closes it. */
const openedIn = createStore<View | null>(null);

export const openWidget = (): void => openedIn.set(currentView());
export const closeWidget = (): void => openedIn.set(null);

export function useIsWidgetOpen(): boolean {
  const view = useView();
  return openedIn.useValue() === view;
}
