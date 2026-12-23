import { useQuery } from "@tanstack/react-query";
import { applicationsQuery } from "@/api/queries";
import { AddJob } from "@/app/AddJob";
import { PageHead } from "@/ui/PageHead";
import { Failure, Loading, OutOfDate } from "@/ui/States";
import { Export } from "./Export";
import { JobList } from "./JobList";

/** Every job, to search, sort and move on. */
export default function Jobs() {
  const query = useQuery(applicationsQuery);
  const { data } = query;
  return (
    <>
      <PageHead name="Jobs" title="Jobs">
        {data && data.items.length > 0 && <Export />}
      </PageHead>
      <OutOfDate queries={[query]} />
      <div className="mt-5">
        {data ? (
          data.items.length ? (
            <JobList data={data} now={query.dataUpdatedAt} />
          ) : (
            <section aria-label="Add your first job" className="max-w-3xl rounded-lg bg-panel p-5">
              <h2 className="mb-1 text-lg font-bold">No jobs yet</h2>
              <p className="mb-4 text-soft">
                Paste the link to a posting. Hunter reads it and tells you what it needs next.
              </p>
              <AddJob isRoomy />
            </section>
          )
        ) : (
          <div className="rounded-lg bg-panel pt-4">
            {query.error ? (
              <Failure what="Your jobs could not be loaded." error={query.error} onRetry={() => void query.refetch()} />
            ) : (
              <Loading label="Loading your jobs…" rows={8} />
            )}
          </div>
        )}
      </div>
    </>
  );
}
