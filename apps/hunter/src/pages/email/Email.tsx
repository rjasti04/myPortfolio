import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { mailQuery } from "@/api/queries";
import { useNotify } from "@/app/notices";
import { mailReturn, NOTICE_LEAD } from "@/domain/mail";
import { PageHead } from "@/ui/PageHead";
import { Failure, Loading, OutOfDate } from "@/ui/States";
import { Mailbox } from "./Mailbox";
import { RecentMail } from "./RecentMail";
import { type Said, SaidLine } from "./said";

/**
 * Email: how Hunter reads replies from employers, so that it can suggest a status change. The
 * operator's access notice first, then the mailbox in one of four states, then recent mail.
 */
export default function Email() {
  const status = useQuery(mailQuery);
  const location = useLocation();
  const navigate = useNavigate();
  const notify = useNotify();
  // Back from a sign-in at Google or Microsoft: what it says, read once from the address.
  const [returned] = useState(() => mailReturn(location.search));
  // An error stays on the page until it next changes; success is the notice's to say.
  const [note, setNote] = useState<Said | null>(() =>
    returned.said?.tone === "error" ? { tone: "error", text: returned.said.text } : null,
  );

  useEffect(() => {
    if (!returned.said) return;
    // Said once: a reload, or Back, does not say it again.
    void navigate({ search: returned.rest, hash: location.hash }, { replace: true });
    if (returned.said.tone === "ok") notify({ text: returned.said.text });
    // Once, when the page opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <>
      <PageHead name="Email" title="Email" />
      <OutOfDate queries={[status]} />
      {status.data ? (
        <>
          <p role="note" className="mt-4 max-w-3xl rounded-lg bg-blaze-tint px-4 py-2 text-sm">
            <strong>{NOTICE_LEAD}</strong>
            <span>{status.data.operator_access_notice}</span>
          </p>
          <SaidLine said={note} className="mt-4 max-w-3xl" />
          <div className="mt-5 grid gap-5">
            <Mailbox status={status.data} onNote={setNote} />
            <RecentMail />
          </div>
        </>
      ) : (
        <div className="mt-5 rounded-lg bg-panel">
          {status.error ? (
            <Failure
              what="Your mailbox could not be loaded."
              error={status.error}
              onRetry={() => void status.refetch()}
            />
          ) : (
            <Loading rows={3} label="Loading your mailbox…" />
          )}
        </div>
      )}
    </>
  );
}
