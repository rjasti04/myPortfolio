import type { ReactNode } from "react";
import { useIsLandingView, useSection } from "@/app/route";
import type { SectionId } from "@/content/sections";

/**
 * One of the page's views. The inline script in index.html sets the same two
 * classes before React loads, so the server's markup can differ from the DOM.
 */
export function Section({ id, children }: { id: SectionId; children: ReactNode }) {
  const isActive = useSection() === id;
  const isLanding = useIsLandingView() && id !== "home";
  const className = isLanding ? "active is-boot-target" : "active";
  return (
    <section id={id} className={isActive ? className : undefined} tabIndex={-1} suppressHydrationWarning>
      {children}
    </section>
  );
}
