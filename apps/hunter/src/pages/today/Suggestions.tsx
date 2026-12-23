import { Check, X } from "lucide-react";
import { useRef } from "react";
import { useDecide } from "@/api/changes";
import { messageOf } from "@/api/client";
import type { Suggestion } from "@/api/types";
import { useNotify } from "@/app/notices";
import { type Question, useAsk } from "@/app/questions";
import { shortNameOf } from "@/domain/jobs";
import { humanize, statusLabel } from "@/domain/labels";
import { useKeepFocus } from "@/lib/keep-focus";
import { Button } from "@/ui/Button";
import { Panel } from "@/ui/Panel";

/** These close or record something, so they are asked about first. */
const QUESTIONS: Record<string, (name: string) => Question> = {
  submitted: () => ({
    title: "Mark as applied?",
    body: "This records the application as sent and keeps its resume as the record.",
    confirm: "Mark as applied",
  }),
  rejected: (name) => ({
    title: `Mark ${name} as rejected?`,
    body: "This closes the application. It stays in Jobs under Closed.",
    confirm: "Mark as rejected",
    isDestructive: true,
  }),
  withdrawn: (name) => ({
    title: `Mark ${name} as withdrawn?`,
    body: "This closes the application. It stays in Jobs under Closed.",
    confirm: "Mark as withdrawn",
    isDestructive: true,
  }),
};

/** Changes that Hunter read out of the mail, each waiting for a yes or no. */
export function Suggestions({ items }: { items: Suggestion[] }) {
  const list = useRef<HTMLDivElement>(null);
  useKeepFocus(list);
  if (!items.length) return null;
  return (
    <div ref={list}>
      <Panel title="From your mail" count={items.length}>
        <ul>
          {items.map((item) => (
            <Row key={item.id} item={item} />
          ))}
        </ul>
      </Panel>
    </div>
  );
}

function Row({ item }: { item: Suggestion }) {
  const decide = useDecide();
  const notify = useNotify();
  const ask = useAsk();
  const name = shortNameOf(item);
  const to = statusLabel(item.to_state);

  const answer = async (isAccepted: boolean) => {
    const question = isAccepted && QUESTIONS[item.to_state];
    if (question && !(await ask(question(name)))) return;
    try {
      await decide.mutateAsync({ suggestion: item, isAccepted });
      notify({ text: isAccepted ? `Marked ${name} as ${to}.` : "Suggestion dismissed." });
    } catch (error) {
      notify({ text: messageOf(error), tone: "error" });
    }
  };

  const facts = [
    item.from_state ? `${statusLabel(item.from_state)} → ${to}` : to,
    item.source !== "mail" && `from ${humanize(item.source)}`,
    item.confidence !== null && `${Math.round(Number(item.confidence) * 100)}% sure`,
  ].filter(Boolean);
  const pressed = decide.isPending ? decide.variables.isAccepted : null;

  return (
    <li className="border-t border-line px-4 py-3 sm:px-5">
      <p className="font-semibold">{name}</p>
      <p className="text-sm text-soft">{facts.join(" · ")}</p>
      <div className="mt-2 flex flex-wrap gap-2">
        <Button
          icon={Check}
          aria-label={`Mark ${name} as ${to}`}
          isBusy={pressed === true}
          onClick={() => pressed === null && void answer(true)}
          data-keep
        >
          Mark as {to}
        </Button>
        <Button
          look="quiet"
          icon={X}
          aria-label={`Dismiss the suggestion for ${name}`}
          isBusy={pressed === false}
          onClick={() => pressed === null && void answer(false)}
        >
          Dismiss
        </Button>
      </div>
    </li>
  );
}
