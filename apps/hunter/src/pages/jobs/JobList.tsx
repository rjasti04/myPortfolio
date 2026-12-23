import { clsx } from "clsx";
import { Columns3, List, type LucideIcon } from "lucide-react";
import { type KeyboardEvent, useMemo, useRef, useState } from "react";
import type { Applications } from "@/api/types";
import { useJobsView } from "@/app/jobs-view";
import { filterJobs, isFiltering } from "@/domain/filters";
import { totalsOf } from "@/domain/jobs";
import { statusGroup } from "@/domain/labels";
import { SORTS, sortJobs } from "@/domain/sort";
import { useKeepFocus } from "@/lib/keep-focus";
import { useMedia, WIDE } from "@/lib/media";
import { Select } from "@/ui/Field";
import { Empty } from "@/ui/States";
import { Board } from "./Board";
import { FilterBar } from "./FilterBar";
import { JobGroup } from "./JobGroup";
import { Selection } from "./Selection";

/** The keys that go from job to job. They work while the focus is in the list. */
function step(event: KeyboardEvent<HTMLElement>): void {
  const by = { j: 1, k: -1 }[event.key.toLowerCase()];
  const target = event.target as HTMLElement;
  if (!by || event.metaKey || event.ctrlKey || event.altKey || target.closest("input, select, [role=menu], dialog")) {
    return;
  }
  const links = [...event.currentTarget.querySelectorAll<HTMLElement>("[data-job]")];
  if (!links.length) return;
  event.preventDefault();
  const row = target.closest("[data-row]")?.querySelector<HTMLElement>("[data-job]");
  const at = row ? links.indexOf(row) + by : by > 0 ? 0 : -1;
  links.at(at % links.length)?.focus();
}

export function JobList({ data, now }: { data: Applications; now: number }) {
  const { view, change } = useJobsView();
  const { filters, sort, isBoard } = view;
  const isWide = useMedia(WIDE);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const results = useRef<HTMLDivElement>(null);
  useKeepFocus(results);

  const jobs = data.items;
  const shown = useMemo(() => sortJobs(filterJobs(jobs, filters, now), sort), [jobs, filters, now, sort]);
  const isOn = isFiltering(filters);
  const open = shown.filter(({ status }) => statusGroup(status) !== "closed");
  const closed = shown.filter(({ status }) => statusGroup(status) === "closed");
  // What a filter hides is not picked, whatever was ticked before.
  const canSkip = open.filter(({ id, allowed_moves }) => picked.has(id) && allowed_moves.includes("skipped"));
  // The server's counts cover more than it sends, but not what a filter leaves.
  const counts = isOn ? null : filters.skipped ? data.counts : { ...data.counts, skipped: 0 };
  // Other filters make another list, which starts over.
  const key = JSON.stringify(filters);

  return (
    <>
      <div className="rounded-lg bg-panel px-4 pt-3 pb-4 sm:px-5">
        <FilterBar
          jobs={jobs}
          shown={shown.length}
          all={Math.max(totalsOf(data.counts).all, jobs.length)}
          isWide={isWide}
        />
      </div>

      <div className="mt-4 mb-3 flex items-center justify-between gap-3 lg:mt-5">
        <div
          role="group"
          aria-label="Show the jobs as"
          className="flex shrink-0 rounded-md border border-edge bg-panel p-0.5"
        >
          <Layout icon={List} name="List" isOn={!isBoard} onPick={() => change({ isBoard: false })} />
          <Layout icon={Columns3} name="Board" isOn={isBoard} onPick={() => change({ isBoard: true })} />
        </div>
        {isWide ? (
          <p className="text-sm text-soft">
            <kbd className="rounded border border-line bg-panel px-1.5">J</kbd>{" "}
            <kbd className="rounded border border-line bg-panel px-1.5">K</kbd> go from job to job
          </p>
        ) : (
          <Select
            aria-label="Sort the jobs"
            className="max-w-60"
            value={String(SORTS.findIndex(([, { by, isDown }]) => by === sort.by && isDown === sort.isDown))}
            options={SORTS.map(([text], at) => [String(at), text])}
            onPick={(at) => change({ sort: SORTS[Number(at)]?.[1] })}
          />
        )}
      </div>

      <div ref={results} onKeyDown={step}>
        {!shown.length ? (
          <div className="rounded-lg bg-panel">
            {isOn ? (
              <Empty title="No jobs match these filters">Take one away, or clear them all.</Empty>
            ) : (
              <Empty title="Only skipped jobs here">Choose “Show skipped” to see them.</Empty>
            )}
          </div>
        ) : isBoard ? (
          <Board key={key} jobs={shown} counts={counts} now={now} />
        ) : (
          <div className="grid gap-5">
            <Selection jobs={canSkip} onDone={() => setPicked(new Set())} />
            <JobGroup
              key={`open ${key}`}
              title="Open"
              jobs={open}
              now={now}
              isWide={isWide}
              picked={picked}
              onPick={setPicked}
            />
            {closed.length > 0 && (
              <JobGroup
                key={`closed ${key}`}
                title="Closed"
                jobs={closed}
                now={now}
                isWide={isWide}
                // Where a filter leaves only closed jobs, those are what was asked for.
                fold={isOn && !open.length ? "open" : "closed"}
              />
            )}
          </div>
        )}
      </div>
    </>
  );
}

function Layout({
  icon: Icon,
  name,
  isOn,
  onPick,
}: {
  icon: LucideIcon;
  name: string;
  isOn: boolean;
  onPick: () => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={isOn}
      onClick={onPick}
      className={clsx(
        "inline-flex min-h-8 items-center gap-2 rounded px-3 text-sm font-semibold pointer-coarse:min-h-10",
        isOn ? "bg-brand text-on-brand" : "hover:bg-brand-tint",
      )}
    >
      <Icon aria-hidden size={16} />
      {name}
    </button>
  );
}
