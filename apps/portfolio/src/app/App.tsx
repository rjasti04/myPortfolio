import type { ComponentType } from "react";
import { Deferred } from "@/components/Deferred";
import { Section } from "@/components/Section";
import type { SectionId } from "@/content/sections";
import { lazyPart } from "@/lib/lazy-part";
import { BottomNav } from "./BottomNav";
import { Header } from "./Header";
import { RouteAnnouncer } from "./RouteAnnouncer";

const AccountDialog = lazyPart(() => import("@/features/account/AccountDialog"));
const AfterLoad = lazyPart(() => import("./AfterLoad"));
const ChatWidget = lazyPart(() => import("@/features/chat/ChatWidget"));
const KeyboardOverlay = lazyPart(() => import("./KeyboardOverlay"));
const ResumeDialog = lazyPart(() => import("./ResumeDialog"));
const Toasts = lazyPart(() => import("./Toasts"));

/** Reading order with JavaScript off. The navigation puts AI before Contact. */
const VIEWS: [SectionId, ComponentType][] = [
  ["home", lazyPart(() => import("@/sections/home/HomeSection"))],
  ["about", lazyPart(() => import("@/sections/about/AboutSection"))],
  ["resume", lazyPart(() => import("@/sections/experience/ExperienceSection"))],
  ["hobbies", lazyPart(() => import("@/sections/hobbies/HobbiesSection"))],
  ["apps", lazyPart(() => import("@/sections/apps/AppsSection"))],
  ["activity", lazyPart(() => import("@/sections/activity/ActivitySection"))],
  ["contact", lazyPart(() => import("@/sections/contact/ContactSection"))],
  ["ai", lazyPart(() => import("@/sections/ai/AiSection"))],
];

/** What is left of a section that broke. Everything else on the page still works. */
const BROKEN = <p role="alert">Something went wrong here. Reload the page to try again.</p>;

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
        <Deferred name="toasts">
          <Toasts />
        </Deferred>
      </div>
      <RouteAnnouncer />
      <Deferred name="resumePdf">
        <ResumeDialog />
      </Deferred>
      <div className="layout">
        <Header />
        <BottomNav />
        <main id="main-content">
          {VIEWS.map(([id, View]) => (
            <Section key={id} id={id}>
              <Deferred name={id} onError={BROKEN}>
                <View />
              </Deferred>
            </Section>
          ))}
        </main>
        <Deferred name="chat">
          <ChatWidget />
        </Deferred>
      </div>
      <Deferred name="accountDialog">
        <AccountDialog />
      </Deferred>
      <Deferred name="shortcuts">
        <KeyboardOverlay />
      </Deferred>
      <Deferred name="afterLoad">
        <AfterLoad />
      </Deferred>
    </>
  );
}
