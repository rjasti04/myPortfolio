import { Eye, EyeOff, Lock } from "lucide-react";
import { messageOf } from "@/api/client";
import { useSavedAnswer } from "@/api/steps";
import type { Answer, PlannedAnswer } from "@/api/types";
import { answerText } from "@/domain/detail";
import { ANSWER_SOURCES, label } from "@/domain/labels";
import { Button } from "@/ui/Button";
import { Panel } from "@/ui/Panel";
import { Tag } from "@/ui/Tag";

/** What Hunter would answer to the employer's questions. */
export function Answers({ plan, company }: { plan: PlannedAnswer[]; company: string | null }) {
  return (
    <Panel title="Planned answers" count={plan.length || undefined}>
      {!plan.length && (
        <p className="border-t border-line px-4 py-5 text-soft sm:px-5">No application questions were found.</p>
      )}
      <ul>
        {plan.map((answer) => (
          <li
            key={answer.question_key}
            className="grid gap-x-5 gap-y-1 border-t border-line px-4 py-3 sm:px-5 md:grid-cols-2"
          >
            <div className="min-w-0 [overflow-wrap:anywhere]">
              <p className="font-semibold">{answer.question_text}</p>
              <p className="mt-1 flex flex-wrap gap-1.5">
                <Tag tone={answer.source === "ask" ? "you" : "plain"}>{label(ANSWER_SOURCES, answer.source)}</Tag>
                {answer.required && <Tag>Required</Tag>}
              </p>
            </div>
            <div className="min-w-0 [overflow-wrap:anywhere]">
              <Value answer={answer} company={company} />
            </div>
          </li>
        ))}
      </ul>
    </Panel>
  );
}

interface ValueProps {
  answer: PlannedAnswer;
  /** The employer's key. An answer can be for one employer only. */
  company: string | null;
}

function Value({ answer, company }: ValueProps) {
  if (answer.answer_mode === "decline") return <p className="text-soft">Declined to answer</p>;
  if (answer.sensitivity === "special" || answer.masked) return <Private answer={answer} company={company} />;
  if (answer.answer_mode === "ask") return <p className="text-soft">You answer this on the form</p>;
  return <p className="whitespace-pre-wrap">{answerText(answer.value)}</p>;
}

/** Hunter gives a sensitive answer only where the user has said so, and declines otherwise. */
function sentText(saved: Answer | null): string {
  if (!saved) return "No saved answer";
  return saved.answer_mode === "saved" ? answerText(saved.value) : "Declined to answer";
}

/** A sensitive answer. It is fetched when it is asked for, and forgotten when it is hidden. */
function Private({ answer, company }: ValueProps) {
  const { mutate, data, reset, isPending, isSuccess, error } = useSavedAnswer();
  return (
    <>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        {isSuccess ? (
          <p className="whitespace-pre-wrap">{sentText(data)}</p>
        ) : (
          <p className="inline-flex items-center gap-1.5 text-sm text-soft">
            <Lock aria-hidden size={14} /> Private
          </p>
        )}
        <Button
          look="quiet"
          icon={isSuccess ? EyeOff : Eye}
          isBusy={isPending}
          aria-label={`${isSuccess ? "Hide" : "Show"} answer: ${answer.question_text}`}
          onClick={() => (isSuccess ? reset() : mutate({ planned: answer, company }))}
        >
          {isSuccess ? "Hide" : "Show answer"}
        </Button>
      </div>
      {error && (
        <p role="alert" className="text-sm font-semibold text-bad-text">
          {messageOf(error)}
        </p>
      )}
    </>
  );
}
