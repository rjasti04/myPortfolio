import { useId, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  Database,
  Layers,
  LineChart,
  OctagonAlert,
  Play,
  Plus,
  RefreshCw,
  Scale,
  Send,
  ShieldCheck,
} from "lucide-react";
import { quantSend } from "@/api/client";
import { quantKeys, quantQueries } from "@/api/queries";
import type { ControlsOut, DeploymentSummary } from "@/api/types";
import { useAuth } from "@/auth/AuthContext";
import { useStepUp } from "@/auth/StepUpContext";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  ConfirmDialog,
  derivePipelineFromSummary,
  EmptyState,
  ErrorState,
  HindsightBadge,
  InlineAlert,
  LoadingState,
  MetricCard,
  ReturnToBanner,
  StageBadge,
  VerdictBadge,
  WaypointRail,
  useToast,
} from "@/components/ui";
import { cn } from "@/lib/cn";
import { fmtAge, fmtDate, fmtMoney, humanize } from "@/lib/format";

const NEXT_TONE_CLASS = {
  positive: "text-[var(--q-positive)]",
  accent: "text-[var(--q-accent)]",
  warning: "text-[var(--q-warning)]",
  negative: "text-[var(--q-negative)]",
  neutral: "text-[var(--q-text-muted)]",
} as const;

function PipelineStrategyCard({ summary, onOpen }: { summary: DeploymentSummary; onOpen: (id: string) => void }) {
  const effectiveVerdictState =
    summary.verdict_state ?? (summary.stage === "draft" && !summary.latest_verdict ? "none" : undefined);
  const guidance = derivePipelineFromSummary(summary);

  return (
    <article className="flex min-w-0 flex-col justify-between gap-3 rounded-[var(--q-radius-md)] border border-[var(--q-border-default)] bg-[var(--q-bg-surface)] p-3.5 transition-colors hover:border-[var(--q-accent-border)]">
      <div className="min-w-0 space-y-2.5">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0 flex-1">
            <button
              type="button"
              onClick={() => onOpen(summary.id)}
              className="q-display block max-w-full truncate text-left text-sm font-semibold text-[var(--q-text-primary)] hover:text-[var(--q-accent)] cursor-pointer"
            >
              {summary.name}
            </button>
            <p className="q-num mt-0.5 truncate text-[11px] text-[var(--q-text-muted)]">
              {summary.template_label} · {humanize(summary.template)} · v{summary.current_version}
              {summary.active_version ? ` (live v${summary.active_version})` : ""}
            </p>
          </div>
          <StageBadge stage={summary.stage} />
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <VerdictBadge
            verdict={summary.latest_verdict}
            verdictState={effectiveVerdictState}
            verdictNote={summary.verdict_note}
            prefix="Latest"
          />
          {summary.activation_label && <VerdictBadge verdict={summary.activation_label} prefix="At activation" />}
          {summary.hindsight_selected && <HindsightBadge />}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--q-radius-sm)] border border-[var(--q-border-subtle)] bg-[var(--q-bg-inset)] px-2.5 py-2">
          <WaypointRail waypoints={guidance.waypoints} />
          <div className="text-right">
            <p className="text-[10px] uppercase tracking-[0.05em] text-[var(--q-text-muted)]">Allocated</p>
            <p className="q-num text-xs font-semibold text-[var(--q-text-primary)]">
              {summary.allocated_capital !== null ? fmtMoney(summary.allocated_capital) : "Not set"}
            </p>
          </div>
        </div>
      </div>

      <div className="flex min-w-0 items-center justify-between gap-2 border-t border-[var(--q-border-subtle)] pt-2.5 text-xs">
        <span className={cn("min-w-0 flex-1 truncate font-medium", NEXT_TONE_CLASS[guidance.tone])}>
          Next: {guidance.nextAction}
        </span>
        <Button variant="outline" size="sm" aria-label={`Open ${summary.name}`} onClick={() => onOpen(summary.id)}>
          <span>Open</span>
          <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
        </Button>
      </div>
    </article>
  );
}

