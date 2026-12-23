import { type QueryClient, useMutation, useQueryClient } from "@tanstack/react-query";
import { useSession } from "@/app/session";
import { filenameFrom, saveFile } from "@/domain/export";
import { request, respond } from "./client";
import { documentsQuery, experimentsQuery, refreshJobs, retargetingQuery, setupQuery } from "./queries";
import type {
  Experiment,
  LinkedInText,
  NewExperiment,
  NewLinkedInText,
  NewTranslation,
  ResumeFile,
  RetargetReport,
  Translation,
} from "./types";

/**
 * After a change to the resumes. Today's setup counts them and names the default, and an
 * experiment names its resumes. Resolves once what is on screen has come back.
 */
const refreshResumes = (client: QueryClient): Promise<unknown> =>
  Promise.all(
    [documentsQuery, setupQuery, experimentsQuery].map(({ queryKey }) => client.invalidateQueries({ queryKey })),
  );

export interface Upload {
  file: File;
  label: string;
  isDefault: boolean;
}

/** Adds a base resume. The body is multipart, as the server takes a file. */
export function useUpload() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ file, label, isDefault }: Upload) => {
      const form = new FormData();
      form.append("file", file, file.name);
      if (label) form.append("label", label);
      form.append("activate", isDefault ? "true" : "false");
      return request<ResumeFile>("/documents", { method: "POST", body: form });
    },
    onSuccess: () => refreshResumes(client),
  });
}

export function useRename() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ id, label }: { id: string; label: string }) =>
      request<ResumeFile>(`/documents/${encodeURIComponent(id)}`, { method: "PATCH", json: { label } }),
    onSuccess: () => refreshResumes(client),
  });
}

/** Makes a base resume the default, or asks Hunter to read one again. */
export function useResumeStep() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ id, step }: { id: string; step: "activate" | "parse" }) =>
      step === "activate"
        ? request<ResumeFile>(`/documents/${encodeURIComponent(id)}/activate`, { method: "POST" })
        : request<ResumeFile>(`/documents/${encodeURIComponent(id)}/parse`, { method: "POST" }),
    onSuccess: () => refreshResumes(client),
  });
}

/** Deletes a resume or a draft copy. A draft's job goes back to the queue, so the jobs follow. */
export function useDeleteDocument() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => request(`/documents/${encodeURIComponent(id)}`, { method: "DELETE" }),
    onSuccess: () => Promise.all([refreshJobs(client), refreshResumes(client)]),
  });
}

/** Downloads a resume or a copy as it was uploaded or made. Resolves to the file's name. */
export function useDocumentFile() {
  const { signal } = useSession();
  return useMutation({
    mutationFn: async (document: Pick<ResumeFile, "id" | "filename">) => {
      const response = await respond(`/documents/${encodeURIComponent(document.id)}/file`);
      const blob = await response.blob();
      // Somebody else may be at the page by now.
      signal.throwIfAborted();
      const name = filenameFrom(response.headers.get("Content-Disposition")) ?? (document.filename || "resume");
      saveFile(blob, name);
      return name;
    },
  });
}

export function useStartExperiment() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (experiment: NewExperiment) =>
      request<Experiment>("/experiments", { method: "POST", json: experiment }),
    onSuccess: () => client.invalidateQueries({ queryKey: experimentsQuery.queryKey }),
  });
}

/** Stops an experiment. Adopting its winner makes that resume the default. */
export function useStopExperiment() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ id, isAdopted }: { id: string; isAdopted: boolean }) =>
      request<Experiment>(`/experiments/${encodeURIComponent(id)}/stop`, {
        method: "POST",
        json: { adopt_winner: isAdopted },
      }),
    onSuccess: (_, { isAdopted }) =>
      isAdopted ? refreshResumes(client) : client.invalidateQueries({ queryKey: experimentsQuery.queryKey }),
  });
}

/** Model output: the page shows it as text, and keeps it in memory only. */
export function useTranslate() {
  return useMutation({
    gcTime: 0,
    mutationFn: (translation: NewTranslation) =>
      request<Translation>("/translations", { method: "POST", json: translation }),
  });
}

export function useLinkedInText() {
  return useMutation({
    gcTime: 0,
    mutationFn: (text: NewLinkedInText) => request<LinkedInText>("/linkedin-text", { method: "POST", json: text }),
  });
}

/** A translated resume as a Word file. Resolves to the file's name. */
export function useTranslationFile() {
  const { signal } = useSession();
  return useMutation({
    mutationFn: async (translation: Pick<Translation, "id" | "target_lang">) => {
      const response = await respond(`/translations/${encodeURIComponent(translation.id)}/docx`);
      const blob = await response.blob();
      signal.throwIfAborted();
      const name =
        filenameFrom(response.headers.get("Content-Disposition")) ??
        `resume-${translation.target_lang || "translated"}.docx`;
      saveFile(blob, name);
      return name;
    },
  });
}

/** Dismisses a suggestion. The server answers with the report as it is without it. */
export function useDismissSuggestion() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ report, suggestion }: { report: string; suggestion: string }) =>
      request<RetargetReport>(`/insights/retargeting/${encodeURIComponent(report)}/dismiss`, {
        method: "POST",
        json: { suggestion_id: suggestion },
      }),
    onSuccess: (report) => client.setQueryData(retargetingQuery.queryKey, report),
  });
}
