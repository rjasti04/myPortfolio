import type { ComponentPropsWithoutRef } from "react";
import type { SectionId } from "@/content/sections";

interface SectionLinkProps extends Omit<ComponentPropsWithoutRef<"a">, "href"> {
  to: SectionId;
}

/** A link to one of the page's sections. */
export function SectionLink({ to, ...rest }: SectionLinkProps) {
  return <a href={`#${to}`} data-target={to} {...rest} />;
}
