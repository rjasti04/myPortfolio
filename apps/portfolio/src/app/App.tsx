import { type ComponentType, lazy, type ReactNode, Suspense } from "react";
import { Section } from "@/components/Section";
import type { SectionId } from "@/content/sections";
import { HomeSection } from "@/sections/home/HomeSection";
import { Header } from "./Header";
import { RouteAnnouncer } from "./RouteAnnouncer";

const AfterLoad = lazy(() => import("./AfterLoad"));
const ChatWidget = lazy(() => import("@/features/chat/ChatWidget"));
const KeyboardOverlay = lazy(() => import("./KeyboardOverlay"));
const ResumeDialog = lazy(() => import("./ResumeDialog"));
const Toasts = lazy(() => import("./Toasts"));

/** Reading order with JavaScript off. The navigation puts AI before Contact. */
const VIEWS: [SectionId, ComponentType][] = [
  ["home", HomeSection],
  ["about", lazy(() => import("@/sections/about/AboutSection"))],
  ["resume", lazy(() => import("@/sections/experience/ExperienceSection"))],
  ["hobbies", lazy(() => import("@/sections/hobbies/HobbiesSection"))],
  ["apps", lazy(() => import("@/sections/apps/AppsSection"))],
  ["activity", lazy(() => import("@/sections/activity/ActivitySection"))],
  ["contact", lazy(() => import("@/sections/contact/ContactSection"))],
  ["ai", lazy(() => import("@/sections/ai/AiSection"))],
];

/** A part whose code loads after the page shows. Its markup is prerendered, so nothing is missing meanwhile. */
const Deferred = ({ children }: { children: ReactNode }) => <Suspense fallback={null}>{children}</Suspense>;

/**
 * Dialogs and toasts stay outside `.layout`: it is a stacking context, and
 * nothing inside it can rise above a page-level overlay.
 *
 * This component holds no state on purpose. Re-rendering it before a deferred
 * part has loaded would make React throw that part's prerendered markup away.
 */
export function App() {
  return (
    <>
      <div className="site-backdrop" aria-hidden="true" />
      <div className="toast-container js-only" id="toast-container" aria-live="polite" aria-atomic="false">
        <Deferred>
          <Toasts />
        </Deferred>
      </div>
      <RouteAnnouncer />
      <Deferred>
        <ResumeDialog />
      </Deferred>
      <div className="layout">
        <Header />
        <main id="main-content">
          {VIEWS.map(([id, View]) => (
            <Section key={id} id={id}>
              <Deferred>
                <View />
              </Deferred>
            </Section>
          ))}
        </main>
        <Deferred>
          <ChatWidget />
        </Deferred>
      </div>
      <Deferred>
        <KeyboardOverlay />
      </Deferred>
      <Deferred>
        <AfterLoad />
      </Deferred>
    </>
  );
}
