import { useIsFetching, useQuery, type UseQueryResult } from "@tanstack/react-query";
import { ChevronRight } from "lucide-react";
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
import { PageHead } from "@/app/PageHead";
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
import { Columns, Split } from "@/ui/Chart";
import { Figures, Stat, Time } from "@/ui/Figures";
import { Panel } from "@/ui/Panel";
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
 * bottom as a report: the headline figures, events over time, the client errors that ask for
 * something to be done, what visitors did and where they are, then what the AI cost. The page's
 * order is the screen's at every width.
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
      <div aria-busy={isBusy || undefined} className="space-y-3.5">
        {hasAggregates && (
          <>
            <Headline
              query={overview}
              reportWindow={reportWindow}
              onOpenVisitors={
                canOpenVisitors ? () => navigate(tabPath("visitors"), { state: { focusHeading: true } }) : undefined
              }
            />
            <Traffic query={overview} reportWindow={reportWindow} />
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
          <>
            <div className="grid gap-3.5 md:grid-cols-2 lg:grid-cols-3">
              <div className="flex min-w-0 flex-col gap-3.5">
                <Panel title="Event mix" className="flex-1">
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
                <Devices query={overview} />
              </div>
              <Panel
                title="Where visitors go"
                meta={funnel.data ? `${formatNumber(funnel.data.total_hits)} page events` : undefined}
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
                    />
                  )}
                </Body>
              </Panel>
              <Panel
                title="Visitors by city"
                meta={locations.data ? placesMeta(locations.data, reportWindow) : undefined}
                className="md:max-lg:col-span-2"
              >
                {refusal ? (
                  // A refusal, not a failure: nothing to retry until the window changes.
                  <Empty>{refusal}</Empty>
                ) : (
                  <Body query={locations}>{(data) => <Places key={locations.dataUpdatedAt} data={data} />}</Body>
                )}
              </Panel>
            </div>
            <AiUsage query={llm} />
          </>
        )}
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
  if (query.isPending) {
    return (
      <div className="card p-5">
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
    <Figures>
      <Stat
        label="Sessions"
        value={data ? formatNumber(data.sessions) : null}
        hint={hintFor("Browser tabs that opened the site")}
        delta={data ? delta(data.sessions, "sessions") : null}
      />
      <Stat
        label="Distinct IPs"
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
        isLive={(data?.active_sessions ?? 0) > 0}
        value={data ? formatNumber(data.active_sessions) : null}
        hint={hintFor("Sessions still sending a heartbeat")}
      />
      <Stat
        label="Events"
        value={events === null ? null : formatNumber(events)}
        hint={eventsHint(events, sessions, hintFor("Everything the sessions recorded"))}
        delta={delta(events, "events")}
      />
    </Figures>
  );
}

/**
 * Events per day, or per week past 90 days: three figures on the title's line, then the columns.
 * The one dark card of the light theme, so that the eye starts here: it wears the dark tokens.
 */
function Traffic({ query, reportWindow }: { query: UseQueryResult<OverviewReport>; reportWindow: ReportWindow }) {
  const days = query.data?.daily_events;
  const trend = useMemo(() => (days ? trendOf(days, reportWindow) : null), [days, reportWindow]);
  const points = useMemo(
    () => trend?.points.map((point) => ({ label: pointName(point, trend.isWeekly), value: point.count })) ?? [],
    [trend],
  );
  return (
    <div data-theme="dark" className="text-fg">
      <Panel
        title="Traffic"
        meta={query.data ? trendMeta(reportWindow) : undefined}
        className="bg-canvas"
        actions={
          trend && (
            <dl className="flex flex-wrap gap-x-7 gap-y-1 text-sm">
              {trend.facts.map(([term, value], index) => (
                <div key={term} className="flex items-baseline gap-1.5">
                  {/* The busiest one's colour in the plot. */}
                  {index === 2 && <span aria-hidden className="size-2.5 self-center rounded-sm bg-accent" />}
                  <dt className="text-fg-soft">{term}</dt>
                  <dd className="font-semibold">{value}</dd>
                </div>
              ))}
            </dl>
          )
        }
      >
        <Body query={query} rows={5}>
          {() =>
            trend ? (
              <div className="pt-2">
                <Columns
                  points={points}
                  summary={trend.summary}
                  unit={trend.unit}
                  valueText={(point) => eventsText(point.value)}
                  ticks={trend.ticks}
                />
              </div>
            ) : (
              <Empty>No events in this window.</Empty>
            )
          }
        </Body>
      </Panel>
    </div>
  );
}

