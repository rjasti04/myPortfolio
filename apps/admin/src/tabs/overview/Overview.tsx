import { useIsFetching, useQuery, type UseQueryResult } from "@tanstack/react-query";
import { ChevronRight, Circle, Info, Layers, Monitor, Network } from "lucide-react";
import { type ReactNode, useMemo } from "react";
import { useNavigate } from "react-router-dom";
import { AdminError, request } from "@/api/client";
import { tabKey, windowKey } from "@/api/queries";
import type {
  ClientErrorGroup,
  ClientErrorReport,
  FunnelReport,
  LlmReport,
  LocationsReport,
  OverviewReport,
} from "@/api/types";
import { useSession } from "@/app/session";
import { useReportWindow } from "@/app/window";
import { tabPath } from "@/domain/addresses";
import { formatNumber, formatPercent, plural } from "@/domain/format";
import {
  deviceSlot,
  errorWhere,
  eventName,
  eventsHint,
  eventsText,
  formatDelta,
  funnelDetail,
  modelName,
  placeDetail,
  placeParts,
  placesEmpty,
  placesMeta,
  placesNote,
  placesRefusal,
  placeTitle,
  pointName,
  trendMeta,
  trendOf,
} from "@/domain/overview";
import { allowedTabs, includesPanel, type OverviewPanel } from "@/domain/permissions";
import { type ReportWindow, toWindowQuery } from "@/domain/window";
import { Bars, Columns, Split } from "@/ui/Chart";
import { Stat, Time } from "@/ui/Figures";
import { Grid, PageHead, Panel } from "@/ui/Layout";
import { Arrived, Empty, Failure, Loading } from "@/ui/States";
import { Paged, PagedBars } from "./Paged";

/**
 * One panel's answer for the window. Its key holds the window, so an answer for an earlier
 * window is another query's and never paints here (R13). A panel the account does not hold
 * is not enabled, so it is never requested (R11).
 */
function usePanel<T>(panel: OverviewPanel, reportWindow: ReportWindow, path: string, isShown = true) {
  const { user } = useSession();
  return useQuery({
    queryKey: tabKey("overview", windowKey(reportWindow), panel),
    queryFn: ({ signal }) => request<T>(path, { signal }),
    enabled: isShown && includesPanel(user, panel),
  });
}

/** Loading, then the panel's own failure with Retry, then its body: each panel on its own. */
function Body<T>({
  query,
  rows = 3,
  children,
}: {
  query: UseQueryResult<T>;
  rows?: number;
  children: (data: T) => ReactNode;
}) {
  if (query.isPending) return <Loading rows={rows} />;
  if (query.isError) return <Failure onRetry={() => void query.refetch()} />;
  return <>{children(query.data)}</>;
}

/**
 * The admin page's Overview, ported from `frontend/js/admin-overview.js`. It reads top to
 * bottom as a report: the headline figures, events over time beside the devices, what
 * visitors did and where they are, the client errors they hit, then what the AI cost.
 * Owner analytics holds all but the errors, the client error report holds the errors.
 */
