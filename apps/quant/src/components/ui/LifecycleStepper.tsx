import { cn } from "@/lib/cn";

export type StepStatus = "done" | "current" | "blocked" | "pending";

export interface LifecycleStep {
  id: string;
  label: string;
  status: StepStatus;
  disabled?: boolean;
}

const STATUS_WORDS: Record<StepStatus, string> = {
  done: "done",
  current: "you are here",
  blocked: "needs fixing",
  pending: "not reached yet",
};

/** Numbered steps of the New strategy form. */
export function LifecycleStepper({
  steps,
  onSelect,
  ariaLabel,
}: {
  steps: LifecycleStep[];
  onSelect: (stepId: string) => void;
  ariaLabel: string;
}) {
  return (
    <nav aria-label={ariaLabel}>
      <ol className="flex flex-wrap gap-x-7 gap-y-1 border-b border-[var(--q-rule)]">
        {steps.map((step, index) => (
          <li key={step.id}>
            <button
              type="button"
              disabled={step.disabled}
              onClick={() => onSelect(step.id)}
              aria-current={step.status === "current" ? "step" : undefined}
              className={cn(
                "inline-flex min-h-11 items-center gap-2 border-b-[3px] text-base font-medium",
                step.status === "current"
                  ? "border-[var(--q-track)] font-semibold"
                  : "border-transparent text-[var(--q-text-secondary)]",
                step.disabled ? "cursor-not-allowed" : "cursor-pointer hover:text-[var(--q-text-primary)]",
              )}
            >
              <span>
                <span className="q-num">{index + 1}.</span> {step.label}
                <span className="sr-only"> ({STATUS_WORDS[step.status]})</span>
              </span>
              {step.status === "blocked" && <span className="text-xs text-[var(--q-negative)]">needs fixing</span>}
            </button>
          </li>
        ))}
      </ol>
    </nav>
  );
}
