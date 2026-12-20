import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useQueryClient } from "@tanstack/react-query";
import { isDeniedResult, quantSend } from "@/api/client";
import { quantKeys } from "@/api/queries";
import type { JobOut, JobStatus } from "@/api/types";
import { useAuth } from "@/auth/AuthContext";

export interface TrackedJob {
  id: string;
  label: string;
  status: JobStatus;
  progress: number | null;
  error: string | null;
  runId: string | null;
  updatedAt: number;
}

interface JobTrackerContextValue {
  jobs: TrackedJob[];
  activeCount: number;
  trackJob: (job: Pick<JobOut, "id" | "status"> & { label?: string; progress?: number | null }) => void;
  dismissJob: (id: string) => void;
  clearSettled: () => void;
}

const TERMINAL: ReadonlySet<JobStatus> = new Set(["succeeded", "failed", "cancelled"]);
const JobTrackerContext = createContext<JobTrackerContextValue | null>(null);

function extractRunId(result: Record<string, unknown> | null): string | null {
  if (!result) return null;
  const ids = result.backtest_run_ids;
  if (Array.isArray(ids) && typeof ids[0] === "string") return ids[0];
  if (typeof result.holdout_run_id === "string") return result.holdout_run_id;
  return null;
}

export function JobTrackerProvider({
  children,
  pollIntervalMs = 2500,
}: {
  children: ReactNode;
  pollIntervalMs?: number;
}) {
  const queryClient = useQueryClient();
  const { gate, user, handleDenied } = useAuth();
  const [jobs, setJobs] = useState<TrackedJob[]>([]);
  const jobsRef = useRef<TrackedJob[]>(jobs);
  jobsRef.current = jobs;

  // Evict all tracked jobs whenever the session signs out or switches accounts.
  useEffect(() => {
    setJobs([]);
  }, [gate, user?.id]);

  const trackJob = useCallback(
    (job: Pick<JobOut, "id" | "status"> & { label?: string; progress?: number | null }) => {
      setJobs((prev) => {
        const existing = prev.find((item) => item.id === job.id);
        const nextItem: TrackedJob = {
          id: job.id,
          label: job.label || existing?.label || `Job ${job.id.slice(0, 8)}`,
          status: job.status,
          progress: job.progress ?? existing?.progress ?? null,
          error: existing?.error ?? null,
          runId: existing?.runId ?? null,
          updatedAt: Date.now(),
        };
        if (existing) {
          return prev.map((item) => (item.id === job.id ? nextItem : item));
        }
        return [nextItem, ...prev.slice(0, 19)];
      });
    },
    []
  );

  const dismissJob = useCallback((id: string) => {
    setJobs((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const clearSettled = useCallback(() => {
    setJobs((prev) => prev.filter((item) => !TERMINAL.has(item.status)));
  }, []);

  const activeCount = useMemo(
    () => jobs.filter((item) => !TERMINAL.has(item.status)).length,
    [jobs]
  );

  useEffect(() => {
    if (gate !== "admitted" || activeCount === 0) return;

    let cancelled = false;
    const pollActive = async () => {
      if (cancelled || document.visibilityState === "hidden") return;
      const pending = jobsRef.current.filter((item) => !TERMINAL.has(item.status));
      if (pending.length === 0) return;

      const settledNow: boolean[] = [];
      let denied = false;
      await Promise.all(
        pending.map(async (item) => {
          const res = await quantSend<JobOut>(`/jobs/${encodeURIComponent(item.id)}`);
          if (cancelled) return;
          if (!res.ok) {
            if (isDeniedResult(res)) {
              denied = true;
              setJobs([]);
              return;
            }
            if (res.status === 404) {
              setJobs((prev) =>
                prev.map((j) =>
                  j.id === item.id
                    ? { ...j, status: "failed", error: res.message || "Job not found.", updatedAt: Date.now() }
                    : j
                )
              );
            }
            return;
          }
          if (!res.data) return;
          const updated = res.data;
          if (TERMINAL.has(updated.status)) settledNow.push(true);
          setJobs((prev) =>
            prev.map((j) =>
              j.id === updated.id
                ? {
                    ...j,
                    status: updated.status,
                    progress: updated.progress,
                    error: updated.error,
                    runId: extractRunId(updated.result) ?? j.runId,
                    updatedAt: Date.now(),
                  }
                : j
            )
          );
        })
      );

      if (!cancelled && denied) {
        handleDenied();
        return;
      }

      if (!cancelled && settledNow.length > 0) {
        void queryClient.invalidateQueries({ queryKey: quantKeys.backtests() });
        void queryClient.invalidateQueries({ queryKey: quantKeys.deployments() });
        void queryClient.invalidateQueries({ queryKey: quantKeys.overview() });
      }
    };

    const timer = window.setInterval(() => {
      void pollActive();
    }, pollIntervalMs);

    const onVisibility = () => {
      if (document.visibilityState === "visible") {
        void pollActive();
      }
    };
    document.addEventListener("visibilitychange", onVisibility);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [activeCount, gate, handleDenied, pollIntervalMs, queryClient]);

  const value = useMemo(
    () => ({ jobs, activeCount, trackJob, dismissJob, clearSettled }),
    [jobs, activeCount, trackJob, dismissJob, clearSettled]
  );

  return <JobTrackerContext.Provider value={value}>{children}</JobTrackerContext.Provider>;
}

export function useJobTracker(): JobTrackerContextValue {
  const ctx = useContext(JobTrackerContext);
  if (!ctx) throw new Error("useJobTracker must be used within JobTrackerProvider");
  return ctx;
}
