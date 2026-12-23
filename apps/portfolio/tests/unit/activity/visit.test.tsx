/** The tab about the visitor's own visit. */
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { setMedia } from "../browser";
import {
  all,
  answerLog,
  answers,
  answerTotals,
  askedFor,
  button,
  byId,
  event,
  held,
  NOW,
  open,
  openStreams,
  record,
  refuse,
  streams,
  tabNamed,
  textsOf,
  timesCounted,
  timesLoaded,
  unreachable,
  VISIT,
} from "./page";

const MINUTE = 60;
const TICK_MS = 15_000;
const refresh = () => button("Refresh");
const status = () => byId("act-stream-status").textContent;
const sentences = () => textsOf("#act-stream .act-ev-text");
const stats = () => textsOf("#act-stats .act-stat-value");
const stage = (name: string) => {
  const { dataset, title } = byId(`act-stage-${name}`);
  return [dataset.health, title];
};
const bars = () => all("#act-timeline .act-tl-bar") as HTMLButtonElement[];
const filled = () => bars().filter(({ disabled }) => !disabled);
/** Moves the clock on, with the timers that follow it. */
const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const fakeClock = () => vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"], now: NOW });

const VISITED = [
  event(5, { event_type: "copy_email", event_data: { success: true }, page_path: "/#contact" }),
  event(3 * MINUTE),
  event(20 * MINUTE, { event_type: "theme_change", event_data: { theme: "dark" }, page_path: null }),
  event(90 * MINUTE, { event_type: "page_view", event_data: {}, page_path: "/" }),
];

