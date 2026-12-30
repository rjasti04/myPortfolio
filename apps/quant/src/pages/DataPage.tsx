import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import { CheckCircle2, RefreshCw, Search, XCircle } from "lucide-react";
import { issueSentence } from "@/api/messages";
import { opsKeys, opsQueries } from "@/api/ops-queries";
import { quantKeys, quantQueries } from "@/api/queries";
import type { OverviewOut, SnapshotOut, TemplateKey, TickerOut } from "@/api/types";
import { DataNav } from "@/components/quant/SectionNav";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  DataTable,
  EmptyState,
  ErrorState,
  Facts,
  Field,
  InlineAlert,
  LoadingState,
  PageHeader,
  Select,
} from "@/components/ui";
import { HEARTBEAT_STALE_SECONDS } from "@/lib/worker";
import { fmtAge, fmtDate, fmtDay, fmtMoney, fmtNum, humanize } from "@/lib/format";

const TICKER_QUERY_RE = /^[A-Za-z0-9.-]{1,16}$/;
const HIDDEN_TICKER_COLUMNS = ["source"];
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
    const code = typeof rec.code === "string" ? humanize(rec.code) : `Problem ${idx + 1}`;
    const dataset = typeof rec.dataset === "string" ? ` in ${rec.dataset}` : "";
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
    <Badge tone="positive" icon={<CheckCircle2 />}>
      Passed
    </Badge>
  ) : (
    <Badge tone="negative" icon={<XCircle />}>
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
        header: "Prices up to",
        cell: ({ row }) => (
          <span className="q-num font-medium">{fmtDay(row.original.session_date, { year: true })}</span>
        ),
      },
      {
        accessorKey: "status",
        header: "Checks",
        cell: ({ row }) => <SnapshotStatusBadge status={row.original.status} />,
      },
      {
        accessorKey: "issue_count",
        header: "Problems",
        meta: { align: "end" as const },
        cell: ({ row }) => fmtNum(row.original.issue_count, 0),
      },
      {
        accessorKey: "kind",
        header: "Kind",
        cell: ({ row }) => humanize(row.original.kind),
      },
      {
        accessorKey: "created_at",
        header: "Loaded",
        cell: ({ row }) => <span className="q-num">{fmtDate(row.original.created_at)}</span>,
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
          <div>
            <span className="q-display q-num text-base font-semibold">{row.original.ticker}</span>
            <span className="block text-xs text-[var(--q-text-secondary)]">
              {humanize(row.original.kind)}
              {row.original.exchange ? `, ${row.original.exchange}` : ""}
            </span>
            {row.original.is_delisted && <Badge tone="warning">Delisted</Badge>}
          </div>
        ),
      },
      {
        id: "issues",
        header: "Can a strategy use it?",
        meta: { wrap: true },
        accessorFn: (r) => r.issues.map((i) => issueSentence(i)).join("; "),
        cell: ({ row }) =>
          row.original.issues.length === 0 ? (
            <Badge tone="positive" icon={<CheckCircle2 />}>
              Yes
            </Badge>
          ) : (
            <ul className="min-w-64 space-y-1">
              {row.original.issues.map((issue, idx) => (
                <li key={`${issue.code}-${idx}`}>
                  <strong className="font-semibold">{issue.level === "refuse" ? "No: " : "Take care: "}</strong>
                  {issueSentence(issue)}
                </li>
              ))}
            </ul>
          ),
      },
      {
        accessorKey: "asset_class",
        header: "Asset class",
        cell: ({ row }) => humanize(row.original.asset_class),
      },
      {
        id: "sector",
        header: "Sector",
        accessorFn: (r) => `${r.sector ?? ""} ${r.industry ?? ""}`.trim(),
        cell: ({ row }) => (
          <>
            {row.original.sector || "—"}
            {row.original.industry && (
              <span className="block text-xs text-[var(--q-text-secondary)]">{row.original.industry}</span>
            )}
          </>
        ),
      },
      {
        accessorKey: "sessions",
        header: "Days of prices",
        meta: { align: "end" as const },
        cell: ({ row }) => (
          <>
            {fmtNum(row.original.sessions, 0)}
            <span className="block text-xs text-[var(--q-text-secondary)]">
              {row.original.first_price_date ? fmtDay(row.original.first_price_date, { year: true }) : "—"} to{" "}
              {row.original.last_price_date ? fmtDay(row.original.last_price_date, { year: true }) : "—"}
            </span>
          </>
        ),
      },
      {
        accessorKey: "median_dollar_volume",
        header: "Traded a day",
        meta: { align: "end" as const },
        cell: ({ row }) =>
          row.original.median_dollar_volume !== null ? fmtMoney(row.original.median_dollar_volume, 0) : "—",
      },
      {
        id: "alpaca",
        header: "At the broker",
        accessorFn: (r) =>
          `${r.alpaca_tradable ? "tradable" : "untradable"} ${r.alpaca_fractionable ? "fractional" : ""}`,
        cell: ({ row }) =>
          row.original.alpaca_tradable === null
            ? "Not known"
            : row.original.alpaca_tradable
              ? row.original.alpaca_fractionable
                ? "Tradable, in fractions too"
                : "Tradable, whole shares only"
              : "Not tradable",
      },
      {
        id: "source",
        header: "Source record",
        accessorFn: (r) => `${r.table_name} ${r.permaticker}`,
        cell: ({ row }) => (
          <span className="q-num">
            {row.original.table_name} {row.original.permaticker}
          </span>
        ),
      },
    ],
    [],
  );

  if (healthQuery.isLoading) {
    return <LoadingState message="Loading data status…" />;
  }

  if (healthQuery.isError || !healthQuery.data) {
    return (
      <ErrorState
        message={healthQuery.error instanceof Error ? healthQuery.error.message : "Could not load the data status."}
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
    { value: "all", label: "Any method" },
    ...(catalogQuery.data?.templates ?? []).map((t) => ({
      value: t.key,
      label: t.name,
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

  const running = heartbeat?.running ?? [];

  return (
    <div className="space-y-5">
      <DataNav openAlerts={cachedOpenAlerts} />
      <PageHeader
        title="Data"
        description="The prices your strategies run on, the worker that loads them, and a search for any ticker."
        actions={
          <Button
            variant="ghost"
            leftIcon={<RefreshCw className="h-4 w-4" />}
            loading={healthQuery.isFetching}
            onClick={() => void healthQuery.refetch()}
          >
            Refresh
          </Button>
        }
      />

      <div className="grid items-start gap-5 lg:grid-cols-2">
        <Card>
          <CardHeader
            title="Prices"
            description={
              latest ? undefined : "The worker has not loaded any prices yet. It does so after each market close."
            }
            actions={latest && <SnapshotStatusBadge status={latest.status} />}
          />
          <CardContent className="space-y-4">
            <Facts
              className="sm:grid-cols-2"
              items={[
                ...(latest
                  ? [
                      { label: "Prices up to", value: fmtDay(latest.session_date, { year: true }) },
                      { label: "Problems found", value: fmtNum(latest.issue_count, 0) },
                      { label: "Loaded", value: fmtDate(latest.created_at) },
                      { label: "Kind", value: humanize(latest.kind) },
                    ]
                  : []),
                { label: "Tickers known", value: fmtNum(health.instruments.count, 0) },
                {
                  label: "Ticker list from",
                  value: health.instruments.as_of ? fmtDay(health.instruments.as_of, { year: true }) : "Not loaded yet",
                },
              ]}
            />

            {latest && latest.issues !== null && latest.issues !== undefined && (
              <details open={latest.status !== "passed"}>
                <summary className="min-h-6 cursor-pointer font-medium">
                  Problems found ({fmtNum(latest.issue_count, 0)})
                </summary>
                {structuredIssues ? (
                  <ul className="mt-2 divide-y divide-[var(--q-rule)]">
                    {structuredIssues.map((item) => (
                      <li key={item.key} className="py-3">
                        <p className="font-semibold">{item.title}</p>
                        {item.detail && <p>{item.detail}</p>}
                        {item.symbols.length > 0 && (
                          <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1">
                            For example
                            {item.symbols.map((s) =>
                              s.symbol.startsWith("#") ? (
                                <span key={s.permaticker} className="q-num">
                                  {s.symbol}
                                </span>
                              ) : (
                                <button
                                  key={s.permaticker}
                                  type="button"
                                  onClick={() => jumpToTicker(s.symbol)}
                                  className="q-num min-h-6 cursor-pointer font-semibold text-[var(--q-accent)] underline underline-offset-4"
                                >
                                  {s.symbol}
                                </button>
                              ),
                            )}
                          </p>
                        )}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <pre className="q-num mt-2 max-h-48 overflow-auto whitespace-pre-wrap break-words text-xs">
                    {renderInertValue(latest.issues)}
                  </pre>
                )}
              </details>
            )}

            {latest?.row_counts && Object.keys(latest.row_counts).length > 0 && (
              <details>
                <summary className="min-h-6 cursor-pointer font-medium">
                  Rows in each table ({Object.keys(latest.row_counts).length})
                </summary>
                <Facts
                  className="mt-3 sm:grid-cols-3"
                  items={Object.entries(latest.row_counts).map(([k, v]) => ({
                    label: k,
                    value: typeof v === "number" ? fmtNum(v, 0) : renderInertValue(v),
                  }))}
                />
              </details>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader
            title="Worker"
            description={
              !heartbeat
                ? "The worker has never reported in. Tests and paper trading need it."
                : heartbeatStale
                  ? "It has gone quiet. Tests and paper trading wait until it is back."
                  : "It loads prices, runs tests and sends paper orders."
            }
            actions={
              <Badge tone={!heartbeat ? "neutral" : heartbeatStale ? "warning" : "positive"}>
                {!heartbeat ? "Never seen" : heartbeatStale ? "Quiet" : "Running"}
              </Badge>
            }
          />
          {heartbeat && (
            <CardContent>
              <Facts
                className="sm:grid-cols-2"
                items={[
                  { label: "Last sign of life", value: fmtAge(heartbeat.age_seconds) },
                  { label: "At", value: fmtDate(heartbeat.beat_at) },
                  {
                    label: "Doing now",
                    value:
                      running.length > 0
                        ? running
                            .map((j) => humanize(j.kind) + (j.deployment_name ? ` for ${j.deployment_name}` : ""))
                            .join(", ")
                        : heartbeat.current_job_id
                          ? `Job ${heartbeat.current_job_id.slice(0, 8)}`
                          : "Nothing",
                  },
                  { label: "Code version", value: heartbeat.code_version || "—" },
                  { label: "Worker name", value: heartbeat.worker_id },
                ]}
              />
            </CardContent>
          )}
        </Card>
      </div>

      <Card>
        <CardHeader
          title="Look up a ticker"
          description="See how long its price history is and whether a strategy may use it."
        />
        <CardContent className="space-y-4">
          <form onSubmit={handleExplorerSubmit} className="flex flex-wrap items-end gap-3">
            <Field
              id="instrument-search-input"
              label="Ticker"
              type="search"
              maxLength={16}
              numeric
              autoComplete="off"
              value={inputQuery}
              onValueChange={setInputQuery}
              className="min-w-0 flex-1 basis-44"
            />
            <Select
              label="Check it for"
              value={templateFilter}
              onValueChange={setTemplateFilter}
              options={templateOptions}
              className="flex-1 basis-56"
            />
            <Button
              type="submit"
              variant="primary"
              leftIcon={<Search className="h-4 w-4" />}
              disabled={queryInvalid || trimmedInput.length === 0}
              loading={tickerSearchQuery.isFetching}
            >
              Search
            </Button>
          </form>

          {queryInvalid && (
            <InlineAlert tone="warning">
              Use only letters, digits, dots and hyphens, up to 16 of them, such as SPY or BRK.B.
            </InlineAlert>
          )}

          {tickerSearchQuery.isError && (
            <InlineAlert tone="negative">
              {tickerSearchQuery.error instanceof Error ? tickerSearchQuery.error.message : "The search did not work."}
            </InlineAlert>
          )}

          {!canSearchTickers ? (
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[var(--q-text-secondary)]">Try one:</span>
              {STARTER_TICKERS.map((sym) => (
                <Button key={sym} size="sm" className="q-num" onClick={() => jumpToTicker(sym)}>
                  {sym}
                </Button>
              ))}
            </div>
          ) : tickerSearchQuery.isLoading ? (
            <LoadingState message={`Looking for "${debouncedQuery}"…`} />
          ) : tickerSearchQuery.data && tickerSearchQuery.data.results.length === 0 ? (
            <EmptyState title={`No ticker matches "${debouncedQuery}"`} description="Try its first letters." />
          ) : (
            tickerSearchQuery.data && (
              <DataTable
                caption="Tickers found"
                data={tickerSearchQuery.data.results}
                columns={tickerColumns}
                hiddenColumns={HIDDEN_TICKER_COLUMNS}
                searchPlaceholder="Search these results"
                csvFilename={`quant-instruments-${debouncedQuery.toLowerCase()}.csv`}
              />
            )
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader title="Earlier loads" description="The last 20 times the worker loaded prices." />
        <CardContent>
          <DataTable
            caption="Earlier loads"
            data={health.snapshots}
            columns={snapshotColumns}
            searchPlaceholder="Search loads"
            emptyTitle="No loads yet"
            csvFilename="quant-data-snapshots.csv"
          />
        </CardContent>
      </Card>
    </div>
  );
}
