import { Check, Copy, Mail, X } from "lucide-react";
import { useRef, useState } from "react";
import { copyText } from "@shared/utils/clipboard.ts";
import { useFollowUp } from "@/api/changes";
import { messageOf } from "@/api/client";
import type { FollowUp } from "@/api/types";
import { useNotify } from "@/app/notices";
import { shortNameOf } from "@/domain/jobs";
import { dayOf } from "@/lib/dates";
import { useKeepFocus } from "@/lib/keep-focus";
import { Button } from "@/ui/Button";
import { Dialog } from "@/ui/Dialog";
import { Panel } from "@/ui/Panel";
import { Message } from "@/ui/States";

/** Applications that went quiet and are due another word. */
export function FollowUps({ items }: { items: FollowUp[] }) {
  const [open, setOpen] = useState<FollowUp | null>(null);
  const list = useRef<HTMLDivElement>(null);
  useKeepFocus(list);
  if (!items.length) return null;
  return (
    <div ref={list}>
      <Panel title="Follow-ups due" count={items.length}>
        <ul>
          {items.map((item) => {
            const name = shortNameOf(item);
            const day = dayOf(item.submitted_at);
            const sent = item.follow_up_count;
            return (
              <li
                key={item.application_id}
                className="flex items-center justify-between gap-3 border-t border-line px-4 py-3 sm:px-5"
              >
                <div className="min-w-0">
                  <p className="font-semibold">{name}</p>
                  <p className="text-sm text-soft">
                    {day ? `Applied ${day}` : "Applied"}
                    {sent > 0 && ` · ${sent} follow-up${sent === 1 ? "" : "s"} sent`}
                  </p>
                </div>
                <Button aria-label={`Draft a follow-up for ${name}`} onClick={() => setOpen(item)} data-keep>
                  Draft
                </Button>
              </li>
            );
          })}
        </ul>
      </Panel>
      {open && <Draft item={open} onClose={() => setOpen(null)} />}
    </div>
  );
}

function Draft({ item, onClose }: { item: FollowUp; onClose: () => void }) {
  const change = useFollowUp();
  const notify = useNotify();
  const [problem, setProblem] = useState<string | null>(null);
  const { subject, body, mailto } = item.draft;

  const copy = async () => {
    try {
      await copyText(`Subject: ${subject}\n\n${body}`);
      setProblem(null);
      notify({ text: "Draft copied." });
    } catch {
      setProblem("Copying is not available here. Select the text and copy it instead.");
    }
  };

  const settle = (isSent: boolean) => {
    if (change.isPending) return;
    change.mutate(
      { item, isSent },
      {
        onSuccess: () => {
          onClose();
          notify({ text: isSent ? "Marked as sent." : "Follow-up dismissed." });
        },
        onError: (error) => setProblem(messageOf(error)),
      },
    );
  };
  const pressed = change.isPending ? change.variables.isSent : null;

  return (
    <Dialog title="Follow-up draft" onClose={onClose} className="sm:w-[42rem]">
      <p className="text-soft">{shortNameOf(item)}</p>
      <dl className="mt-4">
        <dt className="text-sm font-semibold">Subject</dt>
        <dd className="mt-1">{subject}</dd>
        <dt className="mt-4 text-sm font-semibold">Message</dt>
        <dd className="mt-1 max-h-72 overflow-y-auto rounded-md bg-inset p-3 whitespace-pre-wrap" tabIndex={0}>
          {body}
        </dd>
      </dl>
      <p className="mt-3 text-sm text-soft">Hunter sends nothing. Add the recipient in your mail app.</p>
      {problem && (
        <div className="mt-3">
          <Message tone="error">{problem}</Message>
        </div>
      )}
      <div className="mt-5 flex flex-wrap gap-2">
        {/^mailto:/i.test(mailto) && (
          <a
            href={mailto}
            className="inline-flex min-h-9 items-center gap-2 rounded-md bg-brand px-3 text-sm font-semibold text-on-brand hover:bg-brand-strong pointer-coarse:min-h-11"
          >
            <Mail aria-hidden size={16} /> Open in your mail app
          </a>
        )}
        <Button icon={Copy} onClick={() => void copy()}>
          Copy
        </Button>
        <Button icon={Check} isBusy={pressed === true} onClick={() => settle(true)}>
          Mark as sent
        </Button>
        <Button look="quiet" icon={X} isBusy={pressed === false} onClick={() => settle(false)}>
          Dismiss
        </Button>
      </div>
    </Dialog>
  );
}