describe("what was recorded", () => {
  it("is on the page, in figures, bars and sentences", async () => {
    record(VISITED, {
      total: 1234,
      funnel: {
        steps: [
          { path: "/#about", hits: 6, share: 0.6 },
          { path: null, hits: 4 },
        ],
        transitions: [{ from: "/#about", to: "/#contact" }],
      },
    });
    await open("session");
    expect(stats()).toEqual(["1.2k", "1h 30m 00s", "4"]);
    expect(textsOf("#act-stream .act-group, #act-stream .act-ev-text")).toEqual([
      "Just now",
      "Copied the email address",
      "Last 10 minutes",
      "Clicked a link on /#about",
      "Earlier this visit",
      "Switched to the dark theme",
      "Start of the visit",
      "Arrived on /",
    ]);
    expect(textsOf(".act-ev-ago")).toEqual(["just now", "3m ago", "20m ago", "1h ago"]);
    expect(all("#act-stream time")[0]).toHaveAttribute("datetime", VISITED[0]?.created_at);
    expect(status()).toBe("Showing 4 of 4 recorded events");
    expect(byId("current-session-id")).toHaveTextContent(VISIT);
    expect(byId("act-live")).toHaveTextContent("Live");
    expect(byId("act-tl-from")).toHaveTextContent("1h 30m ago");
    expect(textsOf(".act-path")).toEqual(["/#about660%", "-440%"]);
    expect(all(".act-path")[0]?.title).toBe("/#about - 6 of 10 events. Most often followed by /#contact.");
    expect(all(".act-path-fill").map(({ style }) => style.width)).toEqual(["100%", "67%"]);
  });

  it("is not asked for before the visitor comes to it", async () => {
    const { user, goTo } = await open("app");
    expect(timesLoaded()).toBe(0);
    expect(streams()).toHaveLength(0);
    await user.click(tabNamed("Session activity"));
    expect(askedFor(`/sessions/${VISIT}/events`)).toEqual(["limit=500&offset=0"]);
    expect(openStreams()).toHaveLength(1);
    await goTo("home");
    expect(openStreams()).toHaveLength(0);
    await goTo("activity");
    expect(timesLoaded()).toBe(2);
    expect(openStreams()).toHaveLength(1);
  });

  it("is shown as text, whatever it holds", async () => {
    const nasty = '<img src=x onerror="alert(1)">';
    record([event(5, { event_type: nasty, page_path: nasty, event_data: { [nasty]: nasty } })]);
    const { user } = await open("session");
    await user.click(button("Show the raw data for this event"));
    expect(all("#act-panel-session img")).toEqual([]);
    expect(sentences()).toEqual([`${nasty} on ${nasty}`]);
    expect(textsOf(".act-path-name")).toEqual([nasty]);
    expect(textsOf(".act-ev-pre")).toEqual([JSON.stringify({ [nasty]: nasty }, null, 2)]);
  });

  it("can hold what no event should, and the rest is still there", async () => {
    const odd = { event_type: null, page_path: null, event_data: undefined, created_at: null };
    record([event(5), event(9, odd as unknown as object)]);
    const { user } = await open("session");
    expect(sentences()).toEqual(["Clicked a link on /#about", "null on the page"]);
    await user.type(screen.getByRole("searchbox"), "null");
    await waitFor(() => expect(sentences()).toEqual(["null on the page"]));
  });

  it("can be nothing yet", async () => {
    answerLog({});
    await open("session");
    expect(byId("act-stream")).toHaveTextContent(/^Nothing recorded yet Move around the site/);
    expect(byId("activity-funnel")).toHaveTextContent("No navigation recorded yet.");
    expect(stats()).toEqual(["0", "-", "0"]);
    expect(filled()).toEqual([]);
    expect(status()).toBe("");
  });

  it("shows its places before it is here", async () => {
    const log = held(VISITED);
    const totals = held({ total_events: 4, distinct_paths: 4, first_event_at: null, steps: [], transitions: [] });
    answerLog(log.answer);
    answerTotals(totals.answer);
    await open("session");
    expect(byId("act-stream")).toHaveAttribute("data-state", "loading");
    expect(all("#act-stream .act-ev-skeleton")).toHaveLength(6);
    expect(status()).toBe("Loading your events…");
    // A zero would be a measurement.
    expect(byId("act-stats")).toHaveAttribute("aria-busy", "true");
    expect(stats()[1]).toBe("—");
    expect(refresh()).toHaveAttribute("aria-disabled", "true");
    await log.release();
    await totals.release();
    expect(byId("act-stats")).not.toHaveAttribute("aria-busy");
    expect(refresh()).not.toHaveAttribute("aria-disabled");
    expect(sentences()).toHaveLength(4);
  });

  it("comes in parts of twenty", async () => {
    record(Array.from({ length: 45 }, (_, index) => event(index + 1)));
    const { user } = await open("session");
    expect(sentences()).toHaveLength(20);
    await user.click(button("Show 20 more"));
    expect(status()).toBe("Showing 40 of 45 recorded events");
    await user.click(button("Show 5 more"));
    expect(sentences()).toHaveLength(45);
    expect(byId("act-show-more")).not.toBeVisible();
    await user.click(refresh());
    expect(sentences()).toHaveLength(20);
  });

  it("says when there can be more than the list holds", async () => {
    record(Array.from({ length: 500 }, (_, index) => event(index + 1)));
    await open("session");
    expect(status()).toBe("Showing 20 of 500 recorded events (most recent 500)");
  });
});

describe("the data of an event", () => {
  it("opens and closes, and is copied", async () => {
    record([event(5), event(6, { event_data: {} }), event(7, { event_data: null })]);
    const { user } = await open("session");
    const toggle = button("Show the raw data for this event");
    const panel = document.getElementById(toggle.getAttribute("aria-controls") ?? "");
    expect(panel).not.toBeVisible();
    await user.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(panel).toBeVisible();

    const copy = button("Copy this event as JSON");
    await user.click(copy);
    expect(await navigator.clipboard.readText()).toBe('{\n  "tag": "A"\n}');
    expect(copy).toHaveTextContent("Copied");
    expect(copy).toHaveAttribute("data-copy-state", "copied");
    await waitFor(() => expect(copy).toHaveTextContent(/^Copy$/));

    await user.click(toggle);
    expect(panel).not.toBeVisible();
  });

  it("stays open while newer events come in", async () => {
    record([event(5)]);
    const { user } = await open("session");
    await user.click(button("Show the raw data for this event"));
    await openStreams()[0]?.say("activity", { i: 99, t: NOW, e: "page_view", p: "/", d: {} });
    expect(sentences()).toEqual(["Arrived on /", "Clicked a link on /#about"]);
    expect(button("Show the raw data for this event")).toHaveAttribute("aria-expanded", "true");
  });

  it("says when it could not be copied", async () => {
    record([event(5)]);
    const { user } = await open("session");
    vi.spyOn(navigator.clipboard, "writeText").mockRejectedValue(new Error("blocked"));
    await user.click(byId("activity-session-pill"));
    expect(byId("activity-session-pill")).toHaveTextContent("Couldn't copy");
  });
});

