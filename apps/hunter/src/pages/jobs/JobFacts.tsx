import { Link } from "react-router-dom";
import { clsx } from "clsx";
import type { Application } from "@/api/types";
import { fitBand } from "@/domain/filters";
import { ageOf, titleOf } from "@/domain/jobs";
import { employerLabel, provenanceLabel } from "@/domain/labels";

/** The role, as the way to the job. */
export function JobLink({ job, className }: { job: Application; className?: string }) {
  return (
    <Link
      to={`/jobs/${job.id}`}
      data-job={job.id}
      className={clsx("rounded font-semibold underline-offset-4 hover:underline", className)}
    >
      {titleOf(job)}
    </Link>
  );
}

export function Age({ job, now }: { job: Application; now: number }) {
  const age = ageOf(job, now);
  if (!age) return <span className="text-faint">–</span>;
  return (
    <time dateTime={age.iso} title={age.long} className="text-soft">
      <span aria-hidden>{age.short}</span>
      <span className="sr-only">{age.long}</span>
    </time>
  );
}

const FIT = { strong: "bg-brand text-brand-text", fair: "bg-edge text-ink", weak: "bg-edge text-faint" };

/** The score, over a line as long as it is high. */
export function Fit({ job }: { job: Application }) {
  const band = fitBand(job.fit_score);
  if (!band) return <span className="text-faint">–</span>;
  const score = Math.round(Number(job.fit_score));
  const [bar, text] = FIT[band].split(" ");
  return (
    <span className="inline-block w-9">
      <span className={clsx("block text-sm leading-tight font-semibold", text)}>
        {score}
        <span className="sr-only"> of 100</span>
      </span>
      <span aria-hidden className="mt-0.5 block h-[3px] rounded-full bg-line">
        <span className={clsx("block h-full rounded-full", bar)} style={{ width: `${Math.min(100, score)}%` }} />
      </span>
    </span>
  );
}

export function Source({ job }: { job: Application }) {
  const employer = employerLabel(job);
  return (
    <>
      <span className="block">{provenanceLabel(job) || "–"}</span>
      {employer && <span className="block text-xs text-faint">{employer}</span>}
    </>
  );
}

export const NoReply = () => (
  <span className="rounded border border-line px-1.5 text-xs leading-5 font-semibold whitespace-nowrap text-soft">
    No reply
  </span>
);