function PipelineColumn({
  title,
  subtitle,
  dotClass,
  items,
  emptyLabel,
  onOpen,
}: {
  title: string;
  subtitle: string;
  dotClass: string;
  items: DeploymentSummary[];
  emptyLabel: string;
  onOpen: (id: string) => void;
}) {
  return (
    <section className="flex min-w-0 flex-col gap-3 rounded-[var(--q-radius-lg)] border border-[var(--q-border-subtle)] bg-[var(--q-bg-inset)] p-3.5">
      <div className="flex items-center justify-between gap-2 border-b border-[var(--q-border-subtle)] pb-2.5">
        <div className="flex min-w-0 items-center gap-2">
          <span aria-hidden="true" className={cn("h-2 w-2 shrink-0 rounded-full", dotClass)} />
          <div className="min-w-0">
            <h3 className="q-display truncate text-xs font-semibold uppercase tracking-[0.06em] text-[var(--q-text-primary)]">
              {title}
            </h3>
            <p className="truncate text-[11px] text-[var(--q-text-muted)]">{subtitle}</p>
          </div>
        </div>
        <span className="q-num shrink-0 rounded-[var(--q-radius-xs)] border border-[var(--q-border-default)] bg-[var(--q-bg-surface)] px-2 py-0.5 text-[11px] font-semibold text-[var(--q-text-secondary)]">
          {items.length}
        </span>
      </div>

      {items.length === 0 ? (
        <p className="rounded-[var(--q-radius-sm)] border border-dashed border-[var(--q-border-default)] px-3 py-6 text-center text-xs text-[var(--q-text-muted)]">
          {emptyLabel}
        </p>
      ) : (
        <div className="min-w-0 space-y-2.5">
          {items.map((summary) => (
            <PipelineStrategyCard key={summary.id} summary={summary} onOpen={onOpen} />
          ))}
        </div>
      )}
    </section>
  );
}

