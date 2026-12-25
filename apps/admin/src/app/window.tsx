import { CalendarRange } from "lucide-react";
import { createContext, type FormEvent, type ReactNode, useCallback, useContext, useId, useState } from "react";
import {
  DEFAULT_WINDOW,
  isCustomWindow,
  PRESETS,
  rangeProblem,
  type ReportWindow,
  sameWindow,
  todayIso,
  windowLabel,
} from "@/domain/window";
import { Button } from "@/ui/Button";
import { Dialog } from "@/ui/Dialog";
import { Message } from "@/ui/States";

interface WindowState {
  reportWindow: ReportWindow;
  setReportWindow: (next: ReportWindow) => void;
}

const WindowContext = createContext<WindowState | null>(null);

/**
 * The window Overview and Visitors share (R13). It lives in the admitted part of the page,
 * so it goes with the session, and in memory only (R8): the old page kept it nowhere either.
 */
export function WindowProvider({ children }: { children: ReactNode }) {
  const [reportWindow, setWindow] = useState<ReportWindow>(DEFAULT_WINDOW);
  const setReportWindow = useCallback(
    (next: ReportWindow) => setWindow((current) => (sameWindow(current, next) ? current : next)),
    [],
  );
  return <WindowContext value={{ reportWindow, setReportWindow }}>{children}</WindowContext>;
}

/** The shared window. Put it in each query's key with `windowKey`, so only its answers paint. */
export function useReportWindow(): WindowState {
  const state = useContext(WindowContext);
  if (!state) throw new Error("useReportWindow outside of a WindowProvider");
  return state;
}

const segment =
  "min-h-7 rounded-md px-2.5 text-xs font-medium whitespace-nowrap text-fg-soft transition-colors duration-150 hover:text-fg pointer-coarse:min-h-9 aria-pressed:bg-surface aria-pressed:font-semibold aria-pressed:text-fg aria-pressed:shadow-raise aria-pressed:ring-1 aria-pressed:ring-line";

/** The old `admin.html`'s window buttons: 7, 30, 90 days, a year, or a custom range. */
export function WindowPicker() {
  const { reportWindow, setReportWindow } = useReportWindow();
  const [isPicking, setIsPicking] = useState(false);
  const isCustom = isCustomWindow(reportWindow);
  return (
    <>
      <div
        role="group"
        aria-label="Reporting window"
        className="inline-flex max-w-full flex-wrap items-center gap-0.5 rounded-lg border border-line bg-sunken p-0.5"
      >
        {PRESETS.map(({ days, label }) => (
          <button
            key={days}
            type="button"
            aria-pressed={reportWindow === days}
            className={segment}
            onClick={() => setReportWindow(days)}
          >
            {label}
          </button>
        ))}
        <button
          type="button"
          aria-pressed={isCustom}
          aria-haspopup="dialog"
          className={`${segment} inline-flex items-center gap-1`}
          onClick={() => setIsPicking(true)}
        >
          <CalendarRange aria-hidden size={13} />
          {isCustom ? windowLabel(reportWindow) : "Custom"}
        </button>
      </div>
      {isPicking && (
        <CustomRangeDialog
          initial={isCustom ? reportWindow : null}
          onApply={(range) => {
            setReportWindow(range);
            setIsPicking(false);
          }}
          onReset={() => {
            setReportWindow(DEFAULT_WINDOW);
            setIsPicking(false);
          }}
          onClose={() => setIsPicking(false)}
        />
      )}
    </>
  );
}

interface CustomProps {
  initial: { startDate: string; endDate: string } | null;
  onApply: (range: { startDate: string; endDate: string }) => void;
  onReset: () => void;
  onClose: () => void;
}

/** Two dates, both included, no later than today and at most a year apart. */
function CustomRangeDialog({ initial, onApply, onReset, onClose }: CustomProps) {
  const id = useId();
  const today = todayIso();
  const [startDate, setStart] = useState(initial?.startDate ?? "");
  const [endDate, setEnd] = useState(initial?.endDate ?? today);
  const [problem, setProblem] = useState<string | null>(null);
  const apply = (event: FormEvent) => {
    event.preventDefault();
    const why = rangeProblem(startDate, endDate);
    setProblem(why);
    if (!why) onApply({ startDate, endDate });
  };
  const field =
    "min-h-9 w-full rounded-md border border-edge bg-surface px-2.5 text-sm text-fg shadow-raise pointer-coarse:min-h-11";
  return (
    <Dialog title="Custom date range" onClose={onClose}>
      <form id={id} noValidate onSubmit={apply} className="grid gap-3 sm:grid-cols-2">
        <label className="flex flex-col gap-1 text-xs font-medium text-fg-soft">
          From
          <input
            type="date"
            required
            max={today}
            value={startDate}
            aria-describedby={problem ? `${id}-problem` : undefined}
            onChange={(event) => setStart(event.target.value)}
            className={field}
          />
        </label>
        <label className="flex flex-col gap-1 text-xs font-medium text-fg-soft">
          To
          <input
            type="date"
            required
            max={today}
            value={endDate}
            aria-describedby={problem ? `${id}-problem` : undefined}
            onChange={(event) => setEnd(event.target.value)}
            className={field}
          />
        </label>
        <p className="text-xs text-fg-faint sm:col-span-2">Days are UTC, and both ends are included.</p>
        {problem && (
          <Message tone="bad" id={`${id}-problem`} className="sm:col-span-2">
            {problem}
          </Message>
        )}
        <div className="flex flex-wrap justify-end gap-2 sm:col-span-2">
          <Button look="quiet" className="mr-auto" onClick={onReset}>
            Reset
          </Button>
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" look="primary">
            Apply
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
