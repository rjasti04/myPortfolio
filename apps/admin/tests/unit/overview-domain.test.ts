/**
 * Overview's rules, ported from `frontend/tests/admin-overview.test.js` (`formatDelta`,
 * `eventSeries`) with the card words the live module writes. `toWindowQuery`'s live cases
 * are in `window-domain.test.ts`.
 */
import { describe, expect, it } from "vitest";
import {
  CARD_PAGE_SIZE,
  deviceSlot,
  errorWhere,
  eventName,
  eventSeries,
  eventsHint,
  eventsText,
  formatDelta,
  funnelDetail,
  MIN_PLACE_WINDOW_DAYS,
  modelName,
  placeDetail,
  placeParts,
  placesEmpty,
  placesMeta,
  placesNote,
  placesRefusal,
  placeTitle,
  trendMeta,
  trendOf,
  WEEKLY_AFTER_DAYS,
} from "@/domain/overview";

const NOW = Date.parse("2026-09-28T15:00:00Z");
const place = (patch = {}) => ({
  city: "Charlotte",
  region: "North Carolina",
  country: "United States",
  country_code: "US",
  visitors: 4,
  sessions: 6,
  ...patch,
});
const report = (patch = {}) => ({
  window_days: 30,
  total_visitors: 9,
  located_visitors: 7,
  locations: [place()],
  ...patch,
});

describe("formatDelta", () => {
  it("words each delta: rise, fall, no change, new (live R8)", () => {
    expect(formatDelta(112, 100, 30)).toEqual({ text: "+12% vs previous 30 days", trend: "up" });
    expect(formatDelta(95, 100, 7)).toEqual({ text: "\u22125% vs previous 7 days", trend: "down" });
    expect(formatDelta(100, 100, 30)).toEqual({ text: "No change", trend: "flat" });
    // Rounds to a whole percent.
    expect(formatDelta(1001, 1000, 30)).toEqual({ text: "No change", trend: "flat" });
    expect(formatDelta(4, 0, 30)).toEqual({ text: "New", trend: "up" });
    expect(formatDelta(0, 0, 30)).toEqual({ text: "No change", trend: "flat" });
    expect(formatDelta(150, 100, { startDate: "2026-09-01", endDate: "2026-09-14" })).toEqual({
      text: "+50% vs previous period",
      trend: "up",
    });
    expect(formatDelta(1, 2, 1)).toEqual({ text: "\u221250% vs previous 1 day", trend: "down" });
  });

  it("draws no line when there is nothing to compare", () => {
    expect(formatDelta(5, undefined, 30)).toBeNull();
    expect(formatDelta(null, 5, 30)).toBeNull();
    expect(formatDelta("many", 5, 30)).toBeNull();
  });
});

describe("eventSeries", () => {
  it("fills the days the API leaves out: a quiet day is a zero, not a gap", () => {
    const week = eventSeries(
      [
        { day: "2026-09-26", count: 4 },
        { day: "2026-09-28", count: 2 },
      ],
      7,
      NOW,
    );
    expect(week.map((point) => point.count)).toEqual([0, 0, 0, 0, 4, 0, 2]);
    expect(week.every((point) => point.from === point.to)).toBe(true);
  });

  it("keeps the partial day just before the window, and nothing older", () => {
    const edges = eventSeries(
      [
        { day: "2026-09-21", count: 3 },
        { day: "2025-01-01", count: 9 },
      ],
      7,
      NOW,
    );
    expect(edges).toHaveLength(8);
    expect(edges[0]?.count).toBe(3);
  });

  it("keeps a day the server's clock is ahead by", () => {
    const ahead = eventSeries([{ day: "2026-09-29", count: 1 }], 7, NOW);
    expect(ahead).toHaveLength(8);
    expect(ahead.at(-1)?.count).toBe(1);
  });

  it("sums a year by week back from today, so the short week is the oldest", () => {
    const year = eventSeries(
      [
        { day: "2026-09-28", count: 5 },
        { day: "2026-09-22", count: 3 },
        { day: "2026-09-21", count: 1 },
      ],
      365,
      NOW,
    );
    expect(year).toHaveLength(53);
    expect(new Date(year.at(-1)?.from ?? 0).toISOString().slice(0, 10)).toBe("2026-09-22");
    expect(year.at(-1)?.count).toBe(8);
    expect(year.at(-2)?.count).toBe(1);
    expect(year.reduce((sum, point) => sum + point.count, 0)).toBe(9);
    // 365 days are 52 weeks and a day: the one-day column is the oldest, not the latest.
    expect(year[0]?.to).toBe(year[0]?.from);
    expect(year.at(-1)?.to).not.toBe(year.at(-1)?.from);
  });

  it("covers a custom range day by day, both ends included", () => {
    const range = eventSeries([{ day: "2026-09-03", count: 2 }], { startDate: "2026-09-01", endDate: "2026-09-14" });
    expect(range).toHaveLength(14);
    expect(range[2]?.count).toBe(2);
  });

  it("is daily up to 90 days and weekly past them", () => {
    expect(WEEKLY_AFTER_DAYS).toBe(90);
    expect(eventSeries([], 90, NOW)).toHaveLength(90);
    expect(eventSeries([], 91, NOW)).toHaveLength(13);
    expect(trendMeta(90)).toBe("Events per day");
    expect(trendMeta(365)).toBe("Events per week");
  });
});

