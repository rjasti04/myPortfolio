import { StrictMode, useEffect, type ReactNode } from "react";
import { createRoot, hydrateRoot } from "react-dom/client";
import type { AppId } from "./apps.ts";
import { keepForOffline } from "./offline.ts";

type Field = HTMLInputElement | HTMLTextAreaElement;

/** What the visitor typed while this script was on its way. React would put the first visit's value back. */
function typedEarly(): string | null {
  const field = document.querySelector<Field>("[data-main-input]");
  return field && field.value !== field.defaultValue ? field.value : null;
}

/** Types it again, now that somebody listens. */
function TypeAgain({ text }: { text: string }) {
  useEffect(() => {
    const field = document.querySelector<Field>("[data-main-input]")!;
    // React notes what is set on the field itself, and takes anything else for the visitor's typing.
    field.value = field.defaultValue;
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")!.set!.call(field, text);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  }, [text]);
  return null;
}

export function mount(app: AppId, page: ReactNode): void {
  const root = document.getElementById("root");
  if (!root) throw new Error("The page has no #root");
  const early = typedEarly();
  const tree = (
    <StrictMode>
      {page}
      {early !== null && <TypeAgain text={early} />}
    </StrictMode>
  );
  // The dev server's page is not prerendered.
  if (root.firstElementChild) hydrateRoot(root, tree);
  else createRoot(root).render(tree);
  keepForOffline(`/${app}`);
}
