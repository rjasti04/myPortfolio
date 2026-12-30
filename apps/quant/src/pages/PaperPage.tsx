import { useMemo } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import { RefreshCw } from "lucide-react";
import { opsKeys, opsQueries } from "@/api/ops-queries";
import { quantKeys, quantQueries } from "@/api/queries";
import type { DeploymentNavSeries, FillOut, OrderOut, PositionOut, TickerExposureOut } from "@/api/types";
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
  Facts,
  Figures,
  InlineAlert,
  LoadingState,
  MetricCard,
  PageHeader,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@/components/ui";
import { isFiniteNumber } from "@/lib/analytics";
import { fmtDate, fmtDay, fmtMoney, fmtNum, fmtPct, fmtSignedPct, humanize } from "@/lib/format";
import { strategyHref } from "@/lib/pipeline";

const INTENT_WORDS: Record<OrderOut["intent"], string> = {
  rebalance: "Rebalance",
  protective_exit: "Protective exit",
  liquidation: "Sell everything",
};

const FAILED_ORDER = new Set(["rejected", "canceled", "cancelled", "expired"]);
const OPEN_ORDER = new Set(["partially_filled", "pending_new", "accepted", "new"]);

function OrderStatus({ status }: { status: string }) {
  const key = status.toLowerCase();
  const tone =
    key === "filled" ? "positive" : FAILED_ORDER.has(key) ? "negative" : OPEN_ORDER.has(key) ? "accent" : "neutral";
  return <Badge tone={tone}>{humanize(status)}</Badge>;
}

const ticker = (symbol: string) => <span className="q-num font-semibold">{symbol}</span>;
const sideWord = (side: "buy" | "sell") => (side === "buy" ? "Buy" : "Sell");
const depth = (value: number | null | undefined) => (isFiniteNumber(value) ? fmtPct(Math.abs(value), 2) : "—");

