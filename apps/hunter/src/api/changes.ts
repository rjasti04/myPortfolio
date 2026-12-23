import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useSession } from "@/app/session";
import { fallbackFilename, filenameFrom, saveFile } from "@/domain/export";
import { isConflict, request, respond } from "./client";
import { followUpsQuery, putJob, refreshJobs, suggestionsQuery } from "./queries";
import type { Application, EnrichResult, FollowUp, LinkResult, MovedApplication, NewLink, Suggestion } from "./types";

/** Adds a job from its link, or finds the one that is there. */
export function useAddLink() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (link: NewLink) => request<LinkResult>("/links", { method: "POST", json: link }),
    // The answer is shown at once. The lists follow.
    onSuccess: () => void refreshJobs(client),
  });
}

/** Moves a job to a status, or takes the last move back. A job that changed meanwhile is loaded again. */
export function useMove() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ job, to }: { job: Pick<Application, "id" | "version">; to: string | "undo" }) =>
      to === "undo"
        ? request<MovedApplication>(`/applications/${job.id}/undo`, { method: "POST", json: { version: job.version } })
        : request<MovedApplication>(`/applications/${job.id}/move`, {
            method: "POST",
            json: { to, version: job.version },
          }),
    onSuccess: ({ application }) => {
      putJob(client, application);
      void refreshJobs(client);
    },
    onError: (error) => (isConflict(error) ? refreshJobs(client) : undefined),
  });
}

/** The server takes this many at a time. */
const BATCH = 100;

/** Skips many jobs. Resolves to how many it skipped. */
export function useBulkSkip() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (ids: string[]) => {
      let skipped = 0;
      for (let at = 0; at < ids.length; at += BATCH) {
        const { count } = await request<{ count: number }>("/applications/bulk-skip", {
          method: "POST",
          json: { application_ids: ids.slice(at, at + BATCH) },
        });
        skipped += count;
      }
      return skipped;
    },
    // Also after a failure: earlier turns may have gone through.
    onSettled: () => refreshJobs(client),
  });
}

/** Fills in titles and descriptions of jobs from LinkedIn. */
export function useEnrich() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: () => request<EnrichResult>("/enrich", { method: "POST" }),
    onSuccess: () => refreshJobs(client),
  });
}

export function useDecide() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ suggestion, isAccepted }: { suggestion: Suggestion; isAccepted: boolean }) =>
      isAccepted
        ? request(`/suggestions/${suggestion.id}/approve`, { method: "POST" })
        : request(`/suggestions/${suggestion.id}/decline`, { method: "POST" }),
    onSuccess: () => refreshJobs(client),
    onError: (error) =>
      isConflict(error) ? client.invalidateQueries({ queryKey: suggestionsQuery.queryKey }) : undefined,
  });
}

export function useFollowUp() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ item, isSent }: { item: FollowUp; isSent: boolean }) =>
      isSent
        ? request(`/follow-ups/${item.application_id}/sent`, { method: "POST" })
        : request(`/follow-ups/${item.application_id}/dismiss`, { method: "POST" }),
    onSuccess: () => client.invalidateQueries({ queryKey: followUpsQuery.queryKey }),
  });
}

/** Downloads every job. Resolves to the file's name, and whether the server cut the list. */
export function useExport() {
  const { signal } = useSession();
  return useMutation({
    mutationFn: async (format: "csv" | "xlsx") => {
      const response = await respond(`/applications/export?format=${format}`);
      const file = await response.blob();
      // Somebody else may be at the page by now.
      signal.throwIfAborted();
      const name = filenameFrom(response.headers.get("Content-Disposition")) ?? fallbackFilename(format);
      saveFile(file, name);
      return { name, isCut: response.headers.get("X-Hunter-Truncated") === "true" };
    },
  });
}
