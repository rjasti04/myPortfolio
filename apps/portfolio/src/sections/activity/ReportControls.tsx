import { Fragment, Suspense, useRef, useState } from "react";
import { Icon } from "@/components/Icon";
import { lazyPart } from "@/lib/lazy-part";
import { isRange, rangeLabel } from "./period";
import { loadReport, showReport, useReport } from "./report";

const Calendar = lazyPart(() => import("./Calendar"));

const PRESETS = [
  { days: 7, label: "7 days" },
  { days: 30, label: "30 days" },
  { days: 90, label: "90 days" },
  { days: 365, label: "1 year" },
];
const DEFAULT_DAYS = 30;

const timeLabel = (time: number): string =>
  new Date(time).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });

/** Which days the report covers, and how old it is. */
export function ReportControls({ isShown }: { isShown: boolean }) {
  const { period, report, isLoading, updatedAt } = useReport();
  const [isChoosing, setIsChoosing] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const custom = useRef<HTMLButtonElement>(null);
  const range = isRange(period) ? period : null;
  // Their stylesheet comes with the report, so they wait for it.
  const isReady = isLoading || report !== null;

  async function refresh() {
    if (isRefreshing) return;
    setIsRefreshing(true);
    await loadReport();
    setIsRefreshing(false);
  }

  return (
    <div className="admin-controls" id="app-act-controls" hidden={!isShown || !isReady}>
      <div className="admin-window" id="app-act-window" role="group" aria-label="Reporting window">
        {PRESETS.map(({ days, label }) => (
          <Fragment key={days}>
            <button
              type="button"
              className="admin-window-btn"
              data-days={days}
              aria-pressed={period === days}
              onClick={() => showReport(days)}
            >
              {label}
            </button>{" "}
          </Fragment>
        ))}
        <button
          type="button"
          className="admin-window-btn"
          id="app-act-custom-btn"
          data-custom="true"
          aria-pressed={range !== null}
          aria-haspopup="dialog"
          aria-expanded={isChoosing}
          ref={custom}
          onClick={() => setIsChoosing(true)}
        >
          <span>{range ? rangeLabel(range) : "Custom"}</span>
        </button>
      </div>
      <span className="admin-updated" id="app-act-updated" role="status">
        {updatedAt !== null && `Updated ${timeLabel(updatedAt)}`}
      </span>{" "}
      <button
        type="button"
        className="admin-refresh"
        id="app-act-refresh"
        title="Refresh app activity"
        aria-label="Refresh app activity"
        // Not `disabled`, which would take the keyboard focus from it.
        aria-busy={isRefreshing || undefined}
        onClick={() => void refresh()}
      >
        <Icon name="rotate-right" />
      </button>
      {isChoosing && (
        <Suspense fallback={null}>
          <Calendar
            anchor={custom}
            range={range}
            onApply={showReport}
            onReset={() => showReport(DEFAULT_DAYS)}
            onClose={() => setIsChoosing(false)}
          />
        </Suspense>
      )}
    </div>
  );
}
