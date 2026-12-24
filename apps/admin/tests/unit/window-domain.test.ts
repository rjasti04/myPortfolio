/** The window rules, ported from `admin-overview.js` and `date-range-picker.js` and their tests. */
import { describe, expect, it } from "vitest";
import {
  formatRangeLabel,
  isCustomWindow,
  parseIsoDate,
  rangeProblem,
  sameWindow,
  toIsoDate,
  toWindowQuery,
  windowDays,
  windowLabel,
} from "@/domain/window";

const NOW = Date.parse("2026-12-24T09:00:00Z");

describe("toWindowQuery", () => {
  it("asks for a rolling window by its days", () => {
    expect(toWindowQuery(7)).toBe("days=7");
    expect(toWindowQuery(365)).toBe("days=365");
    expect(toWindowQuery("90")).toBe("days=90");
  });

  it("asks for a custom range by its two dates, in either spelling", () => {
    expect(toWindowQuery({ startDate: "2026-09-01", endDate: "2026-09-14" })).toBe(
      "start_date=2026-09-01&end_date=2026-09-14",
    );
    expect(toWindowQuery({ start_date: "2026-09-01", end_date: "2026-09-14" })).toBe(
      "start_date=2026-09-01&end_date=2026-09-14",
    );
  });

  it("passes a query through, and falls back to 30 days", () => {
    expect(toWindowQuery("days=7")).toBe("days=7");
    expect(toWindowQuery({ days: 90 })).toBe("days=90");
    expect(toWindowQuery(null)).toBe("days=30");
    expect(toWindowQuery(undefined)).toBe("days=30");
    // Half a range is no range: the live function asks for the default.
    expect(toWindowQuery({ start_date: "2026-09-01" })).toBe("days=30");
  });
});

describe("the window's length", () => {
  it("counts a custom range with both ends", () => {
    expect(windowDays({ startDate: "2026-09-01", endDate: "2026-09-14" })).toBe(14);
    expect(windowDays({ startDate: "2026-09-01", endDate: "2026-09-01" })).toBe(1);
    expect(windowDays(90)).toBe(90);
    expect(windowDays(null)).toBe(30);
  });

  it("tells a custom range from a rolling window", () => {
    expect(isCustomWindow({ startDate: "2026-09-01", endDate: "2026-09-14" })).toBe(true);
    expect(isCustomWindow(30)).toBe(false);
    expect(isCustomWindow(null)).toBe(false);
  });

  it("is the same window only for the same days or the same two dates", () => {
    expect(sameWindow(30, 30)).toBe(true);
    expect(sameWindow(30, 7)).toBe(false);
    const range = { startDate: "2026-09-01", endDate: "2026-09-14" };
    expect(sameWindow(range, { ...range })).toBe(true);
    expect(sameWindow(range, { ...range, endDate: "2026-09-15" })).toBe(false);
    expect(sameWindow(14, range)).toBe(false);
  });
});

describe("dates", () => {
  // date-range-picker.test.js
  it("formats dates to ISO YYYY-MM-DD", () => {
    expect(toIsoDate(null)).toBe("");
    expect(toIsoDate(new Date(Date.UTC(2026, 9, 15)))).toBe("2026-10-15");
    expect(toIsoDate(new Date(Date.UTC(2026, 0, 5)))).toBe("2026-01-05");
  });

  it("parses valid ISO dates and rejects invalid ones", () => {
    expect(parseIsoDate("")).toBeNull();
    expect(parseIsoDate("invalid")).toBeNull();
    expect(parseIsoDate("2026-13-45")).toBeNull();
    expect(parseIsoDate("2026-02-30")).toBeNull();
    const parsed = parseIsoDate("2026-10-19");
    expect(parsed?.getUTCFullYear()).toBe(2026);
    expect(parsed?.getUTCMonth()).toBe(9);
    expect(parsed?.getUTCDate()).toBe(19);
  });

  it("formats range labels gracefully", () => {
    expect(formatRangeLabel(null, null, NOW)).toBe("Custom");
    expect(formatRangeLabel("2026-10-01", "2026-10-01", NOW)).toBe("Oct 1");
    expect(formatRangeLabel("2026-10-01", "2026-10-15", NOW)).toBe("Oct 1 – Oct 15");
    expect(formatRangeLabel("2025-12-20", "2026-01-03", NOW)).toBe("Dec 20, 2025 – Jan 3, 2026");
    expect(formatRangeLabel("2025-10-01", "2025-10-15", NOW)).toBe("Oct 1 – Oct 15, 2025");
  });

  it("names a window as its button does", () => {
    expect(windowLabel(7, NOW)).toBe("7 days");
    expect(windowLabel(365, NOW)).toBe("1 year");
    expect(windowLabel({ startDate: "2026-10-01", endDate: "2026-10-15" }, NOW)).toBe("Oct 1 – Oct 15");
  });
});

describe("a custom range", () => {
  it("may start and end on any day up to today, a year apart at most", () => {
    expect(rangeProblem("2026-12-01", "2026-12-24", NOW)).toBeNull();
    expect(rangeProblem("2026-12-24", "2026-12-24", NOW)).toBeNull();
    expect(rangeProblem("2025-12-24", "2026-12-24", NOW), "365 days apart is the most").toBeNull();
  });

  it("refuses a start after its end, a day after today, a longer span and a half-filled range", () => {
    expect(rangeProblem("2026-12-10", "2026-12-09", NOW)).toBe("The start date has to be on or before the end date.");
    expect(rangeProblem("2026-12-01", "2026-12-25", NOW)).toBe("Choose dates no later than today.");
    expect(rangeProblem("2025-12-23", "2026-12-24", NOW)).toBe("Choose a range of at most a year.");
    expect(rangeProblem("", "2026-12-24", NOW)).toBe("Choose a start date and an end date.");
    expect(rangeProblem("2026-02-30", "2026-03-02", NOW)).toBe("Choose a start date and an end date.");
  });
});
