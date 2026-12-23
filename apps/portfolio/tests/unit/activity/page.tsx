/** The API, the stream and the page around the Activity section, and what a test looks for in it. */
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, vi } from "vitest";
import type { SectionId } from "@/content/sections";
import type { VisitEvent } from "@/sections/activity/events";

const API = "http://localhost:8000";
export const VISIT = "33333333-3333-4333-8333-333333333333";
const LOG = `/sessions/${VISIT}/events`;
/** The clock stands here until a test moves it. */
export const NOW = Date.parse("2026-06-17T15:00:00Z");

type Answer = object | ((query: URLSearchParams) => Response | Promise<Response>);

/** The API, one answer for each path. One without an answer is refused. */
export let answers: Record<string, Answer>;
const request = vi.fn<typeof fetch>();
const urls = () => request.mock.calls.map(([url]) => String(url).replace(API, ""));

export const refuse = (status: number) => () => new Response("{}", { status });
export const unreachable = () => Promise.reject(new TypeError("Failed to fetch"));
/** An answer that waits until the test lets it go. */
export function held(answer: object) {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  return {
    answer: () => gate.then(() => new Response(JSON.stringify(answer))),
    release: () => act(async () => release()),
  };
}

/** The questions to a path since the last look, each as its query. */
export function askedFor(path: string): string[] {
  const found = urls().filter((url) => url.split("?")[0] === path);
  return found.map((url) => url.split("?")[1] ?? "");
}
export const forget = () => request.mockClear();

/** An event so many seconds before the clock's time. */
export const event = (secondsAgo: number, own: Partial<VisitEvent> = {}): VisitEvent => ({
  event_id: secondsAgo,
  event_type: "click",
  page_path: "/#about",
  event_data: { tag: "A" },
  created_at: new Date(NOW - secondsAgo * 1000).toISOString(),
  ...own,
});

/** What the server has of the visit: these events, and the totals that go with them. */
export function record(events: VisitEvent[], own: { total?: number; funnel?: object } = {}): void {
  const paths = [...new Set(events.map(({ page_path }) => page_path))];
  answers[LOG] = events;
  answers[`${LOG}/summary`] = {
    total_events: own.total ?? events.length,
    distinct_paths: paths.length,
    first_event_at: events.at(-1)?.created_at ?? null,
  };
  answers[`${LOG}/funnel`] = own.funnel ?? {
    steps: paths.map((path) => ({ path, hits: events.filter(({ page_path }) => page_path === path).length })),
    transitions: [],
  };
}
export const answerLog = (answer: Answer) => void (answers[LOG] = answer);
export const answerTotals = (answer: Answer) => {
  answers[`${LOG}/summary`] = answer;
  answers[`${LOG}/funnel`] = answer;
};
export const timesLoaded = () => askedFor(LOG).length;
export const timesCounted = () => askedFor(`${LOG}/summary`).length;

const DAY = 86_400_000;
export const daysAgo = (days: number) => new Date(NOW - days * DAY).toISOString().slice(0, 10);

