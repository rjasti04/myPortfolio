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
import type { JobKind, JobOut, JobStatus, RunningJobOut } from "@/api/types";
import { useAuth } from "@/auth/AuthContext";
import { useToast } from "@/components/ui/Toast";
import { humanize } from "@/lib/format";

export interface TrackedJob {
  id: string;
  kind?: JobKind;
  deploymentId?: string | null;
  label: string;
  status: JobStatus;
  progress: number | null;
  error: string | null;
  runId: string | null;
  targetHref: string | null;
  targetLabel: string | null;
  updatedAt: number;
}

type TrackJobInput = Pick<JobOut, "id" | "status"> & {
  kind?: JobKind;
  deploymentId?: string | null;
  label?: string;
  progress?: number | null;
};

interface JobTrackerContextValue {
  jobs: TrackedJob[];
  activeCount: number;
  trackJob: (job: TrackJobInput) => void;
  syncRunningJobs: (running: ReadonlyArray<RunningJobOut> | undefined) => void;
  dismissJob: (id: string) => void;
  clearSettled: () => void;
}

const TERMINAL: ReadonlySet<JobStatus> = new Set(["succeeded", "failed", "cancelled"]);
const JobTrackerContext = createContext<JobTrackerContextValue | null>(null);

function resolveJobTarget(
  result: Record<string, unknown> | null,
  deploymentId?: string | null
): { runId: string | null; targetHref: string | null; targetLabel: string | null } {
  if (!result) {
    return { runId: null, targetHref: null, targetLabel: null };
  }
  const ids = result.backtest_run_ids;
  if (Array.isArray(ids) && typeof ids[0] === "string") {
    const btId = ids[0];
    return {
      runId: btId,
      targetHref: `/validation/${encodeURIComponent(btId)}`,
      targetLabel: "Open validation report →",
    };
  }
  if (typeof result.backtest_run_id === "string") {
    const btId = result.backtest_run_id;
    return {
      runId: btId,
      targetHref: `/validation/${encodeURIComponent(btId)}`,
      targetLabel: "Open validation report →",
    };
  }
  if (
    typeof result.holdout_run_id === "string" ||
    typeof result.holdout_id === "string" ||
    result.mode === "holdout"
  ) {
    if (deploymentId) {
      return {
        runId: null,
        targetHref: `/deployments/${encodeURIComponent(deploymentId)}?step=research`,
        targetLabel: "Open holdout results →",
      };
    }
    return { runId: null, targetHref: null, targetLabel: null };
  }
  return { runId: null, targetHref: null, targetLabel: null };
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
  const { notify } = useToast();
  const [jobs, setJobs] = useState<TrackedJob[]>([]);
  const jobsRef = useRef<TrackedJob[]>(jobs);
  jobsRef.current = jobs;

  const prevAuthKeyRef = useRef<string | null>(null);
  useEffect(() => {
    if (gate !== "admitted") {
      if (prevAuthKeyRef.current !== null) {
        prevAuthKeyRef.current = null;
        setJobs([]);
      }
      return;
    }
    const nextKey = user?.id ?? "admitted";
    if (prevAuthKeyRef.current !== null && prevAuthKeyRef.current !== nextKey) {
      setJobs([]);
    }
    prevAuthKeyRef.current = nextKey;
  }, [gate, user?.id]);

  const trackJob = useCallback((job: TrackJobInput) => {
    setJobs((prev) => {
      const existing = prev.find((item) => item.id === job.id);
      const depId = job.deploymentId ?? existing?.deploymentId ?? null;
      const nextItem: TrackedJob = {
        id: job.id,
        kind: job.kind ?? existing?.kind,
        deploymentId: depId,
        label: job.label || existing?.label || `Job ${job.id.slice(0, 8)}`,
        status: job.status,
        progress: job.progress ?? existing?.progress ?? null,
        error: existing?.error ?? null,
        runId: existing?.runId ?? null,
        targetHref: existing?.targetHref ?? null,
        targetLabel: existing?.targetLabel ?? null,
        updatedAt: Date.now(),
      };
      if (existing) {
        return prev.map((item) => (item.id === job.id ? nextItem : item));
      }
      return [nextItem, ...prev.slice(0, 19)];
    });
  }, []);

  const syncRunningJobs = useCallback((running: ReadonlyArray<RunningJobOut> | undefined) => {
    if (!running || running.length === 0) return;
    setJobs((prev) => {
      const known = new Set(prev.map((item) => item.id));
      const additions: TrackedJob[] = [];
      for (const r of running) {
        if (known.has(r.id)) continue;
        additions.push({
          id: r.id,
          kind: r.kind,
          deploymentId: r.deployment_id ?? null,
          label: r.deployment_name
            ? `${humanize(r.kind)} · ${r.deployment_name}`
            : `${humanize(r.kind)} · ${r.id.slice(0, 8)}`,
          status: "running",
          progress: null,
          error: null,
          runId: null,
          targetHref: null,
          targetLabel: null,
          updatedAt: Date.now(),
        });
      }
      if (additions.length === 0) return prev;
      return [...additions, ...prev].slice(0, 20);
    });
  }, []);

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

      const settledTransitions: Array<{
        label: string;
        status: JobStatus;
        error: string | null;
        kind?: JobKind;
      }> = [];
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
              const errMsg = res.message || "Job not found.";
              settledTransitions.push({ label: item.label, status: "failed", error: errMsg, kind: item.kind });
              setJobs((prev) =>
                prev.map((j) =>
                  j.id === item.id
                    ? { ...j, status: "failed", error: errMsg, updatedAt: Date.now() }
                    : j
                )
              );
            }
            return;
          }
          if (!res.data) return;
          const updated = res.data;
          const depId = updated.deployment_id ?? item.deploymentId ?? null;
          const resolved = resolveJobTarget(updated.result, depId);

          if (TERMINAL.has(updated.status)) {
            settledTransitions.push({
              label: item.label,
              status: updated.status,
              error: updated.error,
              kind: updated.kind,
            });
          }

          setJobs((prev) =>
            prev.map((j) =>
              j.id === updated.id
                ? {
                    ...j,
                    kind: updated.kind,
                    deploymentId: depId,
                    status: updated.status,
                    progress: updated.progress,
                    error: updated.error,
                    runId: resolved.runId ?? j.runId,
                    targetHref: resolved.targetHref ?? j.targetHref,
                    targetLabel: resolved.targetLabel ?? j.targetLabel,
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

      if (!cancelled && settledTransitions.length > 0) {
        for (const tr of settledTransitions) {
          if (tr.status === "succeeded") {
            notify({ title: `${tr.label} finished`, tone: "positive" });
          } else if (tr.status === "failed") {
            notify({
              title: `${tr.label} failed`,
              description: tr.error || undefined,
              tone: "negative",
            });
          }
        }
        void queryClient.invalidateQueries({ queryKey: ["quant", "backtests"] });
        void queryClient.invalidateQueries({ queryKey: ["quant", "backtest"] });
        void queryClient.invalidateQueries({ queryKey: quantKeys.deployments() });
        void queryClient.invalidateQueries({ queryKey: quantKeys.overview() });
        if (settledTransitions.some((t) => t.kind === "broker_check")) {
          void queryClient.invalidateQueries({ queryKey: ["quant", "tickers"] });
        }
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
  }, [activeCount, gate, handleDenied, notify, pollIntervalMs, queryClient]);

  const value = useMemo(
    () => ({ jobs, activeCount, trackJob, syncRunningJobs, dismissJob, clearSettled }),
    [jobs, activeCount, trackJob, syncRunningJobs, dismissJob, clearSettled]
  );

  return <JobTrackerContext.Provider value={value}>{children}</JobTrackerContext.Provider>;
}

export function useJobTracker(): JobTrackerContextValue {
  const ctx = useContext(JobTrackerContext);
  if (!ctx) throw new Error("useJobTracker must be used within JobTrackerProvider");
  return ctx;
}
