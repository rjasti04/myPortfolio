import { useId, useState, type ReactNode } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Flag, RefreshCw } from "lucide-react";
import { quantSend } from "@/api/client";
import { opsKeys, opsQueries } from "@/api/ops-queries";
import { quantKeys, quantQueries } from "@/api/queries";
import type { ControlsOut } from "@/api/types";
import { useAuth } from "@/auth/AuthContext";
import { useStepUp } from "@/auth/StepUpContext";
import { buildBoardRows, StrategyBoard } from "@/components/quant/StrategyBoard";
import {
  Button,
  Card,
  CardContent,
  CardHeader,
  Dialog,
  EmptyState,
  ErrorState,
  InlineAlert,
  LoadingState,
  MetricCard,
  ReturnToBanner,
  SeverityBadge,
  useToast,
} from "@/components/ui";
import { cn } from "@/lib/cn";
import { fmtAge, fmtDate, fmtDay, fmtMoney, fmtSignedPct, humanize } from "@/lib/format";
import { strategyHref } from "@/lib/pipeline";
import { riskDone, riskHit } from "@/lib/risk-words";
import { HEARTBEAT_STALE_SECONDS } from "@/lib/worker";

function headline(waiting: number): string {
  if (waiting === 0) return "Nothing is waiting for you";
  return waiting === 1 ? "1 strategy is waiting for you" : `${waiting} strategies are waiting for you`;
}

function Fact({ label, children, tone }: { label: ReactNode; children: ReactNode; tone?: "warning" | "negative" }) {
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-x-4 border-t border-[var(--q-rule)] py-2 first:border-0">
      <dt>{label}</dt>
      <dd
        className={cn(
          "text-right text-[var(--q-text-secondary)]",
          tone === "warning" && "text-[var(--q-warning)]",
          tone === "negative" && "text-[var(--q-negative)]",
        )}
      >
        {children}
      </dd>
    </div>
  );
}

const PANEL_LINK = "q-display text-sm font-semibold text-[var(--q-accent)] underline underline-offset-4";

/** One point a day per strategy: a visit to Overview has no reason to read it all again. */
const NAV_STALE_MS = 10 * 60_000;

