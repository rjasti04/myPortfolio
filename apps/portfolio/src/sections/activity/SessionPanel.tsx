import { type RefObject, useEffect, useRef, useState } from "react";
import { Icon } from "@/components/Icon";
import { FAMILIES, FAMILY_IDS, type Family, familyOf, type VisitEvent } from "./events";
import { EventLog, PAGE_SIZE } from "./EventLog";
import { ALL, type Filter, isFiltering, isMatch } from "./filter";
import { clockTime, shortCount } from "./format";
import { followTheme } from "./hue";
import { openLog, useLog } from "./log";
import { SessionBar } from "./SessionBar";
import { VisitCard } from "./VisitCard";
import { VisitPaths } from "./VisitPaths";

/** How the visitor looks at the log. Each time they come to it, it starts over. */
const FRESH = { filter: ALL, shown: PAGE_SIZE, unfolded: new Set<string>() as ReadonlySet<string> };

/** The log follows once the typing pauses, and not letter by letter. */
const SEARCH_PAUSE_MS = 140;

/** What the site has recorded of this visit: its shape first, then the events. */
export function SessionPanel({ isOpen }: { isOpen: boolean }) {
  const { events } = useLog();
  const [{ filter, shown, unfolded }, setView] = useState(FRESH);
  const [typed, setTyped] = useState("");
  const pause = useRef<number>(undefined);
  const allFamilies = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!isOpen) return;
    setView(FRESH);
    setTyped("");
    const stops = [followTheme(), openLog(), () => window.clearTimeout(pause.current)];
    return () => stops.forEach((stop) => stop());
  }, [isOpen]);

  const change = (next: Partial<Filter>) =>
    setView((view) => ({ ...view, shown: PAGE_SIZE, filter: { ...view.filter, ...next } }));
  function search(query: string) {
    setTyped(query);
    window.clearTimeout(pause.current);
    pause.current = window.setTimeout(() => change({ query }), SEARCH_PAUSE_MS);
  }
  const matching = isFiltering(filter) ? events.filter((event) => isMatch(event, filter)) : events;

  return (
    <>
      <SessionBar onRefresh={() => setView((view) => ({ ...view, shown: PAGE_SIZE }))} />
      <div className="act-shape">
        <VisitCard slice={filter.slice} onSelect={(slice) => change({ slice })} />
        <VisitPaths selected={filter.path} onSelect={(path) => change({ path })} />
      </div>
      <div className="act-card act-filters">
        <label className="act-search">
          <span className="sr-only">Search your events</span>
          <Icon name="magnifying-glass" />
          <input
            type="search"
            id="act-search-input"
            autoComplete="off"
            placeholder="Search a section, a command or event data…"
            value={typed}
            onChange={({ target }) => search(target.value)}
          />
        </label>
        <FamilyChips
          events={events}
          selected={filter.families}
          onSelect={(families) => change({ families })}
          all={allFamilies}
        />
      </div>
      <div id="act-active-filters" className="act-active-wrap">
        {isFiltering(filter) && (
          <ActiveFilter
            filter={filter}
            onClear={() => {
              window.clearTimeout(pause.current);
              setTyped("");
              change(ALL);
              // The button that had the focus goes away with the filter.
              allFamilies.current?.focus();
            }}
          />
        )}
      </div>
      <EventLog
        matching={matching}
        isFiltered={isFiltering(filter)}
        shown={shown}
        onShowMore={() => setView((view) => ({ ...view, shown: view.shown + PAGE_SIZE }))}
        unfolded={unfolded}
        onUnfold={(unfolded) => setView((view) => ({ ...view, unfolded }))}
      />
    </>
  );
}

interface FamilyChipsProps {
  events: readonly VisitEvent[];
  /** None is all of them. */
  selected: ReadonlySet<Family>;
  onSelect: (families: ReadonlySet<Family>) => void;
  all: RefObject<HTMLButtonElement | null>;
}

function FamilyChips({ events, selected, onSelect, all }: FamilyChipsProps) {
  const { state } = useLog();
  const toggle = (family: Family) => {
    const next = new Set(selected);
    if (!next.delete(family)) next.add(family);
    onSelect(next);
  };
  return (
    <div className="act-families" id="act-families" role="group" aria-label="Filter by event family">
      {state !== "idle" && (
        <>
          <button
            type="button"
            className="act-fam act-fam-all"
            aria-pressed={!selected.size}
            onClick={() => onSelect(new Set())}
            ref={all}
          >
            All <span className="act-fam-count">{shortCount(events.length)}</span>
          </button>
          {FAMILY_IDS.map((family) => {
            const { label, icon } = FAMILIES[family];
            const count = events.filter((event) => familyOf(event) === family).length;
            return (
              <button
                key={family}
                type="button"
                className="act-fam"
                data-family={family}
                aria-pressed={selected.has(family)}
                disabled={!count}
                title={`${label}: ${count} of ${events.length} events`}
                onClick={() => toggle(family)}
              >
                <Icon name={icon} /> {label} <span className="act-fam-count">{shortCount(count)}</span>
              </button>
            );
          })}
        </>
      )}
    </div>
  );
}

function ActiveFilter({ filter, onClear }: { filter: Filter; onClear: () => void }) {
  const { query, families, path, slice } = filter;
  const parts: [string, string][] = [];
  if (query.trim()) parts.push(["matching ", query.trim()]);
  for (const family of families) parts.push(["", FAMILIES[family].label]);
  if (path !== null) parts.push(["on ", path]);
  if (slice) parts.push(["around ", clockTime(slice.from)]);
  return (
    <div className="act-active">
      <Icon name="filter" />
      <span>
        Showing events{" "}
        {parts.map(([before, what], index) => (
          <span key={before + what}>
            {index > 0 && ", "}
            {before}
            <b>{what}</b>
          </span>
        ))}
      </span>
      <button type="button" className="act-active-clear" id="act-clear-filters" onClick={onClear}>
        Clear all
      </button>
    </div>
  );
}
