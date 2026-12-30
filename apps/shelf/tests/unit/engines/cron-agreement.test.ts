// R10: the fields, the sentence, the dial and the list of runs always agree.
import {
  getNextRuns,
  parseCron,
  runsOnDay,
  translateCron,
  type CronFields,
  type CronRaw,
} from "@/engines/cron/cron.ts";
import { dragHours, hourAt, hourSpans, hourStep, point } from "@/engines/cron/dial.ts";
import { compact, describeField, FIELDS, splitFields, withField } from "@/engines/cron/fields.ts";

/** The same 500 schedules every time, so that a failure can be run again. */
function randomFrom(seed: number) {
  let state = seed;
  return () => {
    state = (state * 48271) % 2147483647;
    return state / 2147483647;
  };
}
const random = randomFrom(20261230);
const whole = (min: number, max: number) => min + Math.floor(random() * (max - min + 1));

function part(min: number, max: number): string {
  const [a, b] = [whole(min, max), whole(min, max)].sort((x, y) => x - y) as [number, number];
  const step = whole(1, Math.max(2, Math.floor((max - min) / 2)));
  const forms = [
    `${a}`,
    `${a}-${b}`,
    `${a}-${b}/${step}`,
    `${a}/${step}`,
    `${a},${whole(min, max)},${b}`,
    `${a},${a}-${b}`,
  ];
  return forms[whole(0, forms.length - 1)]!;
}
const field = (min: number, max: number, share: number) =>
  random() < share ? "*" : random() < 0.25 ? `*/${whole(1, max)}` : part(min, max);

const SCHEDULES = Array.from({ length: 500 }, () =>
  [field(0, 59, 0.15), field(0, 23, 0.25), field(1, 31, 0.6), field(1, 12, 0.75), field(0, 7, 0.55)].join(" "),
);
const FROM = new Date("2026-03-01T10:20:30Z");
const DAY = 24 * 60 * 60 * 1000;

const parsed = (expr: string): { rawParts: CronRaw; fields: CronFields } => {
  const result = parseCron(expr);
  if (!result.valid) throw new Error(`${expr}: ${result.error}`);
  return result;
};

/** Cron read the slow way: every minute of 45 days is asked whether it is one. */
function runsByAsking(expr: string, days: number): string[] {
  const schedule = parsed(expr);
  const { fields } = schedule;
  const runs: string[] = [];
  for (let day = Date.UTC(2026, 2, 1); day < Date.UTC(2026, 2, 1) + days * DAY; day += DAY) {
    const date = new Date(day);
    if (!fields.months.includes(date.getUTCMonth() + 1) || !runsOnDay(schedule, date)) continue;
    for (const hour of fields.hours) {
      for (const minute of fields.minutes) {
        const instant = day + (hour * 60 + minute) * 60_000;
        if (instant > FROM.getTime()) runs.push(new Date(instant).toISOString());
      }
    }
  }
  return runs;
}

test("500 schedules: the runs are the minutes the fields name, and no others", () => {
  for (const expr of SCHEDULES) {
    const asked = runsByAsking(expr, 45).slice(0, 10);
    const listed = getNextRuns(expr, 10, FROM, "UTC").map(({ iso }) => iso);
    expect(listed.slice(0, asked.length), expr).toEqual(asked);
  }
});

test("500 schedules: every run falls in an hour the dial lights and on a day the buttons press", () => {
  for (const expr of SCHEDULES) {
    const schedule = parsed(expr);
    const lit = new Set(hourSpans(schedule.fields.hours).flatMap(([from, to]) => dragHours(from, to - from - 1)));
    expect(
      [...lit].sort((a, b) => a - b),
      expr,
    ).toEqual(schedule.fields.hours);
    for (const { date } of getNextRuns(expr, 5, FROM, "UTC")) {
      expect(lit.has(date.getUTCHours()), expr).toBe(true);
      expect(schedule.fields.minutes, expr).toContain(date.getUTCMinutes());
      expect(runsOnDay(schedule, date), expr).toBe(true);
    }
  }
});

test("500 schedules: a time the sentence names is a time it runs", () => {
  for (const expr of SCHEDULES) {
    const { fields } = parsed(expr);
    const sentence = translateCron(expr).translation!;
    for (const [, hour, minute, half] of sentence.matchAll(/(\d+):(\d\d) (AM|PM)/g)) {
      const hour24 = (Number(hour) % 12) + (half === "PM" ? 12 : 0);
      expect(fields.hours, `${expr}: ${sentence}`).toContain(hour24);
      // "during the 9:00 AM hour" names the hour and not a run.
      if (!sentence.includes("during the")) expect(fields.minutes, `${expr}: ${sentence}`).toContain(Number(minute));
    }
  }
});