export default function Overview() {
  const { user } = useSession();
  const { reportWindow } = useReportWindow();
  const navigate = useNavigate();
  const query = toWindowQuery(reportWindow);

  // compare=true adds `previous`, the equal window before this one, which the deltas read.
  const overview = usePanel<OverviewReport>(
    "overview",
    reportWindow,
    `/admin/analytics/overview?${query}&compare=true`,
  );
  const funnel = usePanel<FunnelReport>("funnel", reportWindow, `/admin/analytics/funnel?${query}`);
  const locations = usePanel<LocationsReport>("locations", reportWindow, `/admin/analytics/locations?${query}`);
  const llm = usePanel<LlmReport>("llm", reportWindow, `/admin/analytics/llm?${query}`);
  const errors = usePanel<ClientErrorReport>("errors", reportWindow, `/admin/analytics/errors?${query}`);
  const refusal = locations.error instanceof AdminError ? placesRefusal(locations.error.status, reportWindow) : null;
  // A refresh replaces every figure in place: said in a line once it has arrived, not read out.
  const isBusy = useIsFetching({ queryKey: ["overview"] }) > 0;

  const hasAggregates = includesPanel(user, "overview");
  const hasErrors = includesPanel(user, "errors");
  const canOpenVisitors = allowedTabs(user).includes("visitors");

  return (
    <>
      <PageHead title="Overview" />
      <Arrived isBusy={isBusy} text="Overview updated" />
      <div aria-busy={isBusy || undefined} className="space-y-4">
        {hasAggregates && (
          <Headline
            query={overview}
            reportWindow={reportWindow}
            onOpenVisitors={
              canOpenVisitors ? () => navigate(tabPath("visitors"), { state: { focusHeading: true } }) : undefined
            }
          />
        )}
        <Grid>
          {hasAggregates && (
            <>
              <Panel title="Traffic" meta={overview.data ? trendMeta(reportWindow) : undefined} span="two-thirds">
                <Body query={overview} rows={5}>
                  {(data) => <TrafficChart data={data} reportWindow={reportWindow} />}
                </Body>
              </Panel>
              <Panel title="Devices" span="third">
                <Body query={overview}>{(data) => <Devices data={data} />}</Body>
              </Panel>
              <Panel title="Event mix" span="third">
                <Body query={overview}>
                  {(data) => (
                    <PagedBars
                      key={overview.dataUpdatedAt}
                      rows={data.event_types}
                      label={(row) => eventName(row.type)}
                      title={(row) => row.type}
                      value={(row) => row.count}
                      emptyText="No events in this window."
                      noun="events"
                    />
                  )}
                </Body>
              </Panel>
              <Panel
                title="Where visitors go"
                meta={funnel.data ? `${formatNumber(funnel.data.total_hits)} page events` : undefined}
                span="third"
              >
                <Body query={funnel}>
                  {(data) => (
                    <PagedBars
                      key={funnel.dataUpdatedAt}
                      rows={data.steps}
                      label={(row) => row.path || "—"}
                      value={(row) => row.hits}
                      detail={(row) => funnelDetail(row, data.transitions ?? [])}
                      emptyText="No navigation recorded in this window."
                      noun="pages"
                      isMono
                    />
                  )}
                </Body>
              </Panel>
              <Panel
                title="Visitors by city"
                meta={locations.data ? placesMeta(locations.data, reportWindow) : undefined}
                span="third"
              >
                {refusal ? (
                  // A refusal, not a failure: nothing to retry until the window changes.
                  <Empty>{refusal}</Empty>
                ) : (
                  <Body query={locations}>{(data) => <Places key={locations.dataUpdatedAt} data={data} />}</Body>
                )}
              </Panel>
            </>
          )}
          {hasErrors && (
            <Panel title="Client errors" meta={errors.data ? plural(errors.data.total, "error") : undefined}>
              <Body query={errors}>
                {(data) => (
                  <Paged
                    key={errors.dataUpdatedAt}
                    rows={data.groups ?? []}
                    noun="errors"
                    emptyText="No client errors in this window."
                  >
                    {(page) => (
                      <ol className="divide-y divide-line">
                        {page.map((group, index) => (
                          <ErrorRow key={`${group.name}|${group.message}|${group.path}|${index}`} group={group} />
                        ))}
                      </ol>
                    )}
                  </Paged>
                )}
              </Body>
            </Panel>
          )}
          {hasAggregates && (
            <Panel title="AI usage" meta="Amazon Bedrock">
              <Body query={llm}>{(data) => <AiUsage key={llm.dataUpdatedAt} data={data} />}</Body>
            </Panel>
          )}
        </Grid>
      </div>
    </>
  );
}

