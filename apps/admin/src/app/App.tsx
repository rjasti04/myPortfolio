import { Suspense } from "react";
import { BrowserRouter, Navigate, Route, Routes, useLocation } from "react-router-dom";
import { movedTo, tabPath } from "@/domain/addresses";
import { allowedTabs, firstTab, TABS, type Tab } from "@/domain/permissions";
import { Loading } from "@/ui/States";
import { ErrorBoundary } from "./ErrorBoundary";
import { Notices } from "./notices";
import { Questions } from "./questions";
import { SessionGate, useSession } from "./session";
import { Shell } from "./Shell";
import { TAB_PAGES } from "./tabs";
import { WindowProvider } from "./window";

export function App() {
  return (
    <BrowserRouter basename={import.meta.env.BASE_URL}>
      <SessionGate>
        <WindowProvider>
          <Questions>
            <Notices>
              <Shell>
                <Pages />
              </Shell>
            </Notices>
          </Questions>
        </WindowProvider>
      </SessionGate>
    </BrowserRouter>
  );
}

/** The old page's addresses lead to their tab (R12); anything else to the first one allowed. */
function Pages() {
  const location = useLocation();
  const address = movedTo(location);
  if (address) return <Navigate to={address} replace />;
  return (
    <Routes>
      {TABS.map((tab) => (
        <Route key={tab} path={tabPath(tab)} element={<TabPage tab={tab} />} />
      ))}
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}

/** A tab this account may not open goes to the first one it may (R11, R12): it is never requested. */
function TabPage({ tab }: { tab: Tab }) {
  const { user } = useSession();
  if (!allowedTabs(user).includes(tab)) return <Navigate to={tabPath(firstTab(user))} replace />;
  const Page = TAB_PAGES[tab];
  return (
    <ErrorBoundary key={tab}>
      <Suspense
        fallback={
          <div className="card p-5">
            <Loading />
          </div>
        }
      >
        <Page />
      </Suspense>
    </ErrorBoundary>
  );
}
