import { type KeyboardEvent, useRef, useState, useSyncExternalStore } from "react";
import { currentVisit } from "@/features/analytics/visit";
import { FAMILIES, FAMILY_IDS, timeOf } from "./events";
import { useFocusKept } from "./focus";
import { clockTime, duration, shortCount, stopwatch } from "./format";
import { useLog } from "./log";
import { barAt, barsOf, heightsOf, isWithin, sliceOf, type Span, spanOf } from "./timeline";

interface VisitCardProps {
  slice: Span | null;
  onSelect: (slice: Span | null) => void;
}

/** The visit in three figures and a strip of bars. */
export function VisitCard(props: VisitCardProps) {
  return (
    <div className="act-card act-visit">
      <Stats />
      <Timeline {...props} />
    </div>
  );
}

function Stats() {
  const { state, events, summary, summaryFailed } = useLog();
  const isMeasured = summary !== null || events.length > 0;
  // Until something is known the page says so. A zero would be a measurement.
  const isPending = !isMeasured && (state === "idle" || state === "loading");
  const isUnknown = !isMeasured && state === "failed";
  const paths = summary?.distinct_paths ?? new Set(events.map(({ page_path }) => page_path)).size;
  return (
    <div
      className="act-stats"
      id="act-stats"
      aria-busy={isPending || undefined}
      data-stale={isPending ? undefined : isUnknown || summaryFailed}
    >
      <div className="act-stat act-stat-lead">
        <span className="act-stat-value" id="act-stat-total">
          {isUnknown ? "-" : shortCount(summary?.total_events ?? events.length)}
        </span>
        <span className="act-stat-label">Events recorded</span>
      </div>
      <div className="act-stat">
        <span className="act-stat-value" id="act-stat-duration">
          {isPending ? "—" : <TimeOnSite />}
        </span>
        <span className="act-stat-label">Time on site</span>
      </div>
      <div className="act-stat">
        <span className="act-stat-value" id="act-stat-paths">
          {isUnknown ? "-" : paths}
        </span>
        <span className="act-stat-label">Sections visited</span>
      </div>
    </div>
  );
}

/** Counts by the second. A tab in the background is woken less often, so it catches up on its return. */
function watchSeconds(onChange: () => void): () => void {
  const timer = window.setInterval(onChange, 1000);
  document.addEventListener("visibilitychange", onChange);
  return () => {
    window.clearInterval(timer);
    document.removeEventListener("visibilitychange", onChange);
  };
}

/** The server knows best when the visit began. It survives a reload, and other pages of the visit. */
function TimeOnSite() {
  const { events, summary } = useLog();
  const second = useSyncExternalStore(watchSeconds, () => Math.floor(Date.now() / 1000));
  const oldest = events.at(-1);
  const startedAt = summary?.first_event_at
    ? Date.parse(summary.first_event_at)
    : oldest
      ? timeOf(oldest)
      : currentVisit()?.startedAt;
  return startedAt ? stopwatch(Math.max(0, second * 1000 - startedAt)) : "-";
}

function Timeline({ slice, onSelect }: VisitCardProps) {
  const { state, events, summary, now } = useLog();
  const strip = useRef<HTMLDivElement>(null);
  const [lastFocused, setLastFocused] = useState<number>();

  const isIdle = state === "idle";
  const span = spanOf(events, summary?.first_event_at, now);
  const bars = isIdle ? [] : barsOf(events, span);
  const heights = heightsOf(bars);
  // The bars move while time goes on. The chosen one is where its newest event is now.
  const chosen = slice && events.find((event) => isWithin(timeOf(event), slice));
  const pressed = chosen ? barAt(timeOf(chosen), span) : undefined;
  // One stop for the Tab key. The arrow keys go from bar to bar.
  const tabStop = [lastFocused, pressed].find((bar) => bar !== undefined && bars[bar]?.total);
  const tabStopOrFirst = tabStop ?? bars.findIndex(({ total }) => total > 0);

  // The events of a bar move on to the next one, and an empty bar is disabled.
  useFocusKept(strip, '[tabindex="0"]');

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const filled = [...event.currentTarget.querySelectorAll<HTMLButtonElement>("button:enabled")];
    const current = Math.max(0, filled.indexOf(document.activeElement as HTMLButtonElement));
    const next = {
      ArrowRight: filled[current + 1],
      ArrowDown: filled[current + 1],
      ArrowLeft: filled[current - 1],
      ArrowUp: filled[current - 1],
      Home: filled[0],
      End: filled.at(-1),
    };
    if (!(event.key in next)) return;
    event.preventDefault();
    next[event.key as keyof typeof next]?.focus();
  }

  return (
    <div className="act-timeline">
      <div className="act-timeline-head">
        <h2 className="act-card-title">Your visit, minute by minute</h2>
        <span className="act-timeline-hint">Select a bar to filter</span>
      </div>
      <div
        className="act-timeline-plot"
        id="act-timeline"
        role="group"
        aria-label="Session timeline. Each bar is a slice of your visit; select one to filter the log."
        data-empty={isIdle ? undefined : !events.length}
        ref={strip}
        onKeyDown={onKeyDown}
      >
        {bars.map(({ total }, index) => {
          const own = sliceOf(index, span);
          const label = `${total} ${total === 1 ? "event" : "events"} around ${clockTime(own.from)}`;
          return (
            <button
              key={index}
              type="button"
              className="act-tl-bar"
              aria-pressed={index === pressed}
              tabIndex={index === tabStopOrFirst ? 0 : -1}
              data-empty={!total || undefined}
              disabled={!total}
              title={label}
              aria-label={label}
              onFocus={() => setLastFocused(index)}
              onClick={() => onSelect(index === pressed ? null : own)}
            >
              {heights[index]?.map(({ family, percent }) => (
                <span
                  key={family}
                  className="act-tl-seg"
                  data-fam={family}
                  style={{ height: `${percent.toFixed(2)}%` }}
                />
              ))}
            </button>
          );
        })}
      </div>
      <div className="act-timeline-axis">
        <span id="act-tl-from">{isIdle ? "start" : `${duration(span.to - span.from)} ago`}</span>
        <span>now</span>
      </div>
      <ul className="act-key">
        {FAMILY_IDS.map((family) => (
          <li key={family} data-fam={family}>
            <i aria-hidden="true" />
            {FAMILIES[family].label}
          </li>
        ))}
      </ul>
    </div>
  );
}