describe("the filters", () => {
  const openFiltered = async () => {
    record(VISITED);
    return open("session");
  };
  const family = (name: string) => all("#act-families button").find((chip) => chip.textContent?.includes(name));

  it("search in what the page says and in the data", async () => {
    const { user } = await openFiltered();
    const search = screen.getByRole("searchbox", { name: "Search your events" });
    await user.type(search, "  EMAIL ");
    // The log waits for a pause in the typing.
    expect(search).toHaveValue("  EMAIL ");
    expect(sentences()).toHaveLength(4);
    await waitFor(() => expect(sentences()).toEqual(["Copied the email address"]));
    expect(status()).toBe("Showing 1 of 1 matching event");
    expect(byId("act-active-filters")).toHaveTextContent("Showing events matching EMAIL");
    await user.clear(search);
    await waitFor(() => expect(sentences()).toHaveLength(4));
    await user.type(search, '"theme":"dark"');
    await waitFor(() => expect(sentences()).toEqual(["Switched to the dark theme"]));
    await user.type(search, "x");
    await waitFor(() => expect(byId("act-stream")).toHaveTextContent("No events match those filters"));
  });

  it("do not search for what was cleared before the pause", async () => {
    const { user } = await openFiltered();
    await user.click(family("Contact") as Element);
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "theme" } });
    fireEvent.click(button("Clear all"));
    await act(async () => new Promise((resolve) => setTimeout(resolve, 200)));
    expect(sentences()).toHaveLength(4);
    expect(byId("act-active-filters")).toBeEmptyDOMElement();
  });

  it("choose kinds of events", async () => {
    const { user } = await openFiltered();
    expect(textsOf("#act-families button")).toEqual([
      "All 4",
      " Navigation 1",
      " Interaction 1",
      " Preference 1",
      " Contact 1",
      " System 0",
    ]);
    expect(family("System")).toBeDisabled();
    await user.click(family("Contact") as Element);
    await user.click(family("Preference") as Element);
    expect(sentences()).toEqual(["Copied the email address", "Switched to the dark theme"]);
    expect(byId("act-active-filters")).toHaveTextContent("Showing events Contact, Preference");
    expect(family("All")).toHaveAttribute("aria-pressed", "false");
    await user.click(family("Contact") as Element);
    expect(sentences()).toEqual(["Switched to the dark theme"]);
    await user.click(family("All") as Element);
    expect(sentences()).toHaveLength(4);
  });

  it("choose a section", async () => {
    const { user } = await openFiltered();
    const about = button(/^\/#about/);
    await user.click(about);
    expect(sentences()).toEqual(["Clicked a link on /#about"]);
    expect(about).toHaveAttribute("aria-pressed", "true");
    // An event without a page has a row too.
    await user.click(button(/^-/));
    expect(sentences()).toEqual(["Switched to the dark theme"]);
    await user.click(button(/^-/));
    expect(sentences()).toHaveLength(4);
  });

  it("are cleared together, and the keyboard goes on from there", async () => {
    const { user } = await openFiltered();
    await user.type(screen.getByRole("searchbox"), "a");
    await user.click(family("Contact") as Element);
    await user.click(filled().at(-1) as Element);
    await user.click(button("Clear all"));
    expect(sentences()).toHaveLength(4);
    expect(screen.getByRole("searchbox")).toHaveValue("");
    expect(byId("act-active-filters")).toBeEmptyDOMElement();
    expect(family("All")).toHaveFocus();
  });

  it("start over when the visitor comes back", async () => {
    const { user, goTo } = await openFiltered();
    await user.type(screen.getByRole("searchbox"), "email");
    await goTo("home");
    await goTo("activity");
    expect(screen.getByRole("searchbox")).toHaveValue("");
    expect(sentences()).toHaveLength(4);
  });
});

