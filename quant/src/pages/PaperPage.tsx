import { useMemo } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import {
  Activity,
  ArrowDownUp,
  Briefcase,
  CheckCircle2,
  Layers,
  RefreshCw,
  Send,
  ShieldAlert,
} from "lucide-react";
import { opsKeys, opsQueries } from "@/api/ops-queries";
import { quantKeys, quantQueries } from "@/api/queries";
import type { FillOut, OrderOut, PositionOut, TickerExposureOut } from "@/api/types";
import { DrawdownChart, PaperEquityChart } from "@/components/charts/QuantCharts";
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
  MetricCard,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@/components/ui";
import { isFiniteNumber } from "@/lib/analytics";
import {
  fmtDate,
  fmtMoney,
  fmtNum,
  fmtPct,
  fmtSignedPct,
  humanize,
} from "@/lib/format";

function sideBadge(side: "buy" | "sell") {
  return (
    <Badge tone={side === "buy" ? "positive" : "negative"}>
      {side === "buy" ? "Buy" : "Sell"}
    </Badge>
  );
}

function intentBadge(intent: OrderOut["intent"]) {
  if (intent === "liquidation") return <Badge tone="negative">Liquidation</Badge>;
  if (intent === "protective_exit") return <Badge tone="warning">Protective exit</Badge>;
  return <Badge tone="info">Rebalance</Badge>;
}

function orderStatusBadge(status: string) {
  const s = status.toLowerCase();
  if (s === "filled") return <Badge tone="positive">Filled</Badge>;
  if (s === "rejected" || s === "canceled" || s === "cancelled" || s === "expired") {
    return <Badge tone="negative">{humanize(status)}</Badge>;
  }
  if (s === "partially_filled" || s === "pending_new" || s === "accepted" || s === "new") {
    return <Badge tone="info">{humanize(status)}</Badge>;
  }
  return <Badge tone="neutral">{humanize(status)}</Badge>;
}

