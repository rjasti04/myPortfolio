import { useView, viewName } from "./route";

/** Names the new view for a screen reader, which cannot see that the page changed. */
export function RouteAnnouncer() {
  const { section, navigated } = useView();
  return (
    <p className="sr-only" id="route-announcer" role="status" aria-live="polite" aria-atomic="true">
      {navigated ? viewName(section) : null}
    </p>
  );
}