describe("the timeline", () => {
  it("has a bar for each part of the visit, with what happened in it", async () => {
    record([event(1), event(2, { event_type: "page_view" }), event(48 * MINUTE)]);
    await open("session");
    expect(bars()).toHaveLength(48);
    expect(filled().map((bar) => bars().indexOf(bar))).toEqual([0, 47]);
    expect(filled().map(({ title }) => title.split(" around ")[0])).toEqual(["1 event", "2 events"]);
    expect(filled()[0]).toHaveAccessibleName(filled()[0]?.title);
    expect(all(".act-tl-seg", filled()[1]).map(({ dataset }) => dataset.fam)).toEqual(["nav", "tap"]);
    expect(bars()[1]).toHaveAttribute("data-empty", "true");
  });

  it("is one stop for the Tab key, and the arrow keys go from bar to bar", async () => {
    record([event(1), event(20 * MINUTE), event(48 * MINUTE)]);
    const { user } = await open("session");
    const stops = () => bars().filter(({ tabIndex }) => tabIndex === 0);
    const [first, second, third] = filled();
    expect(stops()).toEqual([first]);
    act(() => first?.focus());
    await user.keyboard("{ArrowRight}");
    expect(second).toHaveFocus();
    expect(stops()).toEqual([second]);
    await user.keyboard("{End}");
    expect(third).toHaveFocus();
    await user.keyboard("{ArrowRight}");
    expect(third).toHaveFocus();
    await user.keyboard("{ArrowUp}{ArrowLeft}");
    expect(first).toHaveFocus();
    await user.keyboard("{ArrowDown}{Home}");
    expect(first).toHaveFocus();
  });

  it("chooses the time of a bar, which stays chosen as the visit goes on", async () => {
    fakeClock();
    record([event(1), event(20 * MINUTE), event(48 * MINUTE)]);
    await open("session");
    fireEvent.click(filled()[1] as Element);
    expect(sentences()).toHaveLength(1);
    expect(byId("act-active-filters")).toHaveTextContent(/^Showing events around \d+:\d\d/);
    const chosen = () => bars().findIndex((bar) => bar.getAttribute("aria-pressed") === "true");
    const before = chosen();
    // The bar moves to the left, and its event with it.
    await wait(20 * MINUTE * 1000);
    expect(chosen()).toBeLessThan(before);
    expect(sentences()).toHaveLength(1);
    fireEvent.click(bars()[chosen()] as Element);
    expect(sentences()).toHaveLength(3);
  });

  it("keeps the keyboard's place when a bar's events move on", async () => {
    fakeClock();
    record([event(1), event(48 * MINUTE)]);
    await open("session");
    act(() => filled()[1]?.focus());
    await wait(4 * MINUTE * 1000);
    expect(filled()).toContain(document.activeElement);
  });
});

describe("the time on the page", () => {
  it("counts by the second, and the ages by the tick", async () => {
    fakeClock();
    record([event(50)]);
    await open("session");
    expect(stats()[1]).toBe("50s");
    await wait(2000);
    expect(stats()[1]).toBe("52s");
    expect(textsOf(".act-ev-ago")).toEqual(["50s ago"]);
    await wait(TICK_MS);
    expect(textsOf(".act-ev-ago")).toEqual(["1m ago"]);
  });

  it("begins with the visit where the server cannot say", async () => {
    sessionStorage.setItem("rj_session_started_at", String(NOW - 30_000));
    await open("session");
    expect(stats()[1]).toBe("30s");
  });
});

