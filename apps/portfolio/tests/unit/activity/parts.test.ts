import { afterEach, describe, expect, it, vi } from "vitest";
import { describeEvent, familyOf, keyOf, plain, type VisitEvent } from "@/sections/activity/events";
import { duration, shortCount, stopwatch, timeAgo } from "@/sections/activity/format";
import { oklchHue, pickHue } from "@/sections/activity/hue";
import { rangeLabel } from "@/sections/activity/period";
import { barAt, barsOf, heightsOf, sliceOf, spanOf } from "@/sections/activity/timeline";
import { ceilingOf, columnLabel, columnsOf } from "@/sections/activity/traffic";

afterEach(() => vi.restoreAllMocks());

const event = (own: Partial<VisitEvent>): VisitEvent => ({
  event_id: 1,
  event_type: "click",
  page_path: "/#about",
  event_data: null,
  created_at: "2026-06-17T15:00:00Z",
  ...own,
});

describe("the sentence about an event", () => {
  const said = (event_type: string, event_data: object | null = null, page_path: string | null = "/#about") => {
    const { words, aside } = describeEvent(event({ event_type, event_data: event_data as never, page_path }));
    const text = words.map(plain).join("");
    return aside ? `${text} (${aside})` : text;
  };

  it.each([
    ["page_view", { referrer: "https://www.example.com/post" }, "Arrived on /#about (via example.com)"],
    ["page_view", { referrer: "not an address" }, "Arrived on /#about (direct)"],
    ["page_view", {}, "Arrived on /#about (direct)"],
    ["page_view", { hash: "#about" }, "Moved to /#about"],
    ["page_view", { hash: "#about", is_reload: true }, "Reloaded /#about"],
    ["scroll_depth", { percent: 50 }, "Read 50% of /#about"],
    ["scroll_depth", {}, "Scrolled /#about"],
    ["click", { tag: "A" }, "Clicked a link on /#about"],
    ["click", { tag: "A", link_origin: "https://github.com" }, "Clicked a link on /#about (→ github.com)"],
    ["click", { tag: "A", link_origin: "http://localhost" }, "Clicked a link on /#about"],
    ["click", { tag: "SUMMARY" }, "Clicked a summary on /#about"],
    ["click", null, "Clicked something on /#about"],
    ["terminal_command", { command: "ask", args: ["about", "Kafka"] }, "Ran ask about Kafka in the terminal"],
    ["terminal_command", {}, "Used the terminal"],
    ["theme_change", { theme: "dark" }, "Switched to the dark theme"],
    ["theme_change", {}, "Changed the theme"],
    ["copy_email", { success: true }, "Copied the email address"],
    ["copy_phone", { success: true }, "Copied the phone number"],
    ["copy_phone", { success: false }, "Tried to copy the phone number (copy blocked)"],
    ["contact_submission", { success: true }, "Sent the contact form"],
    ["contact_submission", { success: false }, "Started the contact form (not sent)"],
    ["contact_submission", { success: false, native_fallback: true }, "Started the contact form (opened mail app)"],
    ["contact_prompt", null, "Saw the contact prompt on /#about"],
    ["ai_llm_telemetry", null, "Used the AI assistant (usage recorded)"],
    ["client_error", null, "Hit an error on /#about (reported to the site)"],
    ["some_new_kind", null, "some new kind on /#about"],
  ])("%s %o", (type, data, sentence) => {
    expect(said(type, data)).toBe(sentence);
  });

  it("does without a page", () => {
    expect(said("click", { tag: "A" }, null)).toBe("Clicked a link on the page");
  });

  it("takes a tag for the text that it is", () => {
    expect(said("click", { tag: "constructor" })).toBe("Clicked a constructor on /#about");
    expect(said("click", { tag: "<img src=x>" })).toBe("Clicked a <img src=x> on /#about");
  });
});

describe("an event", () => {
  it("is known by its number, and without one by what it is", () => {
    expect(keyOf(event({ event_id: 7 }))).toBe("7");
    expect(keyOf(event({ event_id: 0 }))).toBe("0");
    const without = event({ event_id: null });
    expect(keyOf(without)).toBe(keyOf({ ...without }));
    expect(keyOf(without)).not.toBe(keyOf({ ...without, page_path: "/" }));
  });

  it("of an unknown kind counts as navigation", () => {
    expect(familyOf(event({ event_type: "some_new_kind" }))).toBe("nav");
    expect(familyOf(event({ event_type: "client_error" }))).toBe("sys");
  });
});