/** Sessions, Distinct IPs, Live now and Events, each but Live now with its change. */
function Headline({
  query,
  reportWindow,
  onOpenVisitors,
}: {
  query: UseQueryResult<OverviewReport>;
  reportWindow: ReportWindow;
  onOpenVisitors?: () => void;
}) {
  const frame = "grid grid-cols-2 gap-3.5 lg:grid-cols-4";
  if (query.isPending) {
    return (
      <div className="rounded-xl border border-line bg-surface p-4 shadow-card">
        <Loading rows={2} />
      </div>
    );
  }
  const data = query.data;
  const events = data ? (data.event_types ?? []).reduce((sum, row) => sum + (Number(row.count) || 0), 0) : null;
  const sessions = data ? Number(data.sessions) || 0 : 0;
  // Absent unless the route was asked to compare; then no figure has a delta.
  const previous = data?.previous ?? null;
  const delta = (current: number | null, key: "sessions" | "distinct_ips" | "events") =>
    previous && current !== null ? formatDelta(current, previous[key], reportWindow) : null;
  // A figure reading "—" over its usual description looked like a quiet window, not a failure.
  const hintFor = (text: string) => (query.isError ? "Couldn't load" : text);
  return (
    <div className={frame}>
      <Stat
        label="Sessions"
        icon={Monitor}
        value={data ? formatNumber(data.sessions) : null}
        hint={hintFor("Browser tabs that opened the site")}
        delta={data ? delta(data.sessions, "sessions") : null}
      />
      <Stat
        label="Distinct IPs"
        icon={Network}
        value={data ? formatNumber(data.distinct_ips) : null}
        // Visitors lists anonymous sessions only, so its total is smaller: naming this
        // figure's population is what lets the two disagree honestly.
        hint={hintFor("All sessions, signed in or not")}
        delta={data ? delta(data.distinct_ips, "distinct_ips") : null}
        onClick={onOpenVisitors}
        action={onOpenVisitors ? "Open the Visitors tab" : undefined}
      />
      <Stat
        label="Live now"
        icon={Circle}
        isLive={(data?.active_sessions ?? 0) > 0}
        value={data ? formatNumber(data.active_sessions) : null}
        hint={hintFor("Sessions still sending a heartbeat")}
      />
      <Stat
        label="Events"
        icon={Layers}
        value={events === null ? null : formatNumber(events)}
        hint={eventsHint(events, sessions, hintFor("Everything the sessions recorded"))}
        delta={delta(events, "events")}
      />
    </div>
  );
}

/** Events per day, or per week past 90 days: three figures, then the columns. */
function TrafficChart({ data, reportWindow }: { data: OverviewReport; reportWindow: ReportWindow }) {
  const trend = useMemo(() => trendOf(data.daily_events, reportWindow), [data.daily_events, reportWindow]);
  const points = useMemo(
    () => trend?.points.map((point) => ({ label: pointName(point, trend.isWeekly), value: point.count })) ?? [],
    [trend],
  );
  if (!trend) return <Empty>No events in this window.</Empty>;
  return (
    <>
      <dl className="mb-3.5 grid grid-cols-1 gap-2.5 sm:grid-cols-3">
        {trend.facts.map(([term, value]) => (
          <div key={term} className="min-w-0 rounded-lg border border-line bg-sunken/50 px-3 py-2">
            <dt className="text-[11px] font-semibold tracking-wider text-fg-faint uppercase">{term}</dt>
            <dd className="mt-0.5 truncate font-mono text-sm font-semibold text-fg">{value}</dd>
          </div>
        ))}
      </dl>
      <Columns
        points={points}
        summary={trend.summary}
        unit={trend.unit}
        valueText={(point) => eventsText(point.value)}
        ticks={trend.ticks}
      />
    </>
  );
}

/** The share of sessions on each device, the leader's in large. */
function Devices({ data }: { data: OverviewReport }) {
  const list = (data.devices ?? []).filter((row) => Number(row.count) > 0);
  const total = list.reduce((sum, row) => sum + Number(row.count), 0);
  const lead = list[0];
  if (!total || !lead) return <Empty>No sessions in this window.</Empty>;
  return (
    <>
      <p className="mb-4 flex flex-wrap items-baseline gap-x-2">
        <span className="text-3xl font-semibold tracking-tight text-fg tabular-nums">
          {formatPercent(Number(lead.count) / total, 0)}
        </span>
        <span className="text-sm text-fg-soft">of sessions on {lead.device}</span>
      </p>
      <Split
        parts={list.map((row) => ({ label: row.device, value: Number(row.count), series: deviceSlot(row.device) }))}
        emptyText="No sessions in this window."
      />
    </>
  );
}

