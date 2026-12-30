/**
 * Parser, sentence builder and next-run calculator for standard five-field cron:
 *   minute (0-59) | hour (0-23) | day of month (1-31) | month (1-12) | weekday (0-6)
 */

export interface CronFields {
  minutes: number[];
  hours: number[];
  daysOfMonth: number[];
  months: number[];
  daysOfWeek: number[];
}

export interface CronRaw {
  minute: string;
  hour: string;
  dayOfMonth: string;
  month: string;
  dayOfWeek: string;
}

export type CronResult = { valid: true; rawParts: CronRaw; fields: CronFields } | { valid: false; error: string };

/**
 * What the clock change does to a run (R10). `skipped`: that wall time does not
 * exist that day, so the run is shown at the moment the clocks jump. `repeated`:
 * it comes round twice.
 */
export type ClockChange = "skipped" | "repeated";

export interface CronRun {
  date: Date;
  timeZone: string;
  iso: string;
  localDate: string;
  localTime: string;
  relative: string;
  change: ClockChange | null;
}

const MONTH_NAMES = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];

const FULL_MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

const DAY_NAMES = ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"];
const FULL_DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

const FIELD_RANGES: { name: string; min: number; max: number; names: string[] | null }[] = [
  { name: "minute", min: 0, max: 59, names: null },
  { name: "hour", min: 0, max: 23, names: null },
  { name: "dayOfMonth", min: 1, max: 31, names: null },
  { name: "month", min: 1, max: 12, names: MONTH_NAMES },
  { name: "dayOfWeek", min: 0, max: 7, names: DAY_NAMES }, // 7 normalized to 0 (Sunday)
];

/**
 * Normalizes string tokens (e.g. JAN -> 1, MON -> 1, 7 -> 0 for Sunday).
 */
function normalizeToken(token: string, fieldIndex: number): number | null {
  const upper = token.toUpperCase();
  const field = FIELD_RANGES[fieldIndex]!;

  if (field.names) {
    const idx = field.names.indexOf(upper);
    if (idx !== -1) {
      return fieldIndex === 3 ? idx + 1 : idx; // Month is 1-indexed, dayOfWeek is 0-indexed
    }
  }

  if (!/^\d+$/.test(token)) return null;
  const num = Number(token);

  // In cron, dayOfWeek 7 is Sunday (same as 0). Retain 7 during tokenization so range checks (e.g. 1-7) succeed, then normalize to 0 when inserting into values.
  return num;
}

/**
 * Parses a single cron field (e.g. "*", "5", "1-5", "* / 15", "1,2,5-10/2")
 * into a sorted array of matching integer values.
 */
function parseField(fieldStr: string, fieldIndex: number): number[] {
  const { min, max, name } = FIELD_RANGES[fieldIndex]!;
  const trimmed = fieldStr.trim();
  if (!trimmed) {
    throw new Error(`Empty ${name} field`);
  }

  const values = new Set<number>();
  const subTokens = trimmed.split(",");

  for (const rawToken of subTokens) {
    const token = rawToken.trim();
    if (!token) throw new Error(`Invalid empty value in ${name} field`);

    // Handle step (e.g. */15, 10-30/5, 5/10)
    let step = 1;
    let rangePart = token;

    if (token.includes("/")) {
      const parts = token.split("/");
      if (parts.length !== 2) {
        throw new Error(`Invalid step syntax '${token}' in ${name}`);
      }
      rangePart = parts[0]!;
      step = /^\d+$/.test(parts[1]!) ? Number(parts[1]) : 0;
      if (step <= 0) {
        throw new Error(`Invalid step value '${parts[1]}' in ${name}`);
      }
    }

    let start = min;
    let end = fieldIndex === 4 ? 6 : max;

    if (rangePart === "*") {
      start = min;
      end = fieldIndex === 4 ? 6 : max;
    } else if (rangePart.includes("-")) {
      const rangeParts = rangePart.split("-");
      if (rangeParts.length !== 2) {
        throw new Error(`Invalid range syntax '${rangePart}' in ${name}`);
      }
      const s = normalizeToken(rangeParts[0]!, fieldIndex);
      const e = normalizeToken(rangeParts[1]!, fieldIndex);
      if (s === null || e === null) {
        throw new Error(`Invalid range endpoints '${rangePart}' in ${name}`);
      }
      if (s < min || s > max || e < min || e > max) {
        throw new Error(`Range '${rangePart}' out of bounds (${min}-${max}) in ${name}`);
      }
      if (s > e) {
        throw new Error(`Range start '${s}' is greater than end '${e}' in ${name}`);
      }
      start = s;
      end = e;
    } else {
      const val = normalizeToken(rangePart, fieldIndex);
      if (val === null || val < min || val > max) {
        throw new Error(`Value '${rangePart}' out of bounds (${min}-${max}) in ${name}`);
      }
      if (token.includes("/")) {
        start = val;
        // Sunday written as 7 is the last day it can start from.
        end = fieldIndex === 4 ? Math.max(6, val) : max;
      } else {
        values.add(fieldIndex === 4 && val === 7 ? 0 : val);
        continue;
      }
    }

    for (let i = start; i <= end; i += step) {
      values.add(fieldIndex === 4 && i === 7 ? 0 : i);
    }
  }

  return Array.from(values).sort((a, b) => a - b);
}

