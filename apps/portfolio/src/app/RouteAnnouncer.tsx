import { announcement } from "./announcer";

/** Says what a screen reader cannot see, such as that the page changed. */
export function RouteAnnouncer() {
  return (
    <p className="sr-only" id="route-announcer" role="status" aria-live="polite" aria-atomic="true">
      {announcement.useValue()}
    </p>
  );
}
