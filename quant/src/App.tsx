import { lazy, Suspense, useState } from "react";
import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";
import { QueryClientProvider } from "@tanstack/react-query";
import { JobTrackerProvider } from "@/api/JobTrackerContext";
import { createQuantQueryClient } from "@/api/queries";
import { AuthProvider } from "@/auth/AuthContext";
import { StepUpProvider } from "@/auth/StepUpContext";
import { LoadingState } from "@/components/ui/States";
import { ToastProvider } from "@/components/ui/Toast";
import { PreferencesProvider } from "@/lib/theme";
import { AccessGate } from "@/pages/LoginPage";

const AppShell = lazy(() => import("@/layout/AppShell").then((m) => ({ default: m.AppShell })));
const OverviewPage = lazy(() =>
  import("@/pages/OverviewPage").then((m) => ({ default: m.OverviewPage }))
);
const DeploymentsPage = lazy(() =>
  import("@/pages/DeploymentsPage").then((m) => ({ default: m.DeploymentsPage }))
);
const DeploymentWorkspacePage = lazy(() =>
  import("@/pages/DeploymentWorkspacePage").then((m) => ({
    default: m.DeploymentWorkspacePage,
  }))
);
const NewDeploymentPage = lazy(() =>
  import("@/pages/NewDeploymentPage").then((m) => ({ default: m.NewDeploymentPage }))
);
const BacktestsPage = lazy(() =>
  import("@/pages/BacktestsPage").then((m) => ({ default: m.BacktestsPage }))
);
const ValidationPage = lazy(() =>
  import("@/pages/ValidationPage").then((m) => ({ default: m.ValidationPage }))
);
const ComparePage = lazy(() =>
  import("@/pages/ComparePage").then((m) => ({ default: m.ComparePage }))
);
const PaperPage = lazy(() =>
  import("@/pages/PaperPage").then((m) => ({ default: m.PaperPage }))
);
const RiskPage = lazy(() =>
  import("@/pages/RiskPage").then((m) => ({ default: m.RiskPage }))
);
const DataPage = lazy(() =>
  import("@/pages/DataPage").then((m) => ({ default: m.DataPage }))
);
const AlertsPage = lazy(() =>
  import("@/pages/AlertsPage").then((m) => ({ default: m.AlertsPage }))
);

export function QuantRoutes() {
  return (
    <AccessGate>
      <Suspense fallback={<LoadingState message="Loading workspace…" />}>
        <AppShell>
          <Suspense fallback={<LoadingState message="Loading view…" />}>
            <Routes>
              <Route path="/" element={<OverviewPage />} />
              <Route path="/deployments" element={<DeploymentsPage />} />
              <Route path="/deployments/:id" element={<DeploymentWorkspacePage />} />
              <Route path="/new" element={<NewDeploymentPage />} />
              <Route path="/backtests" element={<BacktestsPage />} />
              <Route path="/validation" element={<ValidationPage />} />
              <Route path="/validation/:runId" element={<ValidationPage />} />
              <Route path="/compare" element={<ComparePage />} />
              <Route path="/paper" element={<PaperPage />} />
              <Route path="/risk" element={<RiskPage />} />
              <Route path="/data" element={<DataPage />} />
              <Route path="/alerts" element={<AlertsPage />} />
              <Route path="*" element={<Navigate to="/" replace />} />
            </Routes>
          </Suspense>
        </AppShell>
      </Suspense>
    </AccessGate>
  );
}

export function App({ basename = "/quant" }: { basename?: string }) {
  const [queryClient] = useState(createQuantQueryClient);

  return (
    <PreferencesProvider>
      <QueryClientProvider client={queryClient}>
        <ToastProvider>
          <AuthProvider>
            <StepUpProvider>
              <JobTrackerProvider>
                <BrowserRouter basename={basename}>
                  <QuantRoutes />
                </BrowserRouter>
              </JobTrackerProvider>
            </StepUpProvider>
          </AuthProvider>
        </ToastProvider>
      </QueryClientProvider>
    </PreferencesProvider>
  );
}