export function OverviewPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { isResearchOnly } = useAuth();
  const { withStepUp } = useStepUp();
  const { notify } = useToast();
  const reasonId = useId();

  const [reason, setReason] = useState("");
  const [confirmEngageOpen, setConfirmEngageOpen] = useState(false);
  const [killBusy, setKillBusy] = useState(false);
  const [killError, setKillError] = useState<string | null>(null);

  const query = useQuery({
    queryKey: quantKeys.overview(),
    queryFn: quantQueries.overview,
  });

  if (query.isLoading) {
    return <LoadingState message="Loading desk overview…" />;
  }
  if (query.isError || !query.data) {
    return (
      <ErrorState
        message={query.error instanceof Error ? query.error.message : "Could not load overview."}
        onRetry={() => void query.refetch()}
      />
    );
  }

  const data = query.data;
  const controls = data.controls;
  const limits = data.global_limits;
  const heartbeat = data.heartbeat;
  const snapshot = data.latest_snapshot;
  const deploymentNames = new Map(data.deployments.map((d) => [d.id, d.name]));

  const capitalPct =
    limits && limits.total_capital_cap > 0
      ? Math.min(100, (data.allocated_total / limits.total_capital_cap) * 100)
      : null;
  const tradedPct =
    limits && limits.max_daily_notional > 0
      ? Math.min(100, (data.traded_today / limits.max_daily_notional) * 100)
      : null;
  const activePct =
    limits && limits.max_active_deployments > 0
      ? Math.min(100, (data.active_deployments / limits.max_active_deployments) * 100)
      : null;

  const activePaper = data.deployments.filter((d) => d.stage === "paper" || d.stage === "paused");
  const shadowValidated = data.deployments.filter((d) => d.stage === "shadow" || d.stage === "backtested");
  const inResearch = data.deployments.filter((d) => d.stage === "draft");
  const stoppedDeps = data.deployments.filter((d) => d.stage === "stopped");

  const engageKillSwitch = async () => {
    setKillBusy(true);
    setKillError(null);
    const trimmed = reason.trim();
    const res = await quantSend<ControlsOut>("/kill-switch", {
      method: "POST",
      json: trimmed ? { engaged: true, reason: trimmed } : { engaged: true },
    });
    setKillBusy(false);
    setConfirmEngageOpen(false);
    if (!res.ok) {
      setKillError(res.message || "Could not engage kill switch.");
      return;
    }
    setReason("");
    notify({ title: "Kill switch engaged", description: "All new orders are halted.", tone: "warning" });
    await queryClient.invalidateQueries({ queryKey: quantKeys.overview() });
    await queryClient.invalidateQueries({ queryKey: quantKeys.deployments() });
  };

  const releaseKillSwitch = async () => {
    setKillBusy(true);
    setKillError(null);
    const res = await withStepUp(() =>
      quantSend<ControlsOut>("/kill-switch", {
        method: "POST",
        json: { engaged: false },
      }),
    );
    setKillBusy(false);
    if (!res) return;
    if (!res.ok) {
      setKillError(res.message || "Could not release kill switch.");
      return;
    }
    notify({ title: "Kill switch released", description: "Paper trading orders may resume.", tone: "positive" });
    await queryClient.invalidateQueries({ queryKey: quantKeys.overview() });
    await queryClient.invalidateQueries({ queryKey: quantKeys.deployments() });
  };

  return (
    <div className="space-y-5">
      <ReturnToBanner contextHint="release the kill switch below, then return to activate" />

      {/* Page Header */}
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="q-display text-2xl font-bold text-[var(--q-text-primary)]">Desk Overview</h1>
          <p className="text-xs text-[var(--q-text-secondary)]">
            Paper desk pulse, kill switch interlock, data snapshot telemetry, and live strategy pipeline.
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

      {/* 5 Clickable KPI Drill-Down Tiles */}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <MetricCard
          label="Paper equity"
          value={fmtMoney(data.equity)}
          hint={data.equity_date ? `as of ${data.equity_date}` : "No paper ledger yet"}
          icon={<LineChart className="h-4 w-4" />}
          onClick={() => navigate("/paper")}
          actionLabel="Open paper account equity"
        />
        <MetricCard
          label="Capital allocated"
          value={fmtMoney(data.allocated_total)}
          hint={limits ? `of ${fmtMoney(limits.total_capital_cap)} cap` : "No capital cap set"}
          progressPct={capitalPct}
          icon={<Scale className="h-4 w-4" />}
          onClick={() => navigate("/risk")}
          actionLabel="Open capital limits on Risk & Limits"
        />
        <MetricCard
          label="Traded today"
          value={fmtMoney(data.traded_today)}
          hint={limits ? `daily cap ${fmtMoney(limits.max_daily_notional)}` : "No daily cap set"}
          progressPct={tradedPct}
          icon={<Send className="h-4 w-4" />}
          onClick={() => navigate("/paper")}
          actionLabel="Open paper trading ledger"
        />
        <MetricCard
          label="Active deployments"
          value={
            limits ? `${data.active_deployments} / ${limits.max_active_deployments}` : String(data.active_deployments)
          }
          hint={limits ? `of max ${limits.max_active_deployments}` : "No maximum set"}
          progressPct={activePct}
          icon={<Layers className="h-4 w-4" />}
          onClick={() => navigate("/deployments?stage=paper")}
          actionLabel="Open active paper deployments"
        />
        <MetricCard
          label="Open alerts"
          value={String(data.open_alerts)}
          hint={`${data.open_p1_alerts} P1`}
          tone={data.open_p1_alerts > 0 ? "negative" : data.open_alerts > 0 ? "warning" : "default"}
          icon={<AlertTriangle className="h-4 w-4" />}
          onClick={() => navigate("/alerts")}
          actionLabel="Open alerts inbox"
        />
      </div>

      {/* Horizontal Operations Strip: Kill Switch Interlock + System & Data Health */}
      <div className="grid gap-4 lg:grid-cols-12">
        <Card
          className={cn(
            "lg:col-span-7",
            controls.kill_switch_engaged
              ? "border-[var(--q-negative-border)] bg-[var(--q-negative-soft)]"
              : "border-[var(--q-border-default)]",
          )}
        >
          <CardHeader
            title="Kill switch"
            description={
              isResearchOnly
                ? "Read-only in research mode (ADR-037)."
                : controls.kill_switch_engaged
                  ? "Releasing requires Step-Up re-authentication."
                  : "Halts every deployment from placing new simulated paper orders."
            }
            icon={<OctagonAlert className="h-4 w-4 text-[var(--q-negative)]" />}
            meta={
              controls.kill_switch_engaged ? (
                <Badge tone="negative" icon={<OctagonAlert className="h-3 w-3" />}>
                  Engaged: no new orders
                </Badge>
              ) : (
                <Badge tone="positive" icon={<ShieldCheck className="h-3 w-3" />}>
                  Released: trading allowed
                </Badge>
              )
            }
          />
          <CardContent className="space-y-3 text-xs">
            {controls.kill_switch_engaged ? (
              <dl className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                <div>
                  <dt className="text-[var(--q-text-muted)]">Engaged at</dt>
                  <dd className="q-num font-medium text-[var(--q-text-primary)]">{fmtDate(controls.engaged_at)}</dd>
                </div>
                {!isResearchOnly && (
                  <>
                    <div>
                      <dt className="text-[var(--q-text-muted)]">By</dt>
                      <dd className="font-medium text-[var(--q-text-primary)]">{humanize(controls.engaged_by)}</dd>
                    </div>
                    <div>
                      <dt className="text-[var(--q-text-muted)]">Reason</dt>
                      <dd className="font-medium text-[var(--q-text-primary)]">
                        {controls.engaged_reason || "None given"}
                      </dd>
                    </div>
                  </>
                )}
              </dl>
            ) : controls.released_at ? (
              <p className="text-[var(--q-text-secondary)]">
                Last released{" "}
                <span className="q-num font-medium text-[var(--q-text-primary)]">{fmtDate(controls.released_at)}</span>.
              </p>
            ) : (
              <p className="text-[var(--q-text-secondary)]">No kill switch intervention recorded.</p>
            )}

            {!isResearchOnly &&
              (controls.kill_switch_engaged ? (
                <div className="pt-1">
                  <Button
                    variant="primary"
                    size="sm"
                    leftIcon={<Play className="h-3.5 w-3.5" />}
                    loading={killBusy}
                    onClick={() => void releaseKillSwitch()}
                  >
                    Release kill switch
                  </Button>
                </div>
              ) : (
                <div className="flex flex-wrap items-end gap-2 pt-1">
                  <div className="min-w-[200px] flex-1 space-y-1">
                    <label htmlFor={reasonId} className="block text-[11px] font-medium text-[var(--q-text-secondary)]">
                      Reason (optional)
                    </label>
                    <input
                      id={reasonId}
                      type="text"
                      maxLength={500}
                      autoComplete="off"
                      value={reason}
                      onChange={(e) => setReason(e.target.value)}
                      placeholder="e.g. Unusual volatility or data check"
                      className="h-8 w-full rounded-[var(--q-radius-sm)] border border-[var(--q-border-default)] bg-[var(--q-bg-inset)] px-2.5 text-xs text-[var(--q-text-primary)] placeholder:text-[var(--q-text-muted)]"
                    />
                  </div>
                  <Button
                    variant="danger"
                    size="sm"
                    leftIcon={<OctagonAlert className="h-3.5 w-3.5" />}
                    loading={killBusy}
                    onClick={() => setConfirmEngageOpen(true)}
                  >
                    Engage kill switch
                  </Button>
                </div>
              ))}

            {killError && <InlineAlert tone="negative">{killError}</InlineAlert>}
          </CardContent>
        </Card>

        <Card className="lg:col-span-5">
          <CardHeader
            title="System status &amp; market data"
            description="Paper-trading flag, worker heartbeat, and Sharadar snapshot."
            icon={<Activity className="h-4 w-4" />}
            meta={
              <Badge tone={data.paper_trading_enabled ? "positive" : "warning"}>
                {data.paper_trading_enabled ? "Paper trading enabled" : "Paper trading disabled on server"}
              </Badge>
            }
          />
          <CardContent className="grid gap-3 text-xs sm:grid-cols-2">
            <button
              type="button"
              onClick={() => navigate("/data")}
              className="rounded-[var(--q-radius-sm)] border border-[var(--q-border-subtle)] bg-[var(--q-bg-inset)] p-3 text-left transition-colors hover:border-[var(--q-accent-border)] cursor-pointer"
            >
              <p className="flex items-center justify-between gap-1.5 text-[11px] font-semibold uppercase tracking-[0.05em] text-[var(--q-text-muted)]">
                <span className="flex items-center gap-1.5">
                  <Activity className="h-3.5 w-3.5" aria-hidden="true" />
                  Worker heartbeat
                </span>
                <ArrowRight className="h-3 w-3" aria-hidden="true" />
              </p>
              {heartbeat ? (
                <div className="mt-1.5 space-y-0.5">
                  <p className="q-num text-sm font-semibold text-[var(--q-text-primary)]">
                    {fmtAge(heartbeat.age_seconds)}
                  </p>
                  <p className="q-num truncate text-[11px] text-[var(--q-text-secondary)]">
                    {heartbeat.worker_id}
                    {heartbeat.code_version ? ` · ${heartbeat.code_version.slice(0, 8)}` : ""}
                  </p>
                </div>
              ) : (
                <p className="mt-1.5 text-[var(--q-text-muted)]">No heartbeat yet.</p>
              )}
            </button>

            <button
              type="button"
              onClick={() => navigate("/data")}
              className="rounded-[var(--q-radius-sm)] border border-[var(--q-border-subtle)] bg-[var(--q-bg-inset)] p-3 text-left transition-colors hover:border-[var(--q-accent-border)] cursor-pointer"
            >
              <p className="flex items-center justify-between gap-1.5 text-[11px] font-semibold uppercase tracking-[0.05em] text-[var(--q-text-muted)]">
                <span className="flex items-center gap-1.5">
                  <Database className="h-3.5 w-3.5" aria-hidden="true" />
                  Latest snapshot
                </span>
                <ArrowRight className="h-3 w-3" aria-hidden="true" />
              </p>
              {snapshot ? (
                <div className="mt-1.5 space-y-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Badge tone={snapshot.status === "passed" ? "positive" : "negative"}>
                      {humanize(snapshot.status)}
                    </Badge>
                    <span className="q-num text-sm font-semibold text-[var(--q-text-primary)]">
                      {snapshot.session_date}
                    </span>
                  </div>
                  <p className="text-[11px] text-[var(--q-text-secondary)]">
                    {humanize(snapshot.kind)} · {snapshot.issue_count} issues
                  </p>
                </div>
              ) : (
                <p className="mt-1.5 text-[var(--q-text-muted)]">No snapshot yet.</p>
              )}
            </button>
          </CardContent>
        </Card>
      </div>

      {/* Strategy Pipeline Board (3 Stage Columns) */}
      <Card>
        <CardHeader
          title="Strategy Pipeline"
          description="Strategies grouped by maturity from draft research to simulated paper execution, with 5-point waypoint tracks."
          meta={data.deployments.length}
          icon={<Layers className="h-4 w-4" />}
          actions={
            <Button variant="ghost" size="sm" onClick={() => navigate("/deployments")}>
              View all table →
            </Button>
          }
        />
        <CardContent className="space-y-4">
          {data.deployments.length === 0 ? (
            <EmptyState
              title="No deployments yet"
              description="Create a strategy deployment to start pre-registration, backtesting, and validation."
              action={
                <Button
                  variant="primary"
                  size="sm"
                  leftIcon={<Plus className="h-3.5 w-3.5" />}
                  onClick={() => navigate("/new")}
                >
                  New deployment
                </Button>
              }
            />
          ) : (
            <>
              <div className="grid gap-4 lg:grid-cols-3">
                <PipelineColumn
                  title="Active on Paper"
                  subtitle="Running or paused paper books"
                  dotClass="bg-[var(--q-positive)]"
                  items={activePaper}
                  emptyLabel="No active or paused paper strategies yet."
                  onOpen={(id) => navigate(`/deployments/${encodeURIComponent(id)}`)}
                />
                <PipelineColumn
                  title="Shadow & Validated"
                  subtitle="Dry-running or backtested candidates"
                  dotClass="bg-[var(--q-accent-signal)]"
                  items={shadowValidated}
                  emptyLabel="No shadow or backtested candidates waiting."
                  onOpen={(id) => navigate(`/deployments/${encodeURIComponent(id)}`)}
                />
                <PipelineColumn
                  title="Building in Research"
                  subtitle="Drafts awaiting pre-registration"
                  dotClass="bg-[var(--q-warning)]"
                  items={inResearch}
                  emptyLabel="No drafts in research — start a new strategy anytime."
                  onOpen={(id) => navigate(`/deployments/${encodeURIComponent(id)}`)}
                />
              </div>

              {stoppedDeps.length > 0 && (
                <details className="rounded-[var(--q-radius-md)] border border-[var(--q-border-subtle)] bg-[var(--q-bg-inset)] p-3 text-xs">
                  <summary className="cursor-pointer font-medium text-[var(--q-text-secondary)]">
                    Archived / Stopped strategies ({stoppedDeps.length})
                  </summary>
                  <div className="mt-3 grid gap-3 md:grid-cols-2 xl:grid-cols-3">
                    {stoppedDeps.map((summary) => (
                      <PipelineStrategyCard
                        key={summary.id}
                        summary={summary}
                        onOpen={(id) => navigate(`/deployments/${encodeURIComponent(id)}`)}
                      />
                    ))}
                  </div>
                </details>
              )}
            </>
          )}
        </CardContent>
      </Card>

      {/* Recent Risk Events */}
      <Card>
        <CardHeader
          title="Recent risk events"
          meta={data.recent_risk_events.length}
          icon={<AlertTriangle className="h-4 w-4" />}
          actions={
            <Button variant="ghost" size="sm" onClick={() => navigate("/risk")}>
              Full risk ledger →
            </Button>
          }
        />
        <CardContent>
          {data.recent_risk_events.length === 0 ? (
            <EmptyState
              title="No risk events"
              description="Risk events are recorded automatically once paper trading cycles execute."
            />
          ) : (
            <ul className="divide-y divide-[var(--q-border-subtle)]">
              {data.recent_risk_events.map((event) => {
                const depName = event.deployment_id ? deploymentNames.get(event.deployment_id) : null;
                return (
                  <li
                    key={event.id}
                    className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-xs first:pt-0 last:pb-0"
                  >
                    <div className="min-w-0">
                      <p className="font-medium text-[var(--q-text-primary)]">
                        {humanize(event.kind)}{" "}
                        <span className="text-[var(--q-text-muted)]">({humanize(event.scope)})</span>
                        {event.deployment_id && (
                          <>
                            {" · "}
                            <Link
                              to={`/deployments/${encodeURIComponent(event.deployment_id)}`}
                              className="text-[var(--q-accent)] hover:underline"
                            >
                              {depName || event.deployment_id.slice(0, 8)}
                            </Link>
                          </>
                        )}
                      </p>
                      <p className="q-num text-[var(--q-text-secondary)]">
                        {fmtDate(event.occurred_at)}
                        {event.action ? ` · ${humanize(event.action)}` : ""}
                        {event.decision ? ` · ${humanize(event.decision)}` : ""}
                      </p>
                    </div>
                    {event.decision && (
                      <Badge tone={event.decision === "applied" ? "warning" : "neutral"}>
                        {humanize(event.decision)}
                      </Badge>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </CardContent>
      </Card>

      <ConfirmDialog
        open={confirmEngageOpen}
        onOpenChange={setConfirmEngageOpen}
        title="Engage the kill switch?"
        body="Every deployment stops placing new paper orders until the kill switch is released. Releasing requires Step-Up re-authentication."
        confirmLabel="Engage"
        destructive
        loading={killBusy}
        onConfirm={engageKillSwitch}
      />
    </div>
  );
}