describe("the stream", () => {
  const frame = (own: object = {}) => ({ i: 100, t: NOW, e: "page_view", p: "/#apps", d: {}, ...own });

  it("is opened with the cookie that names the visit", async () => {
    await open("session");
    expect(streams()[0]?.url).toBe(`http://localhost:8000/sessions/${VISIT}/stream`);
    expect(streams()[0]?.options).toEqual({ withCredentials: true });
  });

  it("puts a new event on top, once", async () => {
    record([event(5)]);
    await open("session");
    const [stream] = openStreams();
    await stream?.say("activity", frame());
    await stream?.say("activity", frame());
    expect(sentences()).toEqual(["Arrived on /#apps", "Clicked a link on /#about"]);
    expect(stats()[0]).toBe("2");
    expect(all(".act-ev-arriving")).toHaveLength(1);
    expect(stage("browser")).toEqual(["ok", "2 events captured in this browser"]);
    setMedia("reducedMotion", true);
    await stream?.say("activity", frame({ i: 101 }));
    expect(sentences()).toHaveLength(3);
    expect(all(".act-ev-arriving")).toEqual([]);
  });

  it("brings events that have no number yet", async () => {
    await open("session");
    const [stream] = openStreams();
    await stream?.say("activity", frame({ i: null }));
    await stream?.say("activity", frame({ i: null }));
    await stream?.say("activity", frame({ i: null, t: NOW - 1 }));
    expect(sentences()).toHaveLength(2);
  });

  it("goes on after a message that cannot be read", async () => {
    await open("session");
    const [stream] = openStreams();
    await stream?.say("activity", "not JSON");
    await stream?.say("activity", frame());
    expect(sentences()).toHaveLength(1);
  });

  it("has the totals counted again, once for all that came", async () => {
    fakeClock();
    await open("session");
    expect(timesCounted()).toBe(1);
    await openStreams()[0]?.say("activity", frame());
    await openStreams()[0]?.say("activity", frame({ i: 101 }));
    await wait(TICK_MS);
    expect(timesCounted()).toBe(2);
    await wait(TICK_MS);
    expect(timesCounted()).toBe(2);
  });

  it("says how the server's own stages are", async () => {
    record([event(5)]);
    await open("session");
    expect(stage("kafka")).toEqual(["idle", "Queue depth not reported by the API yet"]);
    expect(stage("postgres")).toEqual(["ok", "1 rows written for this session"]);
    const [stream] = openStreams();
    await stream?.say("hello", {
      pipeline: { stages: { kafka: { mode: "live", messages: 1500, lag: 3 }, postgres: { health: "warn" } } },
    });
    expect(stage("kafka")).toEqual(["ok", "1.5k messages, lag 3"]);
    expect(stage("postgres")[0]).toBe("warn");
    await stream?.say("pipeline", { stages: { kafka: { mode: "bypass" } } });
    expect(stage("kafka")).toEqual(["bypass", "Broker bypassed - events go straight to the database"]);
  });

  it("is not opened for a visitor who left before the events were here", async () => {
    const log = held([]);
    answerLog(log.answer);
    const { goTo } = await open("session");
    await goTo("home");
    await log.release();
    expect(streams()).toHaveLength(0);
  });

  it("that broke leaves the page working, and Refresh opens another", async () => {
    const { user } = await open("session");
    streams()[0]?.close();
    expect(byId("act-live-label")).toHaveTextContent("Live");
    await user.click(refresh());
    expect(streams()).toHaveLength(2);
    // This one works, so it stays.
    await user.click(refresh());
    expect(streams()).toHaveLength(2);
    expect(openStreams()).toHaveLength(1);
  });
});

describe("the time that the API takes", () => {
  const withTrip = async (ms: number, headers?: HeadersInit) => {
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    answerLog(() => {
      now += ms;
      return new Response("[]", { headers });
    });
    await open("session");
  };

  it.each([
    [20, "ok"],
    [200, "warn"],
    [900, "error"],
  ])("of %i ms is %s", async (ms, health) => {
    await withTrip(ms);
    expect(byId("act-latency")).toHaveTextContent(String(ms));
    expect(stage("api")).toEqual([health, "FastAPI worker"]);
  });

  it("is a dash until there is one", async () => {
    answerLog(unreachable);
    await open("session");
    expect(byId("act-latency")).toHaveTextContent("-");
    expect(stage("api")[0]).toBe("idle");
  });

  it("names the server's part of the last events sent, and of nothing else", async () => {
    const headers = { "Server-Timing": "app;dur=12.4" };
    await withTrip(20, headers);
    expect(stage("api")[1]).toBe("FastAPI worker");
    const { flush, recordEvent } = await import("@/features/analytics/events");
    answers["/events/bulk"] = () => new Response('{"inserted":1,"rejected":[]}', { headers });
    await act(async () => {
      recordEvent("click");
      await flush("timer");
    });
    expect(stage("api")[1]).toBe("FastAPI worker - 12ms server time");
  });
});

