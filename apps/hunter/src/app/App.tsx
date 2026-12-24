import { lazy, type ReactNode, Suspense } from "react";
import { BrowserRouter, Navigate, Route, Routes, useLocation } from "react-router-dom";
import { ButtonLink } from "@/ui/Button";
import { PageHead } from "@/ui/PageHead";
import { Loading } from "@/ui/States";
import { movedTo } from "./addresses";
import { ErrorBoundary } from "./ErrorBoundary";
import type { Inbox } from "./inbox";
import { JobsViewProvider } from "./jobs-view";
import { Notices } from "./notices";
import { Questions } from "./questions";
import { SessionGate } from "./session";
import { Shell } from "./Shell";
import { StepUps } from "./stepup";

const Today = lazy(() => import("@/pages/today/Today"));
const Jobs = lazy(() => import("@/pages/jobs/Jobs"));
const Job = lazy(() => import("@/pages/job/Job"));
const Resumes = lazy(() => import("@/pages/resumes/Resumes"));
const Insights = lazy(() => import("@/pages/insights/Insights"));
const Profile = lazy(() => import("@/pages/profile/Profile"));
const Answers = lazy(() => import("@/pages/answers/Answers"));
const Searches = lazy(() => import("@/pages/searches/Searches"));
const Email = lazy(() => import("@/pages/email/Email"));
const Vault = lazy(() => import("@/pages/vault/Vault"));

export function App({ inbox }: { inbox: Inbox }) {
  return (
    <BrowserRouter basename={import.meta.env.BASE_URL}>
      <SessionGate onClosed={inbox.drop}>
        <JobsViewProvider>
          <Questions>
            <StepUps>
              <Notices>
                <Shell inbox={inbox}>
                  <Page>
                    <Routes>
                      <Route path="/" element={<Today />} />
                      <Route path="/jobs" element={<Jobs />} />
                      <Route path="/jobs/:id" element={<Job />} />
                      <Route path="/resumes" element={<Resumes />} />
                      <Route path="/insights" element={<Insights />} />
                      <Route path="/profile" element={<Profile />} />
                      <Route path="/answers" element={<Answers />} />
                      <Route path="/searches" element={<Searches />} />
                      <Route path="/email" element={<Email />} />
                      <Route path="/vault" element={<Vault />} />
                      <Route path="*" element={<Nowhere />} />
                    </Routes>
                  </Page>
                </Shell>
              </Notices>
            </StepUps>
          </Questions>
        </JobsViewProvider>
      </SessionGate>
    </BrowserRouter>
  );
}

function Page({ children }: { children: ReactNode }) {
  const location = useLocation();
  const address = movedTo(location);
  if (address) return <Navigate to={address} replace />;
  return (
    <ErrorBoundary key={location.pathname}>
      <Suspense fallback={<Loading />}>{children}</Suspense>
    </ErrorBoundary>
  );
}

function Nowhere() {
  return (
    <>
      <PageHead name="Not found" title="There is no such page" />
      <p className="mt-2 mb-5 text-soft">The address may be old, or have a typing mistake in it.</p>
      <ButtonLink to="/" look="primary">
        Go to Today
      </ButtonLink>
    </>
  );
}
