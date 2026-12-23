import { useId, useState } from "react";
import type { Application } from "@/api/types";
import { type Column, columnsOf } from "@/domain/jobs";
import { Pager, pageWithin } from "@/ui/Pager";
import { Status } from "@/ui/Trail";
import { JobActions } from "./JobActions";
import { Age, Fit, JobLink, NoReply, Source } from "./JobFacts";

const SIZE = 5;

/** The jobs in eight columns, from found to closed. */
export function Board({
  jobs,
  counts,
  now,
}: {
  jobs: Application[];
  counts: Record<string, number> | null;
  now: number;
}) {
  return (
    // It scrolls sideways, so the keyboard has to reach it. `relative` keeps text for screen
    // readers inside, which would make the page itself as wide.
    <div role="region" aria-label="Board" tabIndex={0} className="relative snap-x overflow-x-auto rounded-lg pb-3">
      <div className="flex min-w-max gap-3">
        {columnsOf(jobs, counts).map((column) => (
          <ColumnOf key={column.id} column={column} now={now} />
        ))}
      </div>
    </div>
  );
}

function ColumnOf({ column: { title, jobs, count }, now }: { column: Column; now: number }) {
  const [page, setPage] = useState(0);
  const id = useId();
  const at = pageWithin(page, SIZE, jobs.length);
  return (
    <section aria-labelledby={id} data-keep-scope className="w-[min(18rem,80vw)] snap-start rounded-lg bg-panel">
      <h2 id={id} tabIndex={-1} className="flex min-h-12 items-center justify-between px-3.5 text-base font-bold">
        {title} <span className="font-medium text-faint">{count}</span>
      </h2>
      {jobs.length ? (
        <ul>
          {jobs.slice(at * SIZE, (at + 1) * SIZE).map((job) => (
            <li key={job.id} data-row className="border-t border-line px-3.5 pt-3 pb-1.5 text-sm">
              <JobLink job={job} />
              {job.company?.trim() && <p>{job.company}</p>}
              <div className="mt-0.5 text-xs text-soft">
                <Source job={job} />
              </div>
              <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1">
                <Status status={job.status} />
                {job.ghosted && <NoReply />}
              </div>
              <div className="mt-1 flex items-center gap-4">
                <Fit job={job} />
                <Age job={job} now={now} />
                <div className="-mr-2 ml-auto">
                  <JobActions job={job} />
                </div>
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <p className="border-t border-line px-3.5 py-4 text-sm text-faint">Nothing here.</p>
      )}
      {jobs.length > SIZE && (
        <div className="border-t border-line">
          <Pager page={at} size={SIZE} total={jobs.length} noun={`jobs in ${title}`} onPage={setPage} />
        </div>
      )}
    </section>
  );
}