/**
 * The six macros defined by the standard crontab, and their canonical
 * five-field forms.
 *
 * These are what a real crontab and a Kubernetes CronJob manifest are full of,
 * so an inspector that rejected them was refusing the expressions people
 * actually have in front of them. `@reboot` is deliberately absent: it has no
 * schedule to expand to, and pretending otherwise would be worse than saying
 * it is not a schedule.
 */
export const CRON_MACROS: Record<string, string> = {
  "@yearly": "0 0 1 1 *",
  "@annually": "0 0 1 1 *",
  "@monthly": "0 0 1 * *",
  "@weekly": "0 0 * * 0",
  "@daily": "0 0 * * *",
  "@midnight": "0 0 * * *",
  "@hourly": "0 * * * *",
};

/**
 * Expand a macro to its five-field form. Anything else is returned unchanged,
 * so this is safe to run over every expression before parsing.
 */
export function expandMacro(cronExpr: string): string {
  const token = cronExpr.trim().toLowerCase();
  return Object.prototype.hasOwnProperty.call(CRON_MACROS, token) ? CRON_MACROS[token]! : cronExpr;
}

/** Validates and parses a five-field expression, or a macro that stands for one. */
export function parseCron(cronExpr: string): CronResult {
  const raw = cronExpr.trim();

  if (raw.startsWith("@") && !Object.prototype.hasOwnProperty.call(CRON_MACROS, raw.toLowerCase())) {
    const known = Object.keys(CRON_MACROS).join(", ");
    return {
      valid: false,
      error:
        raw.toLowerCase() === "@reboot"
          ? "@reboot fires once at startup — it has no schedule to show."
          : `Unknown macro ${raw}. The standard ones are ${known}.`,
    };
  }

  const parts = expandMacro(raw).split(/\s+/);
  if (parts.length !== 5) {
    // A 6-field expression is nearly always Quartz, whose extra leading field
    // is seconds. Naming that is worth more than a field count.
    if (parts.length === 6 || parts.length === 7) {
      return {
        valid: false,
        error: `Found ${parts.length} fields. This looks like a Quartz expression — drop the leading seconds field to get the standard 5.`,
      };
    }
    return {
      valid: false,
      error: `Expected exactly 5 fields (minute, hour, day, month, weekday), but found ${parts.length}.`,
    };
  }

  const [minute, hour, dayOfMonth, month, dayOfWeek] = parts as [string, string, string, string, string];
  try {
    const minutes = parseField(minute, 0);
    const hours = parseField(hour, 1);
    const daysOfMonth = parseField(dayOfMonth, 2);
    const months = parseField(month, 3);
    const daysOfWeek = parseField(dayOfWeek, 4);

    return {
      valid: true,
      rawParts: { minute, hour, dayOfMonth, month, dayOfWeek },
      fields: {
        minutes,
        hours,
        daysOfMonth,
        months,
        daysOfWeek,
      },
    };
  } catch (err) {
    return { valid: false, error: (err as Error).message };
  }
}

/**
 * Formats a two-digit number.
 */
function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

/**
 * Converts 24-hour hour into 12-hour format string (e.g. 9 -> "9:00 AM", 15 -> "3:00 PM").
 */