export const REPORT = {
  overview: {
    window_days: 30,
    sessions: 12,
    distinct_ips: 9,
    active_sessions: 1,
    devices: [
      { device: "desktop", count: 8 },
      { device: "mobile", count: 4 },
    ],
    event_types: [
      { type: "page_view", count: 40 },
      { type: "click", count: 12 },
    ],
    daily_events: [
      { day: daysAgo(3), count: 1 },
      { day: daysAgo(0), count: 20 },
    ],
  },
  funnel: {
    window_days: 30,
    total_hits: 40,
    steps: [{ path: "/#resume", hits: 25, share: 0.62 }],
    transitions: [{ from: "/#resume", to: "/#contact", weight: 6 }],
  },
  locations: {
    window_days: 28,
    total_visitors: 9,
    located_visitors: 7,
    locations: [
      { city: "Charlotte", region: "North Carolina", country: "United States", visitors: 4, sessions: 6 },
      { city: null, region: "Virginia", country: "United States", visitors: 2, sessions: 2 },
      { city: "<b>Osaka</b>", region: "<b>Osaka</b>", country: "Japan", visitors: 1, sessions: 1 },
    ],
  },
  llm: {
    window_days: 30,
    turns: 20,
    input_tokens: 5000,
    output_tokens: 1800,
    mean_latency_ms: 812.4,
    by_model: [
      {
        model_id: "us.anthropic.claude-haiku-4-5-20251001-v1:0",
        turns: 20,
        input_tokens: 5000,
        output_tokens: 1800,
      },
    ],
  },
};
const PARTS = Object.keys(REPORT) as (keyof typeof REPORT)[];
export const answerReport = (own: Partial<Record<keyof typeof REPORT, Answer>>) => {
  for (const part of PARTS) answers[`/analytics/app/${part}`] = own[part] ?? REPORT[part];
};
/** What the report asked for, as "part?query" in alphabetical order. */
export const reportAsked = () =>
  PARTS.flatMap((part) => askedFor(`/analytics/app/${part}`).map((query) => `${part}?${query}`)).sort();

/** The stream of a visit's events, which a test speaks for. */
export class FakeEventSource extends EventTarget {
  static OPEN = 1;
  static CLOSED = 2;
  static all: FakeEventSource[] = [];
  readyState = FakeEventSource.OPEN;
  constructor(
    readonly url: string,
    readonly options: EventSourceInit,
  ) {
    super();
    FakeEventSource.all.push(this);
  }
  close() {
    this.readyState = FakeEventSource.CLOSED;
  }
  say(channel: string, data: unknown) {
    const text = typeof data === "string" ? data : JSON.stringify(data);
    return act(async () => void this.dispatchEvent(new MessageEvent(channel, { data: text })));
  }
}
export const streams = () => FakeEventSource.all;
export const openStreams = () => streams().filter(({ readyState }) => readyState === FakeEventSource.OPEN);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  FakeEventSource.all = [];
  sessionStorage.setItem("rj_session_id", VISIT);
  sessionStorage.setItem("rj_session_token", "token");
  answers = { "/health": {}, "/events/bulk": { inserted: 0, rejected: [] } };
  record([]);
  answerReport({});
  request.mockImplementation(async (url) => {
    const [path = "", query] = String(url).replace(API, "").split("?");
    const answer = answers[path];
    if (!answer) return new Response("{}", { status: 404 });
    return typeof answer === "function" ? answer(new URLSearchParams(query)) : new Response(JSON.stringify(answer));
  });
  vi.stubGlobal("fetch", request);
  vi.stubGlobal("EventSource", FakeEventSource);
  vi.stubGlobal("isSecureContext", true);
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  sessionStorage.clear();
  document.documentElement.removeAttribute("style");
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  request.mockReset();
});

/** Loads the page afresh, as the browser does, and goes to the section. */
export async function open(tab: "app" | "session" = "app") {
  vi.resetModules();
  const [{ navigate }, { Section }, { default: ActivitySection }] = await Promise.all([
    import("@/app/route"),
    import("@/components/Section"),
    import("@/sections/activity/ActivitySection"),
    // Loaded beforehand, so that a test does not wait for them.
    import("@/sections/activity/ReportPanel"),
    import("@/sections/activity/Calendar"),
  ]);
  const user = userEvent.setup();
  const goTo = (section: SectionId) => act(async () => navigate(section));
  render(
    <main>
      <Section id="home">Home</Section>
      <Section id="activity">
        <ActivitySection />
      </Section>
    </main>,
  );
  if (tab === "session") await user.click(tabNamed("Session activity"));
  await goTo("activity");
  // The answers come one after the other, and each one draws the page again.
  await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
  return { user, goTo };
}

export const byId = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
export const tabNamed = (name: string) => screen.getByRole("tab", { name });
export const all = (selector: string, within: ParentNode = document) => [
  ...within.querySelectorAll<HTMLElement>(selector),
];
export const textsOf = (selector: string, within?: ParentNode) =>
  all(selector, within).map(({ textContent }) => textContent);
export const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>("button", { name });
