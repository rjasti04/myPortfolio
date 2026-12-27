import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import { Bell, CheckCircle2, Database, RefreshCw, Search, Server, Table2, XCircle } from "lucide-react";
import { issueSentence } from "@/api/messages";
import { opsKeys, opsQueries } from "@/api/ops-queries";
import { quantKeys, quantQueries } from "@/api/queries";
import type { OverviewOut, SnapshotOut, TemplateKey, TickerOut } from "@/api/types";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  DataTable,
  EmptyState,
  ErrorState,
  InlineAlert,
  LoadingState,
  PairedViewSwitch,
  Select,
} from "@/components/ui";
import { HEARTBEAT_STALE_SECONDS } from "@/layout/AppShell";
import { fmtAge, fmtDate, fmtMoney, fmtNum, humanize } from "@/lib/format";

const TICKER_QUERY_RE = /^[A-Za-z0-9.-]{1,16}$/;
const STARTER_TICKERS = ["SPY", "QQQ", "TLT", "GLD", "IEF", "VNQ"] as const;

function renderInertValue(value: unknown): string {
  if (value === null || value === undefined) return "—";
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

interface FormattedSnapshotIssue {
  key: string;
  title: string;
  detail: string | null;
  symbols: Array<{ permaticker: string; symbol: string }>;
}

function formatSnapshotIssues(
  issues: unknown,
  tickerMap: Record<string, string> | undefined,
): FormattedSnapshotIssue[] | null {
  if (!Array.isArray(issues) || issues.length === 0) return null;
  const rows: FormattedSnapshotIssue[] = [];
  issues.forEach((raw, idx) => {
    if (!raw || typeof raw !== "object") return;
    const rec = raw as Record<string, unknown>;
    const code = typeof rec.code === "string" ? humanize(rec.code) : `Issue #${idx + 1}`;
    const dataset = typeof rec.dataset === "string" ? ` · ${rec.dataset}` : "";
    const count = typeof rec.count === "number" ? ` (${fmtNum(rec.count, 0)} rows)` : "";
    const msg = typeof rec.message === "string" ? rec.message : null;

    const symbols: Array<{ permaticker: string; symbol: string }> = [];
    if (rec.examples && typeof rec.examples === "object" && !Array.isArray(rec.examples)) {
      for (const pt of Object.keys(rec.examples as Record<string, unknown>)) {
        const sym = tickerMap?.[pt] ?? `#${pt}`;
        symbols.push({ permaticker: pt, symbol: sym });
      }
    } else if (typeof rec.permaticker === "number" || typeof rec.permaticker === "string") {
      const pt = String(rec.permaticker);
      symbols.push({ permaticker: pt, symbol: tickerMap?.[pt] ?? `#${pt}` });
    }

    rows.push({
      key: `${code}-${idx}`,
      title: `${code}${dataset}${count}`,
      detail: msg,
      symbols,
    });
  });
  return rows.length > 0 ? rows : null;
}

function SnapshotStatusBadge({ status }: { status: SnapshotOut["status"] }) {
  return status === "passed" ? (
    <Badge tone="positive" icon={<CheckCircle2 className="h-3 w-3" />}>
      Passed
    </Badge>
  ) : (
    <Badge tone="negative" icon={<XCircle className="h-3 w-3" />}>
      {humanize(status) || "Failed"}
    </Badge>
  );
}

export function DataPage() {
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const urlQuery = (searchParams.get("q") ?? "").trim().slice(0, 16);
  const cachedOverview = queryClient.getQueryData<OverviewOut>(quantKeys.overview());
  const cachedOpenAlerts = cachedOverview?.open_alerts ?? 0;
  const cachedOpenP1 = cachedOverview?.open_p1_alerts ?? 0;

  const [inputQuery, setInputQuery] = useState(urlQuery);
  const [debouncedQuery, setDebouncedQuery] = useState(urlQuery);
  const [templateFilter, setTemplateFilter] = useState<string>("all");

  useEffect(() => {
    setInputQuery(urlQuery);
    setDebouncedQuery(urlQuery);
  }, [urlQuery]);

  useEffect(() => {
    const trimmed = inputQuery.trim();
    const timer = window.setTimeout(() => {
      setDebouncedQuery(trimmed);
    }, 250);
    return () => window.clearTimeout(timer);
  }, [inputQuery]);

  const healthQuery = useQuery({
    queryKey: opsKeys.dataHealth(),
    queryFn: opsQueries.dataHealth,
  });

  const catalogQuery = useQuery({
    queryKey: quantKeys.catalog(),
    queryFn: quantQueries.catalog,
    staleTime: 5 * 60_000,
  });

  const trimmedInput = inputQuery.trim();
  const queryInvalid = trimmedInput.length > 0 && !TICKER_QUERY_RE.test(trimmedInput);
  const effectiveTemplate: TemplateKey | undefined =
    templateFilter !== "all" ? (templateFilter as TemplateKey) : undefined;
  const canSearchTickers = debouncedQuery.length > 0 && TICKER_QUERY_RE.test(debouncedQuery);

  const tickerSearchQuery = useQuery({
    queryKey: quantKeys.tickerSearch(debouncedQuery, effectiveTemplate),
    queryFn: () => quantQueries.tickerSearch(debouncedQuery, effectiveTemplate),
    enabled: canSearchTickers,
    staleTime: 5 * 60_000,
  });

  const jumpToTicker = (sym: string) => {
    setInputQuery(sym);
    setDebouncedQuery(sym);
    setSearchParams({ q: sym }, { replace: true });
  };

  const snapshotColumns = useMemo<ColumnDef<SnapshotOut>[]>(
    () => [
      {
        accessorKey: "session_date",
        header: "Session",
        cell: ({ row }) => (
          <span className="q-num font-medium text-[var(--q-text-primary)]">{row.original.session_date}</span>
        ),
      },
      {
        accessorKey: "kind",
        header: "Kind",
        cell: ({ row }) => <Badge tone="neutral">{humanize(row.original.kind)}</Badge>,
      },
      {
        accessorKey: "status",
        header: "Status",
        cell: ({ row }) => <SnapshotStatusBadge status={row.original.status} />,
      },
      {
        accessorKey: "issue_count",
        header: "Issues",
        meta: { align: "end" as const },
        cell: ({ row }) => (
          <span
            className={
              row.original.issue_count > 0
                ? "q-num font-medium text-[var(--q-warning)]"
                : "q-num text-[var(--q-text-secondary)]"
            }
          >
            {fmtNum(row.original.issue_count, 0)}
          </span>
        ),
      },
      {
        accessorKey: "created_at",
        header: "Written",
        cell: ({ row }) => (
          <span className="q-num text-xs text-[var(--q-text-secondary)]">{fmtDate(row.original.created_at)}</span>
        ),
      },
    ],
    [],
  );

  const tickerColumns = useMemo<ColumnDef<TickerOut>[]>(
    () => [
      {
        accessorKey: "ticker",
        header: "Ticker",
        cell: ({ row }) => (
          <div className="space-y-0.5">
            <div className="flex items-center gap-1.5">
              <span className="q-num font-semibold text-[var(--q-text-primary)]">{row.original.ticker}</span>
              {row.original.is_delisted && <Badge tone="warning">Delisted</Badge>}
            </div>
            <span className="q-num text-[11px] text-[var(--q-text-muted)]">
              #{row.original.permaticker} · {row.original.table_name}
            </span>
          </div>
        ),
      },
      {
        accessorKey: "asset_class",
        header: "Class / Kind",
        cell: ({ row }) => (
          <div className="space-y-0.5 text-xs">
            <Badge tone="neutral">{humanize(row.original.asset_class)}</Badge>
            <div className="text-[11px] text-[var(--q-text-muted)]">
              {humanize(row.original.kind)}
              {row.original.exchange ? ` · ${row.original.exchange}` : ""}
            </div>
          </div>
        ),
      },
      {
        id: "sector",
        header: "Sector / Industry",
        accessorFn: (r) => `${r.sector ?? ""} ${r.industry ?? ""}`.trim(),
        cell: ({ row }) => (
          <div className="text-xs text-[var(--q-text-secondary)]">
            <div>{row.original.sector || "—"}</div>
            {row.original.industry && (
              <div className="text-[11px] text-[var(--q-text-muted)]">{row.original.industry}</div>
            )}
          </div>
        ),
      },
      {
        accessorKey: "sessions",
        header: "History",
        meta: { align: "end" as const },
        cell: ({ row }) => (
          <div className="q-num text-right text-xs">
            <div className="font-medium text-[var(--q-text-primary)]">{fmtNum(row.original.sessions, 0)} d</div>
            <div className="text-[11px] text-[var(--q-text-muted)]">
              {row.original.first_price_date ?? "—"} → {row.original.last_price_date ?? "—"}
            </div>
          </div>
        ),
      },
      {
        accessorKey: "median_dollar_volume",
        header: "63d Med $ Vol",
        meta: { align: "end" as const },
        cell: ({ row }) =>
          row.original.median_dollar_volume !== null ? fmtMoney(row.original.median_dollar_volume, 0) : "—",
      },
      {
        id: "alpaca",
        header: "Alpaca",
        accessorFn: (r) =>
          `${r.alpaca_tradable ? "tradable" : "untradable"} ${r.alpaca_fractionable ? "fractional" : ""}`,
        cell: ({ row }) => (
          <div className="flex flex-wrap gap-1">
            <Badge
              tone={
                row.original.alpaca_tradable === true
                  ? "positive"
                  : row.original.alpaca_tradable === false
                    ? "negative"
                    : "neutral"
              }
            >
              {row.original.alpaca_tradable === true
                ? "Tradable"
                : row.original.alpaca_tradable === false
                  ? "Not tradable"
                  : "Unknown"}
            </Badge>
            {row.original.alpaca_fractionable && <Badge tone="info">Fractional</Badge>}
          </div>
        ),
      },
      {
        id: "issues",
        header: "Template checks",
        accessorFn: (r) => r.issues.map((i) => issueSentence(i)).join("; "),
        cell: ({ row }) =>
          row.original.issues.length === 0 ? (
            <Badge tone="positive">Eligible</Badge>
          ) : (
            <ul className="space-y-1 text-[11px]">
              {row.original.issues.map((issue, idx) => (
                <li
                  key={`${issue.code}-${idx}`}
                  className={issue.level === "refuse" ? "text-[var(--q-negative)]" : "text-[var(--q-warning)]"}
                >
                  {issueSentence(issue)}
                </li>
              ))}
            </ul>
          ),
      },
    ],
    [],
  );

  if (healthQuery.isLoading) {
    return <LoadingState message="Loading data health and telemetry…" />;
  }

  if (healthQuery.isError || !healthQuery.data) {
    return (
      <ErrorState
        message={healthQuery.error instanceof Error ? healthQuery.error.message : "Could not load data health."}
        onRetry={() => void healthQuery.refetch()}
      />
    );
  }

  const health = healthQuery.data;
  const latest = health.latest;
  const heartbeat = health.heartbeat;
  const heartbeatStale = heartbeat ? heartbeat.age_seconds > HEARTBEAT_STALE_SECONDS : true;
  const structuredIssues = latest ? formatSnapshotIssues(latest.issues, latest.tickers) : null;
  const templateOptions = [
    { value: "all", label: "All templates (general eligibility)" },
    ...(catalogQuery.data?.templates ?? []).map((t) => ({
      value: t.key,
      label: `${t.name} (${humanize(t.key)})`,
    })),
  ];

  const handleExplorerSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = inputQuery.trim();
    setDebouncedQuery(cleaned);
    if (cleaned) {
      setSearchParams({ q: cleaned }, { replace: true });
    } else {
      setSearchParams({}, { replace: true });
    }
  };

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
                active: true,
              },
              {
                to: "/alerts",
                label: "Alerts",
                icon: <Bell className="h-3.5 w-3.5" />,
                active: false,
                badge: cachedOpenAlerts > 0 ? cachedOpenAlerts : undefined,
                badgeTone: cachedOpenP1 > 0 ? "negative" : cachedOpenAlerts > 0 ? "warning" : "default",
              },
            ]}
          />
          <div className="space-y-0.5">
            <h1 className="q-display text-2xl font-bold text-[var(--q-text-primary)]">Data &amp; Instruments</h1>
            <p className="text-xs text-[var(--q-text-secondary)]">
              Sharadar point-in-time Parquet lake snapshots, Quant worker heartbeat telemetry, and live instrument
              reference search.
            </p>
          </div>
        </div>

        <Button
          variant="outline"
          size="sm"
          leftIcon={<RefreshCw className="h-3.5 w-3.5" />}
          loading={healthQuery.isFetching}
          onClick={() => void healthQuery.refetch()}
        >
          Refresh health
        </Button>
      </div>

      {/* Telemetry Strip */}
      <div className="grid gap-4 lg:grid-cols-3">
        {/* Latest Snapshot */}
        <Card>
          <CardHeader
            title="Latest Snapshot"
            description="Validation status of the newest point-in-time ingest."
            icon={<Database className="h-4 w-4" />}
          />
          <CardContent className="space-y-3 text-xs">
            {!latest ? (
              <EmptyState
                title="No data snapshot yet"
                description="The worker writes a snapshot record after each Sharadar ingest."
              />
            ) : (
              <>
                <dl className="grid grid-cols-2 gap-2.5">
                  <div>
                    <dt className="text-[var(--q-text-muted)]">Status</dt>
                    <dd className="mt-0.5">
                      <SnapshotStatusBadge status={latest.status} />
                    </dd>
                  </div>
                  <div>
                    <dt className="text-[var(--q-text-muted)]">Session</dt>
                    <dd className="q-num mt-0.5 font-medium text-[var(--q-text-primary)]">{latest.session_date}</dd>
                  </div>
                  <div>
                    <dt className="text-[var(--q-text-muted)]">Kind</dt>
                    <dd className="mt-0.5 text-[var(--q-text-primary)]">{humanize(latest.kind)}</dd>
                  </div>
                  <div>
                    <dt className="text-[var(--q-text-muted)]">Issues</dt>
                    <dd className="q-num mt-0.5 font-medium text-[var(--q-text-primary)]">
                      {fmtNum(latest.issue_count, 0)}
                    </dd>
                  </div>
                  <div className="col-span-2">
                    <dt className="text-[var(--q-text-muted)]">Written</dt>
                    <dd className="q-num mt-0.5 text-[var(--q-text-secondary)]">{fmtDate(latest.created_at)}</dd>
                  </div>
                </dl>

                {latest.row_counts && Object.keys(latest.row_counts).length > 0 && (
                  <details className="rounded-[var(--q-radius-sm)] border border-[var(--q-border-subtle)] bg-[var(--q-bg-inset)] px-3 py-2">
                    <summary className="cursor-pointer font-medium text-[var(--q-text-secondary)]">
                      Table row counts ({Object.keys(latest.row_counts).length})
                    </summary>
                    <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-[11px]">
                      {Object.entries(latest.row_counts).map(([k, v]) => (
                        <div key={k} className="flex items-center justify-between gap-2">
                          <dt className="text-[var(--q-text-muted)]">{k}</dt>
                          <dd className="q-num text-[var(--q-text-primary)]">
                            {typeof v === "number" ? fmtNum(v, 0) : renderInertValue(v)}
                          </dd>
                        </div>
                      ))}
                    </dl>
                  </details>
                )}

                {latest.issues !== null && latest.issues !== undefined && (
                  <details className="rounded-[var(--q-radius-sm)] border border-[var(--q-border-subtle)] bg-[var(--q-bg-inset)] px-3 py-2">
                    <summary className="cursor-pointer font-medium text-[var(--q-text-secondary)]">
                      Snapshot issues ({fmtNum(latest.issue_count, 0)})
                    </summary>
                    {structuredIssues ? (
                      <ul className="mt-2 space-y-2 text-[11px]">
                        {structuredIssues.map((item) => (
                          <li
                            key={item.key}
                            className="rounded border border-[var(--q-border-subtle)] bg-[var(--q-bg-surface)] p-2"
                          >
                            <p className="font-medium text-[var(--q-text-primary)]">{item.title}</p>
                            {item.detail && <p className="mt-0.5 text-[var(--q-text-secondary)]">{item.detail}</p>}
                            {item.symbols.length > 0 && (
                              <div className="mt-1.5 flex flex-wrap items-center gap-1">
                                <span className="text-[var(--q-text-muted)]">Examples:</span>
                                {item.symbols.map((s) => (
                                  <button
                                    key={s.permaticker}
                                    type="button"
                                    onClick={() => {
                                      if (!s.symbol.startsWith("#")) jumpToTicker(s.symbol);
                                    }}
                                    className="q-num rounded border border-[var(--q-border-default)] bg-[var(--q-bg-inset)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--q-accent)] hover:underline cursor-pointer"
                                  >
                                    {s.symbol}
                                  </button>
                                ))}
                              </div>
                            )}
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <pre className="q-num mt-2 max-h-48 overflow-auto whitespace-pre-wrap break-words text-[11px] text-[var(--q-text-secondary)]">
                        {renderInertValue(latest.issues)}
                      </pre>
                    )}
                  </details>
                )}
              </>
            )}
          </CardContent>
        </Card>

        {/* Worker Heartbeat */}
        <Card>
          <CardHeader
            title="Worker Heartbeat"
            description="Live status of `quant-worker.service`."
            icon={<Server className="h-4 w-4" />}
            meta={
              heartbeat ? (
                <Badge tone={heartbeatStale ? "warning" : "positive"}>{heartbeatStale ? "Stale" : "Online"}</Badge>
              ) : (
                <Badge tone="neutral">Offline</Badge>
              )
            }
          />
          <CardContent className="space-y-2.5 text-xs">
            {!heartbeat ? (
              <EmptyState
                title="No heartbeat yet"
                description="The Quant numerics worker has not recorded a heartbeat."
              />
            ) : (
              <>
                <dl className="grid grid-cols-2 gap-2.5">
                  <div className="col-span-2">
                    <dt className="text-[var(--q-text-muted)]">Worker ID</dt>
                    <dd className="q-num mt-0.5 font-medium text-[var(--q-text-primary)]">{heartbeat.worker_id}</dd>
                  </div>
                  <div>
                    <dt className="text-[var(--q-text-muted)]">Last beat</dt>
                    <dd className="q-num mt-0.5 font-medium text-[var(--q-text-primary)]">
                      {fmtAge(heartbeat.age_seconds)}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-[var(--q-text-muted)]">Timestamp</dt>
                    <dd className="q-num mt-0.5 text-[var(--q-text-secondary)]">{fmtDate(heartbeat.beat_at)}</dd>
                  </div>
                  <div>
                    <dt className="text-[var(--q-text-muted)]">Current job</dt>
                    <dd className="q-num mt-0.5 text-[var(--q-text-primary)]">
                      {heartbeat.running && heartbeat.running.length > 0
                        ? heartbeat.running
                            .map((j) =>
                              j.deployment_name ? `${humanize(j.kind)} (${j.deployment_name})` : humanize(j.kind),
                            )
                            .join(", ")
                        : heartbeat.current_job_id
                          ? heartbeat.current_job_id.slice(0, 8)
                          : "Idle"}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-[var(--q-text-muted)]">Code version</dt>
                    <dd className="q-num mt-0.5 text-[var(--q-text-secondary)]">{heartbeat.code_version || "—"}</dd>
                  </div>
                </dl>
              </>
            )}
          </CardContent>
        </Card>

        {/* Instrument Reference Summary */}
        <Card>
          <CardHeader
            title="Instrument Reference"
            description="Point-in-time Sharadar & Alpaca symbol catalog."
            icon={<Table2 className="h-4 w-4" />}
          />
          <CardContent className="text-xs">
            <dl className="grid grid-cols-2 gap-2.5">
              <div>
                <dt className="text-[var(--q-text-muted)]">Instruments indexed</dt>
                <dd className="q-num mt-0.5 text-lg font-semibold text-[var(--q-text-primary)]">
                  {fmtNum(health.instruments.count, 0)}
                </dd>
              </div>
              <div>
                <dt className="text-[var(--q-text-muted)]">Reference as of</dt>
                <dd className="q-num mt-0.5 font-medium text-[var(--q-text-primary)]">
                  {health.instruments.as_of || "Never refreshed"}
                </dd>
              </div>
            </dl>
          </CardContent>
        </Card>
      </div>

      {/* Standalone Instrument Reference Explorer */}
      <Card>
        <CardHeader
          title="Instrument Reference Explorer"
          description="Query `quant.instruments` by ticker symbol prefix or exact match, optionally checking template eligibility."
          icon={<Search className="h-4 w-4" />}
          meta={
            tickerSearchQuery.data
              ? `${tickerSearchQuery.data.results.length} matches${
                  tickerSearchQuery.data.as_of ? ` · as of ${tickerSearchQuery.data.as_of}` : ""
                }`
              : undefined
          }
        />
        <CardContent className="space-y-4">
          <form onSubmit={handleExplorerSubmit} className="flex flex-wrap items-end gap-3">
            <div className="min-w-[220px] flex-1 space-y-1">
              <label
                htmlFor="instrument-search-input"
                className="block text-xs font-medium text-[var(--q-text-secondary)]"
              >
                Ticker symbol
              </label>
              <input
                id="instrument-search-input"
                type="search"
                maxLength={16}
                placeholder="e.g. SPY, QQQ, TLT, GLD, BRK.B…"
                value={inputQuery}
                onChange={(e) => setInputQuery(e.target.value)}
                className="q-num h-9 w-full rounded-[var(--q-radius-sm)] border border-[var(--q-border-default)] bg-[var(--q-bg-inset)] px-3 text-sm text-[var(--q-text-primary)] placeholder:text-[var(--q-text-muted)]"
              />
            </div>

            <Select
              label="Template eligibility check"
              value={templateFilter}
              onValueChange={setTemplateFilter}
              options={templateOptions}
              className="min-w-[260px]"
            />

            <Button
              type="submit"
              variant="primary"
              size="sm"
              leftIcon={<Search className="h-3.5 w-3.5" />}
              disabled={queryInvalid || trimmedInput.length === 0}
              loading={tickerSearchQuery.isFetching}
            >
              Search
            </Button>
          </form>

          {queryInvalid && (
            <InlineAlert tone="warning">
              Use 1–16 letters, digits, dots, or hyphens only (e.g. <code>SPY</code> or <code>BRK.B</code>).
            </InlineAlert>
          )}

          {tickerSearchQuery.isError && (
            <InlineAlert tone="negative">
              {tickerSearchQuery.error instanceof Error
                ? tickerSearchQuery.error.message
                : "Could not search instrument reference."}
            </InlineAlert>
          )}

          {!canSearchTickers ? (
            <EmptyState
              title="Enter a ticker symbol to explore the instrument catalog"
              description="Displays Sharadar table (SEP/SFP), exchange, sector, price history length, 63-day median dollar volume, Alpaca tradability, and template eligibility checks."
              action={
                <div className="flex flex-wrap items-center justify-center gap-1.5">
                  <span className="text-[11px] text-[var(--q-text-muted)]">Quick lookup:</span>
                  {STARTER_TICKERS.map((sym) => (
                    <button
                      key={sym}
                      type="button"
                      onClick={() => jumpToTicker(sym)}
                      className="q-num rounded-[var(--q-radius-full)] border border-[var(--q-border-default)] bg-[var(--q-bg-surface)] px-2.5 py-1 text-xs font-medium text-[var(--q-accent)] transition-colors hover:border-[var(--q-accent-border)] hover:bg-[var(--q-accent-soft)] cursor-pointer"
                    >
                      {sym}
                    </button>
                  ))}
                </div>
              }
            />
          ) : tickerSearchQuery.isLoading ? (
            <LoadingState message={`Searching instruments for "${debouncedQuery}"…`} />
          ) : (tickerSearchQuery.data?.results.length ?? 0) === 0 ? (
            <EmptyState
              title={`No instruments matched "${debouncedQuery}"`}
              description="Try a different ticker prefix or verify the instrument reference has been ingested."
            />
          ) : (
            <DataTable
              caption="Instrument reference search results"
              data={tickerSearchQuery.data!.results}
              columns={tickerColumns}
              searchPlaceholder="Filter returned rows…"
              csvFilename={`quant-instruments-${debouncedQuery.toLowerCase()}.csv`}
            />
          )}
        </CardContent>
      </Card>

      {/* Recent 20 Snapshots */}
      <Card>
        <CardHeader
          title="Recent Data Snapshots"
          description="Up to 20 newest point-in-time Sharadar ingest records."
          icon={<Database className="h-4 w-4" />}
          meta={health.snapshots.length}
        />
        <CardContent>
          {health.snapshots.length === 0 ? (
            <EmptyState title="No snapshots yet" />
          ) : (
            <DataTable
              caption="Recent data snapshots"
              data={health.snapshots}
              columns={snapshotColumns}
              searchPlaceholder="Filter session date, kind, or status…"
              csvFilename="quant-data-snapshots.csv"
            />
          )}
        </CardContent>
      </Card>
    </div>
  );
}
