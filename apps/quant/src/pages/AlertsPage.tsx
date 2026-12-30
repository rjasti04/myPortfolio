import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, CheckCircle2, CircleDot, RefreshCw } from "lucide-react";
import { quantSend } from "@/api/client";
import { opsKeys, opsQueries } from "@/api/ops-queries";
import { quantKeys, quantQueries } from "@/api/queries";
import type { AlertAckIn, AlertOut, AlertsOut, OverviewOut } from "@/api/types";
import { useAuth } from "@/auth/AuthContext";
import { DataNav } from "@/components/quant/SectionNav";
import {
  Badge,
  Button,
  Card,
  CardContent,
  EmptyState,
  ErrorState,
  Facts,
  Field,
  FilterBar,
  InlineAlert,
  LoadingState,
  PageHeader,
  SeverityBadge,
  useToast,
} from "@/components/ui";
import { fmtDate, humanize } from "@/lib/format";
import { strategyHref } from "@/lib/pipeline";

type AlertStateFilter = "open" | "all";
type SeverityFilter = "ALL" | "P1" | "P2" | "P3";

const SEVERITY_FILTERS: ReadonlyArray<{ value: SeverityFilter; label: string }> = [
  { value: "ALL", label: "Any urgency" },
  { value: "P1", label: "Act now (P1)" },
  { value: "P2", label: "Look today (P2)" },
  { value: "P3", label: "For information (P3)" },
];

function renderInertDetail(detail: unknown): string {
  if (detail === null || detail === undefined) return "";
  if (typeof detail === "string") return detail;
  try {
    return JSON.stringify(detail, null, 2);
  } catch {
    return String(detail);
  }
}

function AlertItem({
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
      setError(res.message || "Could not mark it as seen.");
      return;
    }
    notify({
      title: "Marked as seen",
      description: alert.title,
      tone: "positive",
    });
    onAcknowledged(res.data);
  };

  const hasDetail = alert.detail !== null && alert.detail !== undefined;

  return (
    <li className="space-y-4 p-5">
      <div className="flex flex-wrap items-start gap-x-4 gap-y-2">
        <SeverityBadge severity={alert.severity} />
        <div className="min-w-0 flex-1 basis-60">
          <h2 className="text-lg">{alert.title}</h2>
          <p className="q-num text-[var(--q-text-secondary)]">
            {alert.deployment_id ? (
              <Link to={strategyHref(alert.deployment_id)} className="font-medium underline underline-offset-4">
                {deploymentName || `Strategy ${alert.deployment_id.slice(0, 8)}`}
              </Link>
            ) : (
              "Whole account"
            )}
            . Last seen {fmtDate(alert.last_seen_at)}
            {alert.occurrences > 1 ? `, ${alert.occurrences} times since ${fmtDate(alert.first_seen_at)}` : ""}.
          </p>
        </div>
        {alert.acknowledged_at ? (
          <Badge tone="positive" icon={<CheckCircle2 />}>
            Seen {fmtDate(alert.acknowledged_at)}
          </Badge>
        ) : (
          <Badge tone="warning" icon={<CircleDot />}>
            Open
          </Badge>
        )}
      </div>

      {alert.acknowledged_at && alert.note && (
        <p className="whitespace-pre-wrap">
          <strong className="font-semibold">Your note:</strong> {alert.note}
        </p>
      )}

      <details>
        <summary className="min-h-6 cursor-pointer text-sm font-medium">Details</summary>
        <Facts
          className="mt-3"
          items={[
            { label: "Kind", value: humanize(alert.kind) },
            { label: "Raised by", value: humanize(alert.source) },
            { label: "First seen", value: fmtDate(alert.first_seen_at) },
            { label: "Times seen", value: alert.occurrences },
          ]}
        />
        {hasDetail && (
          <pre className="q-num mt-4 max-h-56 overflow-auto whitespace-pre-wrap break-words bg-[var(--q-bg-plate)] p-3 text-xs">
            {renderInertDetail(alert.detail)}
          </pre>
        )}
      </details>

      {!alert.acknowledged_at && !readOnly && (
        <div className="space-y-3">
          {error && <InlineAlert tone="negative">{error}</InlineAlert>}
          <div className="flex flex-wrap items-end gap-3">
            <Field
              id={`alert-note-${alert.id}`}
              label="Note (optional)"
              maxLength={1000}
              value={note}
              onValueChange={setNote}
              className="min-w-0 flex-1 basis-64"
            />
            <Button
              leftIcon={<Check className="h-4 w-4" />}
              aria-label={`Mark as seen: ${alert.title}`}
              loading={busy}
              onClick={() => void handleAck()}
            >
              Mark as seen
            </Button>
          </div>
        </div>
      )}
    </li>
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

    // Update cached overview badge count immediately so the masthead count drops without lag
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
    return <LoadingState message="Loading alerts…" />;
  }

  if (alertsQuery.isError || !alertsQuery.data) {
    return (
      <ErrorState
        message={alertsQuery.error instanceof Error ? alertsQuery.error.message : "Could not load alerts."}
        onRetry={() => void alertsQuery.refetch()}
      />
    );
  }

  const severityName = SEVERITY_FILTERS.find((f) => f.value === severityFilter)?.label.toLowerCase();

  return (
    <div className="space-y-5">
      <DataNav openAlerts={openCount} />
      <PageHeader
        title="Alerts"
        description={
          openCount === 0
            ? "Nothing is open. The worker and the site raise an alert here when something needs a look."
            : `${openCount} open. Marking an alert as seen closes it, and it opens again if the problem comes back.`
        }
        actions={
          <Button
            variant="ghost"
            leftIcon={<RefreshCw className="h-4 w-4" />}
            loading={alertsQuery.isFetching}
            onClick={() => void alertsQuery.refetch()}
          >
            Refresh
          </Button>
        }
      />

      {isResearchOnly && <InlineAlert tone="info">You can read alerts. The site owner marks them as seen.</InlineAlert>}

      <div className="flex flex-wrap items-center justify-between gap-x-8 gap-y-2">
        <FilterBar
          label="Open or all alerts"
          options={[
            { value: "open", label: "Open", count: openCount },
            { value: "all", label: "All" },
          ]}
          value={stateFilter}
          onChange={setStateFilter}
        />
        <FilterBar label="How urgent" options={SEVERITY_FILTERS} value={severityFilter} onChange={setSeverityFilter} />
      </div>

      <Card>
        {filteredAlerts.length === 0 ? (
          <CardContent>
            <EmptyState
              title={
                severityFilter === "ALL"
                  ? stateFilter === "open"
                    ? "No open alerts"
                    : "No alerts yet"
                  : `No ${stateFilter === "open" ? "open " : ""}alerts under "${severityName}"`
              }
            />
          </CardContent>
        ) : (
          <ul className="divide-y divide-[var(--q-rule)]">
            {filteredAlerts.map((alert) => (
              <AlertItem
                key={alert.id}
                alert={alert}
                deploymentName={alert.deployment_id ? deploymentNameById.get(alert.deployment_id) : null}
                readOnly={isResearchOnly}
                onAcknowledged={handleAcknowledged}
              />
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