/** The share of sessions on each device, the leader's beside the title. */
function Devices({ query }: { query: UseQueryResult<OverviewReport> }) {
  const list = (query.data?.devices ?? []).filter((row) => Number(row.count) > 0);
  const total = list.reduce((sum, row) => sum + Number(row.count), 0);
  const lead = list[0];
  return (
    <Panel
      title="Devices"
      meta={
        total && lead ? (
          <span className="flex gap-1">
            <span className="font-semibold text-fg">{formatPercent(Number(lead.count) / total, 0)}</span>
            <span>of sessions on {lead.device}</span>
          </span>
        ) : undefined
      }
    >
      <Body query={query}>
        {() => (
          <Split
            parts={list.map((row) => ({
              label: row.device,
              value: Number(row.count),
              series: deviceSlot(row.device),
            }))}
            emptyText="No sessions in this window."
          />
        )}
      </Body>
    </Panel>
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
      extra={note && <p className="mt-3.5 text-sm text-fg-soft">{note}</p>}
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
    <li className="grid gap-x-5 py-3 first:pt-0 last:pb-0 sm:grid-cols-[5.5rem_minmax(0,1fr)]">
      <p className="flex items-baseline gap-1.5 sm:block sm:text-right">
        <span className="text-xl font-semibold text-bad-fg">{formatNumber(count)}</span>{" "}
        <span className="text-xs text-fg-soft sm:block">{count === 1 ? "occurrence" : "occurrences"}</span>
      </p>
      <div className="min-w-0">
        <p className="font-semibold [overflow-wrap:anywhere] text-fg">{group.message || "(no message)"}</p>
        <div className="flex flex-wrap items-center gap-x-4 text-sm text-fg-soft">
          {where && <p className="[overflow-wrap:anywhere]">{where}</p>}
          <p>
            {plural(Number(group.sessions) || 0, "session")} · last seen <Time value={group.last_seen} />
          </p>
        </div>
        <details className="group">
          <summary className="inline-flex min-h-7 list-none items-center gap-1 text-sm font-medium text-accent-fg hover:underline pointer-coarse:min-h-11 [&::-webkit-details-marker]:hidden">
            <ChevronRight aria-hidden size={14} className="transition-transform duration-150 group-open:rotate-90" />
            Stack trace
          </summary>
          {group.stack_head ? (
            <pre
              tabIndex={0}
              role="group"
              aria-label="Stack trace"
              className="mt-1 overflow-x-auto rounded-lg bg-sunken p-3 font-mono text-xs whitespace-pre"
            >
              {group.stack_head}
            </pre>
          ) : (
            <p className="mt-1 text-sm text-fg-soft">No stack was recorded.</p>
          )}
        </details>
      </div>
    </li>
  );
}

const cell = "border-t border-line py-2 pl-3 text-right";

/** Turns and tokens by model, every model at once as live, over what they come to. */
function AiUsage({ query }: { query: UseQueryResult<LlmReport> }) {
  const latency = query.data?.mean_latency_ms;
  return (
    <Panel
      title="AI usage"
      meta="Amazon Bedrock"
      actions={
        query.data && (
          <p className="flex items-baseline gap-1.5 text-sm">
            <span className="text-fg-soft">Mean latency</span>
            <span className="font-semibold">
              {/* A dash until a turn has been measured: 0 ms is a measurement, this is none. */}
              {latency === null || latency === undefined ? "—" : `${formatNumber(Math.round(latency))} ms`}
            </span>
          </p>
        )
      }
    >
      <Body query={query}>
        {(data) => (
          <table className="w-full border-separate border-spacing-0">
            <caption className="sr-only">Turns and tokens by model</caption>
            <thead>
              <tr className="text-sm text-fg-soft">
                {["By model", "Turns", "Input tokens", "Output tokens"].map((label, index) => (
                  <th
                    key={label}
                    scope="col"
                    className={index ? "pb-2 pl-3 text-right align-bottom font-medium" : "pb-2 text-left font-medium"}
                  >
                    {label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {(data.by_model ?? []).map((row, index) => (
                <tr key={`${row.model_id}-${index}`}>
                  <th scope="row" className="border-t border-line py-2 text-left font-medium [overflow-wrap:anywhere]">
                    <span title={row.model_id || undefined}>{modelName(row.model_id)}</span>
                  </th>
                  <td className={cell}>{formatNumber(row.turns)}</td>
                  <td className={cell}>{formatNumber(row.input_tokens)}</td>
                  <td className={cell}>{formatNumber(row.output_tokens)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot className="font-semibold">
              <tr>
                <th scope="row" className="border-t border-edge pt-2 text-left font-semibold">
                  All models
                </th>
                {[data.turns, data.input_tokens, data.output_tokens].map((total, index) => (
                  <td key={index} className="border-t border-edge pt-2 pl-3 text-right">
                    {formatNumber(total)}
                  </td>
                ))}
              </tr>
            </tfoot>
          </table>
        )}
      </Body>
    </Panel>
  );
}
