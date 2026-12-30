import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import type { ColumnDef } from "@tanstack/react-table";
import { describe, expect, it, vi } from "vitest";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  ConfirmDialog,
  DataTable,
  Dialog,
  Drawer,
  EmptyState,
  ErrorState,
  HindsightBadge,
  InlineAlert,
  LifecycleStepper,
  LoadingState,
  MetricCard,
  PairedViewSwitch,
  ReturnToBanner,
  Select,
  SeverityBadge,
  SignalChecks,
  StageBadge,
  Switch,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  ToastProvider,
  Tooltip,
  TooltipProvider,
  VerdictBadge,
  MiniLine,
  buildReturnHref,
  parseSafeReturnTo,
  useToast,
} from "@/components/ui";
import { buildCsv, fmtAge, fmtBps, fmtMoney, fmtPct, fmtSignedPct, humanize } from "@/lib/format";
import { lineFromSummary } from "@/lib/pipeline";
import { PreferencesProvider } from "@/lib/theme";
import { makeDeploymentSummary } from "./fixtures";

interface Row {
  id: string;
  name: string;
  sharpe: number;
  notional?: number;
}

const COLUMNS: ColumnDef<Row, unknown>[] = [
  { accessorKey: "name", header: "Strategy" },
  { accessorKey: "sharpe", header: "Sharpe", meta: { align: "end" } },
  { accessorKey: "notional", header: "Notional", meta: { align: "right" } },
];

function ToastDemo() {
  const { notify } = useToast();
  return (
    <Button
      onClick={() =>
        notify({
          title: "Backtest queued",
          description: "Run 33333333 started.",
          tone: "positive",
        })
      }
    >
      Trigger toast
    </Button>
  );
}

