/**
 * What the owner's Activity page is made of: visits, and what happens in them.
 * It is anonymous. Everything works the same where it is blocked.
 */
import { apiReady, apiUrl } from "@shared/api-client/base.ts";
import { pageHash, withoutQueries } from "@/lib/private";
import { sendEventsTo } from "@/lib/track";
import { clearQueue, flush, flushOnLeave, recordEvent, restoreQueue } from "./events";
import { currentVisit, keepVisit, visitFetch } from "./visit";

const HEARTBEAT_MS = 60_000;
const FIRST_HEARTBEAT_MS = 1000;
/** Without it a "live" dashboard would stay silent until ten events had gathered. */
const FLUSH_MS = 2000;
/** Returning to a tab can show and hide it in quick succession. */
const REVIVE_MS = 250;
const SCROLL_MS = 500;
const SCROLL_DEPTHS = [25, 50, 75, 90, 100];

let starting: Promise<void> | null = null;
let firstBeat: number | undefined;
let beats: number | undefined;

/** Begins a visit unless there is one. It never rejects: the chat works without. */
export function ensureVisit(): Promise<void> {
  if (currentVisit()) return Promise.resolve();
  starting ??= beginVisit().finally(() => {
    starting = null;
  });
  return starting;
}

async function beginVisit(): Promise<void> {
  try {
    await apiReady();
    const response = await fetch(apiUrl("/sessions"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ user_agent: navigator.userAgent.slice(0, 500) || null, device_type: deviceType() }),
    });
    if (!response.ok) return;
    const { session_id, session_token } = (await response.json()) as { session_id: string; session_token: string };
    keepVisit({ id: session_id, token: session_token, startedAt: Date.now() });
    startHeartbeats();
    recordEvent("page_view", { referrer: referrer() });
  } catch (error) {
    console.warn("Analytics: could not start a visit (blocked or offline).", error);
  }
}

/** Another page of this site is named in full by the browser, query string included. */
const referrer = () => withoutQueries(document.referrer);

function deviceType(): "tablet" | "mobile" | "desktop" {
  const agent = navigator.userAgent;
  if (/(tablet|ipad|playbook|silk)|(android(?!.*mobi))/i.test(agent)) return "tablet";
  const isPhone = /Mobile|iP(hone|od)|Android|BlackBerry|IEMobile|Kindle|(hpw|web)OS|Opera M(obi|ini)/.test(agent);
  return isPhone ? "mobile" : "desktop";
}

/** Tells the server the visit goes on. One it no longer knows is replaced. */
async function heartbeat(): Promise<void> {
  const visit = currentVisit();
  if (!visit) return;
  try {
    const { status } = await visitFetch(`/sessions/${visit.id}/heartbeat`, { method: "PATCH" });
    // Two can be under way for the same lost visit. The first to hear replaces it.
    if (status !== 404 || currentVisit()?.id !== visit.id) return;
    console.warn("Analytics: the visit has expired. Starting another.");
    clearQueue();
    keepVisit(null);
    await ensureVisit();
  } catch (error) {
    console.warn("Analytics: heartbeat failed (blocked or offline).", error);
  }
}

function stopHeartbeats(): void {
  window.clearTimeout(firstBeat);
  window.clearInterval(beats);
}

/** From the start of the visit, or of the page that takes it up again. */
function startHeartbeats(): void {
  stopHeartbeats();
  firstBeat = window.setTimeout(heartbeat, FIRST_HEARTBEAT_MS);
  beats = window.setInterval(heartbeat, HEARTBEAT_MS);
}

function endVisit(): void {
  flushOnLeave("unload");
  const visit = currentVisit();
  if (!visit) return;
  visitFetch(`/sessions/${visit.id}/end`, {
    method: "PATCH",
    body: JSON.stringify({ end_reason: "tab_closed_or_hidden" }),
    keepalive: true,
  }).catch((error) => console.warn("Analytics: could not end the visit.", error));
}

function onClick({ target }: MouseEvent): void {
  const control = target instanceof Element && target.closest<HTMLElement>("a, button, [data-track]");
  if (!control) return;
  recordEvent("click", {
    tag: control.tagName,
    tracked: Boolean(control.dataset.track),
    element_id_present: Boolean(control.id),
    link_origin: control instanceof HTMLAnchorElement && control.href ? control.origin : undefined,
  });
}

const onHashChange = () => recordEvent("page_view", { hash: pageHash() });

/** Reports each depth once a page load. */
function watchScrollDepth(): () => void {
  const reached = new Set<number>();
  let timer: number | undefined;
  const measure = () => {
    timer = undefined;
    const { scrollHeight, clientHeight, scrollTop } = document.documentElement;
    const range = scrollHeight - clientHeight;
    if (range <= 0) return;
    for (const percent of SCROLL_DEPTHS) {
      if ((scrollTop / range) * 100 < percent || reached.has(percent)) continue;
      reached.add(percent);
      recordEvent("scroll_depth", { percent });
    }
  };
  const onScroll = () => {
    timer ??= window.setTimeout(measure, SCROLL_MS);
  };
  window.addEventListener("scroll", onScroll, { passive: true });
  return () => {
    window.removeEventListener("scroll", onScroll);
    window.clearTimeout(timer);
  };
}

export function startAnalytics(): () => void {
  let reviving: number | undefined;
  const onVisibility = () => {
    if (document.visibilityState === "hidden") flushOnLeave("hidden");
    else {
      window.clearTimeout(reviving);
      reviving = window.setTimeout(heartbeat, REVIVE_MS);
    }
  };

  const isReload = currentVisit() !== null;
  restoreQueue();
  if (isReload) {
    startHeartbeats();
    recordEvent("page_view", { referrer: referrer(), is_reload: true });
  } else {
    void ensureVisit();
  }
  sendEventsTo(recordEvent);

  const flushes = window.setInterval(() => void flush("timer"), FLUSH_MS);
  document.addEventListener("visibilitychange", onVisibility);
  window.addEventListener("pagehide", endVisit);
  document.addEventListener("click", onClick);
  window.addEventListener("hashchange", onHashChange);
  const stopScroll = watchScrollDepth();
  return () => {
    stopHeartbeats();
    window.clearTimeout(reviving);
    window.clearInterval(flushes);
    document.removeEventListener("visibilitychange", onVisibility);
    window.removeEventListener("pagehide", endVisit);
    document.removeEventListener("click", onClick);
    window.removeEventListener("hashchange", onHashChange);
    stopScroll();
  };
}
