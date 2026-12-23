import { createContext, type ReactNode, useCallback, useContext, useState } from "react";
import { type Filters, NO_FILTERS } from "@/domain/filters";
import { DEFAULT_SORT, type Sort } from "@/domain/sort";

export interface JobsView {
  filters: Filters;
  sort: Sort;
  isBoard: boolean;
  isMoreOpen: boolean;
}

const START: JobsView = { filters: NO_FILTERS, sort: DEFAULT_SORT, isBoard: false, isMoreOpen: false };

interface Value {
  view: JobsView;
  change: (patch: Partial<JobsView>) => void;
  filter: (patch: Partial<Filters>) => void;
}

const JobsViewContext = createContext<Value | null>(null);

export function useJobsView(): Value {
  const value = useContext(JobsViewContext);
  if (!value) throw new Error("useJobsView outside of its provider");
  return value;
}

/** How Jobs is shown. It lasts while the page is open and is written nowhere: a search can name an employer. */
export function JobsViewProvider({ children }: { children: ReactNode }) {
  const [view, setView] = useState(START);
  const change = useCallback((patch: Partial<JobsView>) => setView((before) => ({ ...before, ...patch })), []);
  const filter = useCallback(
    (patch: Partial<Filters>) => setView((before) => ({ ...before, filters: { ...before.filters, ...patch } })),
    [],
  );
  return <JobsViewContext value={{ view, change, filter }}>{children}</JobsViewContext>;
}
