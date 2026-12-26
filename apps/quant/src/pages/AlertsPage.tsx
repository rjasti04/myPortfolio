import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Bell, Check, CheckCircle2, Database, Lock, RefreshCw } from "lucide-react";
import { quantSend } from "@/api/client";
import { opsKeys, opsQueries } from "@/api/ops-queries";
import { quantKeys, quantQueries } from "@/api/queries";
import type { AlertAckIn, AlertOut, AlertsOut, OverviewOut } from "@/api/types";
import { useAuth } from "@/auth/AuthContext";
import {
  Badge,
  Button,
  Card,
  CardContent,
  EmptyState,
  ErrorState,
  InlineAlert,
  LoadingState,
  PairedViewSwitch,
  SeverityBadge,
  useToast,
} from "@/components/ui";
import { cn } from "@/lib/cn";
import { fmtDate, humanize } from "@/lib/format";

type AlertStateFilter = "open" | "all";
type SeverityFilter = "ALL" | "P1" | "P2" | "P3";

function renderInertDetail(detail: unknown): string {
  if (detail === null || detail === undefined) return "";
  if (typeof detail === "string") return detail;
  try {
    return JSON.stringify(detail, null, 2);
  } catch {
    return String(detail);
  }
}

function AlertItemCard({
  alert,
  deploymentName,
  readOnly,
  onAcknowledged,
}: {
  alert: AlertOut;
  deploymentName?: string | null;
  readOnly: boolean;
  onAcknowledged: (updated: AlertOut) => void;
}) {
  const { notify } = useToast();
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleAck = async () => {
    setBusy(true);
    setError(null);
    const trimmed = note.trim();
    const json: AlertAckIn = trimmed ? { note: trimmed } : {};
    const res = await quantSend<AlertOut>(`/alerts/${encodeURIComponent(alert.id)}/ack`, { method: "POST", json });
    setBusy(false);
    if (!res.ok || !res.data) {
      setError(res.message || "Could not acknowledge alert.");
      return;
    }
    notify({
      title: "Alert acknowledged",
      description: alert.title,
      tone: "positive",
    });
    onAcknowledged(res.data);
  };

  const hasDetail = alert.detail !== null && alert.detail !== undefined;
  const railTone = alert.acknowledged_at
    ? "border-l-[var(--q-border-strong)] opacity-80"
    : alert.severity === "P1"
      ? "border-l-[var(--q-negative)]"
      : alert.severity === "P2"
        ? "border-l-[var(--q-warning)]"
        : "border-l-[var(--q-info)]";

  return (
    <Card className={cn("border-l-[3px]", railTone)}>
      <CardContent className="space-y-3 pt-4">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <SeverityBadge severity={alert.severity} />
            <h2 className="text-sm font-semibold text-[var(--q-text-primary)]">{alert.title}</h2>
          </div>
          {alert.acknowledged_at ? (
            <Badge tone="positive" icon={<CheckCircle2 className="h-3 w-3" />}>
              Acknowledged {fmtDate(alert.acknowledged_at)}
            </Badge>
          ) : (
            <Badge tone="warning">Open</Badge>
          )}
        </div>

        <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-xs sm:grid-cols-3 lg:grid-cols-6">
          <div>
            <dt className="text-[11px] text-[var(--q-text-muted)]">Kind</dt>
            <dd className="mt-0.5 text-[var(--q-text-primary)]">{humanize(alert.kind)}</dd>
          </div>
          <div>
            <dt className="text-[11px] text-[var(--q-text-muted)]">Source</dt>
            <dd className="mt-0.5 text-[var(--q-text-primary)]">{humanize(alert.source)}</dd>
          </div>
          <div>
            <dt className="text-[11px] text-[var(--q-text-muted)]">Occurrences</dt>
            <dd className="q-num mt-0.5 font-medium text-[var(--q-text-primary)]">{alert.occurrences}</dd>
          </div>
          <div>
            <dt className="text-[11px] text-[var(--q-text-muted)]">First seen</dt>
            <dd className="q-num mt-0.5 text-[var(--q-text-secondary)]">{fmtDate(alert.first_seen_at)}</dd>
          </div>
          <div>
            <dt className="text-[11px] text-[var(--q-text-muted)]">Last seen</dt>
            <dd className="q-num mt-0.5 text-[var(--q-text-secondary)]">{fmtDate(alert.last_seen_at)}</dd>
          </div>
          <div>
            <dt className="text-[11px] text-[var(--q-text-muted)]">Deployment</dt>
            <dd className="mt-0.5">
              {alert.deployment_id ? (
                <Link
                  to={`/deployments/${encodeURIComponent(alert.deployment_id)}`}
                  className="font-medium text-[var(--q-accent)] hover:underline"
                >
                  {deploymentName || alert.deployment_id.slice(0, 8)}
                </Link>
              ) : (
                <span className="text-[var(--q-text-muted)]">Account</span>
              )}
            </dd>
          </div>
        </dl>

        {hasDetail && (
          <details className="rounded-[var(--q-radius-sm)] border border-[var(--q-border-subtle)] bg-[var(--q-bg-inset)] px-3 py-2 text-xs">
            <summary className="cursor-pointer font-medium text-[var(--q-text-secondary)]">Alert details</summary>
            <pre className="q-num mt-2 max-h-56 overflow-auto whitespace-pre-wrap break-words text-[11px] text-[var(--q-text-secondary)]">
              {renderInertDetail(alert.detail)}
            </pre>
          </details>
        )}

        {alert.acknowledged_at ? (
          alert.note && (
            <div className="rounded-[var(--q-radius-sm)] border border-[var(--q-border-subtle)] bg-[var(--q-bg-inset)] px-3 py-2 text-xs">
              <p className="text-[11px] font-medium text-[var(--q-text-muted)]">Acknowledgement note</p>
              <p className="mt-0.5 whitespace-pre-wrap text-[var(--q-text-primary)]">{alert.note}</p>
            </div>
          )
        ) : !readOnly ? (
          <div className="space-y-2 border-t border-[var(--q-border-subtle)] pt-3">
            {error && <InlineAlert tone="negative">{error}</InlineAlert>}
            <div className="space-y-1">
              <label
                htmlFor={`alert-note-${alert.id}`}
                className="block text-[11px] font-medium text-[var(--q-text-secondary)]"
              >
                Acknowledgement note (optional, max 1,000 chars)
              </label>
              <textarea
                id={`alert-note-${alert.id}`}
                rows={2}
                maxLength={1000}
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="Record root cause or follow-up action…"
                className="w-full rounded-[var(--q-radius-sm)] border border-[var(--q-border-default)] bg-[var(--q-bg-inset)] px-3 py-2 text-xs text-[var(--q-text-primary)] placeholder:text-[var(--q-text-muted)]"
              />
            </div>
            <Button
              variant="primary"
              size="sm"
              leftIcon={<Check className="h-3.5 w-3.5" />}
              aria-label={`Acknowledge: ${alert.title}`}
              loading={busy}
              onClick={() => void handleAck()}
            >
              Acknowledge
            </Button>
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}

export function AlertsPage() {
  const { isResearchOnly } = useAuth();
  const queryClient = useQueryClient();
  const [stateFilter, setStateFilter] = useState<AlertStateFilter>("open");
  const [severityFilter, setSeverityFilter] = useState<SeverityFilter>("ALL");

  const overviewQuery = useQuery({
    queryKey: quantKeys.overview(),
    queryFn: quantQueries.overview,
  });

  const alertsQuery = useQuery({
    queryKey: opsKeys.alerts(stateFilter),
    queryFn: () => opsQueries.alerts(stateFilter),
  });

  const deploymentNameById = useMemo(
    () => new Map((overviewQuery.data?.deployments ?? []).map((d) => [d.id, d.name])),
    [overviewQuery.data?.deployments],
  );

  const handleAcknowledged = (updated: AlertOut) => {
    // Update the currently viewed list + decrement live open_count immediately (R24, R89)
    queryClient.setQueryData<AlertsOut>(opsKeys.alerts(stateFilter), (prev) => {
      if (!prev) return prev;
      const wasOpen = prev.alerts.some((a) => a.id === updated.id && !a.acknowledged_at);
      const nextOpenCount = Math.max(0, prev.open_count - (wasOpen ? 1 : 0));
      const nextAlerts =
        stateFilter === "open"
          ? prev.alerts.filter((a) => a.id !== updated.id)
          : prev.alerts.map((a) => (a.id === updated.id ? updated : a));
      return { alerts: nextAlerts, open_count: nextOpenCount };
    });

    // Update cached overview badge count immediately so Sidebar / TopBar drop without lag
    queryClient.setQueryData<OverviewOut>(quantKeys.overview(), (prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        open_alerts: Math.max(0, prev.open_alerts - 1),
        open_p1_alerts: updated.severity === "P1" ? Math.max(0, prev.open_p1_alerts - 1) : prev.open_p1_alerts,
      };
    });

    void queryClient.invalidateQueries({ queryKey: opsKeys.alerts("open") });
    void queryClient.invalidateQueries({ queryKey: opsKeys.alerts("all") });
    void queryClient.invalidateQueries({ queryKey: quantKeys.overview() });
  };

  const alerts = useMemo(() => alertsQuery.data?.alerts ?? [], [alertsQuery.data?.alerts]);
  const openCount = alertsQuery.data?.open_count ?? 0;

  const filteredAlerts = useMemo(
    () => (severityFilter === "ALL" ? alerts : alerts.filter((a) => a.severity === severityFilter)),
    [alerts, severityFilter],
  );

  if (alertsQuery.isLoading) {
    return <LoadingState message="Loading operational alerts…" />;
  }

  if (alertsQuery.isError || !alertsQuery.data) {
    return (
      <ErrorState
        message={alertsQuery.error instanceof Error ? alertsQuery.error.message : "Could not load alerts."}
        onRetry={() => void alertsQuery.refetch()}
      />
    );
  }

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="space-y-2">
          <PairedViewSwitch
            ariaLabel="Operations views"
            items={[
              {
                to: "/data",
                label: "Data & Instruments",
                icon: <Database className="h-3.5 w-3.5" />,
                active: false,
              },
              {
                to: "/alerts",
                label: "Alerts",
                icon: <Bell className="h-3.5 w-3.5" />,
                active: true,
                badge: openCount > 0 ? openCount : undefined,
                badgeTone: alerts.some((a) => !a.acknowledged_at && a.severity === "P1")
                  ? "negative"
                  : openCount > 0
                    ? "warning"
                    : "default",
              },
            ]}
          />
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="q-display text-2xl font-bold text-[var(--q-text-primary)]">Alerts</h1>
              <Badge tone={openCount > 0 ? "warning" : "positive"} icon={<Bell className="h-3 w-3" />}>
                {openCount} open
              </Badge>
              {isResearchOnly && (
                <Badge tone="info" icon={<Lock className="h-3 w-3" />}>
                  Read-only (ADR-037)
                </Badge>
              )}
            </div>
            <p className="text-xs text-[var(--q-text-secondary)]">
              Operational P1–P3 alerts raised by the Quant worker and API alert watcher.
            </p>
          </div>
        </div>

        <Button
          variant="outline"
          size="sm"
          leftIcon={<RefreshCw className="h-3.5 w-3.5" />}
          loading={alertsQuery.isFetching}
          onClick={() => void alertsQuery.refetch()}
        >
          Refresh
        </Button>
      </div>

      {isResearchOnly && (
        <InlineAlert tone="info" title="Research access — read-only inbox">
          Only the admin can acknowledge operational alerts (ADR-037).
        </InlineAlert>
      )}

      {/* Filter Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div
          role="group"
          aria-label="Alert state filter"
          className="inline-flex rounded-[var(--q-radius-sm)] border border-[var(--q-border-default)] bg-[var(--q-bg-surface)] p-0.5"
        >
          <button
            type="button"
            aria-pressed={stateFilter === "open"}
            onClick={() => setStateFilter("open")}
            className={`cursor-pointer rounded-[var(--q-radius-xs)] px-3 py-1.5 text-xs font-medium transition-colors ${
              stateFilter === "open"
                ? "bg-[var(--q-accent-soft)] text-[var(--q-accent)]"
                : "text-[var(--q-text-secondary)] hover:text-[var(--q-text-primary)]"
            }`}
          >
            Open ({openCount})
          </button>
          <button
            type="button"
            aria-pressed={stateFilter === "all"}
            onClick={() => setStateFilter("all")}
            className={`cursor-pointer rounded-[var(--q-radius-xs)] px-3 py-1.5 text-xs font-medium transition-colors ${
              stateFilter === "all"
                ? "bg-[var(--q-accent-soft)] text-[var(--q-accent)]"
                : "text-[var(--q-text-secondary)] hover:text-[var(--q-text-primary)]"
            }`}
          >
            All
          </button>
        </div>

        <div role="group" aria-label="Severity filter" className="flex flex-wrap items-center gap-1.5">
          {(["ALL", "P1", "P2", "P3"] as const).map((sev) => (
            <button
              key={sev}
              type="button"
              aria-pressed={severityFilter === sev}
              onClick={() => setSeverityFilter(sev)}
              className={`cursor-pointer rounded-full border px-3 py-1 text-xs font-medium transition-colors ${
                severityFilter === sev
                  ? "border-[var(--q-accent-border)] bg-[var(--q-accent-soft)] text-[var(--q-accent)]"
                  : "border-[var(--q-border-default)] bg-[var(--q-bg-surface)] text-[var(--q-text-secondary)] hover:bg-[var(--q-bg-subtle)]"
              }`}
            >
              {sev === "ALL" ? "All severities" : sev}
            </button>
          ))}
        </div>
      </div>

      {/* Alert List */}
      {filteredAlerts.length === 0 ? (
        <EmptyState
          title={
            stateFilter === "open"
              ? severityFilter === "ALL"
                ? "No open alerts"
                : `No open ${severityFilter} alerts`
              : severityFilter === "ALL"
                ? "No alerts recorded"
                : `No ${severityFilter} alerts recorded`
          }
          description="Worker and API watcher alerts appear here when raised."
        />
      ) : (
        <div className="space-y-3">
          {filteredAlerts.map((alert) => (
            <AlertItemCard
              key={alert.id}
              alert={alert}
              deploymentName={alert.deployment_id ? deploymentNameById.get(alert.deployment_id) : null}
              readOnly={isResearchOnly}
              onAcknowledged={handleAcknowledged}
            />
          ))}
        </div>
      )}
    </div>
  );
}
