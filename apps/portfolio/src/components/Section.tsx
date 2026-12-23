import type { ReactNode } from "react";
import { useView } from "@/app/route";
import type { SectionId } from "@/content/sections";

/**
 * One of the page's views. The inline script in index.html sets the same two
 * classes before React loads, so the server's markup can differ from the DOM.
 */
export function Section({ id, children }: { id: SectionId; children: ReactNode }) {
  const { section, navigated, transitioned } = useView();
  const classes = ["active"];
  // Either one stops the entrance animation.
  if (!navigated && id !== "home") classes.push("is-boot-target");
  if (transitioned) classes.push("is-route-swap");
  return (
    <section id={id} className={section === id ? classes.join(" ") : undefined} tabIndex={-1} suppressHydrationWarning>
      {children}
    </section>
  );
}