describe("when something fails", () => {
  const problem = () => byId("act-stream").textContent;

  it.each([
    [404, "This session has expired, so its events are no longer available."],
    [429, "Too many refreshes in a row."],
    [500, "Activity data isn't loading right now."],
    [400, "Couldn't load your events."],
  ])("a %i is explained", async (code, title) => {
    answerLog(refuse(code));
    await open("session");
    expect(screen.getByRole("alert")).toHaveTextContent(title);
    expect(byId("act-stream")).toHaveAttribute("data-state", "error");
    expect(byId("act-live")).toHaveTextContent("Disconnected");
    expect(byId("act-live")).toHaveAttribute("data-status", "error");
  });

  it("figures that nobody could measure are no zeros", async () => {
    answerLog(unreachable);
    answerTotals(unreachable);
    await open("session");
    expect(problem()).toContain("Couldn't reach the server.");
    expect(stats()).toEqual(["-", "-", "-"]);
    expect(byId("activity-funnel")).toHaveTextContent("Couldn't load where you went.");
  });

  it("Refresh tries again", async () => {
    answerLog(refuse(500));
    const { user } = await open("session");
    record(VISITED);
    await user.click(refresh());
    expect(sentences()).toHaveLength(4);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(byId("act-live")).toHaveTextContent("Live");
    expect(refresh()).toHaveFocus();
  });

  it("the figures from before stay, marked as old", async () => {
    record(VISITED);
    const { user } = await open("session");
    expect(byId("act-stats")).toHaveAttribute("data-stale", "false");
    answerTotals(refuse(500));
    await user.click(refresh());
    expect(byId("act-stats")).toHaveAttribute("data-stale", "true");
    expect(stats()[0]).toBe("4");
    expect(within(byId("activity-funnel")).getAllByRole("button")).toHaveLength(4);
  });
});

describe("a visit that could not begin", () => {
  it("begins when the visitor selects Refresh", async () => {
    sessionStorage.clear();
    answers["/sessions"] = unreachable;
    const { user } = await open("session");
    expect(screen.getByRole("alert")).toHaveTextContent("No session yet.");
    expect(byId("current-session-id")).toHaveTextContent("None");
    expect(byId("activity-session-pill")).toBeDisabled();
    expect(streams()).toHaveLength(0);

    record(VISITED);
    answers["/sessions"] = { session_id: VISIT, session_token: "token" };
    await user.click(refresh());
    expect(sentences()).toHaveLength(4);
    expect(byId("current-session-id")).toHaveTextContent(VISIT);
    expect(openStreams()).toHaveLength(1);
  });
});

describe("the hue of the Contact events", () => {
  const hue = () => document.documentElement.style.getPropertyValue("--fam-reach-hue");

  it("is picked once for a theme, and again for another", async () => {
    let colour = "rgb(129, 82, 25)";
    const real = window.getComputedStyle;
    // jsdom does not know what a variable of the stylesheet stands for.
    vi.spyOn(window, "getComputedStyle").mockImplementation((element) =>
      (element as HTMLElement).style.color.startsWith("var(")
        ? ({ color: colour } as CSSStyleDeclaration)
        : real(element),
    );
    vi.spyOn(Math, "random").mockReturnValue(0.2);
    await open("session");
    const first = hue();
    expect(Number(first)).toBeGreaterThan(0);

    vi.spyOn(Math, "random").mockReturnValue(0.8);
    await act(async () => document.body.classList.add("modal-scroll-locked"));
    expect(hue()).toBe(first);
    colour = "rgb(37, 99, 235)";
    await act(async () => document.body.classList.add("dark-theme"));
    expect(hue()).not.toBe(first);
  });
});
