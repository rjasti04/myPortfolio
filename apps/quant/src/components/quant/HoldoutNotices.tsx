import { Link } from "react-router-dom";
import type { FamilyHoldoutOut, SourceHoldoutOut } from "@/api/types";
import { InlineAlert } from "@/components/ui";
import { fmtDate, humanize } from "@/lib/format";
import { strategyHref } from "@/lib/pipeline";

export function HoldoutProvenanceNotices({
  familyHoldout,
  sourceHoldout,
}: {
  familyHoldout?: FamilyHoldoutOut | null;
  sourceHoldout?: SourceHoldoutOut | null;
}) {
  if (!familyHoldout && !sourceHoldout) return null;
  const link = (holdout: FamilyHoldoutOut | SourceHoldoutOut) => (
    <Link
      to={strategyHref(holdout.deployment_id)}
      className="font-semibold text-[var(--q-accent)] underline underline-offset-4"
    >
      {holdout.deployment_name}, version {holdout.version}
    </Link>
  );
  return (
    <div className="space-y-2">
      {familyHoldout && (
        <InlineAlert
          tone={familyHoldout.own ? "info" : "warning"}
          title={
            familyHoldout.own ? "This version has had its one-time holdout" : "The one-time holdout is already spent"
          }
        >
          {link(familyHoldout)} used it on {fmtDate(familyHoldout.used_at, { time: false })}.{" "}
          {familyHoldout.count > 1
            ? `This family has now run ${familyHoldout.count} of them, and each later one counts as a trial.`
            : familyHoldout.own
              ? ""
              : "That recent data is no longer unseen for strategies of this family."}
        </InlineAlert>
      )}
      {sourceHoldout && (
        <InlineAlert tone="info" title={`The list ${humanize(sourceHoldout.preset)} was used in a holdout before`}>
          {link(sourceHoldout)} used it on {fmtDate(sourceHoldout.used_at, { time: false })}.
        </InlineAlert>
      )}
    </div>
  );
}
