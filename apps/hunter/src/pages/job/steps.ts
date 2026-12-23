import { useEffect, useRef } from "react";
import { messageOf } from "@/api/client";
import { type Step, useStep } from "@/api/steps";
import type { JobDetail } from "@/api/types";
import { useNotify } from "@/app/notices";
import { type Question, useAsk } from "@/app/questions";
import { isByHunter, titleOfDetail } from "@/domain/detail";
import { closes } from "@/domain/jobs";
import { blockReasonLabel, statusLabel } from "@/domain/labels";
import type { Claims } from "./claims";

/** What is asked first, for a step that is hard to take back. */
function questionFor(step: Step): Question | null {
  if (step.is === "applied") {
    return {
      title: "Mark as applied?",
      body: "This records the application as sent and keeps this resume as the record.",
      confirm: "Mark applied",
    };
  }
  if (step.is === "resolve_uncertain") {
    return step.outcome === "submitted"
      ? {
          title: "Mark it as submitted?",
          body: "This records the application as sent and keeps its resume as the record.",
          confirm: "It was submitted",
        }
      : {
          title: "Mark it as not submitted?",
          body: "It goes back to Ready for review, so you can approve it again or submit it yourself.",
          confirm: "It was not submitted",
        };
  }
  if (step.is === "outcome" && closes(step.outcome)) {
    const name = statusLabel(step.outcome);
    return {
      title: `Record "${name}"?`,
      body: "This closes the application. It moves to Closed.",
      confirm: `Record ${name}`,
      isDestructive: true,
    };
  }
  return null;
}

/** What is said once it is done. `after` is the job as it is then. */
function describe(step: Step, after: JobDetail): string {
  const { status, block_reason } = after.application;
  switch (step.is) {
    case "tailor":
      if (status === "needs_input" && block_reason) return `Waiting on: ${blockReasonLabel(block_reason)}.`;
      return `The tailored resume for ${titleOfDetail(after)} is ready.`;
    case "approve":
      return isByHunter(after)
        ? "Approved. Hunter will submit it at the next open slot."
        : "Approved. Submit it on the employer's site, then mark it applied.";
    case "unschedule":
      return "Taken off the schedule. It is back in Ready for review.";
    case "resolve_uncertain":
      return step.outcome === "submitted" ? "Marked as submitted." : "Back in Ready for review.";
    case "applied":
      return "Marked as applied.";
    case "outcome":
      return `Outcome recorded: ${statusLabel(step.outcome)}.`;
    case "reopen":
      return `Reopened as ${statusLabel(step.to)}.`;
    case "undo":
      return "Move undone.";
    case "skip":
      return "Skipped. It is now under Closed.";
    case "employer_switch":
      return "Switched to the employer's site. Hunter will tailor it again there.";
  }
}

/** Taking a step: asks where it has to, one at a time, and says what came of it. */
export function useSteps(id: string, detail: JobDetail, { own }: Claims) {
  const { mutateAsync, isPending, variables, error } = useStep(id);
  const notify = useNotify();
  const ask = useAsk();
  const isHere = useRef(true);
  useEffect(() => {
    isHere.current = true;
    return () => void (isHere.current = false);
  }, []);

  const take = async (step: Step, job = detail.application): Promise<void> => {
    if (isPending) return;
    const question = questionFor(step);
    if (question && !(await ask(question))) return;
    // Tailoring takes a while, and the reader may have gone on to another page.
    const wayBack = () =>
      isHere.current
        ? undefined
        : { label: "Open it", hint: `Open ${titleOfDetail(detail)}`, to: `/jobs/${detail.application.id}` };
    try {
      const after = await own(() => mutateAsync({ job, step }));
      const undo = () => take({ is: "undo" }, after.application);
      const canUndo = step.is === "skip" && after.allowed_actions.includes("undo");
      notify({
        text: describe(step, after),
        action: canUndo ? { label: "Undo", hint: `Undo: move ${titleOfDetail(after)} back`, run: undo } : wayBack(),
      });
    } catch (failure) {
      // On this page the reason stands next to the buttons.
      if (!isHere.current || step.is === "undo") {
        notify({ text: messageOf(failure), tone: "error", action: wayBack() });
      }
    }
  };

  return {
    take: (step: Step) => void take(step),
    /** The step that is on its way. */
    taking: isPending ? variables.step : null,
    problem: error && variables ? { step: variables.step.is, text: messageOf(error) } : null,
  };
}

export type Steps = ReturnType<typeof useSteps>;
