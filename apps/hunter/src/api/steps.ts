import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useSession } from "@/app/session";
import { savedFor } from "@/domain/detail";
import { filenameFrom, saveFile } from "@/domain/export";
import { HunterError, isConflict, request, respond } from "./client";
import { jobQuery, putDetail, refreshJobs } from "./queries";
import type {
  Answer,
  EnrichResult,
  FetchedDescription,
  JobDetail,
  OutreachDrafts,
  Package,
  PlannedAnswer,
} from "./types";

/** What can be done with one job. Each names the version that was on screen. */
export type Step =
  | { is: "tailor"; master_document_id?: string; rewrite_level?: number; jd_text?: string }
  | { is: "approve"; package_sha256: string; accepted_claims: string[] }
  | { is: "resolve_uncertain"; outcome: "submitted" | "not_submitted" }
  | { is: "outcome"; outcome: string }
  | { is: "reopen"; to: string }
  | { is: "unschedule" | "applied" | "undo" | "skip" | "employer_switch" };

type Job = JobDetail["application"];

function take({ id, version }: Job, { is, ...rest }: Step): Promise<JobDetail> {
  const json = { ...rest, version };
  switch (is) {
    case "tailor":
      return request<JobDetail>(`/applications/${id}/tailor`, { method: "POST", json });
    case "approve":
      return request<JobDetail>(`/applications/${id}/approve`, { method: "POST", json });
    case "resolve_uncertain":
      return request<JobDetail>(`/applications/${id}/resolve-uncertain`, { method: "POST", json });
    case "outcome":
      return request<JobDetail>(`/applications/${id}/outcome`, { method: "POST", json });
    case "reopen":
      return request<JobDetail>(`/applications/${id}/move`, { method: "POST", json });
    case "unschedule":
      return request<JobDetail>(`/applications/${id}/unschedule`, { method: "POST", json });
    case "applied":
      return request<JobDetail>(`/applications/${id}/applied`, { method: "POST", json });
    case "undo":
      return request<JobDetail>(`/applications/${id}/undo`, { method: "POST", json });
    case "skip":
      return request<JobDetail>(`/applications/${id}/skip`, { method: "POST", json });
    case "employer_switch":
      return request<JobDetail>(`/applications/${id}/employer-switch`, { method: "POST", json });
  }
}

/** Nothing reached the server, or it took nothing of it. */
const isUntouched = (error: unknown): boolean =>
  error instanceof HunterError && (error.status === 0 || error.status === 422);

/**
 * One step with the job at `/jobs/{id}`. The page shows what comes back. A job that changed
 * meanwhile is loaded again, and so is one whose tailoring failed: the server has parked it.
 */
export function useStep(id: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ job, step }: { job: Job; step: Step }) => take(job, step),
    onSuccess: (detail) => putDetail(client, id, detail),
    onError: (error, { step }) =>
      isConflict(error) || (step.is === "tailor" && !isUntouched(error)) ? refreshJobs(client) : undefined,
  });
}

/** Asks the employer's site for the job description again. */
export function useFetchDescription() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => request<FetchedDescription>(`/applications/${id}/fetch-jd`, { method: "POST" }),
    onSuccess: ({ status }) => (status === "ok" ? refreshJobs(client) : undefined),
  });
}

/** Fills in one job from LinkedIn. */
export function useEnrichJob() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => request<EnrichResult>("/enrich", { method: "POST", json: { application_id: id } }),
    onSuccess: () => refreshJobs(client),
  });
}

export function useDraftOutreach(id: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ id: job }: Job) => request<OutreachDrafts>(`/applications/${job}/outreach`, { method: "POST" }),
    onSuccess: (outreach_drafts) =>
      client.setQueryData(jobQuery(id).queryKey, (detail) => detail && { ...detail, outreach_drafts }),
  });
}

/** The headline is in the file, so the package to approve is another one after it. */
export function useHeadline() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ document, target_title }: { document: string; target_title: string }) =>
      request(`/documents/${document}/target-title`, { method: "PATCH", json: { target_title } }),
    // The lists too: they name the job's version, which is another one as well.
    onSettled: () => refreshJobs(client),
  });
}

export type FileFormat = "pdf" | "docx";

/** Downloads a resume, as it is or in the other format. Resolves to the file's name. */
export function useDownload() {
  const { signal } = useSession();
  return useMutation({
    mutationFn: async ({ file, format }: { file: Pick<Package, "document_id" | "filename">; format: FileFormat }) => {
      const response = await respond(`/documents/${file.document_id}/file?format=${format}`);
      const blob = await response.blob();
      // Somebody else may be at the page by now.
      signal.throwIfAborted();
      const name =
        filenameFrom(response.headers.get("Content-Disposition")) ??
        `${file.filename.replace(/\.(pdf|docx)$/i, "") || "resume"}.${format}`;
      saveFile(blob, name);
      return name;
    },
  });
}

/** The saved answer that Hunter would send, asked for when the user wants to see it and kept only while it shows. */
export function useSavedAnswer() {
  return useMutation({
    gcTime: 0,
    mutationFn: async ({ planned, company }: { planned: PlannedAnswer; company: string | null }) => {
      const { items } = await request<{ items: Answer[] }>("/answers");
      return savedFor(planned, items, company);
    },
  });
}
