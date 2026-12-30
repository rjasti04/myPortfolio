import { useMemo } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import { Plus, RefreshCw } from "lucide-react";
import { quantKeys, quantQueries } from "@/api/queries";
import type { DeploymentStage, DeploymentSummary } from "@/api/types";
import { useAuth } from "@/auth/AuthContext";
import {
  Button,
  Card,
  CardContent,
  DataTable,
  ErrorState,
  FilterBar,
  HindsightBadge,
  LoadingState,
  MiniLine,
  PageHeader,
  StageBadge,
  VerdictBadge,
} from "@/components/ui";
import { fmtDate, fmtMoney, humanize } from "@/lib/format";
import { lineFromSummary, strategyHref } from "@/lib/pipeline";

type StageFilter = "all" | DeploymentStage;

const STAGE_FILTERS: ReadonlyArray<{ value: StageFilter; label: string }> = [
  { value: "all", label: "All" },
  { value: "draft", label: "Drafts" },
  { value: "backtested", label: "Tested" },
  { value: "shadow", label: "In shadow" },
  { value: "paper", label: "On paper" },
  { value: "paused", label: "Paused" },
  { value: "stopped", label: "Stopped" },
];

const VALID_STAGES = new Set<string>(STAGE_FILTERS.map((f) => f.value));

export function DeploymentsPage() {
  const navigate = useNavigate();
  const { isResearchOnly } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const rawStage = searchParams.get("stage") ?? "all";
  const stageFilter = (VALID_STAGES.has(rawStage) ? rawStage : "all") as StageFilter;

  const setStageFilter = (next: StageFilter) => {
    setSearchParams(next === "all" ? {} : { stage: next }, { replace: true });
  };

  const query = useQuery({
    queryKey: quantKeys.deployments(),
    queryFn: quantQueries.deployments,
  });

  const rows = useMemo(() => {
    const all = query.data?.deployments ?? [];
    return stageFilter === "all" ? all : all.filter((item) => item.stage === stageFilter);
  }, [query.data?.deployments, stageFilter]);

  const filters = useMemo(() => {
    const all = query.data?.deployments ?? [];
    return STAGE_FILTERS.map((filter) => ({
      ...filter,
      count: filter.value === "all" ? all.length : all.filter((item) => item.stage === filter.value).length,
    }));
  }, [query.data?.deployments]);

  const columns = useMemo<ColumnDef<DeploymentSummary, unknown>[]>(
    () => [
      {
        accessorKey: "name",
        header: "Strategy",
        meta: { wrap: true },
        cell: ({ row }) => (
          <div className="lg:min-w-52">
            <Link
              to={strategyHref(row.original.id)}
              className="q-display text-base font-semibold underline-offset-4 hover:underline"
            >
              {row.original.name}
            </Link>
            <span className="q-num block text-xs text-[var(--q-text-secondary)]">
              {humanize(row.original.template)}, version {row.original.current_version}
              {row.original.active_version && row.original.active_version !== row.original.current_version
                ? ` (version ${row.original.active_version} is running)`
                : ""}
            </span>
            {row.original.hindsight_selected && (
              <span className="mt-1 block">
                <HindsightBadge />
              </span>
            )}
          </div>
        ),
      },
      {
        accessorKey: "stage",
        header: "Now",
        cell: ({ row }) => <StageBadge stage={row.original.stage} />,
      },
      {
        id: "line",
        header: "What happens next",
        meta: { wrap: true },
        accessorFn: (row) => lineFromSummary(row, { isResearchOnly }).instruction,
        cell: ({ row }) => {
          const state = lineFromSummary(row.original, { isResearchOnly });
          return (
            <div className="flex min-w-96 items-center gap-4">
              <MiniLine line={state} className="w-48 shrink-0" />
              <span>{state.instruction}</span>
            </div>
          );
        },
      },
      {
        accessorKey: "latest_verdict",
        header: "Test result",
        cell: ({ row }) => {
          const r = row.original;
          const state = r.verdict_state ?? (r.stage === "draft" && !r.latest_verdict ? "none" : undefined);
          return (
            <div className="flex flex-col items-start gap-1">
              <VerdictBadge verdict={r.latest_verdict} verdictState={state} verdictNote={r.verdict_note} />
              {r.activation_label && r.activation_label !== r.latest_verdict && (
                <VerdictBadge verdict={r.activation_label} prefix="When it started" />
              )}
            </div>
          );
        },
      },
      {
        accessorKey: "allocated_capital",
        header: "Money it may use",
        meta: { align: "end" },
        cell: ({ row }) => fmtMoney(row.original.allocated_capital, 0),
      },
      {
        accessorKey: "updated_at",
        header: "Last change",
        meta: { align: "end" },
        cell: ({ row }) => fmtDate(row.original.updated_at, { time: false }),
      },
    ],
    [isResearchOnly],
  );

  if (query.isLoading) {
    return <LoadingState message="Loading strategies…" />;
  }
  if (query.isError || !query.data) {
    return (
      <ErrorState
        message={query.error instanceof Error ? query.error.message : "Could not load strategies."}
        onRetry={() => void query.refetch()}
      />
    );
  }

  const filterLabel = STAGE_FILTERS.find((f) => f.value === stageFilter)?.label.toLowerCase();

  return (
    <div className="space-y-5">
      <PageHeader
        title="Strategies"
        description="Every strategy you have made, from draft to paper."
        actions={
          <>
            <Button
              variant="ghost"
              leftIcon={<RefreshCw className="h-4 w-4" />}
              loading={query.isFetching}
              onClick={() => void query.refetch()}
            >
              Refresh
            </Button>
            <Button variant="primary" leftIcon={<Plus className="h-4 w-4" />} onClick={() => navigate("/new")}>
              New strategy
            </Button>
          </>
        }
      />

      <FilterBar label="Show strategies that are" options={filters} value={stageFilter} onChange={setStageFilter} />

      <Card>
        <CardContent>
          <DataTable
            caption="Strategies"
            data={rows}
            columns={columns}
            searchPlaceholder="Search strategies"
            csvFilename="quant-strategies"
            emptyTitle={stageFilter === "all" ? "No strategies yet" : `No strategies under "${filterLabel}"`}
            emptyDescription={
              stageFilter === "all"
                ? "Make your first one with New strategy. It starts as a draft and trades nothing."
                : "Choose All to see the others."
            }
            getRowId={(row) => row.id}
            onRowClick={(row) => navigate(strategyHref(row.id))}
          />
        </CardContent>
      </Card>
    </div>
  );
}