describe("the Traffic card", () => {
  it("says nothing but its empty state for a window with no events", () => {
    expect(trendOf([], 30, NOW)).toBeNull();
    expect(trendOf([{ day: "2026-09-28", count: 0 }], 30, NOW)).toBeNull();
  });

  it("names its total, average and busiest day, and ends the axis on Today", () => {
    const trend = trendOf(
      [
        { day: "2026-09-26", count: 4 },
        { day: "2026-09-28", count: 3 },
      ],
      7,
      NOW,
    );
    expect(trend?.unit).toBe("day");
    expect(trend?.facts.map(([term]) => term)).toEqual(["Total", "Average per day", "Busiest day"]);
    expect(trend?.facts[0]?.[1]).toBe("7");
    expect(trend?.facts[1]?.[1]).toBe("1");
    expect(trend?.facts[2]?.[1]).toMatch(/^4 · Sep 26$/);
    expect(trend?.summary).toMatch(/^Events per day, Sep 22 to Sep 28: 7 in total, busiest Sep 26 with 4\.$/);
    expect(trend?.ticks[2]).toBe("Today");
  });

  it("counts by week past 90 days, with the year in its names", () => {
    const trend = trendOf([{ day: "2026-09-28", count: 5 }], 365, NOW);
    expect(trend?.isWeekly).toBe(true);
    expect(trend?.facts.map(([term]) => term)).toEqual(["Total", "Average per week", "Busiest week"]);
    expect(trend?.summary).toMatch(/^Events per week, .+2025 to .+2026: 5 in total/);
  });

  it("reads each column as the live readout does", () => {
    expect(eventsText(1)).toBe("1 event");
    expect(eventsText(1200)).toBe("1,200 events");
  });

  it("says events per session, or what the figure counts", () => {
    expect(eventsHint(52, 12, "Everything the sessions recorded")).toBe("4.3 per session");
    expect(eventsHint(52, 0, "Everything the sessions recorded")).toBe("Everything the sessions recorded");
    expect(eventsHint(null, 12, "Couldn't load")).toBe("Couldn't load");
  });
});