export function formatTime12(h: number, m = 0): string {
  const period = h >= 12 ? "PM" : "AM";
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${pad2(m)} ${period}`;
}

/** True when the values follow one another with no gap, so "from A to B" is the whole truth. */
function isRun(values: number[]): boolean {
  return values.length > 1 && values.every((n, i) => i === 0 || n === values[i - 1]! + 1);
}

/** ["a", "b", "c"] -> "a, b and c". */
function joinAnd(items: string[]): string {
  return items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}

/** The step, if it divides its cycle evenly. A step of 40 fires at :00 and :40, which is not every 40 minutes. */
function evenStep(raw: string, cycle: number): number {
  const step = raw.startsWith("*/") ? Number(raw.slice(2)) : 0;
  return step > 0 && cycle % step === 0 ? step : 0;
}

/**
 * Translates a valid 5-part cron expression to clean, natural human English.
 * Times come from the parsed fields, never from the raw text, so the sentence
 * names the first and last runs `getNextRuns` lists.
 */
export function translateCron(cronExpr: string): { valid: boolean; error?: string; translation: string | null } {
  const parsed = parseCron(cronExpr);
  if (!parsed.valid) {
    return { valid: false, error: parsed.error, translation: null };
  }

  const { rawParts, fields } = parsed;
  const mRaw = rawParts.minute;
  const hRaw = rawParts.hour;
  const domRaw = rawParts.dayOfMonth;
  const monRaw = rawParts.month;
  const dowRaw = rawParts.dayOfWeek;

  const minuteStep = evenStep(mRaw, 60);
  const hourStep = evenStep(hRaw, 24);

  // Common complete presets
  if (mRaw === "*" && hRaw === "*" && domRaw === "*" && monRaw === "*" && dowRaw === "*") {
    return { valid: true, translation: "Every minute" };
  }
  if (minuteStep && hRaw === "*" && domRaw === "*" && monRaw === "*" && dowRaw === "*") {
    return { valid: true, translation: `Every ${minuteStep} minutes` };
  }
  if (mRaw === "0" && hRaw === "*" && domRaw === "*" && monRaw === "*" && dowRaw === "*") {
    return { valid: true, translation: "Every hour, at the start of the hour" };
  }
  if (mRaw === "0" && hourStep && domRaw === "*" && monRaw === "*" && dowRaw === "*") {
    return { valid: true, translation: `Every ${hourStep} hours, on the hour` };
  }
  if (mRaw === "0" && hRaw === "0" && domRaw === "*" && monRaw === "*" && dowRaw === "*") {
    return { valid: true, translation: "Every day at midnight (12:00 AM)" };
  }
  if (mRaw === "0" && hRaw === "12" && domRaw === "*" && monRaw === "*" && dowRaw === "*") {
    return { valid: true, translation: "Every day at noon (12:00 PM)" };
  }
  if (mRaw === "0" && hRaw === "0" && domRaw === "1" && monRaw === "*" && dowRaw === "*") {
    return { valid: true, translation: "At midnight (12:00 AM), on the first day of every month" };
  }
  if (mRaw === "0" && hRaw === "0" && domRaw === "1" && monRaw === "1" && dowRaw === "*") {
    return { valid: true, translation: "At midnight (12:00 AM), on January 1st" };
  }

  // 1. Minute part
  let minuteDesc = "";
  if (mRaw === "*") {
    minuteDesc = "Every minute";
  } else if (minuteStep) {
    minuteDesc = `Every ${minuteStep} minutes`;
  } else if (fields.minutes.length === 1) {
    // will be merged with hour
    minuteDesc = `at minute ${fields.minutes[0]}`;
  } else if (fields.minutes.length <= 5) {
    minuteDesc = `at minutes ${fields.minutes.join(", ")}`;
  } else {
    minuteDesc = `at ${fields.minutes.length} select minutes`;
  }

  // 2. Hour part
  let hourDesc = "";
  if (hRaw === "*") {
    if (mRaw === "*") {
      hourDesc = "";
    } else {
      hourDesc = "of every hour";
    }
  } else if (hourStep) {
    hourDesc = `past every ${hourStep} hours`;
  } else if (fields.hours.length === 1) {
    if (fields.minutes.length === 1) {
      // Precise time: "At 09:15 AM"
      minuteDesc = `At ${formatTime12(fields.hours[0]!, fields.minutes[0])}`;
      hourDesc = "";
    } else {
      hourDesc = `during the ${formatTime12(fields.hours[0]!)} hour`;
    }
  } else if (hRaw.includes("-") && isRun(fields.hours)) {
    // The last run is the last minute of the last hour: 9-17 with */15 ends at 5:45 PM.
    const first = formatTime12(fields.hours[0]!, fields.minutes[0]);
    const last = formatTime12(fields.hours.at(-1)!, fields.minutes.at(-1));
    hourDesc = `from ${first} to ${last}`;
  } else if (fields.minutes.length === 1) {
    minuteDesc = `At ${joinAnd(fields.hours.map((h) => formatTime12(h, fields.minutes[0])))}`;
  } else {
    hourDesc = `during the ${joinAnd(fields.hours.map((h) => formatTime12(h)))} hours`;
  }

  // Combine time description
  let timeClause = "";
  if (minuteDesc && hourDesc) {
    timeClause = `${minuteDesc}, ${hourDesc}`;
  } else {
    timeClause = minuteDesc || hourDesc;
  }

  // 3. Day of month
  let domClause = "";
  if (domRaw !== "*") {
    if (domRaw.startsWith("*/")) {
      domClause = `every ${domRaw.slice(2)} days`;
    } else if (fields.daysOfMonth.length === 1) {
      domClause = `on day ${fields.daysOfMonth[0]}`;
    } else if (domRaw.includes("-") && isRun(fields.daysOfMonth)) {
      domClause = `from day ${fields.daysOfMonth[0]} to ${fields.daysOfMonth.at(-1)}`;
    } else {
      domClause = `on days ${fields.daysOfMonth.join(", ")}`;
    }
  }

  // 4. Month
  let monthClause = "";
  if (monRaw !== "*") {
    if (monRaw.startsWith("*/")) {
      monthClause = `every ${monRaw.slice(2)} months`;
    } else if (fields.months.length === 1) {
      monthClause = `in ${FULL_MONTHS[fields.months[0]! - 1]}`;
    } else if (monRaw.includes("-") && isRun(fields.months)) {
      const mStart = fields.months[0]!;
      const mEnd = fields.months.at(-1)!;
      monthClause = `from ${FULL_MONTHS[mStart - 1]} through ${FULL_MONTHS[mEnd - 1]}`;
    } else {
      const monthNames = fields.months.map((m) => FULL_MONTHS[m - 1]);
      monthClause = `in ${monthNames.join(", ")}`;
    }
  }

  // 5. Day of week
  let dowClause = "";
  if (dowRaw !== "*") {
    // Sunday last, so 5-7 is one run (Friday through Sunday) and not Sunday through Saturday.
    const weekDays = fields.daysOfWeek.map((day) => day || 7).sort((a, b) => a - b);
    if (dowRaw === "1-5") {
      dowClause = "Monday through Friday";
    } else if (dowRaw === "0,6" || dowRaw === "6,0" || dowRaw === "7,6" || dowRaw === "6,7") {
      dowClause = "on weekends (Saturday and Sunday)";
    } else if (fields.daysOfWeek.length === 1) {
      dowClause = `on ${FULL_DAYS[fields.daysOfWeek[0]!]}`;
    } else if (dowRaw.includes("-") && isRun(weekDays)) {
      dowClause = `${FULL_DAYS[weekDays[0]!]} through ${FULL_DAYS[weekDays.at(-1)! % 7]}`;
    } else {
      const dayNames = weekDays.map((d) => FULL_DAYS[d % 7]);
      dowClause = `on ${dayNames.join(", ")}`;
    }
  }

  // Assemble the natural sentence
  const segments = [timeClause];

  if (domClause && dowClause) {
    // POSIX cron specifies that if both are specified, it matches either (OR)
    segments.push(`${domClause} or ${dowClause}`);
  } else if (domClause) {
    segments.push(domClause);
  } else if (dowClause) {
    segments.push(dowClause);
  }

  if (monthClause) {
    segments.push(monthClause);
  }

  let result = segments.filter(Boolean).join(", ");
  // Capitalize first character
  if (result.length > 0) {
    result = result.charAt(0).toUpperCase() + result.slice(1);
  }

  return {
    valid: true,
    translation: result,
  };
}

/**
 * Computes human-friendly relative time diff (e.g. "in 5 minutes", "in 2 hours").
 */
export function getRelativeTimeStr(targetDate: Date, baseDate: Date): string {
  const diffMs = targetDate.getTime() - baseDate.getTime();
  if (diffMs <= 0) return "now";

  const diffSec = Math.floor(diffMs / 1000);
  if (diffSec < 60) return `in ${diffSec}s`;

  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `in ${diffMin} min${diffMin === 1 ? "" : "s"}`;

  const diffHours = Math.floor(diffMin / 60);
  const remMin = diffMin % 60;
  if (diffHours < 24) {
    if (remMin === 0) return `in ${diffHours} hr${diffHours === 1 ? "" : "s"}`;
    return `in ${diffHours} hr${diffHours === 1 ? "" : "s"} ${remMin}m`;
  }

  const diffDays = Math.floor(diffHours / 24);
  const remHours = diffHours % 24;
  if (diffDays < 30) {
    if (remHours === 0) return `in ${diffDays} day${diffDays === 1 ? "" : "s"}`;
    return `in ${diffDays}d ${remHours}h`;
  }

  return `in ${diffDays} days`;
}

/*
 * Time zones. A cron expression is wall clock: `0 9 * * *` means nine in the
 * morning where the scheduler runs, which is often not where the visitor is. So
 * the fields are read in the chosen zone rather than a local result relabelled.
 *
 * The trick throughout is a "wall-clock instant": a timestamp whose UTC fields
 * hold the zone's local fields. The minute walk runs in that space with UTC
 * getters, and only the matches are turned back into real instants.
 */
const zoneFormatters = new Map<string, Intl.DateTimeFormat>();

function formatterFor(timeZone: string): Intl.DateTimeFormat {
  let dtf = zoneFormatters.get(timeZone);
  if (!dtf) {
    dtf = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    zoneFormatters.set(timeZone, dtf);
  }
  return dtf;
}

/** The zone's wall clock at `instantMs`, encoded as a UTC timestamp. */
export function wallClockAt(instantMs: number, timeZone: string): number {
  const parts = formatterFor(timeZone).formatToParts(new Date(instantMs));
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  return Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second"));
}

/** How far the zone runs ahead of UTC at `instantMs`, in ms. */
const zoneOffsetMs = (instantMs: number, timeZone: string) =>
  wallClockAt(instantMs, timeZone) - Math.floor(instantMs / 1000) * 1000;

const HALF_DAY = 12 * 60 * 60 * 1000;

/** The first instant after `fromMs` at which the zone runs at another offset, to the second. */
function clockJump(fromMs: number, toMs: number, timeZone: string): number {
  const before = zoneOffsetMs(fromMs, timeZone);
  let low = fromMs;
  let high = toMs;
  while (high - low > 1000) {
    const middle = Math.floor((low + high) / 2000) * 1000;
    if (zoneOffsetMs(middle, timeZone) === before) low = middle;
    else high = middle;
  }
  return high;
}

/**
 * A wall time as real instants: one on an ordinary day, two in the hour that the
 * clocks repeat, and none in the hour they skip, where `jump` is the moment they do.
 */
function instantsOf(wallMs: number, timeZone: string): { instants: number[]; jump: number | null } {
  // No zone is more than 14 hours from UTC, so half a day each side of the guess
  // spans any change near it, and one side is always the offset before it.
  const guess = wallMs - zoneOffsetMs(wallMs, timeZone);
  const offsets = new Set([zoneOffsetMs(guess - HALF_DAY, timeZone), zoneOffsetMs(guess + HALF_DAY, timeZone)]);
  const instants = [...offsets]
    .map((offset) => wallMs - offset)
    .filter((instant) => wallClockAt(instant, timeZone) === wallMs)
    .sort((a, b) => a - b);
  return { instants, jump: instants.length ? null : clockJump(guess - HALF_DAY, guess + HALF_DAY, timeZone) };
}

/** The browser's own zone, used when the caller names none. */
export function resolveLocalTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

/** Whether a day is one the schedule names. With both day fields set, cron runs when either matches. */
export function runsOnDay(parsed: { rawParts: CronRaw; fields: CronFields }, day: Date): boolean {
  const { rawParts, fields } = parsed;
  const byDate = rawParts.dayOfMonth !== "*";
  const byWeekday = rawParts.dayOfWeek !== "*";
  const dateMatches = fields.daysOfMonth.includes(day.getUTCDate());
  const weekdayMatches = fields.daysOfWeek.includes(day.getUTCDay());
  if (byDate && byWeekday) return dateMatches || weekdayMatches;
  return (!byDate || dateMatches) && (!byWeekday || weekdayMatches);
}

/**
 * The next `count` runs after `fromDate`, read on the clock of `timeZone`.
 *
 * On the day the clocks change this follows crond's own rule. A schedule that
 * repeats through the day (`*` in the minute or the hour) follows the running
 * clock: nothing is missed in the hour that is skipped, and it runs both times
 * through the hour that is repeated. A schedule for a set time runs once: at the
 * jump if its time was skipped, and the first time round if it is repeated. Both
 * are marked, because schedulers other than crond differ on them.
 */
export function getNextRuns(cronExpr: string, count = 10, fromDate = new Date(), timeZone?: string): CronRun[] {
  const zone = timeZone || resolveLocalTimeZone();
  const parsed = parseCron(cronExpr);
  if (!parsed.valid) return [];

  const { rawParts, fields } = parsed;
  const minuteSet = new Set(fields.minutes);
  const hourSet = new Set(fields.hours);
  const monthSet = new Set(fields.months);
  const isRepeating = rawParts.minute.startsWith("*") || rawParts.hour.startsWith("*");

  const dateOptions: Intl.DateTimeFormatOptions = {
    timeZone: zone,
    weekday: "short",
    year: "numeric",
    month: "short",
    day: "numeric",
  };
  const timeOptions: Intl.DateTimeFormatOptions = {
    timeZone: zone,
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  };
  const runs: CronRun[] = [];
  let lastJump: number | null = null;
  const add = (instant: number, change: ClockChange | null) => {
    if (instant <= fromDate.getTime()) return;
    const date = new Date(instant);
    runs.push({
      date,
      timeZone: zone,
      iso: date.toISOString(),
      localDate: date.toLocaleDateString(undefined, dateOptions),
      localTime: date.toLocaleTimeString(undefined, timeOptions),
      relative: getRelativeTimeStr(date, fromDate),
      change,
    });
  };

  // `curr` holds the zone's wall clock in its UTC fields, so every getter below
  // is a UTC getter and every step is a step of the zone's clock. It starts three
  // hours back: just after the clocks go back, the wall clock has times to come
  // that read earlier than now.
  const curr = new Date(wallClockAt(fromDate.getTime(), zone) - 3 * 60 * 60 * 1000);
  curr.setUTCSeconds(0, 0);

  // Up to five years, which is what bounds a date that never comes, such as 31 February.
  const maxSearchMinutes = 5 * 365 * 24 * 60;
  let iterations = 0;

  // A repeated hour comes out of order until it is sorted, so the walk goes on two hours past the last run it needs.
  let end = Infinity;
  while (curr.getTime() < end && iterations < maxSearchMinutes) {
    if (end === Infinity && runs.length >= count) end = curr.getTime() + 2 * 60 * 60 * 1000;
    if (!monthSet.has(curr.getUTCMonth() + 1)) {
      curr.setUTCMonth(curr.getUTCMonth() + 1, 1);
      curr.setUTCHours(0, 0, 0, 0);
      iterations += 60;
      continue;
    }
    if (!runsOnDay(parsed, curr)) {
      curr.setUTCDate(curr.getUTCDate() + 1);
      curr.setUTCHours(0, 0, 0, 0);
      iterations += 60;
      continue;
    }
    if (!hourSet.has(curr.getUTCHours())) {
      curr.setUTCHours(curr.getUTCHours() + 1, 0, 0, 0);
      iterations += 30;
      continue;
    }
    if (minuteSet.has(curr.getUTCMinutes())) {
      const { instants, jump } = instantsOf(curr.getTime(), zone);
      const isTwice = instants.length > 1;
      if (jump !== null) {
        // Every time in the skipped hour comes here, and all of them are one run.
        if (!isRepeating && jump !== lastJump) add(jump, "skipped");
        lastJump = jump;
      } else if (isRepeating) {
        for (const instant of instants) add(instant, isTwice ? "repeated" : null);
      } else {
        add(instants[0]!, isTwice ? "repeated" : null);
      }
    }
    curr.setUTCMinutes(curr.getUTCMinutes() + 1);
    iterations += 1;
  }

  return runs.sort((a, b) => a.date.getTime() - b.date.getTime()).slice(0, count);
}
