import { useMove } from "@/api/changes";
import { isConflict, messageOf } from "@/api/client";
import type { Application, MovedApplication } from "@/api/types";
import { useNotify } from "@/app/notices";
import { type Question, useAsk } from "@/app/questions";
import { closes, titleOf } from "@/domain/jobs";
import { statusLabel } from "@/domain/labels";

function questionFor(job: Application, to: string): Question | null {
  if (job.status === "submitted" && to === "awaiting_submission") {
    // The server drops the record of the submission and the copy of its answers.
    return {
      title: "Move back to Applying?",
      body: "This removes the record that you applied and the saved copy of the answers. The tailored resume stays.",
      confirm: "Move back",
      isDestructive: true,
    };
  }
  if (!closes(to)) return null;
  return {
    title: `Move to ${statusLabel(to)}?`,
    body: "This closes the application. It moves to Closed.",
    confirm: `Move to ${statusLabel(to)}`,
    isDestructive: true,
  };
}

/** Moving a job from a list: asks where it has to, says what happened, and offers the way back. */
export function useMoves() {
  const move = useMove();
  const notify = useNotify();
  const ask = useAsk();

  const run = async (job: Application, to: string, said: string): Promise<void> => {
    if (move.isPending) return;
    try {
      const answer = await move.mutateAsync({ job, to });
      notify({ text: said, action: undoOf(answer) });
    } catch (error) {
      notify({ text: messageOf(error), tone: "error" });
    }
  };

  const undoOf = ({ application, allowed_actions }: MovedApplication) => {
    if (!allowed_actions.includes("undo")) return undefined;
    const undo = async (): Promise<void> => {
      try {
        await move.mutateAsync({ job: application, to: "undo" });
        notify({ text: "Move undone." });
      } catch (error) {
        // Too late, or changed since. Anything else can be tried again.
        notify({
          text: messageOf(error),
          tone: "error",
          action: isConflict(error) ? undefined : { label: "Undo", hint, run: undo },
        });
      }
    };
    const hint = `Undo: move ${titleOf(application)} back`;
    return { label: "Undo", hint, run: undo };
  };

  return {
    /** The status the job is on its way to, for the button that was pressed. */
    movingTo: move.isPending ? move.variables.to : null,
    /** One press, no question: Undo is on offer. */
    skip: (job: Application) => run(job, "skipped", `Skipped ${titleOf(job)}.`),
    reopen: (job: Application) => run(job, "queued", `Reopened ${titleOf(job)} as ${statusLabel("queued")}.`),
    moveTo: async (job: Application, to: string) => {
      const question = questionFor(job, to);
      if (question && !(await ask(question))) return;
      await run(job, to, `Moved ${titleOf(job)} to ${statusLabel(to)}.`);
    },
  };
}
