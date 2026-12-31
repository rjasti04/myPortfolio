import { useEffect } from "react";
import { render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { QueryClientProvider } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import { axe } from "vitest-axe";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { JobTrackerProvider } from "@/api/JobTrackerContext";
import { createQuantQueryClient, quantKeys } from "@/api/queries";
import { AuthProvider } from "@/auth/AuthContext";
import { StepUpProvider } from "@/auth/StepUpContext";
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
  StepTrack,
  useToast,
} from "@/components/ui";
import { AppShell } from "@/layout/AppShell";
import { CommandPalette } from "@/layout/CommandPalette";
import { lineFromSummary } from "@/lib/pipeline";
import { PreferencesProvider, QUANT_THEME_KEY } from "@/lib/theme";
import { AlertsPage } from "@/pages/AlertsPage";
import { BacktestsPage } from "@/pages/BacktestsPage";
import { ComparePage } from "@/pages/ComparePage";
import { DataPage } from "@/pages/DataPage";
import { DeploymentsPage } from "@/pages/DeploymentsPage";
import { DeploymentWorkspacePage } from "@/pages/DeploymentWorkspacePage";
import { AccessGate } from "@/pages/LoginPage";
import { NewDeploymentPage } from "@/pages/NewDeploymentPage";
import { OverviewPage } from "@/pages/OverviewPage";
import { PaperPage } from "@/pages/PaperPage";
import { RiskPage } from "@/pages/RiskPage";
import { ValidationPage } from "@/pages/ValidationPage";
import {
  jsonResponse,
  makeAdminUser,
  makeAlertsOut,
  makeBacktestOut,
  makeBudgetsOut,
  makeCatalog,
  makeDataHealthOut,
  makeDeploymentOut,
  makeDeploymentSummary,
  makeExposureOut,
  makeFillsOut,
  makeGlobalLimits,
  makeJwt,
  makeNavOut,
  makeOrdersOut,
  makeOverview,
  makePortfolioLimitsOut,
  makePresets,
  makeRiskEventsOut,
  makeTicker,
} from "./fixtures";

interface SampleRow {
  id: string;
  strategy: string;
  sharpe: number;
}

const SAMPLE_COLUMNS: ColumnDef<SampleRow, unknown>[] = [
  { accessorKey: "strategy", header: "Strategy" },
  { accessorKey: "sharpe", header: "Sharpe", meta: { align: "end" } },
];

function AutoToast() {
  const { notify } = useToast();
  useEffect(() => {
    notify({
      title: "Limits saved",
      description: "Global capital cap updated to $100,000.",
      tone: "positive",
    });
  }, [notify]);
  return null;
}

