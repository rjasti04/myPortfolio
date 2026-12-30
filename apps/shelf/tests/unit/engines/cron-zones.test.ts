import { getNextRuns, parseCron } from "@/engines/cron/cron.ts";
import engine from "../../carry-over/cron-engine.json";

const list = (expr: string, from: string, zone: string, count = 4) =>
  getNextRuns(expr, count, new Date(from), zone).map(({ iso, change }) => [iso.replace(":00.000Z", "Z"), change]);

const NEW_YORK = "America/New_York";

test("the live page's answers are still the answers", () => {
  for (const { expr, runs } of engine.cases) {
    const now = getNextRuns(expr, 4, new Date(engine.from), engine.zone);
    expect(
      now.map(({ iso, relative }) => [iso, relative]),
      expr,
    ).toEqual(runs);
    expect(now.every(({ change }) => change === null)).toBe(true);
  }
});

test("a number with something after it is a slip, not a number", () => {
  for (const expr of ["5x * * * *", "1O * * * *", "*/5abc * * * *", "0 9-17h * * *", "0 1.5 * * *"]) {
    expect(parseCron(expr).valid, expr).toBe(false);
  }
});

describe("the hour the clocks skip (New York, 8 March 2026: 2 AM becomes 3 AM)", () => {
  test("a job set for that hour runs once, at the jump, and is marked", () => {
    expect(list("30 2 * * *", "2026-03-07T12:00:00Z", NEW_YORK, 2)).toEqual([
      ["2026-03-08T07:00Z", "skipped"],
      ["2026-03-09T06:30Z", null],
    ]);
  });

  test("a job set for several times in that hour still runs once at the jump", () => {
    for (const minutes of ["0,30", "0-59"]) {
      expect(list(`${minutes} 2 * * *`, "2026-03-07T12:00:00Z", NEW_YORK, 2)).toEqual([
        ["2026-03-08T07:00Z", "skipped"],
        ["2026-03-09T06:00Z", null],
      ]);
    }
  });

  test("a job that repeats follows the clock past it, with nothing to mark", () => {
    expect(list("*/30 * * * *", "2026-03-08T06:00:00Z", NEW_YORK)).toEqual([
      ["2026-03-08T06:30Z", null],
      ["2026-03-08T07:00Z", null],
      ["2026-03-08T07:30Z", null],
      ["2026-03-08T08:00Z", null],
    ]);
  });
});

describe("the hour the clocks repeat (New York, 1 November 2026: 2 AM becomes 1 AM)", () => {
  test("a job set for that hour runs the first time round, and is marked", () => {
    expect(list("30 1 * * *", "2026-10-31T12:00:00Z", NEW_YORK, 2)).toEqual([
      ["2026-11-01T05:30Z", "repeated"],
      ["2026-11-02T06:30Z", null],
    ]);
  });

  test("a job that repeats runs through it twice, in order", () => {
    expect(list("*/30 * * * *", "2026-11-01T05:00:00Z", NEW_YORK, 5)).toEqual([
      ["2026-11-01T05:30Z", "repeated"],
      ["2026-11-01T06:00Z", "repeated"],
      ["2026-11-01T06:30Z", "repeated"],
      ["2026-11-01T07:00Z", null],
      ["2026-11-01T07:30Z", null],
    ]);
  });

  test("asked in the middle of it, the second time round is still to come", () => {
    // 1:45 AM, the first one. 1:00 and 1:30 come again before 2:00.
    expect(list("*/30 * * * *", "2026-11-01T05:45:00Z", NEW_YORK, 3)).toEqual([
      ["2026-11-01T06:00Z", "repeated"],
      ["2026-11-01T06:30Z", "repeated"],
      ["2026-11-01T07:00Z", null],
    ]);
  });
});

test("a half-hour change is handled like any other (Lord Howe Island, 4 October 2026)", () => {
  // 2:00 becomes 2:30 there.
  expect(list("15 2 * * *", "2026-10-03T00:00:00Z", "Australia/Lord_Howe", 2)).toEqual([
    ["2026-10-03T15:30Z", "skipped"],
    ["2026-10-04T15:15Z", null],
  ]);
});

test("a zone ahead of UTC changes at its own hour (Berlin, 29 March 2026)", () => {
  expect(list("30 2 * * *", "2026-03-28T12:00:00Z", "Europe/Berlin", 2)).toEqual([
    ["2026-03-29T01:00Z", "skipped"],
    ["2026-03-30T00:30Z", null],
  ]);
});