describe("Quant formatters & UI primitives (R8)", () => {
  it("formats financial metrics deterministically and neutralizes CSV formula injection", () => {
    expect(fmtMoney(12345.67)).toBe("$12,345.67");
    expect(fmtMoney(-50)).toBe("−$50.00");
    expect(fmtMoney(null)).toBe("—");
    expect(fmtPct(0.1234)).toBe("12.34%");
    expect(fmtSignedPct(0.05)).toBe("+5.00%");
    expect(fmtSignedPct(-0.025)).toBe("−2.50%");
    expect(fmtBps(12.34)).toBe("12.3 bp");
    expect(fmtAge(45)).toBe("45s ago");
    expect(fmtAge(125)).toBe("2m ago");
    expect(humanize("trend_ensemble")).toBe("Trend ensemble");

    const csv = buildCsv(
      ["Name", "Formula", "Spaced", "Newline"],
      [["Alpha", "=CMD|' /C calc'!A0", ' =HYPERLINK("x")', "\n=1+1"]],
    );
    expect(csv).toContain("'=CMD");
    expect(csv).toContain("' =HYPERLINK");
    expect(csv).toContain("'\n=1+1");
  });

  it("supports search, sorting, density toggle, column visibility, and CSV export in DataTable", async () => {
    const user = userEvent.setup();
    const createUrlSpy = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:strategies-csv");
    const revokeUrlSpy = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    const anchorClickSpy = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    const rows: Row[] = [
      { id: "1", name: "Beta Factor", sharpe: 0.9, notional: 25000 },
      { id: "2", name: "Alpha Trend", sharpe: 1.4, notional: 40000 },
    ];
    const onRowClick = vi.fn();

    render(
      <PreferencesProvider>
        <DataTable
          caption="Strategies"
          data={rows}
          columns={COLUMNS}
          csvFilename="strategies"
          onRowClick={onRowClick}
        />
      </PreferencesProvider>,
    );

    const sortBtn = screen.getByRole("button", { name: "Strategy" });
    await user.click(sortBtn);
    const cells = screen.getAllByRole("cell");
    expect(cells[0]).toHaveTextContent("Alpha Trend");
    // R4: Both align: "end" and align: "right" apply .q-num and text-right
    expect(cells[1]).toHaveClass("q-num", "text-right");
    expect(cells[2]).toHaveClass("q-num", "text-right");

    // Row click fires on regular cells
    await user.click(cells[0]!);
    expect(onRowClick).toHaveBeenCalledWith(expect.objectContaining({ id: "2" }));

    // Toggle density
    const densityBtn = screen.getByRole("button", { name: /^Roomy rows/ });
    await user.click(densityBtn);
    expect(screen.getByRole("button", { name: /^Tight rows/ })).toBeInTheDocument();

    // Toggle column visibility
    await user.click(screen.getByRole("button", { name: "Columns" }));
    const sharpeCheckbox = await screen.findByLabelText("Sharpe");
    await user.click(sharpeCheckbox);
    expect(screen.queryByRole("columnheader", { name: "Sharpe" })).not.toBeInTheDocument();
    await user.click(sharpeCheckbox);
    expect(screen.getByRole("columnheader", { name: "Sharpe" })).toBeInTheDocument();

    // CSV export
    await user.click(screen.getByRole("button", { name: "Download CSV" }));
    expect(createUrlSpy).toHaveBeenCalledTimes(1);
    expect(anchorClickSpy).toHaveBeenCalledTimes(1);
    expect(revokeUrlSpy).toHaveBeenCalledWith("blob:strategies-csv");

    // Search filter + R4 zero-match filter-empty Clear search button
    const search = screen.getByRole("searchbox");
    await user.type(search, "Beta");
    expect(screen.getByText("Beta Factor")).toBeInTheDocument();
    expect(screen.queryByText("Alpha Trend")).not.toBeInTheDocument();

    await user.clear(search);
    await user.type(search, "ZZZZ_NO_MATCH");
    expect(screen.getByText('Nothing matches "ZZZZ_NO_MATCH"')).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Clear search" }));
    expect(screen.getByText("Alpha Trend")).toBeInTheDocument();
    expect(screen.getByText("Beta Factor")).toBeInTheDocument();

    anchorClickSpy.mockRestore();
    createUrlSpy.mockRestore();
    revokeUrlSpy.mockRestore();
  });

  it("renders LifecycleStepper, SignalChecks, Badges, Cards, and state components", async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    const onRetry = vi.fn();

    render(
      <>
        <Card>
          <CardHeader title="Portfolio overview" description="Simulated paper desk" />
          <CardContent>
            <MetricCard label="Sharpe" value="1.18" hint="+0.12 vs prior" tone="positive" />
            <div className="flex gap-1">
              <Badge tone="accent">Default</Badge>
              <StageBadge stage="paper" />
              <VerdictBadge verdict="validated" verdictState="judged" />
              <VerdictBadge verdict={null} verdictState="none" />
              <VerdictBadge verdict={null} verdictState="pending" />
              <VerdictBadge verdict={null} verdictState="not_judged" verdictNote="Walk-forward exploratory run" />
              <SeverityBadge severity="P1" />
              <HindsightBadge />
            </div>
          </CardContent>
        </Card>
        <LifecycleStepper
          steps={[
            { id: "draft", label: "Draft", status: "done" },
            { id: "prereg", label: "Pre-registration", status: "current" },
            { id: "backtest", label: "Backtest", status: "blocked" },
          ]}
          onSelect={onSelect}
          ariaLabel="Setup steps"
        />
        <SignalChecks
          id="ready-activate"
          checks={[{ key: "limits", state: "stop", label: "Set the account limits first." }]}
        />
        <LoadingState message="Fetching snapshots…" />
        <EmptyState title="No runs yet" description="Queue a backtest to begin." />
        <ErrorState message="Worker timed out." onRetry={onRetry} />
        <InlineAlert tone="warning" title="Paper mode">
          No live orders are routed.
        </InlineAlert>
      </>,
    );

    await user.click(screen.getByRole("button", { name: /Pre-registration/i }));
    expect(onSelect).toHaveBeenCalledWith("prereg");
    expect(screen.getByText("Set the account limits first.")).toBeInTheDocument();
    expect(screen.getByText("Fetching snapshots…")).toBeInTheDocument();
    expect(screen.getByText("No runs yet")).toBeInTheDocument();
    expect(screen.getByText("Not tested")).toBeInTheDocument();
    expect(screen.getByText("Verdict pending")).toBeInTheDocument();
    expect(screen.getByText("No verdict")).toBeInTheDocument();
    expect(screen.getByText("Passed")).toBeInTheDocument();
    expect(screen.getByText("Picked with hindsight")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("associates Select and Switch labels automatically when id is omitted", async () => {
    const user = userEvent.setup();
    const onSwitch = vi.fn();
    const onSelect = vi.fn();

    render(
      <TooltipProvider>
        <Select
          label="Execution mode"
          value="combined"
          onValueChange={onSelect}
          options={[
            { value: "single", label: "Single run" },
            { value: "combined", label: "Combined validation" },
          ]}
        />
        <Switch label="Drawdown ladder" checked={false} onCheckedChange={onSwitch} />
        <Tooltip content="Uses walk-forward and Monte Carlo gates">
          <Button variant="ghost">Info</Button>
        </Tooltip>
      </TooltipProvider>,
    );

    // Accessible name resolution proves htmlFor/id association works without explicit id
    const selectTrigger = screen.getByRole("combobox", { name: "Execution mode" });
    expect(selectTrigger).toBeInTheDocument();

    const toggle = screen.getByRole("switch", { name: "Drawdown ladder" });
    expect(toggle).toHaveAttribute("aria-checked", "false");
    await user.click(toggle);
    expect(onSwitch).toHaveBeenCalledWith(true);
  });

  it("supports Tabs switching and Toast notification lifecycle", async () => {
    const user = userEvent.setup();

    render(
      <ToastProvider>
        <Tabs defaultValue="summary">
          <TabsList aria-label="Validation sections">
            <TabsTrigger value="summary">Summary</TabsTrigger>
            <TabsTrigger value="diagnostics">Diagnostics</TabsTrigger>
          </TabsList>
          <TabsContent value="summary">Summary content</TabsContent>
          <TabsContent value="diagnostics">Diagnostics content</TabsContent>
        </Tabs>
        <ToastDemo />
      </ToastProvider>,
    );

    expect(screen.getByText("Summary content")).toBeInTheDocument();
    await user.click(screen.getByRole("tab", { name: "Diagnostics" }));
    expect(screen.getByText("Diagnostics content")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Trigger toast" }));
    expect(await screen.findByText("Backtest queued")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Dismiss notification" }));
    await waitFor(() => {
      expect(screen.queryByText("Backtest queued")).not.toBeInTheDocument();
    });
  });

  it("renders Dialog, ConfirmDialog, and Drawer with modal semantics", async () => {
    const user = userEvent.setup();
    const onConfirm = vi.fn();

    const { rerender } = render(
      <ConfirmDialog
        open
        onOpenChange={() => {}}
        title="Engage kill switch?"
        body="Stops all new orders."
        confirmLabel="Engage"
        onConfirm={onConfirm}
      />,
    );

    await user.click(screen.getByRole("button", { name: "Engage" }));
    expect(onConfirm).toHaveBeenCalledTimes(1);

    rerender(
      <Dialog open onOpenChange={() => {}} title="Inspect parameters" description="v2 config">
        <p>Lookback: 63 days</p>
      </Dialog>,
    );
    expect(screen.getByRole("dialog", { name: "Inspect parameters" })).toBeInTheDocument();

    rerender(
      <Drawer open onOpenChange={() => {}} title="Risk drawer" description="Active constraints">
        <p>Max order: $10,000</p>
      </Drawer>,
    );
    expect(screen.getByRole("dialog", { name: "Risk drawer" })).toBeInTheDocument();
  });

  it("draws a strategy's line with named signals and says the next step in words", () => {
    const draft = lineFromSummary(
      makeDeploymentSummary({ stage: "draft", latest_verdict: null, verdict_state: "none", allocated_capital: null }),
    );
    expect(draft.steps).toHaveLength(5);
    expect(draft.at).toBe("prereg");
    expect(draft.instruction).toBe("Write down what you expect, then run its first test.");

    const paper = lineFromSummary(makeDeploymentSummary({ stage: "paper" }));
    expect(paper.steps.every((step) => step.signal === "clear")).toBe(true);

    const { container } = render(<MiniLine line={draft} />);
    expect(screen.getByRole("img", { name: /Set up: clear, Write it down: waiting for you/i })).toBeInTheDocument();
    expect(container.querySelectorAll("svg[data-signal]")).toHaveLength(4);
  });

  it("enforces strict allowlist on parseSafeReturnTo and renders ReturnToBanner & PairedViewSwitch cleanly", () => {
    // Allowlisted deployment routes pass
    expect(parseSafeReturnTo("/deployments/dep-123")).toBe("/deployments/dep-123");
    expect(parseSafeReturnTo("/deployments/dep_123?step=limits")).toBe("/deployments/dep_123?step=limits");
    expect(buildReturnHref("/risk", "/deployments/dep-123?step=limits", "Trend")).toBe(
      "/risk?returnTo=%2Fdeployments%2Fdep-123%3Fstep%3Dlimits&from=Trend",
    );
    expect(buildReturnHref("/risk", "https://evil.example/phish")).toBe("/risk");

    // External URLs, protocol-relative paths, unknown routes, and invalid steps are rejected
    expect(parseSafeReturnTo("https://evil.example/phish")).toBeNull();
    expect(parseSafeReturnTo("//evil.example/phish")).toBeNull();
    expect(parseSafeReturnTo("javascript:alert(1)")).toBeNull();
    expect(parseSafeReturnTo("/deployments/dep-123?step=evil")).toBeNull();
    expect(parseSafeReturnTo("/risk")).toBeNull();
    expect(parseSafeReturnTo(null)).toBeNull();

    const blockedView = render(
      <MemoryRouter initialEntries={["/risk?returnTo=https%3A%2F%2Fevil.example"]}>
        <ReturnToBanner contextHint="save limits" />
      </MemoryRouter>,
    );
    expect(screen.queryByRole("link", { name: "Back to the strategy" })).not.toBeInTheDocument();
    blockedView.unmount();

    render(
      <MemoryRouter initialEntries={["/risk?returnTo=%2Fdeployments%2Fdep-123%3Fstep%3Dlimits"]}>
        <ReturnToBanner contextHint="save limits" />
        <PairedViewSwitch
          ariaLabel="Backtest views"
          items={[
            { to: "/backtests", label: "Runs & Queue", active: true, badge: 4 },
            { to: "/compare", label: "Compare Runs", active: false },
          ]}
        />
      </MemoryRouter>,
    );
    const backLink = screen.getByRole("link", { name: "Back to the strategy" });
    expect(backLink).toHaveAttribute("href", "/deployments/dep-123?step=limits");
    expect(screen.getByRole("link", { name: /Runs & Queue/i })).toHaveAttribute("aria-current", "page");
  });
});
