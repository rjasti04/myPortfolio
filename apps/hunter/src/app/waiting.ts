import { useQuery } from "@tanstack/react-query";
import { applicationsQuery, followUpsQuery, suggestionsQuery } from "@/api/queries";
import { totalsOf } from "@/domain/jobs";

/** How many things wait for the user: jobs, suggestions and follow-ups. Null until the jobs are here. */
export function useWaiting(): number | null {
  const { data: jobs } = useQuery(applicationsQuery);
  const { data: suggestions } = useQuery(suggestionsQuery);
  const { data: followUps } = useQuery(followUpsQuery);
  if (!jobs) return null;
  return totalsOf(jobs.counts).needUser + (suggestions?.length ?? 0) + (followUps?.length ?? 0);
}