/** One strategy's own share of the paper account. */
function StrategyValue({ series }: { series: DeploymentNavSeries }) {
  const last = series.points[series.points.length - 1]!;
  return (
    <div className="bg-[var(--q-bg-surface)]">
      <PaperEquityChart
        title={series.deployment_name}
        seriesName="Value"
        dates={series.points.map((p) => p.session_date)}
        values={series.points.map((p) => p.nav)}
        exportFilename={`quant-nav-${series.deployment_name}`}
      />
      <Facts
        className="px-5 pb-5"
        items={[
          { label: "Last day", value: fmtSignedPct(last.daily_return, 2) },
          { label: "Below its last high", value: depth(last.drawdown) },
          { label: "Share of its full size", value: fmtPct(last.risk_scale, 0) },
          { label: "Risk budget in use", value: fmtPct(last.risk_budget_use, 0) },
        ]}
      />
    </div>
  );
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

  const isLoading = navQuery.isLoading || exposureQuery.isLoading || ordersQuery.isLoading || fillsQuery.isLoading;

  const firstError = navQuery.error || exposureQuery.error || ordersQuery.error || fillsQuery.error;

  const isRefreshing =
    navQuery.isFetching || exposureQuery.isFetching || ordersQuery.isFetching || fillsQuery.isFetching;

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
        header: "Strategy",
        meta: { wrap: true },
        cell: ({ row }) => (
          <Link to={strategyHref(row.original.deployment_id)} className="font-medium underline underline-offset-4">
            {row.original.deployment_name || `Strategy ${row.original.deployment_id.slice(0, 8)}`}
          </Link>
        ),
      },
      { accessorKey: "symbol", header: "Ticker", cell: ({ row }) => ticker(row.original.symbol) },
      {
        accessorKey: "quantity",
        header: "Shares",
        meta: { align: "end" as const },
        cell: ({ row }) => fmtNum(row.original.quantity, 4),
      },
      {
        accessorKey: "avg_cost",
        header: "Average cost",
        meta: { align: "end" as const },
        cell: ({ row }) => fmtMoney(row.original.avg_cost),
      },
      {
        accessorKey: "cost_basis",
        header: "Paid in total",
        meta: { align: "end" as const },
        cell: ({ row }) => fmtMoney(row.original.cost_basis),
      },
    ],
    [],
  );

  const exposureColumns = useMemo<ColumnDef<TickerExposureOut>[]>(
    () => [
      { accessorKey: "symbol", header: "Ticker", cell: ({ row }) => ticker(row.original.symbol) },
      {
        accessorKey: "quantity",
        header: "Shares",
        meta: { align: "end" as const },
        cell: ({ row }) => fmtNum(row.original.quantity, 4),
      },
      {
        accessorKey: "cost_basis",
        header: "Paid in total",
        meta: { align: "end" as const },
        cell: ({ row }) => fmtMoney(row.original.cost_basis),
      },
      {
        accessorKey: "deployments",
        header: "Strategies holding it",
        meta: { align: "end" as const },
        cell: ({ row }) => fmtNum(row.original.deployments, 0),
      },
      {
        accessorKey: "permaticker",
        header: "Permaticker",
        meta: { align: "end" as const },
        cell: ({ row }) => String(row.original.permaticker),
      },
    ],
    [],
  );

  const orderColumns = useMemo<ColumnDef<OrderOut>[]>(
    () => [
      { accessorKey: "symbol", header: "Ticker", cell: ({ row }) => ticker(row.original.symbol) },
      { accessorKey: "side", header: "Side", cell: ({ row }) => sideWord(row.original.side) },
      { accessorKey: "status", header: "Status", cell: ({ row }) => <OrderStatus status={row.original.status} /> },
      {
        accessorKey: "quantity",
        header: "Shares",
        meta: { align: "end" as const },
        cell: ({ row }) => fmtNum(row.original.quantity, 4),
      },
      {
        accessorKey: "filled_quantity",
        header: "Filled",
        meta: { align: "end" as const },
        cell: ({ row }) => fmtNum(row.original.filled_quantity, 4),
      },
      {
        accessorKey: "avg_fill_price",
        header: "Price paid",
        meta: { align: "end" as const },
        cell: ({ row }) => fmtMoney(row.original.avg_fill_price),
      },
      {
        accessorKey: "limit_price",
        header: "Limit price",
        meta: { align: "end" as const },
        cell: ({ row }) => fmtMoney(row.original.limit_price),
      },
      {
        id: "intent",
        header: "Why",
        accessorFn: (row) => INTENT_WORDS[row.intent] ?? humanize(row.intent),
        cell: ({ getValue }) => String(getValue()),
      },
      {
        accessorKey: "order_type",
        header: "Type",
        cell: ({ row }) => `${humanize(row.original.order_type)} (${row.original.time_in_force.toUpperCase()})`,
      },
      {
        accessorKey: "created_at",
        header: "Sent",
        cell: ({ row }) => <span className="q-num">{fmtDate(row.original.created_at)}</span>,
      },
    ],
    [],
  );

  const fillColumns = useMemo<ColumnDef<FillOut>[]>(
    () => [
      { accessorKey: "symbol", header: "Ticker", cell: ({ row }) => ticker(row.original.symbol) },
      { accessorKey: "side", header: "Side", cell: ({ row }) => sideWord(row.original.side) },
      {
        accessorKey: "quantity",
        header: "Shares",
        meta: { align: "end" as const },
        cell: ({ row }) => fmtNum(row.original.quantity, 4),
      },
      {
        accessorKey: "price",
        header: "Price",
        meta: { align: "end" as const },
        cell: ({ row }) => fmtMoney(row.original.price),
      },
      {
        id: "notional",
        header: "Total",
        meta: { align: "end" as const },
        accessorFn: (row) => row.quantity * row.price,
        cell: ({ row }) => fmtMoney(row.original.quantity * row.original.price),
      },
      {
        id: "source",
        header: "Traded with",
        accessorFn: (row) => (row.source === "broker" ? "Alpaca paper" : "Another strategy"),
        cell: ({ getValue }) => String(getValue()),
      },
      {
        accessorKey: "session_date",
        header: "Trading day",
        cell: ({ row }) => <span className="q-num">{fmtDay(row.original.session_date, { year: true })}</span>,
      },
      {
        accessorKey: "filled_at",
        header: "Filled",
        cell: ({ row }) => <span className="q-num">{fmtDate(row.original.filled_at)}</span>,
      },
    ],
    [],
  );

  if (isLoading) {
    return <LoadingState message="Loading the paper book…" />;
  }

  if (firstError) {
    return (
      <ErrorState
        message={firstError instanceof Error ? firstError.message : "Could not load the paper book."}
        onRetry={refreshAll}
      />
    );
  }

  const accountNav = navQuery.data?.account ?? [];
  const charted = (navQuery.data?.deployments ?? []).filter((series) => series.points.length >= 2);
  const positions = exposureQuery.data?.positions ?? [];
  const byTicker = exposureQuery.data?.by_ticker ?? [];
  const orders = ordersQuery.data?.orders ?? [];
  const fills = fillsQuery.data?.fills ?? [];
  const latest = accountNav[accountNav.length - 1];
  const share = (value: number) => (latest && latest.equity > 0 ? fmtPct(value / latest.equity, 0) : "—");
  const paperOn = overviewQuery.data?.paper_trading_enabled ?? false;
  const halted = overviewQuery.data?.controls.kill_switch_engaged ?? false;
  const sessions = accountNav.map((p) => p.session_date);

  return (
    <div className="space-y-5">
      <PageHeader
        title="Paper book"
        description="What the paper account is worth, what it holds and every order it sent. No real money is involved."
        actions={
          <Button
            variant="ghost"
            leftIcon={<RefreshCw className="h-4 w-4" />}
            loading={isRefreshing}
            onClick={refreshAll}
          >
            Refresh
          </Button>
        }
      />

      {halted && (
        <InlineAlert tone="negative" title="All trading is stopped">
          The kill switch is on, so no order is sent. The owner can allow trading again on Overview.
        </InlineAlert>
      )}
      {overviewQuery.data && !paperOn && (
        <InlineAlert tone="info" title="Paper trading is switched off">
          No order is sent until <code>QUANT_PAPER_TRADING_ENABLED</code> is on for both the site and the worker. Past
          records stay here to read.
        </InlineAlert>
      )}

      {latest && (
        <Figures>
          <MetricCard
            label="Account value"
            value={fmtMoney(latest.equity, 0)}
            hint={`At the close on ${fmtDay(latest.session_date)}`}
          />
          <MetricCard
            label="Last day"
            value={fmtSignedPct(latest.daily_return, 2)}
            tone={!latest.daily_return ? "default" : latest.daily_return > 0 ? "positive" : "negative"}
          />
          <MetricCard label="Below its last high" value={depth(latest.drawdown)} />
          <MetricCard
            label="Invested"
            value={fmtMoney(latest.gross_exposure, 0)}
            hint={`${share(latest.gross_exposure)} of the account`}
          />
          <MetricCard label="Cash" value={fmtMoney(latest.cash, 0)} hint={`${share(latest.cash)} of the account`} />
        </Figures>
      )}

      <Tabs defaultValue="equity">
        <TabsList>
          <TabsTrigger value="equity">Value</TabsTrigger>
          <TabsTrigger value="positions">Holdings ({byTicker.length})</TabsTrigger>
          <TabsTrigger value="orders">Orders ({orders.length})</TabsTrigger>
          <TabsTrigger value="fills">Fills ({fills.length})</TabsTrigger>
          <TabsTrigger value="deployments">By strategy ({charted.length})</TabsTrigger>
        </TabsList>

        <TabsContent value="equity" className="space-y-5">
          <PaperEquityChart
            title="Account value and cash"
            seriesName="Account value"
            dates={sessions}
            values={accountNav.map((p) => p.equity)}
            secondaryName="Cash"
            secondaryValues={accountNav.map((p) => p.cash)}
            exportFilename="quant-paper-account-equity"
          />
          {accountNav.length >= 2 && accountNav.some((p) => isFiniteNumber(p.drawdown)) && (
            <DrawdownChart dates={sessions} drawdown={accountNav.map((p) => p.drawdown ?? 0)} />
          )}
        </TabsContent>

        <TabsContent value="positions" className="space-y-5">
          <Card>
            <CardHeader title="What the account holds" description="All strategies added together, largest first." />
            <CardContent>
              {byTicker.length === 0 ? (
                <EmptyState title="Nothing held yet" description="Holdings show up after the first order fills." />
              ) : (
                <DataTable
                  caption="Holdings by ticker"
                  data={byTicker}
                  columns={exposureColumns}
                  searchPlaceholder="Search ticker"
                  csvFilename="quant-paper-exposure-by-ticker.csv"
                />
              )}
            </CardContent>
          </Card>

          {positions.length > 0 && (
            <Card>
              <CardHeader title="Which strategy owns what" />
              <CardContent>
                <DataTable
                  caption="Holdings by strategy"
                  data={positions}
                  columns={positionColumns}
                  searchPlaceholder="Search strategy or ticker"
                  csvFilename="quant-paper-holdings-by-strategy.csv"
                />
              </CardContent>
            </Card>
          )}
        </TabsContent>

        <TabsContent value="orders">
          <Card>
            <CardHeader title="Orders sent to Alpaca paper" description="The newest 200." />
            <CardContent>
              {orders.length === 0 ? (
                <EmptyState title="No orders yet" description="The worker sends them during its daily run." />
              ) : (
                <DataTable
                  caption="Paper orders, newest first"
                  data={orders}
                  columns={orderColumns}
                  searchPlaceholder="Search ticker, status or reason"
                  csvFilename="quant-paper-orders.csv"
                />
              )}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="fills">
          <Card>
            <CardHeader
              title="Fills"
              description="The newest 200. When two strategies want opposite sides of a ticker, they trade with each other first."
            />
            <CardContent className="space-y-4">
              {fills.length === 0 ? (
                <EmptyState title="No fills yet" description="A fill shows up here once an order goes through." />
              ) : (
                <DataTable
                  caption="Paper fills, newest first"
                  data={fills}
                  columns={fillColumns}
                  searchPlaceholder="Search ticker"
                  csvFilename="quant-paper-fills.csv"
                />
              )}
              <p className="max-w-prose text-sm text-[var(--q-text-secondary)]">
                Slippage is not shown, because the price at the moment of the decision is not recorded. Paper fills
                never change the costs a backtest assumes.
              </p>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="deployments" className="space-y-5">
          {charted.length === 0 ? (
            <EmptyState
              title="No strategy has a history yet"
              description="Each strategy gets its own chart after two days on paper."
            />
          ) : (
            charted.map((series) => <StrategyValue key={series.deployment_id} series={series} />)
          )}
        </TabsContent>
      </Tabs>
    </div>
  );
}
