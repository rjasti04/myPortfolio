import type { ComponentPropsWithoutRef } from "react";
import { navigate } from "@/app/route";
import type { SectionId } from "@/content/sections";

interface SectionLinkProps extends Omit<ComponentPropsWithoutRef<"a">, "href" | "onClick"> {
  to: SectionId;
}

/** A link to one of the page's sections. Without this script it is a plain fragment link. */
export function SectionLink({ to, ...rest }: SectionLinkProps) {
  return (
    <a
      href={`#${to}`}
      data-target={to}
      onClick={(event) => {
        event.preventDefault();
        navigate(to);
      }}
      {...rest}
    />
  );
}
