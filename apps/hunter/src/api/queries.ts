import { type QueryClient, queryOptions } from "@tanstack/react-query";
import { HunterError, request } from "./client";
import type {
  AIKeys,
  Application,
  Applications,
  AutomationStatus,
  Catalog,
  DiscoveryStatus,
  Experiment,
  FollowUp,
  JobDetail,
  MailMessage,
  MailStatus,
  Metrics,
  PortalAccounts,
  Profile,
  ResumeFile,
  RetargetReport,
  Search,
  Setup,
  Sponsors,
  SponsorStatus,
  StoredAnswer,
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

/** The saved searches. Resumes needs only their names, Searches all of them. */
export const searchesQuery = queryOptions({
  queryKey: ["searches"],
  queryFn: () => request<{ items: Search[] }>("/searches"),
  select: ({ items }) => items,
});

/** Whether any H-1B sponsor data is loaded. Searches does without it when it fails. */
export const sponsorStatusQuery = queryOptions({
  queryKey: ["sponsor-status"],
  queryFn: () => request<SponsorStatus>("/sponsors/status"),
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

export const profileQuery = queryOptions({ queryKey: ["profile"], queryFn: () => request<Profile>("/profile") });

/** The worker, the consent, a pause and the pace. Profile reads it, and does without it when it fails. */
export const automationQuery = queryOptions({
  queryKey: ["automation-status"],
  queryFn: () => request<AutomationStatus>("/automation/status"),
});

/**
 * Each search's polling, the companies Hunter watches and the job search. Profile reads only
 * its employer match, for Autonomous mode's waiting list.
 */
export const discoveryQuery = queryOptions({
  queryKey: ["discovery-status"],
  queryFn: () => request<DiscoveryStatus>("/discovery/status"),
});

/** The questions for these regions, as the profile names them (`US`, `EU`). */
export const catalogQuery = (regions: string[]) =>
  queryOptions({
    queryKey: ["catalog", regions.join(",")],
    queryFn: () => request<Catalog>(`/catalog?regions=${encodeURIComponent(regions.join(","))}`),
  });

/** Every saved answer. Answers shows the ones for every employer. */
export const answersQuery = queryOptions({
  queryKey: ["answers"],
  queryFn: () => request<{ items: StoredAnswer[] }>("/answers"),
  select: ({ items }) => items,
});

/** The user's own Bedrock keys, without the keys themselves. */
export const aiKeysQuery = queryOptions({ queryKey: ["ai-keys"], queryFn: () => request<AIKeys>("/ai-keys") });

/** The mailbox and how it is connected, or the ways it can be. */
export const mailQuery = queryOptions({ queryKey: ["mail"], queryFn: () => request<MailStatus>("/mail") });

/** Mail from employers, newest first. */
export const mailMessagesQuery = queryOptions({
  queryKey: ["mail-messages"],
  queryFn: () => request<{ items: MailMessage[] }>("/mail/messages"),
  select: ({ items }) => items,
});

/** The portal accounts, without their passwords, and who can technically reach them. */
export const vaultQuery = queryOptions({
  queryKey: ["vault-accounts"],
  queryFn: () => request<PortalAccounts>("/vault/accounts"),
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
