import { useId, useMemo, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import { Play, RefreshCw } from "lucide-react";
import { quantSend } from "@/api/client";
import { useJobTracker } from "@/api/JobTrackerContext";
import { quantKeys, quantQueries } from "@/api/queries";
import type { BacktestSummary, JobsOut } from "@/api/types";
import { ResultsNav } from "@/components/quant/SectionNav";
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
  PageHeader,
  StageBadge,
  VerdictBadge,
  useToast,
} from "@/components/ui";
import { isFiniteNumber } from "@/lib/analytics";
import { fmtDate, fmtDay, fmtNum, humanize } from "@/lib/format";
import { lineFromSummary, strategyHref } from "@/lib/pipeline";
import { NEARBY_WORDS, RUN_KIND_LABELS, runKind, STATUS_WORDS, type RunKind } from "@/lib/run-words";

const MODES: ReadonlyArray<{ value: RunKind; label: string; help: string }> = [
  {
    value: "single",
    label: RUN_KIND_LABELS.single,
    help: "Runs the strategy over its history, tries nearby settings and gives a verdict. Start with this one.",
  },
  {
    value: "walk_forward",
    label: RUN_KIND_LABELS.walk_forward,
    help: "Tests one stretch of history after another, to see if the result holds over time. Gives no verdict.",
  },
  {
    value: "combined",
    label: RUN_KIND_LABELS.combined,
    help: "Runs 2 to 10 strategies together as one book. Gives no verdict.",
  },
];

const HIDDEN_COLUMNS = ["sensitivity_status"];

