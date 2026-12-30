/** Keeps this page for the next visit without a network (R18). The worker is `src/worker/shelf-sw.js`. */
export function keepForOffline(path: string): void {
  const connection = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection;
  if (!import.meta.env.PROD || !("serviceWorker" in navigator) || connection?.saveData) return;
  const register = () => {
    // A private window or a blocked worker: the page works, only not offline.
    navigator.serviceWorker.register("/shelf-sw.js", { scope: path }).catch(() => {});
  };
  if (document.readyState === "complete") register();
  else window.addEventListener("load", register, { once: true });
}
