import { useId, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import {
  ArrowRight,
  FlaskConical,
  GitCompare,
  Play,
  RefreshCw,
} from "lucide-react";
import { quantSend } from "@/api/client";
import { useJobTracker } from "@/api/JobTrackerContext";
import { quantKeys, quantQueries } from "@/api/queries";
import type { BacktestSummary, JobsOut } from "@/api/types";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  DataTable,
  EmptyState,
  ErrorState,
  HindsightBadge,
  InlineAlert,
  LoadingState,
  Select,
  StageBadge,
  VerdictBadge,
  useToast,
} from "@/components/ui";
import { isFiniteNumber } from "@/lib/analytics";
import { fmtDate, fmtNum, humanize } from "@/lib/format";

type BacktestMode = "single" | "walk_forward" | "combined";

const MODE_OPTIONS: Array<{ value: BacktestMode; label: string }> = [
  { value: "single", label: "Single (runs sensitivity grid & verdict)" },
  { value: "walk_forward", label: "Walk-forward stability check" },
  { value: "combined", label: "Combined book (2 or more deployments)" },
];

export function BacktestsPage() {
  const idPrefix = useId();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { jobs, trackJob } = useJobTracker();
  const { notify } = useToast();

  const [selectedDepIds, setSelectedDepIds] = useState<string[]>([]);
  const [mode, setMode] = useState<BacktestMode>("single");
  const [queueError, setQueueError] = useState<string | null>(null);
  const [queuing, setQueuing] = useState(false);
  const [compareIds, setCompareIds] = useState<string[]>([]);

  const depsQuery = useQuery({
    queryKey: quantKeys.deployments(),
    queryFn: quantQueries.deployments,
  });

  const runsQuery = useQuery({
    queryKey: quantKeys.backtests(50),
    queryFn: () => quantQueries.backtests(50),
  });

  const eligibleDeps = useMemo(
    () => (depsQuery.data?.deployments ?? []).filter((d) => d.stage !== "stopped"),
    [depsQuery.data?.deployments]
  );

  const toggleDep = (id: string) => {
    setSelectedDepIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const toggleCompareRun = (runId: string) => {
    setCompareIds((prev) => {
      if (prev.includes(runId)) return prev.filter((id) => id !== runId);
      if (prev.length >= 4) return prev;
      return [...prev, runId];
    });
  };

  const handleQueue = async () => {
    setQueueError(null);
    if (selectedDepIds.length === 0) {
      setQueueError("Choose at least one deployment to backtest.");
      return;
    }
    if (mode === "combined" && selectedDepIds.length < 2) {
      setQueueError("A combined backtest requires at least two deployments.");
      return;
    }

    setQueuing(true);
    const res = await quantSend<JobsOut>("/backtests", {
      method: "POST",
      json: { deployment_ids: selectedDepIds, mode },
    });
    setQueuing(false);

    if (!res.ok || !res.data) {
      setQueueError(res.message || "Could not queue backtest.");
      return;
    }

    const depNames = new Map(eligibleDeps.map((d) => [d.id, d.name]));
    for (const job of res.data.jobs) {
      const targetName =
        (job.deployment_id ? depNames.get(job.deployment_id) : null) ||
        (mode === "combined" ? "Combined book" : `Job ${job.id.slice(0, 8)}`);
      trackJob({
        id: job.id,
        status: job.status,
        progress: job.progress,
        label: `${humanize(mode)} · ${targetName}`,
      });
    }

    notify({
      title: `Queued ${res.data.jobs.length} backtest job${res.data.jobs.length === 1 ? "" : "s"}`,
      description: "Live progress is tracked in the topbar Jobs monitor across all views.",
      tone: "positive",
    });
    void queryClient.invalidateQueries({ queryKey: quantKeys.backtests(50) });
  };

  const columns = useMemo<ColumnDef<BacktestSummary, unknown>[]>(
    () => [
      {
        id: "compare",
        header: "Compare",
        enableSorting: false,
        enableHiding: false,
        cell: ({ row }) => {
          const run = row.original;
          const checked = compareIds.includes(run.id);
          const disabled = run.status !== "succeeded" || (!checked && compareIds.length >= 4);
          return (
            <input
              type="checkbox"
              aria-label={`Select ${run.deployment_name} v${run.version} for comparison`}
              checked={checked}
              disabled={disabled}
              onChange={() => toggleCompareRun(run.id)}
              className="accent-[var(--q-accent-fill)] cursor-pointer disabled:cursor-not-allowed disabled:opacity-40"
            />
          );
        },
      },
      {
        accessorKey: "deployment_name",
        header: "Deployment",
        cell: ({ row }) => {
          const run = row.original;
          return (
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="font-medium text-[var(--q-text-primary)]">
                {run.deployment_name}
              </span>
              <span className="q-num text-xs text-[var(--q-text-muted)]">v{run.version}</span>
              {(run.mode === "combined" || run.matches_version === false) && (
                <Badge tone="neutral">Combined</Badge>
              )}
              {run.mode === "walk_forward" && <Badge tone="neutral">Walk-forward</Badge>}
              {run.hindsight_selected && <HindsightBadge />}
            </div>
          );
        },
      },
      {
        accessorKey: "status",
        header: "Status",
        cell: ({ row }) => (
          <Badge
            tone={
              row.original.status === "succeeded"
                ? "positive"
                : row.original.status === "failed"
                  ? "negative"
                  : "accent"
            }
          >
            {humanize(row.original.status)}
          </Badge>
        ),
      },
      {
        accessorKey: "verdict",
        header: "Verdict",
        cell: ({ row }) => {
          const run = row.original;
          if (run.sensitivity_status === "none" && !run.verdict) {
            return <Badge tone="neutral">Not judged</Badge>;
          }
          return <VerdictBadge verdict={run.verdict} />;
        },
      },
      {
        accessorKey: "sensitivity_status",
        header: "Sensitivity",
        cell: ({ row }) => (
          <span className="text-xs text-[var(--q-text-secondary)]">
            {humanize(row.original.sensitivity_status)}
          </span>
        ),
      },
      {
        id: "sharpe",
        header: "Sharpe",
        meta: { align: "end" },
        accessorFn: (row) => {
          const s = row.metrics?.sharpe;
          return isFiniteNumber(s) ? s : null;
        },
        cell: ({ row }) => {
          const s = row.original.metrics?.sharpe;
          return isFiniteNumber(s) ? fmtNum(s, 2) : "—";
        },
      },
      {
        id: "window",
        header: "Window",
        accessorFn: (row) => (row.start_date ? `${row.start_date} → ${row.end_date}` : "—"),
        cell: ({ row }) => (
          <span className="q-num text-xs text-[var(--q-text-secondary)]">
            {row.original.start_date ? `${row.original.start_date} → ${row.original.end_date}` : "—"}
          </span>
        ),
      },
      {
        accessorKey: "created_at",
        header: "Queued",
        meta: { align: "end" },
        cell: ({ row }) => fmtDate(row.original.created_at, { time: false }),
      },
      {
        id: "open",
        header: "Report",
        enableSorting: false,
        enableHiding: false,
        meta: { align: "end" },
        cell: ({ row }) => (
          <Button
            variant="outline"
            size="sm"
            aria-label={`Open report for ${row.original.deployment_name} v${row.original.version}`}
            onClick={() => navigate(`/validation/${encodeURIComponent(row.original.id)}`)}
          >
            <span>Open</span>
            <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
          </Button>
        ),
      },
    ],
    [compareIds, navigate]
  );

  if (depsQuery.isLoading || runsQuery.isLoading) {
    return <LoadingState message="Loading backtests…" />;
  }
  if (depsQuery.isError || runsQuery.isError) {
    const err = depsQuery.error ?? runsQuery.error;
    return (
      <ErrorState
        message={err instanceof Error ? err.message : "Could not load backtests."}
        onRetry={() => {
          void depsQuery.refetch();
          void runsQuery.refetch();
        }}
      />
    );
  }

  const runs = runsQuery.data?.runs ?? [];

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-[-0.02em] text-[var(--q-text-primary)]">
            Backtests
          </h1>
          <p className="text-xs text-[var(--q-text-secondary)]">
            Queue Single, Walk-Forward, or Combined runs into the worker and inspect run history.
          </p>
        </div>
        <div className="flex items-center gap-2">
          {compareIds.length >= 2 && (
            <Button
              variant="secondary"
              size="sm"
              leftIcon={<GitCompare className="h-3.5 w-3.5" />}
              onClick={() =>
                navigate(`/compare?runs=${encodeURIComponent(compareIds.join(","))}`)
              }
            >
              Compare selected ({compareIds.length})
            </Button>
          )}
          <Button
            variant="outline"
            size="sm"
            leftIcon={<RefreshCw className="h-3.5 w-3.5" />}
            loading={runsQuery.isFetching}
            onClick={() => void runsQuery.refetch()}
          >
            Refresh
          </Button>
        </div>
      </div>

      {/* Queue a Backtest */}
      <Card>
        <CardHeader
          title="Queue a backtest"
          description="Queued jobs persist in the global topbar Jobs tracker across navigation."
          icon={<Play className="h-4 w-4" />}
        />
        <CardContent className="space-y-4">
          {eligibleDeps.length === 0 ? (
            <EmptyState
              title="No eligible deployments"
              description="Create a strategy deployment first before queuing backtests."
              action={
                <Button variant="primary" size="sm" onClick={() => navigate("/new")}>
                  New deployment
                </Button>
              }
            />
          ) : (
            <>
              <fieldset className="space-y-2">
                <legend className="text-xs font-semibold uppercase tracking-[0.04em] text-[var(--q-text-muted)]">
                  Select deployments ({selectedDepIds.length} chosen)
                </legend>
                <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                  {eligibleDeps.map((dep) => {
                    const checked = selectedDepIds.includes(dep.id);
                    return (
                      <label
                        key={dep.id}
                        className="flex cursor-pointer items-center justify-between gap-2 rounded-[var(--q-radius-sm)] border border-[var(--q-border-subtle)] bg-[var(--q-bg-inset)] px-3 py-2 text-xs hover:border-[var(--q-border-strong)]"
                      >
                        <span className="flex min-w-0 items-center gap-2">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleDep(dep.id)}
                            className="accent-[var(--q-accent-fill)]"
                          />
                          <span className="truncate font-medium text-[var(--q-text-primary)]">
                            {dep.name}
                          </span>
                          <span className="q-num shrink-0 text-[var(--q-text-muted)]">
                            {dep.template_label} · v{dep.current_version}
                          </span>
                        </span>
                        <StageBadge stage={dep.stage} />
                      </label>
                    );
                  })}
                </div>
              </fieldset>

              <div className="flex flex-wrap items-end gap-3">
                <Select
                  id={`${idPrefix}-bt-mode`}
                  label="Execution mode"
                  value={mode}
                  onValueChange={(v) => setMode(v as BacktestMode)}
                  options={MODE_OPTIONS}
                  className="min-w-[260px]"
                />
                <Button
                  variant="primary"
                  leftIcon={<Play className="h-4 w-4" />}
                  loading={queuing}
                  onClick={() => void handleQueue()}
                >
                  Queue backtest
                </Button>
              </div>
            </>
          )}

          {queueError && <InlineAlert tone="negative">{queueError}</InlineAlert>}

          {jobs.length > 0 && (
            <div className="rounded-[var(--q-radius-sm)] border border-[var(--q-border-subtle)] bg-[var(--q-bg-inset)] p-3 text-xs">
              <p className="mb-1.5 font-semibold text-[var(--q-text-primary)]">
                Session jobs ({jobs.length})
              </p>
              <ul className="space-y-1.5">
                {jobs.slice(0, 5).map((job) => (
                  <li key={job.id} className="flex flex-wrap items-center justify-between gap-2">
                    <span className="q-num text-[var(--q-text-secondary)]">
                      {job.label} · {humanize(job.status)}
                      {typeof job.progress === "number"
                        ? ` (${Math.round(job.progress * 100)}%)`
                        : ""}
                    </span>
                    {job.runId && (
                      <button
                        type="button"
                        onClick={() => navigate(`/validation/${encodeURIComponent(job.runId!)}`)}
                        className="font-medium text-[var(--q-accent)] hover:underline cursor-pointer"
                      >
                        Open report →
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Runs History */}
      <Card>
        <CardHeader
          title="Backtest run history"
          description="Select 2 to 4 succeeded runs to compare normalized curves and diagnostics side-by-side."
          meta={runs.length}
          icon={<FlaskConical className="h-4 w-4" />}
        />
        <CardContent>
          <DataTable
            caption="Backtest runs"
            data={runs}
            columns={columns}
            searchPlaceholder="Search runs by deployment, verdict, or mode…"
            csvFilename="quant-backtests"
            emptyTitle="No backtest runs yet"
            emptyDescription="Queue a backtest above or from any pre-registered Deployment Workspace."
            getRowId={(row) => row.id}
          />
        </CardContent>
      </Card>
    </div>
  );
}