export function PaperPage() {
  const overviewQuery = useQuery({
    queryKey: quantKeys.overview(),
    queryFn: quantQueries.overview,
  });
  const navQuery = useQuery({
    queryKey: opsKeys.nav(),
    queryFn: opsQueries.nav,
  });
  const exposureQuery = useQuery({
    queryKey: opsKeys.exposure(),
    queryFn: opsQueries.exposure,
  });
  const ordersQuery = useQuery({
    queryKey: opsKeys.orders(),
    queryFn: opsQueries.orders,
  });
  const fillsQuery = useQuery({
    queryKey: opsKeys.fills(),
    queryFn: opsQueries.fills,
  });

  const isLoading =
    navQuery.isLoading ||
    exposureQuery.isLoading ||
    ordersQuery.isLoading ||
    fillsQuery.isLoading;

  const firstError =
    navQuery.error || exposureQuery.error || ordersQuery.error || fillsQuery.error;

  const isRefreshing =
    navQuery.isFetching ||
    exposureQuery.isFetching ||
    ordersQuery.isFetching ||
    fillsQuery.isFetching;

  const refreshAll = () => {
    void Promise.all([
      overviewQuery.refetch(),
      navQuery.refetch(),
      exposureQuery.refetch(),
      ordersQuery.refetch(),
      fillsQuery.refetch(),
    ]);
  };

  const positionColumns = useMemo<ColumnDef<PositionOut>[]>(
    () => [
      {
        accessorKey: "deployment_name",
        header: "Deployment",
        cell: ({ row }) => (
          <Link
            to={`/deployments/${encodeURIComponent(row.original.deployment_id)}`}
            className="font-medium text-[var(--q-accent)] hover:underline"
          >
            {row.original.deployment_name || row.original.deployment_id.slice(0, 8)}
          </Link>
        ),
      },
      {
        accessorKey: "symbol",
        header: "Ticker",
        cell: ({ row }) => (
          <span className="q-num font-semibold text-[var(--q-text-primary)]">
            {row.original.symbol}
          </span>
        ),
      },
      {
        accessorKey: "quantity",
        header: "Quantity",
        meta: { align: "right" as const },
        cell: ({ row }) => fmtNum(row.original.quantity, 4),
      },
      {
        accessorKey: "avg_cost",
        header: "Avg cost",
        meta: { align: "right" as const },
        cell: ({ row }) =>
          isFiniteNumber(row.original.avg_cost) ? fmtMoney(row.original.avg_cost) : "—",
      },
      {
        accessorKey: "cost_basis",
        header: "Cost basis",
        meta: { align: "right" as const },
        cell: ({ row }) => fmtMoney(row.original.cost_basis),
      },
    ],
    []
  );

  const exposureColumns = useMemo<ColumnDef<TickerExposureOut>[]>(
    () => [
      {
        accessorKey: "symbol",
        header: "Ticker",
        cell: ({ row }) => (
          <span className="q-num font-semibold text-[var(--q-text-primary)]">
            {row.original.symbol}
          </span>
        ),
      },
      {
        accessorKey: "permaticker",
        header: "Permaticker",
        meta: { align: "right" as const },
        cell: ({ row }) => String(row.original.permaticker),
      },
      {
        accessorKey: "quantity",
        header: "Net quantity",
        meta: { align: "right" as const },
        cell: ({ row }) => fmtNum(row.original.quantity, 4),
      },
      {
        accessorKey: "cost_basis",
        header: "Net cost basis",
        meta: { align: "right" as const },
        cell: ({ row }) => fmtMoney(row.original.cost_basis),
      },
      {
        accessorKey: "deployments",
        header: "Deployments",
        meta: { align: "right" as const },
        cell: ({ row }) => fmtNum(row.original.deployments, 0),
      },
    ],
    []
  );

  const orderColumns = useMemo<ColumnDef<OrderOut>[]>(
    () => [
      {
        accessorKey: "created_at",
        header: "Created",
        cell: ({ row }) => (
          <span className="q-num text-xs text-[var(--q-text-secondary)]">
            {fmtDate(row.original.created_at)}
          </span>
        ),
      },
      {
        accessorKey: "symbol",
        header: "Ticker",
        cell: ({ row }) => (
          <span className="q-num font-semibold text-[var(--q-text-primary)]">
            {row.original.symbol}
          </span>
        ),
      },
      {
        accessorKey: "side",
        header: "Side",
        cell: ({ row }) => sideBadge(row.original.side),
      },
      {
        accessorKey: "intent",
        header: "Intent",
        cell: ({ row }) => intentBadge(row.original.intent),
      },
      {
        accessorKey: "order_type",
        header: "Type",
        cell: ({ row }) => (
          <span className="text-xs text-[var(--q-text-secondary)]">
            {humanize(row.original.order_type)} ({row.original.time_in_force.toUpperCase()})
          </span>
        ),
      },
      {
        accessorKey: "quantity",
        header: "Quantity",
        meta: { align: "right" as const },
        cell: ({ row }) => fmtNum(row.original.quantity, 4),
      },
      {
        accessorKey: "filled_quantity",
        header: "Filled",
        meta: { align: "right" as const },
        cell: ({ row }) => fmtNum(row.original.filled_quantity, 4),
      },
      {
        accessorKey: "limit_price",
        header: "Limit",
        meta: { align: "right" as const },
        cell: ({ row }) =>
          isFiniteNumber(row.original.limit_price) ? fmtMoney(row.original.limit_price) : "—",
      },
      {
        accessorKey: "avg_fill_price",
        header: "Avg fill",
        meta: { align: "right" as const },
        cell: ({ row }) =>
          isFiniteNumber(row.original.avg_fill_price)
            ? fmtMoney(row.original.avg_fill_price)
            : "—",
      },
      {
        accessorKey: "status",
        header: "Status",
        cell: ({ row }) => orderStatusBadge(row.original.status),
      },
    ],
    []
  );

  const fillColumns = useMemo<ColumnDef<FillOut>[]>(
    () => [
      {
        accessorKey: "filled_at",
        header: "Filled",
        cell: ({ row }) => (
          <span className="q-num text-xs text-[var(--q-text-secondary)]">
            {fmtDate(row.original.filled_at)}
          </span>
        ),
      },
      {
        accessorKey: "session_date",
        header: "Session",
        cell: ({ row }) => (
          <span className="q-num text-xs text-[var(--q-text-secondary)]">
            {row.original.session_date}
          </span>
        ),
      },
      {
        accessorKey: "symbol",
        header: "Ticker",
        cell: ({ row }) => (
          <span className="q-num font-semibold text-[var(--q-text-primary)]">
            {row.original.symbol}
          </span>
        ),
      },
      {
        accessorKey: "side",
        header: "Side",
        cell: ({ row }) => sideBadge(row.original.side),
      },
      {
        accessorKey: "quantity",
        header: "Quantity",
        meta: { align: "right" as const },
        cell: ({ row }) => fmtNum(row.original.quantity, 4),
      },
      {
        accessorKey: "price",
        header: "Price",
        meta: { align: "right" as const },
        cell: ({ row }) => fmtMoney(row.original.price),
      },
      {
        id: "notional",
        header: "Notional",
        meta: { align: "right" as const },
        accessorFn: (row) => row.quantity * row.price,
        cell: ({ row }) => fmtMoney(row.original.quantity * row.original.price),
      },
      {
        accessorKey: "source",
        header: "Source",
        cell: ({ row }) => (
          <Badge tone={row.original.source === "broker" ? "info" : "neutral"}>
            {row.original.source === "broker" ? "Alpaca paper" : "Internal cross"}
          </Badge>
        ),
      },
    ],
    []
  );

  if (isLoading) {
    return <LoadingState message="Loading paper-trading ledgers…" />;
  }

  if (firstError) {
    return (
      <ErrorState
        message={
          firstError instanceof Error
            ? firstError.message
            : "Could not load paper-trading ledgers."
        }
        onRetry={refreshAll}
      />
    );
  }

  const accountNav = navQuery.data?.account ?? [];
  const deploymentNavs = navQuery.data?.deployments ?? [];
  const positions = exposureQuery.data?.positions ?? [];
  const byTicker = exposureQuery.data?.by_ticker ?? [];
  const orders = ordersQuery.data?.orders ?? [];
  const fills = fillsQuery.data?.fills ?? [];
  const latestPoint = accountNav.length > 0 ? accountNav[accountNav.length - 1] : null;
  const hasAccountDrawdown = accountNav.some((p) => isFiniteNumber(p.drawdown));
  const paperArmed = overviewQuery.data?.paper_trading_enabled ?? false;
  const killEngaged = overviewQuery.data?.controls.kill_switch_engaged ?? false;

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-xl font-semibold tracking-[-0.02em] text-[var(--q-text-primary)]">
              Paper Trading
            </h1>
            <Badge tone="warning" icon={<ShieldAlert className="h-3 w-3" />}>
              Simulated Paper Ledger Only
            </Badge>
            <Badge tone={paperArmed ? "positive" : "neutral"}>
              {paperArmed ? "Paper cycle armed" : "Paper cycle disarmed"}
            </Badge>
            {killEngaged && <Badge tone="negative">Kill switch engaged</Badge>}
          </div>
          <p className="text-xs text-[var(--q-text-secondary)]">
            Alpaca paper account equity, netted ticker exposure, sub-ledger allocations, orders,
            fills, and per-deployment NAV. No live trading capability exists in this platform.
          </p>
        </div>

        <Button
          variant="outline"
          size="sm"
          leftIcon={<RefreshCw className="h-3.5 w-3.5" />}
          loading={isRefreshing}
          onClick={refreshAll}
        >
          Refresh ledgers
        </Button>
      </div>

      {!paperArmed && (
        <InlineAlert tone="info" title="Paper trading is currently dark">
          Orders are not routed to Alpaca Paper while <code>QUANT_PAPER_TRADING_ENABLED</code> is
          off on either the API or the worker. Historical simulated ledgers below remain readable.
        </InlineAlert>
      )}

      {/* Top KPI Strip */}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <MetricCard
          label="Paper Equity"
          value={latestPoint ? fmtMoney(latestPoint.equity) : "—"}
          hint={latestPoint ? `Session ${latestPoint.session_date}` : "No ledger recorded"}
        />
        <MetricCard
          label="Paper Cash"
          value={latestPoint ? fmtMoney(latestPoint.cash) : "—"}
          hint={
            latestPoint && latestPoint.equity > 0
              ? `${fmtPct(latestPoint.cash / latestPoint.equity, 1)} of equity`
              : undefined
          }
        />
        <MetricCard
          label="Gross Exposure"
          value={latestPoint ? fmtMoney(latestPoint.gross_exposure) : "—"}
          hint={
            latestPoint && latestPoint.equity > 0
              ? `${fmtNum(latestPoint.gross_exposure / latestPoint.equity, 2)}× equity`
              : undefined
          }
        />
        <MetricCard
          label="Account Drawdown"
          value={latestPoint && isFiniteNumber(latestPoint.drawdown) ? fmtPct(latestPoint.drawdown, 2) : "—"}
          hint={
            latestPoint && isFiniteNumber(latestPoint.daily_return)
              ? `Day ${fmtSignedPct(latestPoint.daily_return, 2)}`
              : undefined
          }
          tone={
            latestPoint && isFiniteNumber(latestPoint.drawdown) && Math.abs(latestPoint.drawdown) >= 0.05
              ? "warning"
              : "default"
          }
        />
        <MetricCard
          label="Netted Positions"
          value={fmtNum(byTicker.length, 0)}
          hint={`${orders.length} orders · ${fills.length} fills`}
        />
      </div>

      {/* Sub-Tabs */}
      <Tabs defaultValue="equity">
        <TabsList>
          <TabsTrigger value="equity">
            <Activity className="h-3.5 w-3.5" aria-hidden="true" />
            Account Equity
          </TabsTrigger>
          <TabsTrigger value="positions">
            <Briefcase className="h-3.5 w-3.5" aria-hidden="true" />
            Positions &amp; Exposure ({byTicker.length})
          </TabsTrigger>
          <TabsTrigger value="orders">
            <Send className="h-3.5 w-3.5" aria-hidden="true" />
            Orders ({orders.length})
          </TabsTrigger>
          <TabsTrigger value="fills">
            <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
            Fills ({fills.length})
          </TabsTrigger>
          <TabsTrigger value="deployments">
            <Layers className="h-3.5 w-3.5" aria-hidden="true" />
            Deployment NAV ({deploymentNavs.length})
          </TabsTrigger>
        </TabsList>

        {/* Tab 1: Account Equity & Drawdown */}
        <TabsContent value="equity" className="space-y-4">
          <PaperEquityChart
            title="Paper Account Equity & Cash"
            description="Daily Alpaca paper account equity (solid) and cash balance (dashed) in USD."
            seriesName="Paper Equity"
            dates={accountNav.map((p) => p.session_date)}
            values={accountNav.map((p) => p.equity)}
            secondaryName="Cash"
            secondaryValues={accountNav.map((p) => p.cash)}
            exportFilename="quant-paper-account-equity"
            emptyTitle="No paper NAV yet"
            emptyDescription="Account equity is recorded once the daily paper trading cycle runs."
          />

          {accountNav.length >= 2 && hasAccountDrawdown && (
            <DrawdownChart
              dates={accountNav.map((p) => p.session_date)}
              drawdown={accountNav.map((p) => p.drawdown ?? 0)}
            />
          )}
        </TabsContent>

        {/* Tab 2: Positions & Netted Exposure */}
        <TabsContent value="positions" className="space-y-4">
          <Card>
            <CardHeader
              title="Netted Exposure by Ticker"
              description="Combined paper positions netted across all active deployments, largest cost basis first."
              icon={<ArrowDownUp className="h-4 w-4" />}
              meta={byTicker.length}
            />
            <CardContent>
              {byTicker.length === 0 ? (
                <EmptyState
                  title="No netted exposure yet"
                  description="Netted positions appear here once deployments hold paper shares."
                />
              ) : (
                <DataTable
                  caption="Netted paper exposure by ticker"
                  data={byTicker}
                  columns={exposureColumns}
                  searchPlaceholder="Search ticker…"
                  csvFilename="quant-paper-exposure-by-ticker.csv"
                />
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader
              title="Allocations by Deployment"
              description="Non-zero virtual sub-ledger holdings owned by each strategy deployment."
              icon={<Layers className="h-4 w-4" />}
              meta={positions.length}
            />
            <CardContent>
              {positions.length === 0 ? (
                <EmptyState
                  title="No paper positions yet"
                  description="Sub-ledger holdings are written after fills settle in the trading cycle."
                />
              ) : (
                <DataTable
                  caption="Paper positions by deployment"
                  data={positions}
                  columns={positionColumns}
                  searchPlaceholder="Filter deployment or ticker…"
                  csvFilename="quant-paper-positions-by-deployment.csv"
                />
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {/* Tab 3: Orders */}
        <TabsContent value="orders">
          <Card>
            <CardHeader
              title="Paper Orders"
              description="Up to 200 newest broker orders routed to Alpaca Paper (rebalance, protective exit, and liquidation intents)."
              icon={<Send className="h-4 w-4" />}
              meta={orders.length}
            />
            <CardContent>
              {orders.length === 0 ? (
                <EmptyState
                  title="No paper orders yet"
                  description="Orders appear here once the trading cycle submits netted instructions."
                />
              ) : (
                <DataTable
                  caption="Paper orders, newest first"
                  data={orders}
                  columns={orderColumns}
                  searchPlaceholder="Search ticker, intent, or status…"
                  csvFilename="quant-paper-orders.csv"
                />
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {/* Tab 4: Fills */}
        <TabsContent value="fills" className="space-y-4">
          <Card>
            <CardHeader
              title="Paper Fills"
              description="Up to 200 newest execution fills, distinguishing Alpaca Paper broker fills from internal cross fills."
              icon={<CheckCircle2 className="h-4 w-4" />}
              meta={fills.length}
            />
            <CardContent>
              {fills.length === 0 ? (
                <EmptyState
                  title="No fills yet"
                  description="Execution fills appear here once paper orders execute."
                />
              ) : (
                <DataTable
                  caption="Paper fills, newest first"
                  data={fills}
                  columns={fillColumns}
                  searchPlaceholder="Search ticker or source…"
                  csvFilename="quant-paper-fills.csv"
                />
              )}
            </CardContent>
          </Card>

          <InlineAlert tone="info" title="Execution slippage">
            Slippage against decision price is not computed until decision-price telemetry is
            added to the fill ledger contract. Paper fills never calibrate backtest cost tables
            (ADR-035).
          </InlineAlert>
        </TabsContent>

        {/* Tab 5: Per-Deployment NAV */}
        <TabsContent value="deployments" className="space-y-4">
          {!deploymentNavs.some((series) => series.points.length >= 2) ? (
            <EmptyState
              title="No per-deployment NAV history yet"
              description="Each active deployment plots its own dollar sub-ledger NAV once at least two daily sessions are recorded."
            />
          ) : (
            deploymentNavs.map((series) => {
              if (series.points.length < 2) return null;
              const last = series.points[series.points.length - 1]!;
              return (
                <div key={series.deployment_id} className="space-y-2">
                  <PaperEquityChart
                    title={`${series.deployment_name} — Sub-Ledger NAV`}
                    description={`Latest session ${last.session_date} · Drawdown ${fmtPct(last.drawdown, 2)} · Daily return ${fmtSignedPct(last.daily_return, 2)} · Risk scale ${fmtNum(last.risk_scale, 2)} · Risk budget use ${fmtPct(last.risk_budget_use, 1)}`}
                    seriesName="NAV (USD)"
                    dates={series.points.map((p) => p.session_date)}
                    values={series.points.map((p) => p.nav)}
                    exportFilename={`quant-nav-${series.deployment_name}`}
                  />
                </div>
              );
            })
          )}
        </TabsContent>
      </Tabs>
    </div>
  );
}