describe("times and numbers", () => {
  it("counts up without changing its width", () => {
    expect([0, 12_000, 249_000, 3_849_000].map(stopwatch)).toEqual(["0s", "12s", "4m 09s", "1h 04m 09s"]);
    expect(stopwatch(Number.NaN)).toBe("-");
    expect([249_000, 3_849_000].map(duration)).toEqual(["4m 09s", "1h 04m"]);
  });

  it("says how long ago something was", () => {
    const ago = (seconds: number) => timeAgo(0, seconds * 1000);
    expect([-5, 9, 10, 59, 60, 3599, 3600, 86_400].map(ago)).toEqual([
      "just now",
      "just now",
      "10s ago",
      "59s ago",
      "1m ago",
      "59m ago",
      "1h ago",
      "1d ago",
    ]);
  });

  it("shortens a large number", () => {
    expect([0, 999, 1000, 12_345, 2_500_000].map(shortCount)).toEqual(["0", "999", "1.0k", "12.3k", "2.5M"]);
  });
});

describe("the timeline", () => {
  const FROM = 1_000_000_000_000;
  const MINUTE = 60_000;
  // Ten seconds for each of the 48 bars.
  const span = { from: FROM, to: FROM + 8 * MINUTE };
  const at = (seconds: number, event_type = "click") =>
    event({ event_type, created_at: new Date(FROM + seconds * 1000).toISOString() });

  it("sorts events into bars, oldest first", () => {
    const bars = barsOf([at(480), at(240, "theme_change"), at(5), at(0, "page_view")], span);
    expect(bars).toHaveLength(48);
    expect(bars[0]).toMatchObject({ nav: 1, tap: 1, total: 2 });
    expect(bars[24]).toMatchObject({ pref: 1, total: 1 });
    // The last instant is the end of the last bar, not the start of another.
    expect(bars[47]).toMatchObject({ tap: 1, total: 1 });
  });

  it("leaves out what is not in the visit", () => {
    expect(barsOf([at(481), at(-1)], span).every(({ total }) => total === 0)).toBe(true);
  });

  it("begins with the first event, also one that is not in the list, and covers five minutes at the least", () => {
    const now = FROM + 60 * MINUTE;
    const first = new Date(FROM).toISOString();
    expect(spanOf([at(600)], null, now)).toEqual({ from: FROM + 10 * MINUTE, to: now });
    expect(spanOf([at(600)], first, now)).toEqual({ from: FROM, to: now });
    expect(spanOf([], undefined, now)).toEqual({ from: now - 5 * MINUTE, to: now });
    expect(spanOf([at(3599)], null, now)).toEqual({ from: now - 5 * MINUTE, to: now });
  });

  it("knows the time of each bar", () => {
    expect(sliceOf(2, span)).toEqual({ from: FROM + 20_000, to: FROM + 30_000 });
    expect(barAt(FROM + 25_000, span)).toBe(2);
  });

  it("draws the busiest bar full, but not one or two events", () => {
    const bar = (nav: number, sys = 0) => ({ nav, tap: 0, pref: 0, reach: 0, sys, total: nav + sys });
    expect(heightsOf([bar(4), bar(1, 1), bar(0)])).toEqual([
      [{ family: "nav", percent: 100 }],
      [
        { family: "nav", percent: 25 },
        { family: "sys", percent: 25 },
      ],
      [],
    ]);
    expect(heightsOf([bar(1)])[0]?.[0]?.percent).toBeCloseTo(33.33);
  });
});

