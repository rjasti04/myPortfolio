import { useEffect, useState, useSyncExternalStore } from "react";
import { Icon } from "@/components/Icon";
import { startAnalytics } from "@/features/analytics/tracker";
import { CommandPalette } from "@/features/terminal/CommandPalette";
import { useIsHydrated } from "@/lib/hydrated";
import { matches, useMedia } from "@/lib/media";
import { readStorage, writeStorage } from "@/lib/storage";
import { onHorizontalSwipe } from "@/lib/swipe";
import { ConfirmDialog } from "./ConfirmDialog";
import { reportProblem } from "./errors";
import { startPointerEffects } from "./pointer-effects";
import { PullToRefresh } from "./PullToRefresh";
import { startReveals } from "./reveals";
import { navigateBy, useView } from "./route";
import { startShortcuts } from "./shortcuts";
import { showToast } from "./toasts";
import { startServiceWorker, UpdateBanner } from "./UpdateBanner";

/** A download fires no event a page can see, so the click is what gets an answer. */
function announceDownloads(): () => void {
  const onClick = ({ target }: MouseEvent) => {
    if (target instanceof Element && target.closest("#resume-pdf-download, #home-resume-download")) {
      showToast("Downloading the resume…", "success");
    }
  };
  document.addEventListener("click", onClick);
  return () => document.removeEventListener("click", onClick);
}

type Stop = (() => void) | undefined;

const FEATURES: Record<string, () => Stop> = {
  analytics: startAnalytics,
  shortcuts: startShortcuts,
  reveals: startReveals,
  pointerEffects: startPointerEffects,
  downloads: announceDownloads,
  serviceWorker: startServiceWorker,
};

/** One that cannot start is reported, and costs the page nothing else. */
function startFeatures(): () => void {
  const stops = Object.entries(FEATURES).map(([name, start]): Stop => {
    try {
      return start();
    } catch (error) {
      reportProblem(error, "init", name);
    }
  });
  return () => stops.forEach((stop) => stop?.());
}

/** What the page can be read without: gestures, shortcuts and the controls that float over it. */
export default function AfterLoad() {
  const isPhone = useMedia("phone");
  const isHydrated = useIsHydrated();
  useEffect(startFeatures, []);
  useEffect(() => (isPhone ? onHorizontalSwipe(navigateBy) : undefined), [isPhone]);
  // None of this is in the prerendered page: without JavaScript it would do nothing.
  if (!isHydrated) return null;
  return (
    <>
      <NavigationTip />
      <OfflineBanner />
      <ScrollToTop />
      <PullToRefresh />
      <UpdateBanner />
      <CommandPalette />
      <ConfirmDialog />
    </>
  );
}

const TIP_STORAGE_KEY = "rj-mobile-hint-seen";

/** Shown on a narrow screen until the visitor closes it or goes to another section. */
function NavigationTip() {
  const isCompact = useMedia("compact");
  const { navigated } = useView();
  const [isClosed, setIsClosed] = useState(false);
  const isDone = navigated || isClosed;

  useEffect(() => {
    if (isCompact && isDone) writeStorage(TIP_STORAGE_KEY, "1");
  }, [isCompact, isDone]);

  if (!isCompact || isDone || readStorage(TIP_STORAGE_KEY) === "1") return null;
  return (
    <aside className="mobile-wayfinding-hint" aria-label="Navigation tip">
      <span className="mobile-wayfinding-hint-text">Use the bar below or swipe to browse</span>
      <button
        type="button"
        className="mobile-wayfinding-hint-dismiss"
        aria-label="Dismiss navigation tip"
        onClick={() => setIsClosed(true)}
      >
        <Icon name="times" />
      </button>
    </aside>
  );
}

function watchNetwork(onChange: () => void): () => void {
  window.addEventListener("online", onChange);
  window.addEventListener("offline", onChange);
  return () => {
    window.removeEventListener("online", onChange);
    window.removeEventListener("offline", onChange);
  };
}

function OfflineBanner() {
  const isOffline = useSyncExternalStore(watchNetwork, () => !navigator.onLine);
  // The text stays while the banner slides away, then goes, so that putting it
  // back announces it again.
  const [hasText, setHasText] = useState(isOffline);
  if (isOffline && !hasText) setHasText(true);
  return (
    <div
      className={isOffline ? "offline-banner is-visible" : "offline-banner"}
      role="alert"
      onTransitionEnd={() => setHasText(isOffline)}
    >
      {hasText && (
        <>
          <Icon name="wifi" className="offline-banner__icon" /> You are offline
        </>
      )}
    </div>
  );
}

/** It comes back at a lower height than it goes, so it does not flicker around one. */
const SHOW_BELOW_PX = 500;
const HIDE_ABOVE_PX = 300;

function ScrollToTop() {
  const [isVisible, setIsVisible] = useState(false);
  useEffect(() => {
    const onScroll = () =>
      setIsVisible((was) => (was ? window.scrollY >= HIDE_ABOVE_PX : window.scrollY > SHOW_BELOW_PX));
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);
  return (
    <button
      type="button"
      id="scroll-to-top"
      className={isVisible ? "scroll-to-top js-only visible" : "scroll-to-top js-only"}
      aria-label="Scroll to top"
      onClick={() =>
        window.scrollTo({
          top: 0,
          behavior: matches("reducedMotion") ? "auto" : "smooth",
        })
      }
    >
      <Icon name="arrow-up" />
    </button>
  );
}