test("500 schedules: writing a field back in shorthand changes nothing", () => {
  for (const expr of SCHEDULES) {
    const { fields } = parsed(expr);
    const hours = withField(expr, 1, compact(fields.hours, 24));
    expect(parsed(hours).fields, expr).toEqual(fields);
    expect(hours.split(" ").toSpliced(1, 1)).toEqual(expr.split(" ").toSpliced(1, 1));
    const days = withField(expr, 4, compact(fields.daysOfWeek, 7));
    expect(parsed(days).fields.daysOfWeek, expr).toEqual(fields.daysOfWeek);
  }
});

test("shorthand is what a person would write", () => {
  expect(compact([9, 10, 11, 12, 13, 14, 15, 16, 17], 24)).toBe("9-17");
  expect(compact([22, 23, 0, 1, 2], 24)).toBe("0-2,22,23");
  expect(compact([1, 2, 3, 4, 5], 7)).toBe("1-5");
  expect(compact([0, 6], 7)).toBe("0,6");
  expect(compact([3, 1, 3], 7)).toBe("1,3");
  expect(compact([0, 1, 2, 3, 4, 5, 6], 7)).toBe("*");
});

test("a field can be edited while the expression is unfinished", () => {
  expect(splitFields("*/15 9")).toEqual(["*/15", "9", "", "", ""]);
  expect(withField("*/15 9", 1, "9-17")).toBe("*/15 9-17 * * *");
  expect(withField("@daily", 1, "6")).toBe("0 6 * * *");
  expect(withField("0 9 * * *", 0, " ")).toBe("* 9 * * *");
});

test("each field says what it comes to", () => {
  const say = (expr: string) => {
    const { fields } = parsed(expr);
    return FIELDS.map((field, i) => describeField(field, expr.split(" ")[i]!, fields[field.values]));
  };
  expect(say("*/15 9-17 * * 1-5")).toEqual([
    "every 15 minutes",
    "9 AM to 5 PM",
    "every day",
    "every month",
    "Mon to Fri",
  ]);
  expect(say("0,30 9 1,15 JAN-MAR 0,6")).toEqual(["0, 30", "9 AM", "1, 15", "Jan to Mar", "Sat, Sun"]);
  expect(say("* * * * *")).toEqual(["every minute", "every hour", "every day", "every month", "every day"]);
  // Not “every 40 minutes”, and not “every 7”.
  expect(say("*/40 */5 */7 */6 */2")).toEqual([
    "0, 40",
    "5 hours",
    "1, 8, 15, 22, 29",
    "every 6 months",
    "Tue, Thu, Sat, Sun",
  ]);
  expect(say("*/7 * 1-7 * *")).toEqual(["9 times an hour", "every hour", "1 to 7", "every month", "every day"]);
});

describe("the dial", () => {
  test("a point on it is the hour drawn there", () => {
    for (let hour = 0; hour < 24; hour += 1) {
      expect(hourAt(...point(160, hour * 15 + 1))).toBe(hour);
      expect(hourAt(...point(160, hour * 15 + 14))).toBe(hour);
    }
  });

  test("a drag forward over midnight, and one back, cover the hours between", () => {
    expect(dragHours(22, 4)).toEqual([22, 23, 0, 1, 2]);
    expect(dragHours(10, -2)).toEqual([8, 9, 10]);
    expect(dragHours(1, -3)).toEqual([22, 23, 0, 1]);
    expect(dragHours(5, 0)).toEqual([5]);
    expect(dragHours(5, 40)).toHaveLength(24);
  });

  test("one move of the pointer goes the short way round", () => {
    expect(hourStep(23, 0)).toBe(1);
    expect(hourStep(0, 23)).toBe(-1);
    expect(hourStep(9, 12)).toBe(3);
  });

  test("hours in a row are one span, also over midnight", () => {
    expect(hourSpans([9, 10, 11, 14])).toEqual([
      [9, 12],
      [14, 15],
    ]);
    expect(hourSpans([0, 1, 22, 23])).toEqual([[22, 26]]);
    expect(hourSpans(Array.from({ length: 24 }, (_, i) => i))).toEqual([[0, 24]]);
  });
});
