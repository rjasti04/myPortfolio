import { ExternalLink } from "lucide-react";
import { TAB_LABELS } from "@/domain/labels/shell";
import type { Tab } from "@/domain/permissions";
import { ButtonAnchor } from "@/ui/Button";
import { PageHead, Panel } from "@/ui/Layout";

/** A tab not rebuilt yet: it says so, and leads to the same tab on the live page. */
export function StillToCome({ tab }: { tab: Tab }) {
  const name = TAB_LABELS[tab];
  return (
    <>
      <PageHead title={name} />
      <Panel title="Still to come">
        <p className="max-w-prose text-fg-soft">
          {name} is still being rebuilt here. Until it is, it is on the current admin page.
        </p>
        <ButtonAnchor href={`/admin.html#${tab}`} look="primary" icon={ExternalLink} className="mt-3">
          Open {name} on the current page
        </ButtonAnchor>
      </Panel>
    </>
  );
}