/** Visitors per stored place, and how much of the window the places cover. */
function Places({ data }: { data: LocationsReport }) {
  const note = placesNote(data);
  return (
    <PagedBars
      rows={data.locations}
      label={(row) => placeParts(row).name}
      title={(row) => placeTitle(row)}
      value={(row) => row.visitors}
      detail={(row) => placeDetail(row)}
      emptyText={placesEmpty(data)}
      noun="places"
      extra={
        note && (
          <p className="mt-3.5 flex gap-1.5 rounded-lg border border-line bg-sunken/50 px-2.5 py-2 text-xs text-fg-soft">
            <Info aria-hidden size={14} className="mt-px shrink-0 text-fg-faint" />
            <span>{note}</span>
          </p>
        )
      }
    />
  );
}

/**
 * One error group: what broke, where, how often, and the head of its stack. Every field is
 * whatever a page posted, so all of it is text.
 */
function ErrorRow({ group }: { group: ClientErrorGroup }) {
  const where = errorWhere(group);
  const count = Number(group.count) || 0;
  return (
    <li className="border-l-[3px] border-l-bad py-3 pl-3 first:pt-1 last:pb-1">
      <div className="flex items-start justify-between gap-3">
        <p className="min-w-0 text-sm font-semibold break-words text-fg">{group.message || "(no message)"}</p>
        <span className="shrink-0 rounded-full border border-transparent bg-bad-tint px-2 py-0.5 font-mono text-xs font-semibold text-bad-fg">
          {formatNumber(count)}
          <span className="sr-only">{count === 1 ? " occurrence" : " occurrences"}</span>
        </span>
      </div>
      {where && <p className="mt-1 font-mono text-xs break-all text-fg-soft">{where}</p>}
      <p className="mt-1 text-xs text-fg-faint">
        {plural(Number(group.sessions) || 0, "session")} · last seen <Time value={group.last_seen} />
      </p>
      <details className="group mt-1.5">
        <summary className="inline-flex min-h-7 cursor-pointer list-none items-center gap-1 text-xs font-medium text-fg-soft transition-colors duration-150 hover:text-fg pointer-coarse:min-h-11 [&::-webkit-details-marker]:hidden">
          <ChevronRight aria-hidden size={13} className="transition-transform duration-150 group-open:rotate-90" />
          Stack trace
        </summary>
        {group.stack_head ? (
          <pre className="mt-1.5 overflow-x-auto rounded-lg border border-line bg-sunken p-3 font-mono text-xs whitespace-pre">
            {group.stack_head}
          </pre>
        ) : (
          <p className="mt-1 text-xs text-fg-faint">No stack was recorded.</p>
        )}
      </details>
    </li>
  );
}

/** Turns, latency and tokens, then the turns by model, every model at once as live. */
function AiUsage({ data }: { data: LlmReport }) {
  return (
    <>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat isInset label="Turns" value={formatNumber(data.turns)} />
        <Stat
          isInset
          label="Mean latency"
          // A dash until a turn has been measured: 0 ms is a measurement, this is none.
          value={
            data.mean_latency_ms === null || data.mean_latency_ms === undefined
              ? null
              : `${formatNumber(Math.round(data.mean_latency_ms))} ms`
          }
        />
        <Stat isInset label="Input tokens" value={formatNumber(data.input_tokens)} />
        <Stat isInset label="Output tokens" value={formatNumber(data.output_tokens)} />
      </div>
      {(data.by_model ?? []).length > 0 && (
        <>
          <h3 className="mt-5 mb-2.5 text-[11px] font-semibold tracking-wider text-fg-soft uppercase">By model</h3>
          <Bars
            rows={data.by_model}
            label={(row) => modelName(row.model_id)}
            title={(row) => row.model_id || undefined}
            value={(row) => row.turns}
            detail={(row) => `${formatNumber(row.input_tokens)} in · ${formatNumber(row.output_tokens)} out`}
            emptyText=""
            isMono
          />
        </>
      )}
    </>
  );
}
