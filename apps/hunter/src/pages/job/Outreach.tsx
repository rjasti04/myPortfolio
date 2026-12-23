import { Copy, Mail, PenLine } from "lucide-react";
import type { ReactNode } from "react";
import { copyText } from "@shared/utils/clipboard.ts";
import { messageOf } from "@/api/client";
import { useDraftOutreach } from "@/api/steps";
import type { JobDetail } from "@/api/types";
import { useNotify } from "@/app/notices";
import { Button } from "@/ui/Button";
import { Panel } from "@/ui/Panel";
import { Message } from "@/ui/States";
import { Tag } from "@/ui/Tag";

/** What an application form usually takes for a note. */
const NOTE_LIMIT = 400;

/** Texts to go with the application. Hunter sends none of them. */
export function Outreach({ id, detail }: { id: string; detail: JobDetail }) {
  const { mutate, isPending, error } = useDraftOutreach(id);
  const notify = useNotify();
  const drafts = detail.outreach_drafts;
  const draft = () => mutate(detail.application, { onSuccess: () => notify({ text: "Outreach messages are ready." }) });

  return (
    <Panel
      title="Outreach"
      actions={
        <Button look="quiet" icon={PenLine} isBusy={isPending} onClick={draft}>
          {drafts ? "Draft again" : "Draft outreach"}
        </Button>
      }
    >
      {error && (
        <div className="px-4 pb-3 sm:px-5">
          <Message tone="error">{messageOf(error)}</Message>
        </div>
      )}
      {drafts ? (
        <>
          <Text
            title="Application note"
            size={
              <Tag tone={drafts.application_note.char_count > NOTE_LIMIT ? "you" : "plain"}>
                {drafts.application_note.char_count} of {NOTE_LIMIT} characters
              </Tag>
            }
            text={drafts.application_note.text}
            copy="Copy note"
          />
          <Text
            title="LinkedIn message"
            size={<Tag>{drafts.linkedin_dm.word_count} words</Tag>}
            text={drafts.linkedin_dm.text}
            copy="Copy message"
          />
          <Text
            title="Email"
            size={<Tag>{drafts.cold_email.word_count} words</Tag>}
            subject={drafts.cold_email.subject}
            text={drafts.cold_email.body}
            copy="Copy email"
          >
            <a
              href={`mailto:?subject=${encodeURIComponent(drafts.cold_email.subject)}&body=${encodeURIComponent(drafts.cold_email.body)}`}
              className="inline-flex min-h-9 items-center gap-2 rounded-md px-3 text-sm font-semibold text-brand-text hover:bg-brand-tint pointer-coarse:min-h-11"
            >
              <Mail aria-hidden size={16} /> Open in your mail app
            </a>
          </Text>
        </>
      ) : (
        <p className="border-t border-line px-4 py-5 text-soft sm:px-5">
          No drafts yet. Hunter can write a note for the application, a LinkedIn message and an email. It sends none of
          them.
        </p>
      )}
    </Panel>
  );
}

interface TextProps {
  title: string;
  size: ReactNode;
  subject?: string;
  text: string;
  copy: string;
  children?: ReactNode;
}

function Text({ title, size, subject, text, copy, children }: TextProps) {
  const notify = useNotify();
  const copyIt = async () => {
    try {
      await copyText(text);
      notify({ text: `${title} copied.` });
    } catch {
      notify({ text: "Copying is not available here. Select the text and copy it instead.", tone: "error" });
    }
  };
  return (
    <section aria-label={title} className="border-t border-line px-4 py-3 sm:px-5">
      <h3 className="flex flex-wrap items-center gap-x-3 gap-y-1 font-bold">
        {title} {size}
      </h3>
      <div className="mt-2 max-w-[75ch] [overflow-wrap:anywhere]">
        {subject && (
          <p className="mb-1.5">
            <span className="text-soft">Subject: </span>
            <span className="font-semibold">{subject}</span>
          </p>
        )}
        <p className="whitespace-pre-wrap">{text}</p>
      </div>
      <div className="mt-1.5 -ml-3 flex flex-wrap">
        <Button look="quiet" icon={Copy} onClick={() => void copyIt()}>
          {copy}
        </Button>
        {children}
      </div>
    </section>
  );
}
