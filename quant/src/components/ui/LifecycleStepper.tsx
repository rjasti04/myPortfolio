import { AlertTriangle, CheckCircle2, Circle, CircleDot } from "lucide-react";
import { cn } from "@/lib/cn";

export type StepStatus = "done" | "current" | "blocked" | "pending";

export interface LifecycleStep {
  id: string;
  label: string;
  status: StepStatus;
  detail?: string;
  disabled?: boolean;
}

export function LifecycleStepper({
  steps,
  onSelect,
  ariaLabel = "Research lifecycle",
}: {
  steps: LifecycleStep[];
  onSelect?: (stepId: string) => void;
  ariaLabel?: string;
}) {
  return (
    <nav aria-label={ariaLabel} className="overflow-x-auto pb-1">
      <ol className="flex min-w-max items-center gap-1.5">
        {steps.map((step, index) => {
          const Icon =
            step.status === "done"
              ? CheckCircle2
              : step.status === "current"
                ? CircleDot
                : step.status === "blocked"
                  ? AlertTriangle
                  : Circle;

          const toneClass =
            step.status === "done"
              ? "border-[var(--q-positive-border)] bg-[var(--q-positive-soft)] text-[var(--q-positive)]"
              : step.status === "current"
                ? "border-[var(--q-accent-border)] bg-[var(--q-accent-soft)] text-[var(--q-accent)]"
                : step.status === "blocked"
                  ? "border-[var(--q-warning-border)] bg-[var(--q-warning-soft)] text-[var(--q-warning)]"
                  : "border-[var(--q-border-subtle)] bg-[var(--q-bg-inset)] text-[var(--q-text-muted)]";

          const content = (
            <>
              <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span className="font-medium">{step.label}</span>
              {step.detail && (
                <span className="text-[11px] opacity-80">· {step.detail}</span>
              )}
            </>
          );

          return (
            <li key={step.id} className="flex items-center gap-1.5">
              {onSelect ? (
                <button
                  type="button"
                  disabled={step.disabled}
                  onClick={() => {
                    if (!step.disabled) onSelect(step.id);
                  }}
                  aria-current={step.status === "current" ? "step" : undefined}
                  className={cn(
                    "inline-flex items-center gap-1.5 rounded-[var(--q-radius-sm)] border px-2.5 py-1.5 text-xs transition-colors",
                    step.disabled
                      ? "cursor-not-allowed opacity-65"
                      : "cursor-pointer hover:border-[var(--q-border-strong)]",
                    toneClass
                  )}
                >
                  {content}
                </button>
              ) : (
                <span
                  aria-current={step.status === "current" ? "step" : undefined}
                  className={cn(
                    "inline-flex items-center gap-1.5 rounded-[var(--q-radius-sm)] border px-2.5 py-1.5 text-xs",
                    toneClass
                  )}
                >
                  {content}
                </span>
              )}
              {index < steps.length - 1 && (
                <span className="text-xs text-[var(--q-text-muted)]" aria-hidden="true">
                  →
                </span>
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
