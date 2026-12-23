import { useQuery, useQueryClient } from "@tanstack/react-query";
import { clsx } from "clsx";
import { ArrowLeft, ExternalLink } from "lucide-react";
import type { ReactNode } from "react";
import { Link, useParams } from "react-router-dom";
import { HunterError } from "@/api/client";
import { applicationsQuery, jobQuery } from "@/api/queries";
import type { JobDetail } from "@/api/types";
import { postingLink, sentClaims, stagesOf, stepsOf, titleOfDetail } from "@/domain/detail";
import { titleOf } from "@/domain/jobs";
import { ButtonLink } from "@/ui/Button";
import { PageHead } from "@/ui/PageHead";
import { Failure, Loading, OutOfDate } from "@/ui/States";
import { Tag } from "@/ui/Tag";
import { TrailMap } from "@/ui/Trail";
import { Answers } from "./Answers";
import { Changes } from "./Changes";
import { ClaimList, SentClaims } from "./ClaimList";
import { useClaims } from "./claims";
import { Facts } from "./Facts";
import { History } from "./History";
import { NextStep } from "./NextStep";
import { Outreach } from "./Outreach";
import { useSteps } from "./steps";

/** One job: what it waits for, what would be sent, and all that happened to it. */
export default function Job() {
  const { id = "" } = useParams();
  const query = useQuery(jobQuery(id));
  const { data, error } = query;
  // A list that was open has its name already.
  const listed = useQueryClient()
    .getQueryData(applicationsQuery.queryKey)
    ?.items.find((job) => job.id === id);
  const isGone = error instanceof HunterError && (error.status === 404 || error.status === 422);
  const title = data ? titleOfDetail(data) : isGone ? "This job is not here" : listed ? titleOf(listed) : "Job";
  const link = data && postingLink(data);

  return (
    <>
      <Link
        to="/jobs"
        className="mb-2 inline-flex items-center gap-1.5 rounded text-sm font-semibold text-brand-text hover:underline"
      >
        <ArrowLeft aria-hidden size={16} /> Jobs
      </Link>
      <PageHead name={title} title={title} line={data && <Company detail={data} />}>
        {link && <OutsideLink href={link}>Open posting</OutsideLink>}
      </PageHead>
      {data ? (
        <>
          <OutOfDate queries={[query]} />
          <Page id={id} detail={data} />
        </>
      ) : isGone ? (
        <>
          <p className="mt-2 mb-5 text-soft">It may have been removed, or the address has a mistake in it.</p>
          <ButtonLink to="/jobs" look="primary">
            See all jobs
          </ButtonLink>
        </>
      ) : (
        <div className="mt-5 rounded-lg bg-panel pt-4">
          {error ? (
            <Failure what="This job could not be loaded." error={error} onRetry={() => void query.refetch()} />
          ) : (
            <Loading label="Loading the job, its resume changes and its answers…" rows={7} />
          )}
        </div>
      )}
    </>
  );
}

function Page({ id, detail }: { id: string; detail: JobDetail }) {
  const claims = useClaims(id, detail.package);
  const steps = useSteps(id, detail, claims);
  const sent = sentClaims(detail.events);
  return (
    <>
      <Facts id={id} detail={detail} />
      <div className="mt-5">
        <TrailMap status={detail.application.status} stages={stagesOf(detail)} />
      </div>
      <div className="mt-6 grid items-start gap-5 lg:grid-cols-[21rem_minmax(0,1fr)]">
        {/* In reach while the changes are read. A form to fill in is too tall for that. */}
        <div
          className={clsx(
            stepsOf(detail).first !== "tailor" &&
              "lg:sticky lg:top-6 lg:max-h-[calc(100dvh-3rem)] lg:overflow-y-auto lg:rounded-lg",
          )}
        >
          <NextStep id={id} detail={detail} claims={claims} steps={steps} />
        </div>
        <div className="grid min-w-0 gap-5">
          {sent && <SentClaims claims={sent} />}
          <ClaimList claims={claims} canTick={detail.allowed_actions.includes("approve")} />
          <Changes detail={detail} claims={claims} steps={steps} />
          <Answers plan={detail.answers_plan} company={detail.application.company_key} />
          <Outreach id={id} detail={detail} />
          <History events={detail.events} />
        </div>
      </div>
    </>
  );
}

const Company = ({ detail: { application, posting } }: { detail: JobDetail }) => (
  <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
    {posting.company || application.company}
    {application.ghosted && <Tag>No reply</Tag>}
  </span>
);

/** To another site, in a tab of its own that knows nothing of this one. */
function OutsideLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="inline-flex min-h-9 items-center gap-2 rounded-md border border-edge bg-panel px-3 text-sm font-semibold hover:border-brand-text hover:bg-brand-tint pointer-coarse:min-h-11"
    >
      {children}
      <ExternalLink aria-hidden size={16} />
      <span className="sr-only"> in a new tab</span>
    </a>
  );
}