describe("the hue of the Contact events", () => {
  const gap = (a: number, b: number) => Math.min((a - b + 720) % 360, (b - a + 720) % 360);
  const drawn = (value: number, taken: number[], room?: number) => {
    vi.spyOn(Math, "random").mockReturnValue(value);
    return pickHue(taken, room);
  };

  it("reads the hues of colours", () => {
    expect(oklchHue(129, 82, 25)).toBeCloseTo(66, -1);
    expect(oklchHue(30, 113, 75)).toBeCloseTo(159, -1);
    expect(oklchHue(108, 37, 177)).toBeCloseTo(300, -1);
  });

  it.each([[[60, 160, 305]], [[350, 20, 200]]])("stays clear of %o, and uses all the room there is", (taken) => {
    const seen = new Set<number>();
    for (let step = 0; step <= 200; step++) {
      const hue = drawn(Math.min(step / 200, 1 - 1e-12), taken);
      for (const other of taken) expect(gap(hue, other)).toBeGreaterThan(45 - 1e-6);
      seen.add(Math.round(hue / 10));
    }
    expect(seen.size).toBeGreaterThan(5);
  });

  it("takes the middle of the widest gap where nothing is free", () => {
    expect(drawn(0.5, [0, 120, 250], 90)).toBe(185);
  });
});

describe("the columns of the traffic chart", () => {
  const TODAY = "2026-09-28";
  const columns = (daily: Record<string, number>, period: Parameters<typeof columnsOf>[1]) => {
    vi.useFakeTimers({ toFake: ["Date"], now: Date.parse(`${TODAY}T15:00:00Z`) });
    return columnsOf(
      Object.entries(daily).map(([day, count]) => ({ day, count })),
      period,
    );
  };
  const counts = (daily: Record<string, number>, period: number) => columns(daily, period).map(({ count }) => count);
  const day = (time: number) => new Date(time).toISOString().slice(0, 10);

  it("has one for each day, also for a quiet one", () => {
    expect(counts({ "2026-09-26": 4, [TODAY]: 2 }, 7)).toEqual([0, 0, 0, 0, 4, 0, 2]);
  });

  it("keeps the part of a day that the period begins with, and a day that has begun for the server", () => {
    expect(counts({ "2025-01-01": 9, "2026-09-21": 3 }, 7)).toEqual([3, 0, 0, 0, 0, 0, 0, 0]);
    expect(counts({ "2026-09-29": 1 }, 7)).toEqual([0, 0, 0, 0, 0, 0, 0, 1]);
  });

  it("has one for each week of a year, counted back from today", () => {
    const year = columns({ [TODAY]: 5, "2026-09-22": 3, "2026-09-21": 1 }, 365);
    expect(year).toHaveLength(53);
    expect(year.at(-1)).toMatchObject({ count: 8, from: Date.parse("2026-09-22") });
    expect(year.at(-2)?.count).toBe(1);
    expect(year.reduce((sum, { count }) => sum + count, 0)).toBe(9);
  });

  it("goes from one date of a range to the other", () => {
    const range = columns({ "2026-09-01": 2 }, { start: "2026-09-01", end: "2026-09-03" });
    expect(range.map(({ from, count }) => [day(from), count])).toEqual([
      ["2026-09-01", 2],
      ["2026-09-02", 0],
      ["2026-09-03", 0],
    ]);
  });

  it("names a day or a week", () => {
    const [first, last] = [Date.parse("2026-09-22"), Date.parse(TODAY)];
    expect(columnLabel({ from: last, to: last, count: 0 })).toBe("Sep 28");
    expect(columnLabel({ from: first, to: last, count: 0 }, true)).toBe("Sep 22 – Sep 28, 2026");
  });

  it("tops the axis with a round number", () => {
    expect([0, 1, 3, 41, 100, 612, 9001].map(ceilingOf)).toEqual([1, 1, 4, 60, 100, 800, 10_000]);
  });
});

describe("the name of a range", () => {
  it.each([
    ["2026-06-01", "2026-06-01", "Jun 1"],
    ["2026-05-30", "2026-06-02", "May 30 – Jun 2"],
    ["2025-05-30", "2025-06-02", "May 30 – Jun 2, 2025"],
    ["2025-12-30", "2026-01-02", "Dec 30, 2025 – Jan 2, 2026"],
  ])("from %s to %s", (start, end, label) => {
    vi.useFakeTimers({ toFake: ["Date"], now: Date.parse("2026-06-17T15:00:00Z") });
    expect(rangeLabel({ start, end })).toBe(label);
  });
});
