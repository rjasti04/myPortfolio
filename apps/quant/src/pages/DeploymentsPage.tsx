import { useMemo } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import { ArrowRight, Layers, Plus, RefreshCw } from "lucide-react";
import { quantKeys, quantQueries } from "@/api/queries";
import type { DeploymentStage, DeploymentSummary } from "@/api/types";
import {
  Button,
  Card,
  CardContent,
  CardHeader,
  DataTable,
  derivePipelineFromSummary,
  ErrorState,
  HindsightBadge,
  LoadingState,
  StageBadge,
  VerdictBadge,
  WaypointRail,
} from "@/components/ui";
import { cn } from "@/lib/cn";
import { fmtDate, fmtMoney, humanize } from "@/lib/format";

const STAGE_FILTERS: ReadonlyArray<{ value: "all" | DeploymentStage; label: string }> = [
  { value: "all", label: "All" },
  { value: "paper", label: "Paper" },
  { value: "shadow", label: "Shadow" },
  { value: "backtested", label: "Backtested" },
  { value: "draft", label: "Draft" },
  { value: "paused", label: "Paused" },
  { value: "stopped", label: "Stopped" },
];

const VALID_STAGES = new Set<string>(STAGE_FILTERS.map((f) => f.value));

export function DeploymentsPage() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const rawStage = searchParams.get("stage") ?? "all";
  const stageFilter = (VALID_STAGES.has(rawStage) ? rawStage : "all") as "all" | DeploymentStage;

  const setStageFilter = (next: "all" | DeploymentStage) => {
    if (next === "all") {
      setSearchParams({}, { replace: true });
    } else {
      setSearchParams({ stage: next }, { replace: true });
    }
  };

  const query = useQuery({
    queryKey: quantKeys.deployments(),
    queryFn: quantQueries.deployments,
  });

  const rows = useMemo(() => {
    const all = query.data?.deployments ?? [];
    if (stageFilter === "all") return all;
    return all.filter((item) => item.stage === stageFilter);
  }, [query.data?.deployments, stageFilter]);

  const stageCounts = useMemo(() => {
    const counts: Record<string, number> = { all: 0 };
    for (const item of query.data?.deployments ?? []) {
      counts.all = (counts.all ?? 0) + 1;
      counts[item.stage] = (counts[item.stage] ?? 0) + 1;
    }
    return counts;
  }, [query.data?.deployments]);

  const columns = useMemo<ColumnDef<DeploymentSummary, unknown>[]>(
    () => [
      {
        accessorKey: "name",
        header: "Deployment",
        cell: ({ row }) => (
          <div className="min-w-[160px] space-y-0.5">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="font-medium text-[var(--q-text-primary)]">{row.original.name}</span>
              {row.original.hindsight_selected && <HindsightBadge />}
            </div>
            <span className="q-num block text-[11px] text-[var(--q-text-muted)]">
              {row.original.template_label} · {humanize(row.original.template)} · v{row.original.current_version}
              {row.original.active_version ? ` (live v${row.original.active_version})` : ""}
            </span>
          </div>
        ),
      },
      {
        accessorKey: "stage",
        header: "Stage",
        cell: ({ row }) => <StageBadge stage={row.original.stage} />,
      },
      {
        id: "pipeline",
        header: "Pipeline",
        enableSorting: false,
        cell: ({ row }) => {
          const guidance = derivePipelineFromSummary(row.original);
          return (
            <div className="flex flex-col gap-1">
              <WaypointRail waypoints={guidance.waypoints} compact />
              <span className="max-w-[190px] truncate text-[11px] text-[var(--q-text-muted)]">
                {guidance.nextAction}
              </span>
            </div>
          );
        },
      },
      {
        accessorKey: "latest_verdict",
        header: "Verdict",
        cell: ({ row }) => {
          const r = row.original;
          const vState = r.verdict_state ?? (r.stage === "draft" && !r.latest_verdict ? "none" : undefined);
          return (
            <div className="flex flex-wrap items-center gap-1">
              <VerdictBadge verdict={r.latest_verdict} verdictState={vState} verdictNote={r.verdict_note} />
              {r.activation_label && <VerdictBadge verdict={r.activation_label} prefix="Act" />}
            </div>
          );
        },
      },
      {
        accessorKey: "allocated_capital",
        header: "Capital",
        meta: { align: "end" },
        cell: ({ row }) => fmtMoney(row.original.allocated_capital),
      },
      {
        accessorKey: "updated_at",
        header: "Updated",
        meta: { align: "end" },
        cell: ({ row }) => fmtDate(row.original.updated_at, { time: false }),
      },
      {
        id: "open",
        header: "Launchpad",
        enableSorting: false,
        enableHiding: false,
        meta: { align: "end" },
        cell: ({ row }) => (
          <Button
            variant="outline"
            size="sm"
            aria-label={`Open ${row.original.name}`}
            onClick={() => navigate(`/deployments/${encodeURIComponent(row.original.id)}`)}
          >
            <span>Open</span>
            <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
          </Button>
        ),
      },
    ],
    [navigate],
  );

  if (query.isLoading) {
    return <LoadingState message="Loading deployments…" />;
  }
  if (query.isError || !query.data) {
    return (
      <ErrorState
        message={query.error instanceof Error ? query.error.message : "Could not load deployments."}
        onRetry={() => void query.refetch()}
      />
    );
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="q-display text-2xl font-bold text-[var(--q-text-primary)]">Deployments</h1>
          <p className="text-xs text-[var(--q-text-secondary)]">
            Every strategy from initial research draft through shadow and simulated paper execution. Click any row to
            resume its Launchpad.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            leftIcon={<RefreshCw className="h-3.5 w-3.5" />}
            loading={query.isFetching}
            onClick={() => void query.refetch()}
          >
            Refresh
          </Button>
          <Button
            variant="primary"
            size="sm"
            leftIcon={<Plus className="h-3.5 w-3.5" />}
            onClick={() => navigate("/new")}
          >
            New deployment
          </Button>
        </div>
      </div>

      {/* Stage filter pills */}
      <div role="group" aria-label="Filter deployments by stage" className="flex flex-wrap gap-1.5">
        {STAGE_FILTERS.map((f) => {
          const count = stageCounts[f.value] ?? 0;
          const active = stageFilter === f.value;
          return (
            <button
              key={f.value}
              type="button"
              aria-pressed={active}
              onClick={() => setStageFilter(f.value)}
              className={cn(
                "inline-flex items-center gap-1.5 rounded-[var(--q-radius-sm)] border px-3 py-1 text-xs font-medium transition-colors cursor-pointer",
                active
                  ? "border-[var(--q-accent-border)] bg-[var(--q-accent-soft)] text-[var(--q-accent)]"
                  : "border-[var(--q-border-default)] bg-[var(--q-bg-surface)] text-[var(--q-text-secondary)] hover:border-[var(--q-border-strong)] hover:text-[var(--q-text-primary)]",
              )}
            >
              <span>{f.label}</span>
              <span className="q-num text-[11px] opacity-80">{count}</span>
            </button>
          );
        })}
      </div>

      <Card>
        <CardHeader title="Strategy deployments" meta={rows.length} icon={<Layers className="h-4 w-4" />} />
        <CardContent>
          <DataTable
            caption="Quant strategy deployments"
            data={rows}
            columns={columns}
            searchPlaceholder="Search by name, template, or stage…"
            csvFilename="quant-deployments"
            emptyTitle={
              stageFilter === "all" ? "No deployments yet" : `No ${humanize(stageFilter).toLowerCase()} deployments`
            }
            emptyDescription={
              stageFilter === "all"
                ? "Create a strategy deployment to start pre-registration and backtesting."
                : "Try selecting another stage filter or create a new deployment."
            }
            getRowId={(row) => row.id}
            onRowClick={(row) => navigate(`/deployments/${encodeURIComponent(row.id)}`)}
          />
        </CardContent>
      </Card>
    </div>
  );
}
