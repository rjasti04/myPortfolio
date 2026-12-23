import type { NewLink } from "@/api/types";
import { linkFromMessage, sharedLink, withoutShare } from "@/domain/share";
import type { Closed } from "./Gate";

export type Shared = NewLink | "nothing";

/**
 * Links that arrive on their own: in the address, from the share target and the
 * extension, or as a message from the bookmarklet. They wait until somebody is let in.
 */
export interface Inbox {
  /** Hands over what waits, and what comes next. Returns how to stop. */
  open: (receive: (link: Shared) => void) => () => void;
  /**
   * Nobody is let in: what waits is forgotten. A link in the address stays there for a
   * log-in, but not once an account was refused: it is not for whoever comes next.
   */
  drop: (is: Closed) => void;
}

export function createInbox(page: Window): Inbox & { close: () => void } {
  const waiting: Shared[] = [];
  const seen = new Set<string>();
  let receive: ((link: Shared) => void) | null = null;

  const add = (link: Shared) => (receive ? receive(link) : void waiting.push(link));

  const onMessage = (event: MessageEvent<unknown>) => {
    const link = linkFromMessage(event, page.opener);
    if (!link) return;
    // The bookmarklet repeats itself until it is answered.
    (event.source as Window).postMessage({ type: "hunter-ack" }, event.origin);
    if (seen.has(link.url)) return;
    seen.add(link.url);
    add(link);
  };
  page.addEventListener("message", onMessage);

  /** The link in the address, which is no longer there afterwards. */
  const takeAddress = (): Shared | null => {
    const link = sharedLink(page.location.search);
    if (link) page.history.replaceState(page.history.state, "", withoutShare(page.location));
    return link;
  };

  return {
    open(handler) {
      receive = handler;
      waiting.splice(0).forEach(handler);
      const link = takeAddress();
      if (link) handler(link);
      return () => {
        receive = null;
      };
    },
    drop(is) {
      waiting.length = 0;
      if (is === "denied") takeAddress();
    },
    close: () => page.removeEventListener("message", onMessage),
  };
}
