import type { ReactNode } from "react";
import { cn } from "@/lib/cn";
import { lineColumn, type LineState, type SignalState, type StepId } from "@/lib/pipeline";

export const SIGNAL_WORDS: Record<SignalState, string> = {
  clear: "clear",
  wait: "waiting for you",
  stop: "stopped",
  idle: "not reached yet",
};

/** Level arm; the waiting arm is notched like a fishtail, the way a distant signal is. */
const ARM = "M-3-5H27V5H-3Z";
const FISHTAIL = "M-3-5H27L21 0 27 5H-3Z";

const FILL: Record<SignalState, string> = {
  clear: "fill-[var(--q-signal-clear)]",
  wait: "fill-[var(--q-signal-wait)] stroke-[var(--q-track)]",
  stop: "fill-[var(--q-signal-stop)]",
  idle: "fill-none stroke-[var(--q-signal-idle)]",
};

/**
 * One semaphore signal. The four states differ in shape as well as colour: arm raised
 * (clear), notched arm level (waiting), striped arm level (stopped), hollow arm (not reached).
 *
 * Pass `label` when the signal stands alone; leave it out when words beside it say the same.
 */
export function Semaphore({ state, label, className }: { state: SignalState; label?: string; className?: string }) {
  return (
    <svg
      viewBox="-10 -62 42 64"
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      data-signal={state}
      className={cn("h-11 w-[1.8rem] shrink-0", className)}
    >
      <path d="M-1.75-40h3.5V-2H7V2H-7V-2h5.25Z" className="fill-[var(--q-track)]" />
      <g transform={state === "clear" ? "translate(0 -33) rotate(-45)" : "translate(0 -33)"}>
        <path d={state === "wait" ? FISHTAIL : ARM} strokeWidth={state === "idle" ? 2 : 1.5} className={FILL[state]} />
        {state === "stop" && <path d="M17-5h4V5h-4Z" className="fill-[var(--q-bg-plate)]" />}
      </g>
    </svg>
  );
}

export const TRACK_LAID = "h-[7px] bg-[var(--q-track)]";
export const TRACK_AHEAD = "q-track-ahead h-[3px]";

/** A strategy's line at phone width: four signals and one train. Reads as one image. */
export function MiniLine({ line, className }: { line: LineState; className?: string }) {
  const column = lineColumn(line);
  return (
    <div
      role="img"
      aria-label={line.steps.map((step) => `${step.label}: ${SIGNAL_WORDS[step.signal]}`).join(", ")}
      className={cn("grid grid-cols-5", className)}
    >
      {line.steps.map((step, index) => {
        const next = line.steps[index + 1];
        return (
          <span key={step.id} className="relative flex h-14 items-end justify-end pb-3">
            <span
              className={cn(
                "absolute inset-x-0",
                index <= column ? cn("bottom-[7px]", TRACK_LAID) : cn("bottom-[9px]", TRACK_AHEAD),
              )}
            />
            {index === column && (
              <span className="q-train absolute right-[36%] bottom-0 h-[21px] w-[64%] max-w-9 bg-[var(--q-accent)]" />
            )}
            {next && <Semaphore state={next.signal} className="h-10 w-[1.65rem]" />}
          </span>
        );
      })}
    </div>
  );
}

/** Step navigation on the strategy page: five named signals on one track. */
export function StepTrack({
  line,
  notes,
  active,
  onSelect,
}: {
  line: LineState;
  notes: Record<StepId, ReactNode>;
  active: StepId;
  onSelect: (step: StepId) => void;
}) {
  const at = line.steps.findIndex((step) => step.id === line.at);
  return (
    <nav aria-label="Steps to paper" className="bg-[var(--q-bg-surface)]">
      <ol className="grid sm:grid-cols-5">
        {line.steps.map((step, index) => {
          const current = step.id === active;
          return (
            <li key={step.id} className="relative max-sm:border-t max-sm:border-[var(--q-rule)] max-sm:first:border-0">
              <button
                type="button"
                onClick={() => onSelect(step.id)}
                aria-current={current ? "step" : undefined}
                className={cn(
                  "flex h-full w-full cursor-pointer gap-3 px-4 py-3 text-left hover:bg-[var(--q-bg-hover)] sm:flex-col sm:gap-0 sm:px-5 sm:pb-5 sm:pt-4",
                  current && "bg-[var(--q-bg-plate)]",
                )}
              >
                <span className="flex items-end gap-1.5 max-sm:flex-1 max-sm:items-center">
                  <Semaphore state={step.signal} />
                  <span
                    className={cn(
                      "text-lg font-semibold sm:pb-1.5",
                      current && "underline decoration-[3px] underline-offset-[5px]",
                    )}
                  >
                    {step.label}
                  </span>
                </span>
                <span
                  aria-hidden="true"
                  className={cn("-mx-5 max-sm:hidden", index <= at ? TRACK_LAID : cn("my-0.5", TRACK_AHEAD))}
                />{" "}
                <span className="font-sans text-xs font-normal text-[var(--q-text-secondary)] max-sm:max-w-[45%] max-sm:self-center max-sm:text-right sm:mt-3">
                  <span className="sr-only"> Signal {SIGNAL_WORDS[step.signal]}. </span>
                  {notes[step.id]}
                </span>
              </button>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

export interface SignalCheck {
  key: string;
  state: SignalState;
  label: ReactNode;
  value?: ReactNode;
  action?: ReactNode;
}

/** A list of conditions, each with its own signal. */
export function SignalChecks({ id, checks }: { id?: string; checks: readonly SignalCheck[] }) {
  return (
    <ul id={id} className="divide-y divide-[var(--q-rule)]">
      {checks.map((check) => (
        <li key={check.key} className="flex items-center gap-3 py-2">
          <Semaphore state={check.state} />
          <span className="min-w-0 flex-1">
            <span className="sr-only">{SIGNAL_WORDS[check.state]}: </span>
            {check.label}
          </span>
          {check.value && <span className="text-right text-xs text-[var(--q-text-secondary)]">{check.value}</span>}
          {check.action}
        </li>
      ))}
    </ul>
  );
}
