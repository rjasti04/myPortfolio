import { WandSparkles } from "lucide-react";
import { useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useEnrich } from "@/api/changes";
import { messageOf } from "@/api/client";
import type { Application } from "@/api/types";
import { ageOf, nameOf, needsUser, NEXT_STEPS } from "@/domain/jobs";
import { blockReasonLabel, statusNextStep } from "@/domain/labels";
import { useKeepFocus } from "@/lib/keep-focus";
import { Button } from "@/ui/Button";
import { Pager, pageWithin } from "@/ui/Pager";
import { Panel } from "@/ui/Panel";
import { Message } from "@/ui/States";
import { Status } from "@/ui/Trail";

const SIZE = 10;

/** Jobs that wait for the user, the most urgent first, each with the reason. */
export function NextSteps({ jobs, now }: { jobs: Application[]; now: number }) {
  const [page, setPage] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  useKeepFocus(list);
  const enrich = useEnrich();

  const waiting = jobs
    .filter(({ status }) => needsUser(status))
    .sort((a, b) => NEXT_STEPS.indexOf(a.status) - NEXT_STEPS.indexOf(b.status));
  const at = pageWithin(page, SIZE, waiting.length);
  const canEnrich = waiting.some(({ status }) => status === "needs_input");

  return (
    <div ref={list}>
      <Panel
        title="Your next steps"
        count={waiting.length}
        actions={
          canEnrich && (
            <Button
              look="quiet"
              icon={WandSparkles}
              isBusy={enrich.isPending}
              onClick={() => enrich.mutate()}
              data-keep
            >
              Auto-fill details
            </Button>
          )
        }
      >
        {(enrich.error || enrich.data) && (
          <div className="px-4 pb-3 sm:px-5">
            {enrich.error ? (
              <Message tone="error">{messageOf(enrich.error)}</Message>
            ) : (
              <Message tone={enrich.data?.throttled ? "warn" : "ok"}>
                {enrich.data?.message || "Details are filled in from LinkedIn where it had them."}
              </Message>
            )}
          </div>
        )}
        {!waiting.length && (
          <p className="border-t border-line px-4 py-6 text-soft sm:px-5">
            {jobs.length
              ? "No job waits for you. Hunter carries on with the rest."
              : "No jobs yet. Add one from its link."}
          </p>
        )}
        <ul>
          {waiting.slice(at * SIZE, (at + 1) * SIZE).map((job) => {
            const age = ageOf(job, now);
            return (
              <li
                key={job.id}
                className="relative grid gap-x-5 gap-y-1 border-t border-line px-4 py-3 hover:bg-inset sm:px-5 md:grid-cols-[12.5rem_minmax(0,1fr)_auto]"
              >
                <Status status={job.status} />
                <div className="min-w-0">
                  <Link
                    to={`/jobs/${job.id}`}
                    data-keep
                    className="rounded font-semibold after:absolute after:inset-0 focus-visible:outline-none focus-visible:after:rounded-md focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-brand-text"
                  >
                    {nameOf(job)}
                  </Link>
                  <p className="text-sm text-soft">
                    {job.status === "needs_input" && job.block_reason
                      ? blockReasonLabel(job.block_reason)
                      : statusNextStep(job.status)}
                  </p>
                </div>
                {age && (
                  <time dateTime={age.iso} className="hidden text-sm text-faint md:block">
                    <span aria-hidden>{age.short}</span>
                    <span className="sr-only">{age.long}</span>
                  </time>
                )}
              </li>
            );
          })}
        </ul>
        {waiting.length > SIZE && (
          <div className="border-t border-line">
            <Pager page={at} size={SIZE} total={waiting.length} noun="jobs that need you" onPage={setPage} />
          </div>
        )}
      </Panel>
    </div>
  );
}
