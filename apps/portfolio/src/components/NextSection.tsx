import { sectionLabel, type SectionId } from "@/content/sections";
import { Icon } from "./Icon";
import { SectionLink } from "./SectionLink";

/** The link at the foot of a section that carries on to the next one. */
export function NextSection({ to }: { to: SectionId }) {
  return (
    <footer className="section-next-bridge">
      <SectionLink to={to} className="section-next-bridge-link">
        <span>Continue to {sectionLabel(to)}</span>
        <Icon name="chevron-right" />
      </SectionLink>
    </footer>
  );
}
