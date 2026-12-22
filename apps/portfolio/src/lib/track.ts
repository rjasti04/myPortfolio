/** What the server records about a visit (server/schemas/event.py). */
export type EventType =
  | "page_view"
  | "click"
  | "scroll_depth"
  | "terminal_command"
  | "theme_change"
  | "copy_email"
  | "copy_phone"
  | "contact_submission"
  | "contact_prompt"
  | "client_error";

export type Track = (type: EventType, data?: Record<string, unknown>) => void;

const early: Parameters<Track>[] = [];
let send: Track = (...event) => void early.push(event);

/** Tells the owner's statistics that something happened. Any part may call it, at any time. */
export const trackEvent: Track = (...event) => send(...event);

/** The code that sends events loads after the page shows. It gets what happened before that, too. */
export function sendEventsTo(next: Track): void {
  send = next;
  for (const event of early.splice(0)) next(...event);
}
