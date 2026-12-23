import { Icon } from "@/components/Icon";
import { updateOffer } from "@/lib/updates";
import { reloadPage } from "./reload";

const CHECK_EVERY_MS = 30 * 60 * 1000;

let registration: ServiceWorkerRegistration | undefined;

const isControlled = () => navigator.serviceWorker.controller !== null;

/** Offers every newer worker once it is installed. The first one ever has no older one to replace. */
function watchForUpdates(found: ServiceWorkerRegistration): void {
  registration = found;
  if (found.waiting && isControlled()) updateOffer.set(true);
  found.addEventListener("updatefound", () => {
    const worker = found.installing;
    worker?.addEventListener("statechange", () => {
      if (worker.state === "installed" && isControlled()) updateOffer.set(true);
    });
  });
}

/** Registers the worker once the page has loaded, and looks for a newer one while the page stays open. */
export function startServiceWorker(): (() => void) | undefined {
  // Not there on a page that is not served over HTTPS. The dev server has no worker.
  if (!("serviceWorker" in navigator) || !import.meta.env.PROD) return;
  const register = () => void navigator.serviceWorker.register("/sw.js").catch(console.error);
  if (document.readyState === "complete") register();
  else window.addEventListener("load", register, { once: true });
  void navigator.serviceWorker.ready.then(watchForUpdates);

  let lastCheck = Date.now();
  const check = () => {
    lastCheck = Date.now();
    registration?.update().catch(console.warn);
  };
  const timer = window.setInterval(() => !document.hidden && check(), CHECK_EVERY_MS);
  // A visitor who comes back gets the new version at once, but not a request for every glance.
  const onVisibility = () => {
    if (!document.hidden && Date.now() - lastCheck >= CHECK_EVERY_MS) check();
  };
  document.addEventListener("visibilitychange", onVisibility);
  return () => {
    window.removeEventListener("load", register);
    window.clearInterval(timer);
    document.removeEventListener("visibilitychange", onVisibility);
  };
}

/** Lets the waiting worker take over first: until it does, a reload shows the old build again. */
function update(): void {
  const waiting = registration?.waiting;
  if (!waiting) return reloadPage();
  navigator.serviceWorker.addEventListener("controllerchange", reloadPage, { once: true });
  waiting.postMessage({ type: "SKIP_WAITING" });
}

export function UpdateBanner() {
  const isOffered = updateOffer.useValue();
  if (!isOffered) return null;
  return (
    <div className="update-banner" role="alert">
      <span>
        <Icon name="info-circle" /> A new version is available!
      </span>
      <button type="button" className="update-refresh-btn" onClick={update}>
        <Icon name="sync-alt" /> Refresh
      </button>
      <button
        type="button"
        className="update-dismiss-btn"
        aria-label="Dismiss update notice"
        onClick={() => updateOffer.set(false)}
      >
        <Icon name="times" />
      </button>
    </div>
  );
}
