import { Fragment, type ReactNode, useId } from "react";
import { Icon } from "@/components/Icon";
import { matches } from "@/lib/media";
import { useCopying } from "./copying";
import { describeEvent, familyOf, keyOf, timeOf, type VisitEvent, type Words } from "./events";
import { clockTime, timeAgo } from "./format";
import { MAX_EVENTS, useLog } from "./log";

/** How many events there are to begin with, and more at each press. */
export const PAGE_SIZE = 20;
/** The names in the stylesheet. */
const STREAM_STATES = { idle: "loading", loading: "loading", ready: "ready", failed: "error" };

interface EventLogProps {
  matching: readonly VisitEvent[];
  isFiltered: boolean;
  shown: number;
  onShowMore: () => void;
  /** The events whose data is on show. */
  unfolded: ReadonlySet<string>;
  onUnfold: (unfolded: ReadonlySet<string>) => void;
}

export function EventLog({ matching, isFiltered, shown, onShowMore, unfolded, onUnfold }: EventLogProps) {
  const { state, problem, events } = useLog();
  const isReady = state === "ready";
  const rows = matching.slice(0, shown);
  const left = matching.length - rows.length;

  const status = [`Showing ${rows.length} of ${matching.length} ${isFiltered ? "matching" : "recorded"} event`];
  if (matching.length !== 1) status.push("s");
  if (!isFiltered && events.length >= MAX_EVENTS) status.push(` (most recent ${MAX_EVENTS})`);

  function toggle(key: string) {
    const next = new Set(unfolded);
    if (!next.delete(key)) next.add(key);
    onUnfold(next);
  }

  return (
    <div className="act-card act-log">
      <ul className="act-stream" id="act-stream" data-state={STREAM_STATES[state]}>
        {state === "loading" && <Placeholders />}
        {problem && <Empty title={problem.title} advice={problem.advice} role="alert" />}
        {isReady && <Rows events={rows} unfolded={unfolded} onToggle={toggle} />}
        {isReady &&
          !rows.length &&
          (isFiltered ? (
            <Empty
              title="No events match those filters"
              advice="Try clearing the search, or picking a different family."
            />
          ) : (
            <Empty
              title="Nothing recorded yet"
              advice="Move around the site and your events will appear here within a few seconds."
            />
          ))}
      </ul>
      <div className="act-stream-foot">
        <p className="act-stream-status" id="act-stream-status" role="status" aria-live="polite">
          {state === "loading" && "Loading your events…"}
          {isReady && rows.length > 0 && status.join("")}
        </p>
        <button type="button" className="act-more" id="act-show-more" hidden={!isReady || !left} onClick={onShowMore}>
          {left && isReady ? `Show ${Math.min(PAGE_SIZE, left)} more` : "Show more"}
        </button>
      </div>
    </div>
  );
}

function Empty({ title, advice, role }: { title: string; advice: string; role?: "alert" }) {
  return (
    <li>
      <div className="act-empty" role={role}>
        <b>{title}</b> <span>{advice}</span>
      </div>
    </li>
  );
}

const Placeholders = () =>
  Array.from({ length: 6 }, (_, index) => (
    <li key={index} className="act-ev act-ev-skeleton" aria-hidden="true">
      <span className="act-ev-time">
        <span className="skeleton skeleton-text" />
      </span>
      <span className="act-ev-rail">
        <span className="act-ev-dot" />
      </span>
      <span className="act-ev-say">
        <span className="skeleton skeleton-text" />
      </span>
    </li>
  ));

const MINUTE_MS = 60_000;

/** What the events are grouped under, by their age. */
function groupOf(age: number): string {
  if (age < 2 * MINUTE_MS) return "Just now";
  if (age < 10 * MINUTE_MS) return "Last 10 minutes";
  return age < 60 * MINUTE_MS ? "Earlier this visit" : "Start of the visit";
}

interface RowsProps {
  events: readonly VisitEvent[];
  unfolded: ReadonlySet<string>;
  onToggle: (key: string) => void;
}

function Rows({ events, unfolded, onToggle }: RowsProps) {
  const { now } = useLog();
  const groups = events.map((event) => groupOf(now - timeOf(event)));
  return events.map((event, index) => {
    const key = keyOf(event);
    return (
      <Fragment key={key}>
        {groups[index] !== groups[index - 1] && <li className="act-group">{groups[index]}</li>}
        <EventRow event={event} isUnfolded={unfolded.has(key)} onToggle={() => onToggle(key)} />
      </Fragment>
    );
  });
}

function sentence(words: readonly Words[]): ReactNode[] {
  return words.map((part, index) => {
    if (typeof part === "string") return part;
    if ("strong" in part) return <b key={index}>{part.strong}</b>;
    return (
      <code key={index} className="act-ev-code">
        {part.code}
      </code>
    );
  });
}

interface EventRowProps {
  event: VisitEvent;
  isUnfolded: boolean;
  onToggle: () => void;
}

function EventRow({ event, isUnfolded, onToggle }: EventRowProps) {
  const { now, arriving } = useLog();
  const panelId = useId();
  const { event_type, event_data, created_at } = event;
  const { words, aside } = describeEvent(event);
  const at = timeOf(event);
  const hasData = Object.keys(event_data ?? {}).length > 0;
  const isArriving = arriving === keyOf(event) && !matches("reducedMotion");
  return (
    <li className={isArriving ? "act-ev act-ev-arriving" : "act-ev"} data-fam={familyOf(event)}>
      <span className="act-ev-time">
        <time dateTime={created_at}>{clockTime(at)}</time>
      </span>
      <span className="act-ev-rail" aria-hidden="true">
        <span className="act-ev-dot" />
      </span>
      <span className="act-ev-say">
        <span className="act-ev-text">{sentence(words)}</span>
        <span className="act-ev-side">
          {aside && <span className="act-ev-aside">{aside}</span>}
          {hasData && (
            <button
              type="button"
              className="act-ev-json"
              aria-expanded={isUnfolded}
              aria-controls={panelId}
              aria-label="Show the raw data for this event"
              onClick={onToggle}
            >
              {"{\u00a0} data"}
            </button>
          )}
          <span className="act-ev-ago">{timeAgo(at, now)}</span>
        </span>
      </span>
      {hasData && (
        <div className="act-ev-panel" id={panelId} hidden={!isUnfolded}>
          <EventData type={event_type} json={JSON.stringify(event_data, null, 2)} />
        </div>
      )}
    </li>
  );
}

function EventData({ type, json }: { type: string; json: string }) {
  const { copy, state, label } = useCopying("Copy");
  return (
    <>
      <div className="act-ev-panel-head">
        <span className="act-ev-panel-label">{type}</span>
        <button
          type="button"
          className="act-copy-json"
          aria-label="Copy this event as JSON"
          data-copy-state={state}
          onClick={() => void copy(json)}
        >
          <Icon name="copy" />
          <span className="act-copy-label">{label}</span>
        </button>
      </div>
      <pre className="act-ev-pre">{json}</pre>
    </>
  );
}
