import { type QueryClient, queryOptions } from "@tanstack/react-query";
import { HunterError, request } from "./client";
import type {
  Application,
  Applications,
  Experiment,
  FollowUp,
  JobDetail,
  Metrics,
  ResumeFile,
  RetargetReport,
  SearchName,
  Setup,
  Sponsors,
  Suggestion,
} from "./types";

/** One query per endpoint. Pages that show the same thing share its answer. */
export const applicationsQuery = queryOptions({
  queryKey: ["applications"],
  queryFn: () => request<Applications>("/applications"),
});

export const suggestionsQuery = queryOptions({
  queryKey: ["suggestions"],
  queryFn: () => request<{ items: Suggestion[] }>("/suggestions"),
  select: ({ items }) => items.filter(({ status }) => status === "pending"),
});

export const followUpsQuery = queryOptions({
  queryKey: ["follow-ups"],
  queryFn: () => request<{ items: FollowUp[] }>("/follow-ups"),
  select: ({ items }) => items,
});

export const setupQuery = queryOptions({ queryKey: ["setup"], queryFn: () => request<Setup>("/setup") });

export const documentsQuery = queryOptions({
  queryKey: ["documents"],
  queryFn: () => request<{ items: ResumeFile[] }>("/documents"),
  select: ({ items }) => items,
});

/** Newest first, with their results. */
export const experimentsQuery = queryOptions({
  queryKey: ["experiments"],
  queryFn: () => request<{ items: Experiment[] }>("/experiments"),
  select: ({ items }) => items,
});

/** The saved searches. Resumes needs only their names. */
export const searchesQuery = queryOptions({
  queryKey: ["searches"],
  queryFn: () => request<{ items: SearchName[] }>("/searches"),
  select: ({ items }) => items,
});

/** The last so many days, or the days from one to another (`2026-12-01`), both counted. */
export type Span = { days: number } | { start: string; end: string };

export const metricsQuery = (span: Span) =>
  queryOptions({
    queryKey: "days" in span ? ["metrics", span.days] : ["metrics", span.start, span.end],
    queryFn: () =>
      "days" in span
        ? request<Metrics>(`/metrics?days=${span.days}`)
        : request<Metrics>(
            `/metrics?start_date=${encodeURIComponent(span.start)}&end_date=${encodeURIComponent(span.end)}`,
          ),
  });

/** The latest two-week report, or null from a server that has none to give (404). */
export const retargetingQuery = queryOptions({
  queryKey: ["retargeting"],
  queryFn: async (): Promise<RetargetReport | null> => {
    try {
      return await request<RetargetReport>("/insights/retargeting");
    } catch (error) {
      if (error instanceof HunterError && error.status === 404) return null;
      throw error;
    }
  },
});

/** One job with all there is about it. `id` is whatever the address says. */
export const jobQuery = (id: string) =>
  queryOptions({
    queryKey: ["job", id],
    queryFn: () => request<JobDetail>(`/applications/${encodeURIComponent(id)}`),
  });

export const sponsorsQuery = (id: string) =>
  queryOptions({
    queryKey: ["sponsors", id],
    queryFn: () => request<Sponsors>(`/sponsors/lookup?application_id=${encodeURIComponent(id)}`),
  });

/** After a change to a job. What is on screen is asked for again, the rest when it is next opened. */
export const refreshJobs = (client: QueryClient): Promise<unknown> =>
  Promise.all([refreshLists(client), client.invalidateQueries({ queryKey: ["job"] })]);

const refreshLists = (client: QueryClient): Promise<unknown> =>
  Promise.all(
    [applicationsQuery, suggestionsQuery, followUpsQuery, setupQuery, documentsQuery].map(({ queryKey }) =>
      client.invalidateQueries({ queryKey }),
    ),
  );

/** Puts a job in the list as the server has just answered it. */
export function putJob(client: QueryClient, job: Application): void {
  client.setQueryData(applicationsQuery.queryKey, (data) => {
    const before = data?.items.find(({ id }) => id === job.id);
    if (!data || !before) return data;
    const counts = { ...data.counts };
    if (before.status !== job.status) {
      counts[before.status] = Math.max(0, (counts[before.status] ?? 0) - 1);
      counts[job.status] = (counts[job.status] ?? 0) + 1;
    }
    return { items: data.items.map((item) => (item.id === job.id ? job : item)), counts };
  });
}

/** Shows a job as the server has just answered it, whole. The lists follow. */
export function putDetail(client: QueryClient, id: string, detail: JobDetail): void {
  const { queryKey } = jobQuery(id);
  // An answer that is still on its way is older than this one.
  void client.cancelQueries({ queryKey });
  client.setQueryData(queryKey, detail);
  putJob(client, detail.application);
  void refreshLists(client);
}
