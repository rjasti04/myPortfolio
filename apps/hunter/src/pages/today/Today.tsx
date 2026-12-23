import { useQuery } from "@tanstack/react-query";
import { applicationsQuery, followUpsQuery, setupQuery, suggestionsQuery } from "@/api/queries";
import { AddJob } from "@/app/AddJob";
import { useWaiting } from "@/app/waiting";
import { PageHead } from "@/ui/PageHead";
import { Panel } from "@/ui/Panel";
import { Failure, Loading, OutOfDate } from "@/ui/States";
import { FollowUps } from "./FollowUps";
import { NextSteps } from "./NextSteps";
import { Overview } from "./Overview";
import { SetUp } from "./SetUp";
import { Suggestions } from "./Suggestions";

export default function Today() {
  const jobs = useQuery(applicationsQuery);
  const suggestions = useQuery(suggestionsQuery);
  const followUps = useQuery(followUpsQuery);
  const setup = useQuery(setupQuery);
  const waiting = useWaiting();
  // It helps to get started. Without it the page is whole, so a failure is not shown.
  const checklist = setup.data && !setup.data.complete && <SetUp setup={setup.data} />;
  const isNew = setup.data?.applications === 0;

  return (
    <>
      <PageHead name="Today" title={titleFor(waiting)} />
      <OutOfDate queries={[jobs, suggestions, followUps]} />

      <div className="mt-6 grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_24rem]">
        <div className="grid gap-5">
          {jobs.data ? (
            <>
              <Overview counts={jobs.data.counts} />
              <NextSteps jobs={jobs.data.items} now={jobs.dataUpdatedAt} />
            </>
          ) : (
            <Panel title="Your next steps">
              {jobs.error ? (
                <Failure what="Your jobs could not be loaded." error={jobs.error} onRetry={() => void jobs.refetch()} />
              ) : (
                <Loading label="Loading your jobs…" rows={5} />
              )}
            </Panel>
          )}
        </div>

        <div className="grid gap-5">
          {isNew && checklist}
          {/* A phone has the button at the top of every page, and little room. */}
          <Panel title="Add a job" className="hidden sm:block">
            <div className="px-4 pb-4 sm:px-5">
              <AddJob />
            </div>
          </Panel>
          {suggestions.data ? (
            <Suggestions items={suggestions.data} />
          ) : (
            suggestions.error && (
              <Panel title="From your mail">
                <Failure
                  what="Suggestions from mail could not be loaded."
                  error={suggestions.error}
                  onRetry={() => void suggestions.refetch()}
                />
              </Panel>
            )
          )}
          {followUps.data ? (
            <FollowUps items={followUps.data} />
          ) : (
            followUps.error && (
              <Panel title="Follow-ups due">
                <Failure
                  what="Follow-ups could not be loaded."
                  error={followUps.error}
                  onRetry={() => void followUps.refetch()}
                />
              </Panel>
            )
          )}
          {!isNew && checklist}
        </div>
      </div>
    </>
  );
}

function titleFor(waiting: number | null): string {
  if (waiting === null) return "Today";
  if (waiting === 0) return "Nothing needs you right now";
  return waiting === 1 ? "One thing needs you" : `${waiting} things need you`;
}
