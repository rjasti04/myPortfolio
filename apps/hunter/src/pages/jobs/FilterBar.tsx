import { clsx } from "clsx";
import { SlidersHorizontal, X } from "lucide-react";
import { useId, useRef } from "react";
import type { Application } from "@/api/types";
import { useJobsView } from "@/app/jobs-view";
import {
  type Filters,
  isFiltering,
  MORE,
  moreCount,
  moreOptions,
  moreTitle,
  NO_FILTERS,
  resultLine,
  statusOptions,
} from "@/domain/filters";
import { needsUser } from "@/domain/jobs";
import { Button } from "@/ui/Button";
import { Select, TextInput } from "@/ui/Field";

interface FilterBarProps {
  jobs: Application[];
  shown: number;
  /** All that the server has, which can be more than it sends. */
  all: number;
  isWide: boolean;
}

/** On a phone only the search shows, and the rest unfolds. */
export function FilterBar({ jobs, shown, all, isWide }: FilterBarProps) {
  const { view, change, filter } = useJobsView();
  const { filters, isMoreOpen } = view;
  const search = useRef<HTMLInputElement>(null);
  const id = useId();
  const skipped = jobs.filter(({ status }) => status === "skipped").length;
  const more = MORE.map((key) => ({ key, options: moreOptions(key, jobs, filters[key]) }));
  const canNarrow = more.some(({ options }) => options);
  const isOn = isFiltering(filters);
  const basics = [filters.status, filters.attention, filters.ghosted, filters.skipped].filter(Boolean).length;
  const set = moreCount(filters) + (isWide ? 0 : basics);
  const isCut = all > jobs.length;

  const clear = () => {
    change({ filters: NO_FILTERS });
    search.current?.focus();
  };

  const main = (
    <>
      <div className="flex-[1_1_11rem] lg:max-w-56">
        <Label htmlFor={`${id}-status`}>Status</Label>
        <Select
          id={`${id}-status`}
          name="status"
          value={filters.status}
          options={statusOptions(jobs, filters.status)}
          onPick={(status) => filter({ status })}
        />
      </div>
      <Toggle name="attention" count={jobs.filter(({ status }) => needsUser(status)).length}>
        Needs you
      </Toggle>
      <Toggle name="ghosted" count={jobs.filter(({ ghosted }) => ghosted).length}>
        No reply
      </Toggle>
      {(skipped > 0 || filters.skipped) && (
        <Toggle name="skipped" count={skipped}>
          Show skipped
        </Toggle>
      )}
    </>
  );

  return (
    <form role="search" aria-label="Filter jobs" onSubmit={(event) => event.preventDefault()}>
      <div className="flex items-end gap-2 lg:flex-wrap">
        <div className="min-w-0 flex-[1_1_16rem] lg:min-w-48">
          <Label htmlFor={`${id}-q`}>Search</Label>
          <TextInput
            ref={search}
            id={`${id}-q`}
            type="search"
            name="q"
            maxLength={100}
            autoComplete="off"
            placeholder="Role, company or site"
            value={filters.q}
            onChange={(event) => filter({ q: event.target.value })}
          />
        </div>
        {isWide && main}
        {(canNarrow || !isWide) && (
          <Button
            icon={SlidersHorizontal}
            aria-expanded={isMoreOpen}
            aria-controls={`${id}-more`}
            onClick={() => change({ isMoreOpen: !isMoreOpen })}
          >
            {isWide ? "More filters" : "Filters"}
            {set > 0 && ` (${set})`}
          </Button>
        )}
      </div>

      <div id={`${id}-more`} hidden={!isMoreOpen} className="mt-3 rounded-md bg-inset p-3">
        {!isWide && <div className="mb-3 flex flex-wrap items-end gap-2">{main}</div>}
        <div className="grid grid-cols-[repeat(auto-fill,minmax(11rem,1fr))] gap-3">
          {more.map(
            ({ key, options }) =>
              options && (
                <div key={key}>
                  <Label htmlFor={`${id}-${key}`}>{moreTitle(key)}</Label>
                  <Select
                    id={`${id}-${key}`}
                    name={key}
                    value={filters[key]}
                    options={options}
                    onPick={(value) => filter({ [key]: value })}
                  />
                </div>
              ),
          )}
        </div>
      </div>

      <div className={clsx("flex flex-wrap items-center gap-x-3 gap-y-1", (isOn || isCut) && "mt-3")}>
        <p role="status" className="text-sm text-soft">
          {resultLine(isOn ? shown : null, jobs.length, all)}
        </p>
        {isOn && (
          <Button look="quiet" icon={X} onClick={clear}>
            Clear filters
          </Button>
        )}
      </div>
    </form>
  );
}

const Label = ({ htmlFor, children }: { htmlFor: string; children: string }) => (
  <label htmlFor={htmlFor} className="mb-1 block text-xs font-semibold text-soft">
    {children}
  </label>
);

function Toggle({
  name,
  count,
  children,
}: {
  name: keyof Pick<Filters, "attention" | "ghosted" | "skipped">;
  count: number;
  children: string;
}) {
  const { view, filter } = useJobsView();
  const isOn = view.filters[name];
  return (
    <button
      type="button"
      aria-pressed={isOn}
      onClick={() => filter({ [name]: !isOn })}
      className={clsx(
        "inline-flex min-h-9 items-center gap-2 rounded-full border px-3.5 text-sm font-semibold pointer-coarse:min-h-11",
        isOn ? "border-brand bg-brand text-on-brand" : "border-edge bg-panel hover:bg-brand-tint",
      )}
    >
      {children} <span className={clsx("font-medium", !isOn && "text-faint")}>{count}</span>
    </button>
  );
}