export function OverviewPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { isResearchOnly } = useAuth();
  const { withStepUp } = useStepUp();
  const { notify } = useToast();
  const reasonId = useId();

  const [reason, setReason] = useState("");
  const [stopOpen, setStopOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const query = useQuery({ queryKey: quantKeys.overview(), queryFn: quantQueries.overview });
  const navQuery = useQuery({ queryKey: opsKeys.nav(), queryFn: opsQueries.nav, staleTime: NAV_STALE_MS });
  const alertsQuery = useQuery({ queryKey: opsKeys.alerts("open"), queryFn: () => opsQueries.alerts("open") });

  if (query.isLoading) return <LoadingState message="Loading Overview…" />;
  if (query.isError || !query.data) {
    return (
      <ErrorState
        message={query.error instanceof Error ? query.error.message : "Could not load Overview."}
        onRetry={() => void query.refetch()}
      />
    );
  }

  const data = query.data;
  const { controls, global_limits: limits, heartbeat, latest_snapshot: snapshot } = data;
  const alerts = alertsQuery.data?.alerts ?? [];
  const names = new Map(data.deployments.map((d) => [d.id, d.name]));
  const rows = buildBoardRows(data.deployments, { alerts, isResearchOnly });
  const stopped = data.deployments.filter((d) => d.stage === "stopped");
  const lastDay = navQuery.data?.account.at(-1);
  const dayReturn = lastDay && lastDay.session_date === data.equity_date ? lastDay.daily_return : null;
  const share = (used: number, cap: number | undefined) => (cap ? (used / cap) * 100 : null);

  const refresh = () => void Promise.all([query.refetch(), navQuery.refetch(), alertsQuery.refetch()]);
  const reload = async () => {
    await queryClient.invalidateQueries({ queryKey: quantKeys.overview() });
    await queryClient.invalidateQueries({ queryKey: quantKeys.deployments() });
  };

  const stopTrading = async () => {
    setBusy(true);
    setError(null);
    const trimmed = reason.trim();
    const res = await quantSend<ControlsOut>("/kill-switch", {
      method: "POST",
      json: trimmed ? { engaged: true, reason: trimmed } : { engaged: true },
    });
    setBusy(false);
    setStopOpen(false);
    if (!res.ok) {
      setError(res.message || "Could not stop trading.");
      return;
    }
    setReason("");
    notify({ title: "All trading is stopped", description: "No strategy will place a new order.", tone: "warning" });
    await reload();
  };

  const allowTrading = async () => {
    setBusy(true);
    setError(null);
    const res = await withStepUp(() =>
      quantSend<ControlsOut>("/kill-switch", { method: "POST", json: { engaged: false } }),
    );
    setBusy(false);
    if (!res) return;
    if (!res.ok) {
      setError(res.message || "Could not allow trading again.");
      return;
    }
    notify({ title: "Trading is allowed again", description: "Paper orders can resume.", tone: "positive" });
    await reload();
  };

  return (
    <div className="space-y-5">
      <ReturnToBanner contextHint="Allow trading again below, then go back and start it on paper." />

      <div className="grid items-end gap-x-10 gap-y-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,2.2fr)_auto]">
        <div>
          <h1 className="text-xl sm:text-2xl">{headline(rows.filter((row) => row.needsYou).length)}</h1>
          <p className="mt-2 flex flex-wrap items-center gap-x-3 text-[var(--q-text-secondary)]">
            {snapshot ? `Prices up to ${fmtDay(snapshot.session_date, { year: true })}` : "No price data yet"}
            <button
              type="button"
              onClick={refresh}
              className="inline-flex min-h-6 cursor-pointer items-center gap-1.5 underline underline-offset-4"
            >
              <RefreshCw className={cn("h-3.5 w-3.5", query.isFetching && "animate-spin")} aria-hidden="true" />
              Refresh
            </button>
          </p>
        </div>
        <div className="grid grid-cols-2 items-start gap-x-8 gap-y-4 sm:grid-cols-3">
          <MetricCard
            label="Paper account"
            value={fmtMoney(data.equity)}
            hint={
              data.equity_date
                ? `${dayReturn !== null ? `${fmtSignedPct(dayReturn)} on ` : "as of "}${fmtDay(data.equity_date)}`
                : "No paper sessions yet"
            }
            onClick={() => navigate("/paper")}
          />
          <MetricCard
            label="Money in use"
            value={fmtMoney(data.allocated_total, 0)}
            hint={limits ? `of ${fmtMoney(limits.total_capital_cap, 0)} allowed` : "No account limit set"}
            progressPct={share(data.allocated_total, limits?.total_capital_cap)}
            onClick={() => navigate("/risk")}
          />
          <MetricCard
            label="Traded today"
            value={fmtMoney(data.traded_today, 0)}
            hint={limits ? `of ${fmtMoney(limits.max_daily_notional, 0)} allowed` : "No daily limit set"}
            progressPct={share(data.traded_today, limits?.max_daily_notional)}
            onClick={() => navigate("/paper")}
          />
        </div>
        {!isResearchOnly && !controls.kill_switch_engaged && (
          <Button variant="stop" leftIcon={<Flag className="h-4 w-4" />} onClick={() => setStopOpen(true)}>
            Stop all trading
          </Button>
        )}
      </div>

      {controls.kill_switch_engaged && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-x-8 gap-y-3 bg-[var(--q-negative-soft)] px-5 py-4"
        >
          <div>
            <h2 className="text-lg">All trading is stopped</h2>
            <p>
              No strategy places new orders. Stopped {fmtDate(controls.engaged_at)}
              {!isResearchOnly && ` by the ${controls.engaged_by ?? "owner"}`}.
            </p>
            {!isResearchOnly && controls.engaged_reason && <p>Reason: {controls.engaged_reason}</p>}
          </div>
          {!isResearchOnly && (
            <Button variant="primary" loading={busy} onClick={() => void allowTrading()}>
              Allow trading again
            </Button>
          )}
        </div>
      )}
      {error && <InlineAlert tone="negative">{error}</InlineAlert>}

      {rows.length === 0 ? (
        <Card>
          <CardContent>
            <EmptyState
              title={stopped.length > 0 ? "No strategies in play" : "No strategies yet"}
              description="Start with an idea and a list of tickers. You test it on past data before it ever trades on paper."
              action={
                <Button variant="primary" onClick={() => navigate("/new")}>
                  New strategy
                </Button>
              }
            />
          </CardContent>
        </Card>
      ) : (
        <StrategyBoard
          rows={rows}
          results={navQuery.data?.deployments ?? []}
          resultsState={navQuery.isPending ? "loading" : navQuery.isError ? "failed" : "ready"}
        />
      )}
      {navQuery.isError && <InlineAlert tone="warning">Results so far could not be loaded.</InlineAlert>}

      {stopped.length > 0 && (
        <details className="bg-[var(--q-bg-surface)] px-5 py-3">
          <summary className="min-h-6 cursor-pointer text-sm font-semibold">
            Stopped for good ({stopped.length})
          </summary>
          <ul className="mt-2 divide-y divide-[var(--q-rule)]">
            {stopped.map((summary) => (
              <li key={summary.id} className="flex flex-wrap justify-between gap-x-4 py-2">
                <Link to={strategyHref(summary.id)} className="underline underline-offset-4">
                  {summary.name}
                </Link>
                <span className="text-[var(--q-text-secondary)]">
                  {humanize(summary.template)}, version {summary.current_version}
                </span>
              </li>
            ))}
          </ul>
        </details>
      )}

      <div className="grid gap-5 lg:grid-cols-2 xl:grid-cols-[1.25fr_1fr_1fr]">
        <Card className="lg:max-xl:col-span-2">
          <CardHeader
            title="Open alerts"
            meta={data.open_alerts > 0 ? `${data.open_alerts} open, ${data.open_p1_alerts} urgent` : undefined}
            actions={
              <Link to="/alerts" className={PANEL_LINK}>
                All alerts
              </Link>
            }
          />
          <CardContent className="pt-2">
            {alertsQuery.isError ? (
              <p className="text-[var(--q-text-secondary)]">The list could not be loaded. Open Alerts to try again.</p>
            ) : alertsQuery.isPending ? (
              <p
                className="text-[var(--q-text-secondary)]"
                style={{ minHeight: `${Math.min(data.open_alerts, 4) * 2.5}rem` }}
              >
                Loading…
              </p>
            ) : alerts.length === 0 ? (
              <p className="text-[var(--q-text-secondary)]">Nothing needs a look.</p>
            ) : (
              <ul className="divide-y divide-[var(--q-rule)]">
                {alerts.slice(0, 4).map((alert) => (
                  <li key={alert.id} className="flex items-baseline gap-3 py-2">
                    <SeverityBadge severity={alert.severity} />
                    <span className="min-w-0 flex-1 break-words">
                      {alert.title}
                      {alert.deployment_id && names.has(alert.deployment_id) && (
                        <span className="block text-xs text-[var(--q-text-secondary)]">
                          {names.get(alert.deployment_id)}
                        </span>
                      )}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader
            title="Data and worker"
            actions={
              <Link to="/data" className={PANEL_LINK}>
                Data
              </Link>
            }
          />
          <CardContent className="pt-2">
            <dl className="q-num">
              <Fact
                label={snapshot ? `Prices for ${fmtDay(snapshot.session_date)}` : "Prices"}
                tone={snapshot && snapshot.status !== "passed" ? "negative" : undefined}
              >
                {snapshot
                  ? `${humanize(snapshot.status)}, ${snapshot.issue_count} ${snapshot.issue_count === 1 ? "issue" : "issues"}`
                  : "None yet"}
              </Fact>
              <Fact
                label="Worker last seen"
                tone={!heartbeat || heartbeat.age_seconds > HEARTBEAT_STALE_SECONDS ? "warning" : undefined}
              >
                {heartbeat ? fmtAge(heartbeat.age_seconds) : "Never"}
              </Fact>
            </dl>
          </CardContent>
        </Card>

        <Card>
          <CardHeader
            title="Trading status"
            actions={
              <Link to="/risk" className={PANEL_LINK}>
                Limits
              </Link>
            }
          />
          <CardContent className="pt-2">
            <dl className="q-num">
              <Fact label="Kill switch" tone={controls.kill_switch_engaged ? "negative" : undefined}>
                {controls.kill_switch_engaged ? "On, no new orders" : "Off, trading allowed"}
              </Fact>
              {!controls.kill_switch_engaged && controls.released_at && (
                <Fact label="Last switched off">{fmtDate(controls.released_at)}</Fact>
              )}
              <Fact
                label={
                  <Link to="/deployments?stage=paper" className="underline underline-offset-4">
                    Strategies running
                  </Link>
                }
              >
                {limits
                  ? `${data.active_deployments} of ${limits.max_active_deployments} allowed`
                  : data.active_deployments}
              </Fact>
              <Fact label="Paper trading on the server" tone={data.paper_trading_enabled ? undefined : "warning"}>
                {data.paper_trading_enabled ? "On" : "Switched off"}
              </Fact>
            </dl>
          </CardContent>
        </Card>
      </div>

      {data.recent_risk_events.length > 0 && (
        <Card>
          <CardHeader
            title="What the limits did"
            description="Times a limit cut, skipped or paused something."
            actions={
              <Link to="/risk" className={PANEL_LINK}>
                Full record
              </Link>
            }
          />
          <CardContent className="pt-2">
            <ul className="divide-y divide-[var(--q-rule)]">
              {data.recent_risk_events.map((event) => (
                <li key={event.id} className="flex flex-wrap items-baseline justify-between gap-x-6 py-2">
                  <span>
                    {riskHit(event)}
                    {event.deployment_id && (
                      <>
                        {": "}
                        <Link to={strategyHref(event.deployment_id)} className="underline underline-offset-4">
                          {names.get(event.deployment_id) || event.deployment_id.slice(0, 8)}
                        </Link>
                      </>
                    )}
                  </span>
                  <span className="q-num text-[var(--q-text-secondary)]">
                    {riskDone(event)}, {fmtDate(event.occurred_at)}
                  </span>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      )}

      <Dialog
        open={stopOpen}
        onOpenChange={setStopOpen}
        title="Stop all trading?"
        description="No strategy places a new paper order until you allow trading again. Allowing it again needs your password and authenticator code."
        preventClose={busy}
        maxWidthClass="max-w-md"
        footer={
          <>
            <Button onClick={() => setStopOpen(false)} disabled={busy}>
              Cancel
            </Button>
            <Button variant="danger" loading={busy} onClick={() => void stopTrading()}>
              Stop all trading
            </Button>
          </>
        }
      >
        <label htmlFor={reasonId} className="block text-sm font-semibold">
          Reason (optional)
        </label>
        <input
          id={reasonId}
          type="text"
          maxLength={500}
          autoComplete="off"
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          className="q-field mt-1.5 h-11 w-full px-3"
        />
      </Dialog>
    </div>
  );
}