describe("names", () => {
  it("names what visitors did, and shows an unknown type as stored", () => {
    expect(eventName("page_view")).toBe("Page views");
    expect(eventName("scroll_depth")).toBe("Scroll milestones");
    expect(eventName("event_1")).toBe("event_1");
    // An inherited name is not one of the map's.
    expect(eventName("constructor")).toBe("constructor");
  });

  it("gives each device its own colour, whatever its rank", () => {
    expect([deviceSlot("desktop"), deviceSlot("Mobile"), deviceSlot("tablet")]).toEqual([1, 2, 3]);
    expect(deviceSlot("unknown")).toBe(4);
    expect(deviceSlot("toString")).toBe(4);
  });

  it("shortens a Bedrock model id to the model", () => {
    expect(modelName("us.anthropic.claude-haiku-4-5-20251001-v1:0")).toBe("claude-haiku-4-5-20251001");
    expect(modelName("anthropic.claude-3-v2")).toBe("claude-3");
    expect(modelName(null)).toBe("unknown");
  });

  it("names where a page's visitors went next", () => {
    const step = { path: "/#resume", hits: 25, sessions: 8, share: 0.62 };
    expect(funnelDetail(step, [{ from: "/#resume", to: "/#contact", weight: 6 }])).toBe("62% · then /#contact");
    expect(funnelDetail(step, [])).toBe("62%");
  });

  it("names an error by its kind and path", () => {
    expect(errorWhere({ name: "TypeError", path: "/#resume" })).toBe("TypeError · /#resume");
    expect(errorWhere({ name: "", path: "/" })).toBe("/");
    expect(errorWhere({ name: "", path: "" })).toBe("");
  });

  it("pages a card five rows at a time", () => {
    expect(CARD_PAGE_SIZE).toBe(5);
  });
});

describe("Visitors by city", () => {
  it("names a row by its city, or else its region, without repeating a part", () => {
    expect(placeParts(place())).toEqual({ name: "Charlotte", rest: "North Carolina, United States" });
    expect(placeParts(place({ city: null, region: "Virginia" }))).toEqual({ name: "Virginia", rest: "United States" });
    expect(placeParts(place({ city: "Osaka", region: "Osaka", country: "Japan" }))).toEqual({
      name: "Osaka",
      rest: "Japan",
    });
    expect(placeParts(place({ city: null, region: null, country: null })).name).toBe("Unknown");
    expect(placeTitle(place())).toBe("Charlotte, North Carolina, United States");
    expect(placeDetail(place())).toBe("North Carolina, United States · 6 sessions");
    expect(placeDetail(place({ region: null, country: null, sessions: 1 }))).toBe("1 session");
  });

  it("says how much of the window the places cover", () => {
    expect(placesMeta(report(), 30)).toBe("7 of 9 located");
    expect(placesNote(report())).toBe("Approximate, from IP address. 2 visitors have no stored location yet.");
    expect(placesNote(report({ located_visitors: 8 }))).toBe(
      "Approximate, from IP address. 1 visitor has no stored location yet.",
    );
    expect(placesNote(report({ located_visitors: 9 }))).toBeNull();
    expect(placesNote(report({ locations: [] }))).toBeNull();
  });

  it("names the whole-week window it shows when it differs from the tab's", () => {
    expect(placesMeta(report({ window_days: 28 }), 30)).toBe("7 of 9 located · last 28 days");
    expect(placesMeta(report({ window_days: 28 }), { startDate: "2026-09-01", endDate: "2026-09-28" })).toBe(
      "7 of 9 located",
    );
    expect(placesMeta(report({ total_visitors: 0, located_visitors: 0 }), 30)).toBeUndefined();
  });

  it("tells no stored place from no visitor at all", () => {
    expect(placesEmpty(report({ total_visitors: 5, located_visitors: 0, locations: [] }))).toBe(
      "None of this window's visitors has a stored location yet.",
    );
    expect(placesEmpty(report({ total_visitors: 0, located_visitors: 0, locations: [] }))).toBe(
      "No visitors in this window.",
    );
  });

  it("explains a 422 over a short or custom window, and nothing else", () => {
    expect(MIN_PLACE_WINDOW_DAYS).toBe(7);
    const short = { startDate: "2026-09-01", endDate: "2026-09-03" };
    const custom = { startDate: "2026-09-01", endDate: "2026-09-14" };
    expect(placesRefusal(422, short)).toBe("City counts are shown for windows of 7 days or more.");
    expect(placesRefusal(422, custom)).toBe("City counts are shown for the preset windows, not a custom range.");
    // The same status over a long enough preset window is a real failure.
    for (const days of [7, 30, 90, 365]) expect(placesRefusal(422, days)).toBeNull();
    // Any other failure is one too, whatever the window.
    expect(placesRefusal(500, short)).toBeNull();
    expect(placesRefusal(0, custom)).toBeNull();
    expect(placesRefusal(null, custom)).toBeNull();
  });
});
