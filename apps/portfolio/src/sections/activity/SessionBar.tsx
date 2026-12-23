import { Fragment, useEffect, useRef } from "react";
import { Icon } from "@/components/Icon";
import { latency } from "@/features/analytics/latency";
import { watchBarFit } from "./bar-fit";
import { useCopying } from "./copying";
import { shortCount } from "./format";
import { type Health, refreshLog, useIsLoading, useLog } from "./log";

/** Whether the page can show the visit, which visit it is, and the way its events take. */
export function SessionBar({ onRefresh }: { onRefresh: () => void }) {
  const { state, visitId } = useLog();
  const isLoading = useIsLoading();
  const { copy, state: copied, label } = useCopying("Session");
  const bar = useRef<HTMLDivElement>(null);
  useEffect(() => (bar.current ? watchBarFit(bar.current) : undefined), []);

  // About the page, not the stream: without that one, Refresh still brings the events.
  const isWorking = state !== "failed";
  return (
    <div className="act-bar" ref={bar}>
      <span className="act-bar-identity">
        <span
          className="act-live"
          id="act-live"
          data-status={isWorking ? "connected" : "error"}
          role="status"
          aria-live="polite"
        >
          <span className="act-live-dot" aria-hidden="true" />
          <span id="act-live-label">{isWorking ? "Live" : "Disconnected"}</span>
        </span>
        <button
          type="button"
          className="act-session"
          id="activity-session-pill"
          aria-label="Copy the full session ID"
          title={visitId ? "Click to copy this session ID" : undefined}
          data-copy-state={copied}
          disabled={!visitId}
          onClick={() => visitId && void copy(visitId)}
        >
          <span className="act-session-label">{label}</span>
          <span className="act-session-value" id="current-session-id">
            {visitId ?? (state === "failed" ? "None" : "—")}
          </span>
          <Icon name="copy" />
        </button>
      </span>
      <Chain />
      <button
        type="button"
        className="act-refresh"
        id="activity-refresh-btn"
        title="Refresh"
        // Not `disabled`, which would take the keyboard focus from it. It looks the same.
        aria-disabled={isLoading || undefined}
        style={isLoading ? { cursor: "progress", opacity: 0.65 } : undefined}
        onClick={() => {
          if (isLoading) return;
          onRefresh();
          void refreshLog();
        }}
      >
        <Icon name={isLoading ? "circle-notch" : "sync-alt"} className={isLoading ? "fa-spin" : undefined} />
        <span className="act-refresh-label">Refresh</span>
      </button>
    </div>
  );
}

interface Stage {
  id: string;
  name: string;
  health: Health;
  title?: string;
}

/** Everything here was measured, by this browser or by the server. */
function Chain() {
  const { state } = useLog();
  const lastTrip = latency.useValue().trips.at(-1);
  const nothing = state === "idle" ? "—" : "-";
  return (
    <div className="act-chain no-swipe">
      {useStages().map(({ id, name, health, title }) => (
        <Fragment key={id}>
          <span className="act-stage" id={`act-stage-${id}`} data-health={health} title={title}>
            <i className="act-stage-dot" aria-hidden="true" />
            {name}
          </span>
          {id !== "postgres" && <span className="act-chain-link" aria-hidden="true" />}
        </Fragment>
      ))}
      <span className="act-chain-latency" title="Round-trip time of the last API request">
        <b id="act-latency">{lastTrip === undefined ? nothing : Math.round(lastTrip)}</b> ms
      </span>
    </div>
  );
}

const RECENT_MS = 120_000;
const GOOD_MS = 150;
const SLOW_MS = 300;

/** By the time that all but the slowest twentieth stay under. */
function healthOfApi(trips: readonly number[]): Health {
  const slow = [...trips].sort((a, b) => a - b)[Math.ceil(trips.length * 0.95) - 1];
  if (slow === undefined) return "idle";
  if (slow < GOOD_MS) return "ok";
  return slow < SLOW_MS ? "warn" : "error";
}

function useStages(): Stage[] {
  const { state, events, summary, pipeline, lastEventAt, now } = useLog();
  const { trips, serverMs } = latency.useValue();
  const browser: Stage = { id: "browser", name: "Browser", health: "idle" };
  const api: Stage = { id: "api", name: "API", health: "idle" };
  const kafka: Stage = { id: "kafka", name: "Kafka", health: "idle" };
  const postgres: Stage = { id: "postgres", name: "Postgres", health: "idle" };
  const stages = [browser, api, kafka, postgres];
  if (state === "idle") return stages;

  if (lastEventAt !== null) browser.health = now - lastEventAt < RECENT_MS ? "ok" : "warn";
  browser.title = `${events.length} events captured in this browser`;

  api.health = healthOfApi(trips);
  api.title = `FastAPI worker${serverMs === null ? "" : ` - ${Math.round(serverMs)}ms server time`}`;

  const queue = pipeline?.stages?.kafka;
  if (!queue) {
    kafka.title = "Queue depth not reported by the API yet";
  } else if (!queue.mode || queue.mode === "bypass") {
    kafka.health = "bypass";
    kafka.title = "Broker bypassed - events go straight to the database";
  } else {
    kafka.health = queue.health ?? "ok";
    const lag = queue.lag ?? null;
    kafka.title = `${shortCount(queue.messages ?? 0)} messages${lag === null ? "" : `, lag ${lag}`}`;
  }

  postgres.health = pipeline?.stages?.postgres?.health ?? (summary ? "ok" : "idle");
  postgres.title = summary
    ? `${shortCount(summary.total_events)} rows written for this session`
    : "No rows written yet";
  return stages;
}