export function BacktestsPage() {
  const idPrefix = useId();
  const startRef = useRef<HTMLElement>(null);
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { jobs, trackJob } = useJobTracker();
  const { notify } = useToast();

  const [selectedDepIds, setSelectedDepIds] = useState<string[]>([]);
  const [mode, setMode] = useState<RunKind>("single");
  const [queueError, setQueueError] = useState<string | null>(null);
  const [missingPreregDepId, setMissingPreregDepId] = useState<string | null>(null);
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
    [depsQuery.data?.deployments],
  );

  const toggleDep = (id: string) => {
    setSelectedDepIds((prev) => {
      if (prev.includes(id)) return prev.filter((item) => item !== id);
      if (mode === "combined" && prev.length >= 10) return prev;
      return [...prev, id];
    });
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
    setMissingPreregDepId(null);
    if (selectedDepIds.length === 0) {
      setQueueError("Choose at least one strategy to test.");
      return;
    }
    if (mode === "combined" && (selectedDepIds.length < 2 || selectedDepIds.length > 10)) {
      setQueueError("A combined test needs 2 to 10 strategies.");
      return;
    }

    setQueuing(true);
    const res = await quantSend<JobsOut>("/backtests", {
      method: "POST",
      json: { deployment_ids: selectedDepIds, mode },
    });
    setQueuing(false);

    if (!res.ok || !res.data) {
      setQueueError(res.message || "Could not start the test.");
      if (res.code === "preregistration_missing" && selectedDepIds[0]) {
        setMissingPreregDepId(selectedDepIds[0]);
      }
      return;
    }

    const depNames = new Map(eligibleDeps.map((d) => [d.id, d.name]));
    for (const job of res.data.jobs) {
      const targetName =
        (job.deployment_id ? depNames.get(job.deployment_id) : null) ||
        (mode === "combined" ? "several strategies" : `job ${job.id.slice(0, 8)}`);
      trackJob({
        id: job.id,
        kind: job.kind,
        deploymentId: job.deployment_id,
        status: job.status,
        progress: job.progress,
        label: `${RUN_KIND_LABELS[mode]} of ${targetName}`,
      });
    }

    notify({
      title: res.data.jobs.length === 1 ? "Test started" : `${res.data.jobs.length} tests started`,
      description: "You can follow them under Jobs at the top of every page.",
      tone: "positive",
    });
    void queryClient.invalidateQueries({ queryKey: quantKeys.backtests(50) });
  };

  const columns = useMemo<ColumnDef<BacktestSummary, unknown>[]>(
    () => [
      {
        accessorKey: "deployment_name",
        header: "Strategy",
        meta: { wrap: true },
        cell: ({ row }) => {
          const run = row.original;
          return (
            <div className="lg:min-w-52">
              <span className="q-display text-base font-semibold">{run.deployment_name}</span>
              <span className="q-num block text-xs text-[var(--q-text-secondary)]">
                Version {run.version}, {RUN_KIND_LABELS[runKind(run)].toLowerCase()}
              </span>
              {run.hindsight_selected && (
                <span className="mt-1 block">
                  <HindsightBadge />
                </span>
              )}
            </div>
          );
        },
      },
      {
        accessorKey: "verdict",
        header: "Verdict",
        cell: ({ row }) => {
          const run = row.original;
          if (run.status === "failed") return <Badge tone="negative">Test failed to run</Badge>;
          const vState =
            run.verdict_state ??
            ((run.sensitivity_status === "none" || run.sensitivity_status === "failed") && !run.verdict
              ? "not_judged"
              : undefined);
          return <VerdictBadge verdict={run.verdict} verdictState={vState} verdictNote={run.verdict_note} />;
        },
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
        header: "Period tested",
        accessorFn: (row) => (row.start_date ? `${row.start_date} to ${row.end_date}` : "—"),
        cell: ({ row }) => (
          <span className="q-num">
            {row.original.start_date
              ? `${fmtDay(row.original.start_date, { year: true })} to ${fmtDay(row.original.end_date, { year: true })}`
              : "—"}
          </span>
        ),
      },
      {
        accessorKey: "created_at",
        header: "Started",
        meta: { align: "end" },
        cell: ({ row }) => fmtDate(row.original.created_at, { time: false }),
      },
      {
        accessorKey: "status",
        header: "Status",
        cell: ({ row }) => STATUS_WORDS[row.original.status] ?? humanize(row.original.status),
      },
      {
        accessorKey: "sensitivity_status",
        header: "Nearby settings",
        cell: ({ row }) => NEARBY_WORDS[row.original.sensitivity_status] ?? humanize(row.original.sensitivity_status),
      },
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
            <label className="inline-flex size-10 cursor-pointer items-center justify-center has-disabled:cursor-not-allowed">
              <input
                type="checkbox"
                aria-label={`Compare ${run.deployment_name} version ${run.version}, started ${fmtDate(run.created_at)}`}
                checked={checked}
                disabled={disabled}
                onChange={() => toggleCompareRun(run.id)}
                className="size-5"
              />
            </label>
          );
        },
      },
      {
        id: "open",
        header: "Report",
        enableSorting: false,
        enableHiding: false,
        meta: { align: "end" },
        cell: ({ row }) => (
          <Button
            size="sm"
            aria-label={`Read the report for ${row.original.deployment_name} version ${row.original.version}`}
            onClick={() => navigate(`/validation/${encodeURIComponent(row.original.id)}`)}
          >
            Read
          </Button>
        ),
      },
    ],
    [compareIds, navigate],
  );

  if (depsQuery.isLoading || runsQuery.isLoading) {
    return <LoadingState message="Loading tests…" />;
  }
  if (depsQuery.isError || runsQuery.isError) {
    const err = depsQuery.error ?? runsQuery.error;
    return (
      <ErrorState
        message={err instanceof Error ? err.message : "Could not load the tests."}
        onRetry={() => {
          void depsQuery.refetch();
          void runsQuery.refetch();
        }}
      />
    );
  }

  const runs = runsQuery.data?.runs ?? [];

  const startTest = () => {
    startRef.current?.scrollIntoView({ block: "start" });
    startRef.current?.focus({ preventScroll: true });
  };

  return (
    <div className="space-y-5">
      <ResultsNav />
      <PageHeader
        title="Backtests"
        description="Every test of your strategies on past data, newest first."
        actions={
          <>
            <Button
              variant="ghost"
              leftIcon={<RefreshCw className="h-4 w-4" />}
              loading={runsQuery.isFetching}
              onClick={() => void runsQuery.refetch()}
            >
              Refresh
            </Button>
            {eligibleDeps.length > 0 && (
              <Button variant="primary" onClick={startTest}>
                Start a test
              </Button>
            )}
          </>
        }
      />

      <Card>
        <CardContent className="space-y-4">
          {compareIds.length > 0 && (
            <div
              role="status"
              className="flex flex-wrap items-center justify-between gap-3 bg-[var(--q-accent-soft)] px-4 py-2"
            >
              <span className="font-medium">
                {compareIds.length === 1
                  ? "1 test chosen. Choose one more to compare them."
                  : `${compareIds.length} tests chosen. You can compare up to 4.`}
              </span>
              <span className="flex flex-wrap items-center gap-2">
                <Button variant="ghost" size="sm" onClick={() => setCompareIds([])}>
                  Clear
                </Button>
                {compareIds.length >= 2 && (
                  <Button
                    variant="primary"
                    size="sm"
                    onClick={() => navigate(`/compare?runs=${encodeURIComponent(compareIds.join(","))}`)}
                  >
                    Compare {compareIds.length} tests
                  </Button>
                )}
              </span>
            </div>
          )}

          <DataTable
            caption="Backtests"
            data={runs}
            columns={columns}
            hiddenColumns={HIDDEN_COLUMNS}
            searchPlaceholder="Search tests"
            csvFilename="quant-backtests"
            emptyTitle="No tests yet"
            emptyDescription="Start one below, or from the Test step of a strategy."
            getRowId={(row) => row.id}
            onRowClick={(row) => navigate(`/validation/${encodeURIComponent(row.id)}`)}
          />
        </CardContent>
      </Card>

      <Card ref={startRef} tabIndex={-1} aria-label="Start a test" className="scroll-mt-20 outline-none">
        <CardHeader title="Start a test" description="The worker runs it. You can leave this page while it does." />
        <CardContent className="space-y-5">
          {eligibleDeps.length === 0 ? (
            <EmptyState
              title="There is no strategy to test yet"
              description="Make a strategy first, then write down what you expect from it."
              action={
                <Button variant="primary" onClick={() => navigate("/new")}>
                  New strategy
                </Button>
              }
            />
          ) : (
            <>
              <fieldset>
                <legend className="font-semibold">Kind of test</legend>
                <div className="mt-1">
                  {MODES.map((option) => (
                    <label key={option.value} className="flex cursor-pointer items-start gap-3 py-2">
                      <input
                        type="radio"
                        name={`${idPrefix}-mode`}
                        value={option.value}
                        checked={mode === option.value}
                        onChange={() => setMode(option.value)}
                        aria-labelledby={`${idPrefix}-${option.value}`}
                        aria-describedby={`${idPrefix}-${option.value}-help`}
                        className="mt-1 size-5 shrink-0"
                      />
                      <span>
                        <span id={`${idPrefix}-${option.value}`} className="block font-medium">
                          {option.label}
                        </span>
                        <span
                          id={`${idPrefix}-${option.value}-help`}
                          className="font-sans text-[var(--q-text-secondary)]"
                        >
                          {option.help}
                        </span>
                      </span>
                    </label>
                  ))}
                </div>
              </fieldset>

              <fieldset>
                <legend className="font-semibold">
                  Strategies to test{" "}
                  <span className="q-num font-normal text-[var(--q-text-secondary)]">
                    ({selectedDepIds.length} chosen{mode === "combined" ? ", 2 to 10 needed" : ""})
                  </span>
                </legend>
                <ul className="mt-1 grid gap-x-8 lg:grid-cols-2">
                  {eligibleDeps.map((dep) => {
                    const checked = selectedDepIds.includes(dep.id);
                    const capReached = mode === "combined" && !checked && selectedDepIds.length >= 10;
                    const state = lineFromSummary(dep);
                    return (
                      <li
                        key={dep.id}
                        className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-[var(--q-rule)] py-1"
                      >
                        <label className="flex min-h-11 min-w-0 flex-1 cursor-pointer items-center gap-3">
                          <input
                            type="checkbox"
                            checked={checked}
                            disabled={capReached}
                            onChange={() => toggleDep(dep.id)}
                            className="size-5 shrink-0"
                          />
                          <span className="min-w-0">
                            <span className="font-medium">{dep.name}</span>{" "}
                            <span className="q-num whitespace-nowrap text-xs text-[var(--q-text-secondary)]">
                              version {dep.current_version}
                            </span>
                          </span>
                        </label>
                        {state.at === "prereg" ? (
                          <Link to={strategyHref(dep.id, "prereg")} className="text-sm underline underline-offset-4">
                            Write it down first
                          </Link>
                        ) : (
                          <StageBadge stage={dep.stage} />
                        )}
                      </li>
                    );
                  })}
                </ul>
              </fieldset>

              {queueError && (
                <InlineAlert tone="negative">
                  {queueError}
                  {missingPreregDepId && (
                    <>
                      {" "}
                      <Link
                        to={strategyHref(missingPreregDepId, "prereg")}
                        className="font-semibold underline underline-offset-4"
                      >
                        Write down what you expect
                      </Link>
                    </>
                  )}
                </InlineAlert>
              )}

              <Button
                variant="primary"
                leftIcon={<Play className="h-4 w-4" />}
                loading={queuing}
                onClick={() => void handleQueue()}
              >
                Start the {RUN_KIND_LABELS[mode].toLowerCase()}
              </Button>
            </>
          )}

          {jobs.length > 0 && (
            <div>
              <h3 className="text-base">Started in this session</h3>
              <ul className="divide-y divide-[var(--q-rule)]">
                {jobs.slice(0, 5).map((job) => {
                  const navHref = job.targetHref ?? (job.runId ? `/validation/${encodeURIComponent(job.runId)}` : null);
                  return (
                    <li key={job.id} className="flex min-h-11 flex-wrap items-center justify-between gap-x-6 gap-y-1">
                      <span className="q-num">
                        {job.label}: {(STATUS_WORDS[job.status] ?? humanize(job.status)).toLowerCase()}
                        {typeof job.progress === "number" ? `, ${Math.round(job.progress * 100)}%` : ""}
                      </span>
                      {navHref && (
                        <Link to={navHref} className="font-medium underline underline-offset-4">
                          {job.targetLabel ?? "Read the report"}
                        </Link>
                      )}
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
