import { clsx } from "clsx";
import { ArrowDown, ArrowUp, ChevronRight } from "lucide-react";
import { type ReactNode, useId, useState } from "react";
import type { Application } from "@/api/types";
import { useJobsView } from "@/app/jobs-view";
import { titleOf } from "@/domain/jobs";
import { DEFAULT_SORT, firstWay, type SortKey } from "@/domain/sort";
import { Pager, pageWithin } from "@/ui/Pager";
import { Status } from "@/ui/Trail";
import { JobActions } from "./JobActions";
import { Age, Fit, JobLink, NoReply, Source } from "./JobFacts";

const SIZE = 25;

interface JobGroupProps {
  title: string;
  jobs: Application[];
  now: number;
  isWide: boolean;
  /** Folded away, or folded out, with a button to change it. */
  fold?: "open" | "closed";
  picked?: ReadonlySet<string>;
  onPick?: (picked: ReadonlySet<string>) => void;
}

/** One group of jobs: a table where there is room, and two-line rows where there is not. */
export function JobGroup({ title, jobs, now, isWide, fold, picked, onPick }: JobGroupProps) {
  const { sort } = useJobsView().view;
  const [page, setPage] = useState({ at: 0, sort });
  const [isOpen, setIsOpen] = useState(fold !== "closed");
  const id = useId();
  // Another order starts at its first page.
  const at = pageWithin(page.sort === sort ? page.at : 0, SIZE, jobs.length);
  const rows = jobs.slice(at * SIZE, (at + 1) * SIZE);
  const picking = picked && onPick ? { picked, onPick } : undefined;
  const heading = (
    <>
      {title} <span className="font-medium text-faint">{jobs.length}</span>
    </>
  );

  return (
    <section aria-labelledby={id} className="rounded-lg bg-panel" data-keep-scope>
      <h2 id={id} tabIndex={-1} className="flex min-h-12 items-center px-4 text-lg font-bold sm:px-5">
        {fold ? (
          <button
            type="button"
            aria-expanded={isOpen}
            onClick={() => setIsOpen(!isOpen)}
            className="-ml-1.5 inline-flex min-h-10 items-center gap-1.5 rounded-md pr-2"
          >
            <ChevronRight aria-hidden size={18} className={clsx("transition-transform", isOpen && "rotate-90")} />
            <span>{heading}</span>
          </button>
        ) : (
          <span>{heading}</span>
        )}
      </h2>
      {isOpen && (
        <>
          {!jobs.length ? (
            <p className="border-t border-line px-4 py-6 text-soft sm:px-5">Nothing in progress.</p>
          ) : isWide ? (
            <Table label={title} rows={rows} now={now} picking={picking} />
          ) : (
            <ul>
              {rows.map((job) => (
                <Row key={job.id} job={job} now={now} picking={picking} />
              ))}
            </ul>
          )}
          {jobs.length > SIZE && (
            <div className="border-t border-line">
              <Pager
                page={at}
                size={SIZE}
                total={jobs.length}
                noun={fold ? "closed jobs" : "jobs"}
                onPage={(next) => setPage({ at: next, sort })}
              />
            </div>
          )}
        </>
      )}
    </section>
  );
}

interface Picking {
  picked: ReadonlySet<string>;
  onPick: (picked: ReadonlySet<string>) => void;
}

const canSkip = ({ allowed_moves }: Application) => allowed_moves.includes("skipped");

function withJobs(picked: ReadonlySet<string>, jobs: Application[], isPicked: boolean): Set<string> {
  const next = new Set(picked);
  for (const { id } of jobs) {
    if (isPicked) next.add(id);
    else next.delete(id);
  }
  return next;
}

const tick = "size-4 accent-brand";
/** The box is small. What reacts to a press is not. */
const tickArea = "grid size-9 place-items-center pointer-coarse:size-11";

function Tick({ job, picking }: { job: Application; picking: Picking }) {
  return (
    <label className={tickArea}>
      <input
        type="checkbox"
        className={tick}
        aria-label={`Select ${titleOf(job)}`}
        checked={picking.picked.has(job.id)}
        onChange={(event) => picking.onPick(withJobs(picking.picked, [job], event.target.checked))}
      />
    </label>
  );
}