describe("Quant WCAG 2.2 AA accessibility (vitest-axe, R8)", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  for (const theme of ["dark", "light"] as const) {
    it(`The sign-in page has zero axe violations in ${theme} mode`, async () => {
      window.localStorage.setItem(QUANT_THEME_KEY, theme);
      const qc = createQuantQueryClient();
      const { container } = render(
        <PreferencesProvider>
          <QueryClientProvider client={qc}>
            <AuthProvider>
              <AccessGate>{null}</AccessGate>
            </AuthProvider>
          </QueryClientProvider>
        </PreferencesProvider>,
      );

      expect(await screen.findByRole("heading", { name: "Sign in to Quant" })).toBeInTheDocument();
      const results = await axe(container);
      expect(results).toHaveNoViolations();
    });

    it(`AppShell + OverviewPage + LifecycleStepper have zero axe violations in ${theme} mode`, async () => {
      window.localStorage.setItem(QUANT_THEME_KEY, theme);
      window.localStorage.setItem("rj_access_token", makeJwt());
      const overview = makeOverview();
      vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
        const url = String(input);
        if (url.endsWith("/auth/me")) return jsonResponse(makeAdminUser());
        if (url.endsWith("/quant/overview")) return jsonResponse(overview);
        return jsonResponse({}, 404);
      });

      const qc = createQuantQueryClient();
      qc.setQueryData(quantKeys.overview(), overview);

      const { container } = render(
        <PreferencesProvider>
          <QueryClientProvider client={qc}>
            <TooltipProvider>
              <ToastProvider>
                <AuthProvider>
                  <StepUpProvider>
                    <JobTrackerProvider>
                      <MemoryRouter>
                        <AppShell>
                          <LifecycleStepper
                            steps={[
                              { id: "draft", label: "Draft", status: "done" },
                              { id: "paper", label: "Paper", status: "current" },
                            ]}
                            onSelect={() => {}}
                            ariaLabel="Setup steps"
                          />
                          <OverviewPage />
                        </AppShell>
                      </MemoryRouter>
                    </JobTrackerProvider>
                  </StepUpProvider>
                </AuthProvider>
              </ToastProvider>
            </TooltipProvider>
          </QueryClientProvider>
        </PreferencesProvider>,
      );

      expect(await screen.findByRole("heading", { level: 1, name: /waiting for you/i })).toBeInTheDocument();
      expect(await screen.findByRole("button", { name: /Account menu for rajeev/i })).toBeInTheDocument();
      const results = await axe(container);
      expect(results).toHaveNoViolations();
    });

    it(`DeploymentsPage passes axe in ${theme} mode`, async () => {
      window.localStorage.setItem(QUANT_THEME_KEY, theme);
      window.localStorage.setItem("rj_access_token", makeJwt());
      const qc = createQuantQueryClient();
      vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
        const url = String(input);
        if (url.endsWith("/auth/me")) return jsonResponse(makeAdminUser());
        if (url.endsWith("/quant/overview")) return jsonResponse(makeOverview());
        if (url.endsWith("/quant/deployments")) {
          return jsonResponse({ deployments: [makeDeploymentSummary()] });
        }
        return jsonResponse({}, 404);
      });

      const { container } = render(
        <PreferencesProvider>
          <QueryClientProvider client={qc}>
            <ToastProvider>
              <AuthProvider>
                <AccessGate>
                  <MemoryRouter initialEntries={["/deployments"]}>
                    <main>
                      <DeploymentsPage />
                    </main>
                  </MemoryRouter>
                </AccessGate>
              </AuthProvider>
            </ToastProvider>
          </QueryClientProvider>
        </PreferencesProvider>,
      );

      expect(await screen.findByText("Multi-Asset Trend Core")).toBeInTheDocument();
      const results = await axe(container);
      expect(results).toHaveNoViolations();
    });

    it(`DeploymentWorkspacePage passes axe in ${theme} mode`, async () => {
      window.localStorage.setItem(QUANT_THEME_KEY, theme);
      window.localStorage.setItem("rj_access_token", makeJwt());
      const dep = makeDeploymentOut();
      const qc = createQuantQueryClient();
      vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
        const url = String(input);
        if (url.endsWith("/auth/me")) return jsonResponse(makeAdminUser());
        if (url.endsWith("/quant/overview")) return jsonResponse(makeOverview());
        if (url.endsWith(`/quant/deployments/${dep.id}`)) return jsonResponse(dep);
        if (url.endsWith("/quant/catalog")) return jsonResponse(makeCatalog());
        if (url.endsWith("/quant/presets")) return jsonResponse(makePresets());
        if (url.endsWith("/quant/limits")) return jsonResponse(makeGlobalLimits());
        return jsonResponse({}, 404);
      });

      const { container } = render(
        <PreferencesProvider>
          <QueryClientProvider client={qc}>
            <ToastProvider>
              <AuthProvider>
                <StepUpProvider>
                  <JobTrackerProvider>
                    <AccessGate>
                      <MemoryRouter initialEntries={[`/deployments/${dep.id}`]}>
                        <main>
                          <Routes>
                            <Route path="/deployments/:id" element={<DeploymentWorkspacePage />} />
                          </Routes>
                        </main>
                      </MemoryRouter>
                    </AccessGate>
                  </JobTrackerProvider>
                </StepUpProvider>
              </AuthProvider>
            </ToastProvider>
          </QueryClientProvider>
        </PreferencesProvider>,
      );

      expect(await screen.findByRole("heading", { level: 1, name: "Multi-Asset Trend Core" })).toBeInTheDocument();
      const results = await axe(container);
      expect(results).toHaveNoViolations();
    });

    it(`NewDeploymentPage passes axe in ${theme} mode`, async () => {
      window.localStorage.setItem(QUANT_THEME_KEY, theme);
      window.localStorage.setItem("rj_access_token", makeJwt());
      const qc = createQuantQueryClient();
      vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
        const url = String(input);
        if (url.endsWith("/auth/me")) return jsonResponse(makeAdminUser());
        if (url.endsWith("/quant/overview")) return jsonResponse(makeOverview());
        if (url.endsWith("/quant/catalog")) return jsonResponse(makeCatalog());
        if (url.endsWith("/quant/presets")) return jsonResponse(makePresets());
        return jsonResponse({}, 404);
      });

      const { container } = render(
        <PreferencesProvider>
          <QueryClientProvider client={qc}>
            <ToastProvider>
              <AuthProvider>
                <AccessGate>
                  <MemoryRouter initialEntries={["/new"]}>
                    <main>
                      <NewDeploymentPage />
                    </main>
                  </MemoryRouter>
                </AccessGate>
              </AuthProvider>
            </ToastProvider>
          </QueryClientProvider>
        </PreferencesProvider>,
      );

      expect(await screen.findByText(/Multi-Asset Time-Series Trend/i)).toBeInTheDocument();
      const results = await axe(container);
      expect(results).toHaveNoViolations();
    });

    it(`BacktestsPage, ValidationPage, and ComparePage pass axe in ${theme} mode`, async () => {
      window.localStorage.setItem(QUANT_THEME_KEY, theme);
      window.localStorage.setItem("rj_access_token", makeJwt());
      const run1 = makeBacktestOut({ id: "run-a11y-1", deployment_name: "Trend One" });
      const run2 = makeBacktestOut({ id: "run-a11y-2", deployment_name: "Trend Two" });

      vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
        const url = String(input);
        if (url.endsWith("/auth/me")) return jsonResponse(makeAdminUser());
        if (url.endsWith("/quant/overview")) return jsonResponse(makeOverview());
        if (url.endsWith("/quant/catalog")) return jsonResponse(makeCatalog());
        if (url.endsWith("/quant/deployments")) {
          return jsonResponse({ deployments: [makeDeploymentSummary()] });
        }
        if (url.includes("/quant/backtests?limit=")) return jsonResponse({ runs: [run1, run2] });
        if (url.endsWith(`/quant/backtests/${run1.id}`)) return jsonResponse(run1);
        if (url.endsWith(`/quant/backtests/${run2.id}`)) return jsonResponse(run2);
        return jsonResponse({}, 404);
      });

      const bt = render(
        <PreferencesProvider>
          <QueryClientProvider client={createQuantQueryClient()}>
            <ToastProvider>
              <AuthProvider>
                <JobTrackerProvider>
                  <AccessGate>
                    <MemoryRouter initialEntries={["/backtests"]}>
                      <main>
                        <BacktestsPage />
                      </main>
                    </MemoryRouter>
                  </AccessGate>
                </JobTrackerProvider>
              </AuthProvider>
            </ToastProvider>
          </QueryClientProvider>
        </PreferencesProvider>,
      );
      expect(await screen.findByRole("heading", { level: 1, name: "Backtests" })).toBeInTheDocument();
      expect(await axe(bt.container)).toHaveNoViolations();
      bt.unmount();

      const val = render(
        <PreferencesProvider>
          <QueryClientProvider client={createQuantQueryClient()}>
            <ToastProvider>
              <AuthProvider>
                <JobTrackerProvider>
                  <AccessGate>
                    <MemoryRouter initialEntries={[`/validation/${run1.id}`]}>
                      <main>
                        <Routes>
                          <Route path="/validation/:runId" element={<ValidationPage />} />
                        </Routes>
                      </main>
                    </MemoryRouter>
                  </AccessGate>
                </JobTrackerProvider>
              </AuthProvider>
            </ToastProvider>
          </QueryClientProvider>
        </PreferencesProvider>,
      );
      expect(await screen.findByRole("heading", { level: 1, name: /Trend One/i })).toBeInTheDocument();
      expect(await axe(val.container)).toHaveNoViolations();
      val.unmount();

      const cmp = render(
        <PreferencesProvider>
          <QueryClientProvider client={createQuantQueryClient()}>
            <ToastProvider>
              <AuthProvider>
                <AccessGate>
                  <MemoryRouter initialEntries={[`/compare?runs=${run1.id},${run2.id}`]}>
                    <main>
                      <ComparePage />
                    </main>
                  </MemoryRouter>
                </AccessGate>
              </AuthProvider>
            </ToastProvider>
          </QueryClientProvider>
        </PreferencesProvider>,
      );
      expect(await screen.findByText("Growth side by side", { selector: "figcaption" })).toBeInTheDocument();
      expect(await axe(cmp.container)).toHaveNoViolations();
      cmp.unmount();
    });

    it(`All inline UI primitives (Button, Badges, Cards, DataTable, Tabs, Select, Switch, Tooltip, Toast, States, SignalChecks, LifecycleStepper) pass axe in ${theme} mode`, async () => {
      window.localStorage.setItem(QUANT_THEME_KEY, theme);

      const { container } = render(
        <PreferencesProvider>
          <TooltipProvider>
            <ToastProvider>
              <main>
                <h1>Quant Primitives</h1>
                <AutoToast />
                <Card>
                  <CardHeader title="Metrics" description="Daily paper telemetry" />
                  <CardContent className="space-y-4">
                    <MetricCard
                      label="Paper Equity"
                      value="$104,250.50"
                      hint="+4.25% since inception"
                      tone="positive"
                    />
                    <div className="flex flex-wrap gap-2">
                      <Button variant="primary">Primary</Button>
                      <Button variant="outline">Outline</Button>
                      <Button variant="stop">Stop</Button>
                      <Button variant="danger">Danger</Button>
                      <Tooltip content="Additional quantitative detail">
                        <Button variant="ghost">With tooltip</Button>
                      </Tooltip>
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      <Badge tone="neutral">Neutral</Badge>
                      <StageBadge stage="paper" />
                      <VerdictBadge verdict="validated" />
                      <SeverityBadge severity="P1" />
                      <HindsightBadge />
                    </div>
                    <Select
                      label="Validation mode"
                      value="combined"
                      onValueChange={() => {}}
                      options={[
                        { value: "single", label: "Single" },
                        { value: "combined", label: "Combined" },
                      ]}
                    />
                    <Switch label="Drawdown ladder" checked onCheckedChange={() => {}} />
                    <Tabs defaultValue="overview">
                      <TabsList aria-label="Tearsheet views">
                        <TabsTrigger value="overview">Overview</TabsTrigger>
                        <TabsTrigger value="diagnostics">Diagnostics</TabsTrigger>
                      </TabsList>
                      <TabsContent value="overview">Overview panel</TabsContent>
                      <TabsContent value="diagnostics">Diagnostics panel</TabsContent>
                    </Tabs>
                    <DataTable
                      caption="Strategy deployments"
                      data={[
                        { id: "1", strategy: "Multi-Asset Trend Core", sharpe: 1.18 },
                        { id: "2", strategy: "Sector Momentum", sharpe: 0.94 },
                      ]}
                      columns={SAMPLE_COLUMNS}
                      csvFilename="deployments"
                    />
                    <LifecycleStepper
                      steps={[
                        { id: "draft", label: "Draft", status: "done" },
                        { id: "prereg", label: "Pre-registration", status: "current" },
                        { id: "holdout", label: "Holdout", status: "blocked" },
                      ]}
                      onSelect={() => {}}
                      ariaLabel="Test steps"
                    />
                    <SignalChecks
                      checks={[
                        { key: "test", state: "clear", label: "Passed its test" },
                        { key: "holdout", state: "stop", label: "Run the one-time holdout first." },
                      ]}
                    />
                    <LoadingState message="Loading desk telemetry…" />
                    <EmptyState title="No risk events" description="No limit breaches recorded in the last 30 days." />
                    <ErrorState message="Could not load snapshot." onRetry={() => {}} />
                    <InlineAlert tone="info" title="Research note">
                      Holdout can only be consumed once per version.
                    </InlineAlert>
                  </CardContent>
                </Card>
              </main>
            </ToastProvider>
          </TooltipProvider>
        </PreferencesProvider>,
      );

      expect(await screen.findByText("Limits saved")).toBeInTheDocument();
      const results = await axe(container);
      expect(results).toHaveNoViolations();
    });

    it(`Open Dialog passes axe in ${theme} mode`, async () => {
      window.localStorage.setItem(QUANT_THEME_KEY, theme);
      render(
        <PreferencesProvider>
          <Dialog
            open
            onOpenChange={() => {}}
            title="Edit risk thresholds"
            description="Applies to the next trading cycle."
            footer={<Button variant="primary">Save</Button>}
          >
            <p>Trailing stop: 10%</p>
          </Dialog>
        </PreferencesProvider>,
      );

      expect(screen.getByRole("dialog", { name: "Edit risk thresholds" })).toBeInTheDocument();
      const results = await axe(document.body);
      expect(results).toHaveNoViolations();
    });

    it(`Open ConfirmDialog passes axe in ${theme} mode`, async () => {
      window.localStorage.setItem(QUANT_THEME_KEY, theme);
      render(
        <PreferencesProvider>
          <ConfirmDialog
            open
            onOpenChange={() => {}}
            title="Engage kill switch?"
            body="Halts all new paper orders immediately."
            confirmLabel="Engage"
            onConfirm={() => {}}
          />
        </PreferencesProvider>,
      );

      expect(screen.getByRole("dialog", { name: "Engage kill switch?" })).toBeInTheDocument();
      const results = await axe(document.body);
      expect(results).toHaveNoViolations();
    });

    it(`Open Drawer passes axe in ${theme} mode`, async () => {
      window.localStorage.setItem(QUANT_THEME_KEY, theme);
      render(
        <PreferencesProvider>
          <Drawer
            open
            onOpenChange={() => {}}
            title="Deployment inspector"
            description="Review active limits and risk budgets."
            footer={<Button variant="outline">Close</Button>}
          >
            <p>Allocated capital: $25,000</p>
          </Drawer>
        </PreferencesProvider>,
      );

      expect(screen.getByRole("dialog", { name: "Deployment inspector" })).toBeInTheDocument();
      const results = await axe(document.body);
      expect(results).toHaveNoViolations();
    });

    it(`PaperPage, RiskPage, DataPage, and AlertsPage pass axe in ${theme} mode`, async () => {
      window.localStorage.setItem(QUANT_THEME_KEY, theme);
      window.localStorage.setItem("rj_access_token", makeJwt());

      vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
        const url = String(input);
        if (url.endsWith("/auth/me")) return jsonResponse(makeAdminUser());
        if (url.endsWith("/quant/overview")) return jsonResponse(makeOverview());
        if (url.endsWith("/quant/nav")) return jsonResponse(makeNavOut());
        if (url.endsWith("/quant/exposure")) return jsonResponse(makeExposureOut());
        if (url.endsWith("/quant/orders")) return jsonResponse(makeOrdersOut());
        if (url.endsWith("/quant/fills")) return jsonResponse(makeFillsOut());
        if (url.endsWith("/quant/limits")) return jsonResponse(makeGlobalLimits());
        if (url.endsWith("/quant/portfolio-limits")) return jsonResponse(makePortfolioLimitsOut());
        if (url.endsWith("/quant/budgets")) return jsonResponse(makeBudgetsOut());
        if (url.includes("/quant/risk-events")) return jsonResponse(makeRiskEventsOut());
        if (url.endsWith("/quant/data/health")) return jsonResponse(makeDataHealthOut());
        if (url.endsWith("/quant/catalog")) return jsonResponse(makeCatalog());
        if (url.includes("/quant/tickers/search")) {
          return jsonResponse({
            query: "SPY",
            template: null,
            as_of: "2026-12-18",
            results: [makeTicker()],
          });
        }
        if (url.includes("/quant/alerts")) return jsonResponse(makeAlertsOut());
        return jsonResponse({}, 404);
      });

      const paper = render(
        <PreferencesProvider>
          <QueryClientProvider client={createQuantQueryClient()}>
            <ToastProvider>
              <AuthProvider>
                <AccessGate>
                  <MemoryRouter initialEntries={["/paper"]}>
                    <main>
                      <PaperPage />
                    </main>
                  </MemoryRouter>
                </AccessGate>
              </AuthProvider>
            </ToastProvider>
          </QueryClientProvider>
        </PreferencesProvider>,
      );
      expect(await screen.findByRole("heading", { level: 1, name: "Paper book" })).toBeInTheDocument();
      expect(await axe(paper.container)).toHaveNoViolations();
      paper.unmount();

      const risk = render(
        <PreferencesProvider>
          <QueryClientProvider client={createQuantQueryClient()}>
            <ToastProvider>
              <AuthProvider>
                <StepUpProvider>
                  <AccessGate>
                    <MemoryRouter initialEntries={["/risk"]}>
                      <main>
                        <RiskPage />
                      </main>
                    </MemoryRouter>
                  </AccessGate>
                </StepUpProvider>
              </AuthProvider>
            </ToastProvider>
          </QueryClientProvider>
        </PreferencesProvider>,
      );
      expect(await screen.findByRole("heading", { level: 1, name: "Limits" })).toBeInTheDocument();
      expect(await axe(risk.container)).toHaveNoViolations();
      risk.unmount();

      const data = render(
        <PreferencesProvider>
          <QueryClientProvider client={createQuantQueryClient()}>
            <ToastProvider>
              <AuthProvider>
                <AccessGate>
                  <MemoryRouter initialEntries={["/data?q=SPY"]}>
                    <main>
                      <DataPage />
                    </main>
                  </MemoryRouter>
                </AccessGate>
              </AuthProvider>
            </ToastProvider>
          </QueryClientProvider>
        </PreferencesProvider>,
      );
      expect(await screen.findByRole("heading", { level: 1, name: "Data" })).toBeInTheDocument();
      expect(await axe(data.container)).toHaveNoViolations();
      data.unmount();

      const alerts = render(
        <PreferencesProvider>
          <QueryClientProvider client={createQuantQueryClient()}>
            <ToastProvider>
              <AuthProvider>
                <AccessGate>
                  <MemoryRouter initialEntries={["/alerts"]}>
                    <main>
                      <AlertsPage />
                    </main>
                  </MemoryRouter>
                </AccessGate>
              </AuthProvider>
            </ToastProvider>
          </QueryClientProvider>
        </PreferencesProvider>,
      );
      expect(await screen.findByRole("heading", { level: 1, name: "Alerts" })).toBeInTheDocument();
      expect(await axe(alerts.container)).toHaveNoViolations();
      alerts.unmount();
    });

    it(`AppShell masthead, StepTrack and open CommandPalette combobox pass axe in ${theme} mode`, async () => {
      window.localStorage.setItem(QUANT_THEME_KEY, theme);
      window.localStorage.setItem("rj_access_token", makeJwt());
      const overview = makeOverview({ open_alerts: 2, open_p1_alerts: 1 });

      vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
        const url = String(input);
        if (url.endsWith("/auth/me")) return jsonResponse(makeAdminUser());
        if (url.endsWith("/quant/overview")) return jsonResponse(overview);
        if (url.includes("/quant/backtests?limit=")) return jsonResponse({ runs: [] });
        return jsonResponse({}, 404);
      });

      const qc = createQuantQueryClient();
      qc.setQueryData(quantKeys.overview(), overview);

      render(
        <PreferencesProvider>
          <QueryClientProvider client={qc}>
            <TooltipProvider>
              <ToastProvider>
                <AuthProvider>
                  <StepUpProvider>
                    <JobTrackerProvider>
                      <MemoryRouter initialEntries={["/risk?returnTo=%2Fdeployments%2Fdep-1%3Fstep%3Dlimits"]}>
                        <AppShell>
                          <h1>Masthead</h1>
                          <ReturnToBanner contextHint="save account-wide limits below, then return" />
                          <PairedViewSwitch
                            ariaLabel="Sample paired views"
                            items={[
                              { to: "/backtests", label: "Runs & Queue", active: true, badge: 3 },
                              { to: "/compare", label: "Compare Runs", active: false },
                            ]}
                          />
                          <StepTrack
                            line={lineFromSummary(makeDeploymentSummary())}
                            notes={{
                              config: "Version 2",
                              prereg: "Locked",
                              research: "Passed",
                              limits: "$25,000",
                              lifecycle: "On paper",
                            }}
                            active="research"
                            onSelect={() => {}}
                          />
                        </AppShell>
                        <CommandPalette open onOpenChange={() => {}} />
                      </MemoryRouter>
                    </JobTrackerProvider>
                  </StepUpProvider>
                </AuthProvider>
              </ToastProvider>
            </TooltipProvider>
          </QueryClientProvider>
        </PreferencesProvider>,
      );

      expect(await screen.findByRole("dialog", { name: "Quick jump" })).toBeInTheDocument();
      expect(await axe(document.body)).toHaveNoViolations();
    });
  }
});
