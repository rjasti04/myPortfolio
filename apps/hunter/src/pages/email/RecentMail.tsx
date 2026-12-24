import { useQuery } from "@tanstack/react-query";
import { ChevronRight, RotateCw } from "lucide-react";
import { messageOf } from "@/api/client";
import { mailMessagesQuery } from "@/api/queries";
import type { MailMessage } from "@/api/types";
import { useNotify } from "@/app/notices";
import {
  MESSAGES_FAILED,
  MESSAGES_LOADED,
  MESSAGES_TITLE,
  messageRow,
  NO_MESSAGES,
  OPEN_JOB,
  RETRY,
} from "@/domain/mail";
import { Button, ButtonLink } from "@/ui/Button";
import { Panel } from "@/ui/Panel";
import { Empty, Loading } from "@/ui/States";
import { Tag } from "@/ui/Tag";
import { When } from "./When";

/** The mail Hunter read lately, each with the job it was matched to. */
export function RecentMail() {
  const messages = useQuery(mailMessagesQuery);
  const notify = useNotify();

  const retry = async () => {
    if (messages.isFetching) return;
    const answer = await messages.refetch();
    if (answer.isSuccess) notify({ text: MESSAGES_LOADED });
  };

  const items = messages.data;
  return (
    <Panel title={MESSAGES_TITLE} id="mail-messages">
      {items ? (
        items.length ? (
          <ul>
            {items.map((item) => (
              <Row key={item.id} item={item} />
            ))}
          </ul>
        ) : (
          <Empty title={NO_MESSAGES} />
        )
      ) : messages.error ? (
        <div role="alert" className="border-t border-line px-4 py-5 sm:px-5">
          <p className="font-semibold">{MESSAGES_FAILED}</p>
          <p className="mt-0.5 text-soft">{messageOf(messages.error)}</p>
          <Button icon={RotateCw} className="mt-3" isBusy={messages.isFetching} onClick={() => void retry()}>
            {RETRY}
          </Button>
        </div>
      ) : (
        <Loading rows={2} label="Loading recent mail…" />
      )}
    </Panel>
  );
}

function Row({ item }: { item: MailMessage }) {
  const row = messageRow(item);
  return (
    <li
      data-message-id={item.id}
      className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 border-t border-line px-4 py-3 sm:px-5"
    >
      <div className="grid min-w-0 flex-1 basis-64 gap-0.5 [overflow-wrap:anywhere]">
        <p className="flex flex-wrap items-center gap-1.5">
          <span className="font-semibold">{row.subject}</span>
          <Tag>{row.kind}</Tag>
          {row.warning && <Tag tone="you">{row.warning}</Tag>}
        </p>
        <p className="text-sm text-soft">
          <span>{row.sender}</span> · <When iso={row.received} />
        </p>
        {row.excerpt && <p className="text-sm text-soft">{row.excerpt}</p>}
      </div>
      {row.jobId && (
        <ButtonLink
          look="quiet"
          icon={ChevronRight}
          to={`/jobs/${encodeURIComponent(row.jobId)}`}
          aria-label={row.openLabel}
          className="-ml-3 sm:ml-0"
        >
          {OPEN_JOB}
        </ButtonLink>
      )}
    </li>
  );
}