function TickAll({ jobs, picking }: { jobs: Application[]; picking: Picking }) {
  const possible = jobs.filter(canSkip);
  const count = possible.filter(({ id }) => picking.picked.has(id)).length;
  return (
    <label className={tickArea}>
      <input
        type="checkbox"
        className={tick}
        aria-label="Select all jobs on this page"
        disabled={!possible.length}
        checked={count > 0 && count === possible.length}
        ref={(node) => {
          if (node) node.indeterminate = count > 0 && count < possible.length;
        }}
        onChange={(event) => picking.onPick(withJobs(picking.picked, possible, event.target.checked))}
      />
    </label>
  );
}

const cell = "border-t border-line px-2.5 py-1 text-left align-middle";

function Table({ label, rows, now, picking }: { label: string; rows: Application[]; now: number; picking?: Picking }) {
  return (
    <div className="relative overflow-x-auto">
      <table className="w-full border-collapse text-sm" aria-label={`${label} jobs`}>
        <thead>
          <tr>
            {picking && (
              <th scope="col" className="w-12 border-t border-line pl-3.5">
                <TickAll jobs={rows} picking={picking} />
              </th>
            )}
            <Head by="status" className={picking ? "" : "pl-5"}>
              Status
            </Head>
            <Head by="role">Role</Head>
            <Head by="company">Company</Head>
            <Head by="source">Source</Head>
            <Head by="fit">Fit</Head>
            <Head by="changed">Age</Head>
            <th scope="col" className={cell}>
              <span className="sr-only">Actions</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((job) => (
            <tr key={job.id} data-row className="h-12 hover:bg-inset">
              {picking && (
                <td className="border-t border-line pl-3.5">{canSkip(job) && <Tick job={job} picking={picking} />}</td>
              )}
              <td className={clsx(cell, "whitespace-nowrap", !picking && "pl-5")}>
                <span className="flex items-center gap-2">
                  <Status status={job.status} />
                  {job.ghosted && <NoReply />}
                </span>
              </td>
              <td className={clsx(cell, "min-w-52")}>
                <JobLink job={job} />
              </td>
              <td className={cell}>{job.company?.trim() || <span className="text-faint">–</span>}</td>
              <td className={clsx(cell, "text-soft")}>
                <Source job={job} />
              </td>
              <td className={cell}>
                <Fit job={job} />
              </td>
              <td className={cell}>
                <Age job={job} now={now} />
              </td>
              <td className={clsx(cell, "pr-3")}>
                <JobActions job={job} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** A column's head. A press sorts by it, another turns it round, and a third goes back to the start. */
function Head({ by, className, children }: { by: SortKey; className?: string; children: ReactNode }) {
  const { view, change } = useJobsView();
  const { sort } = view;
  const isSorted = sort.by === by;
  const first = firstWay(by);
  const next = !isSorted ? first : sort.isDown === first.isDown ? { by, isDown: !first.isDown } : DEFAULT_SORT;
  const Arrow = sort.isDown ? ArrowDown : ArrowUp;
  return (
    <th
      scope="col"
      aria-sort={isSorted ? (sort.isDown ? "descending" : "ascending") : undefined}
      className={clsx(cell, className)}
    >
      <button
        type="button"
        onClick={() => change({ sort: next })}
        className={clsx(
          "-mx-1.5 inline-flex min-h-8 items-center gap-1 rounded px-1.5 text-xs font-semibold hover:bg-brand-tint",
          isSorted ? "text-ink" : "text-soft",
        )}
      >
        {children}
        {isSorted && <Arrow aria-hidden size={14} />}
      </button>
    </th>
  );
}

function Row({ job, now, picking }: { job: Application; now: number; picking?: Picking }) {
  const company = job.company?.trim();
  return (
    <li data-row className="flex items-start gap-1 border-t border-line py-2 pr-2 pl-4">
      {picking && canSkip(job) && (
        <div className="-ml-3">
          <Tick job={job} picking={picking} />
        </div>
      )}
      <div className="min-w-0 flex-1 py-1.5">
        <JobLink job={job} />
        {company && <p className="text-sm">{company}</p>}
        <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
          <Status status={job.status} />
          {job.ghosted && <NoReply />}
        </div>
        <div className="mt-1 flex flex-wrap gap-x-3 text-xs text-soft">
          <div>
            <Source job={job} />
          </div>
          {job.fit_score !== null && <span>Fit {Math.round(job.fit_score)}</span>}
          <Age job={job} now={now} />
        </div>
      </div>
      <JobActions job={job} isShort />
    </li>
  );
}
