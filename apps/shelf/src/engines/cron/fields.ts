/** What the page's five fields, day buttons and dial say and write. */
import { CRON_MACROS, expandMacro, formatTime12, type CronFields, type CronRaw } from "./cron.ts";

export interface Field {
  key: keyof CronRaw;
  values: keyof CronFields;
  label: string;
  unit: string;
  /** How many there are before they start again, where that is always the same. */
  cycle?: number;
  /** What to offer while the field is being edited. */
  suggestions: { value: string; label: string }[];
}

const s = (value: string, label: string) => ({ value, label });

export const FIELDS: readonly Field[] = [
  {
    key: "minute",
    values: "minutes",
    label: "Minute",
    unit: "minute",
    cycle: 60,
    suggestions: [
      s("*", "Every minute"),
      s("*/5", "Every 5"),
      s("*/10", "Every 10"),
      s("*/15", "Every 15"),
      s("*/30", "Every 30"),
      s("0", "On the hour"),
      s("30", "Half past"),
    ],
  },
  {
    key: "hour",
    values: "hours",
    label: "Hour",
    unit: "hour",
    cycle: 24,
    suggestions: [
      s("*", "Every hour"),
      s("*/2", "Every 2"),
      s("*/6", "Every 6"),
      s("9-17", "9 AM to 5 PM"),
      s("0", "Midnight"),
      s("9", "9 AM"),
      s("12", "Noon"),
      s("9,17", "9 AM and 5 PM"),
    ],
  },
  {
    key: "dayOfMonth",
    values: "daysOfMonth",
    label: "Day of month",
    unit: "day",
    suggestions: [
      s("*", "Every day"),
      s("1", "The 1st"),
      s("15", "The 15th"),
      s("1,15", "1st and 15th"),
      s("1-7", "First week"),
    ],
  },
  {
    key: "month",
    values: "months",
    label: "Month",
    unit: "month",
    cycle: 12,
    suggestions: [
      s("*", "Every month"),
      s("*/3", "Every 3"),
      s("1", "January"),
      s("6-8", "June to August"),
      s("12", "December"),
    ],
  },
  {
    key: "dayOfWeek",
    values: "daysOfWeek",
    label: "Weekday",
    unit: "day",
    suggestions: [
      s("*", "Every day"),
      s("1-5", "Monday to Friday"),
      s("0,6", "Weekends"),
      s("1", "Monday"),
      s("5", "Friday"),
      s("0", "Sunday"),
    ],
  },
];

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** The weekday buttons, Monday first. The number is cron's own. */
export const WEEKDAYS: readonly { day: number; label: string; name: string }[] = [
  { day: 1, label: "Mon", name: "Monday" },
  { day: 2, label: "Tue", name: "Tuesday" },
  { day: 3, label: "Wed", name: "Wednesday" },
  { day: 4, label: "Thu", name: "Thursday" },
  { day: 5, label: "Fri", name: "Friday" },
  { day: 6, label: "Sat", name: "Saturday" },
  { day: 0, label: "Sun", name: "Sunday" },
];

const WEEK = WEEKDAYS.map(({ label }) => label);

/** “Mon to Fri” for three or more in a row, and each by name otherwise. */
function listNames(names: readonly string[], values: readonly number[]): string {
  const isRow = values.length > 2 && values.at(-1)! - values[0]! === values.length - 1;
  return isRow ? `${names[values[0]!]} to ${names[values.at(-1)!]}` : values.map((value) => names[value]).join(", ");
}

/** The five fields as they are typed, whatever is wrong with them. A macro is shown as what it stands for. */
export function splitFields(expr: string): string[] {
  const parts = expandMacro(expr).trim().split(/\s+/).filter(Boolean);
  return FIELDS.map((_, i) => parts[i] ?? "");
}

/** The expression with one field changed. Spaces cannot be part of a field; an empty one means "every". */
export function withField(expr: string, index: number, value: string): string {
  const parts = splitFields(expr).map((part) => part || "*");
  parts[index] = value.replace(/\s+/g, "") || "*";
  return parts.join(" ");
}

/** Values in cron's own shorthand: `9-17`, `9-12,14`, `1,3`, or `*` when nothing is left out. */
export function compact(values: readonly number[], size: number): string {
  const sorted = [...new Set(values)].sort((a, b) => a - b);
  if (sorted.length >= size) return "*";
  const spans: [number, number][] = [];
  for (const value of sorted) {
    const last = spans.at(-1);
    if (last && value === last[1] + 1) last[1] = value;
    else spans.push([value, value]);
  }
  return spans
    .map(([from, to]) => (from === to ? `${from}` : to === from + 1 ? `${from},${to}` : `${from}-${to}`))
    .join(",");
}

/** What one field comes to, in a few words. */
export function describeField(field: Field, raw: string, values: readonly number[]): string {
  if (raw === "*") return `every ${field.unit}`;
  const step = Number(/^\*\/(\d+)$/.exec(raw)?.[1]);
  // A step that does not fill its cycle evenly is no “every”: */40 runs at :00 and :40.
  if (field.cycle && field.cycle % step === 0)
    return step === 1 ? `every ${field.unit}` : `every ${step} ${field.unit}s`;
  if (field.key === "month")
    return listNames(
      MONTHS,
      values.map((month) => month - 1),
    );
  // Monday first, so that a week-end is one run.
  if (field.key === "dayOfWeek")
    return listNames(
      WEEK,
      values.map((day) => (day + 6) % 7).sort((a, b) => a - b),
    );
  const isSpan = values.length > 2 && values.at(-1)! - values[0]! === values.length - 1;
  if (field.key === "hour") {
    const hour = (h: number) => formatTime12(h).replace(":00", "");
    if (isSpan) return `${hour(values[0]!)} to ${hour(values.at(-1)!)}`;
    return values.length <= 3 ? values.map(hour).join(", ") : `${values.length} hours`;
  }
  if (isSpan) return `${values[0]} to ${values.at(-1)}`;
  if (values.length <= 5) return values.join(", ");
  return field.key === "minute" ? `${values.length} times an hour` : `${values.length} days`;
}

export const PRESETS: readonly { label: string; expr: string }[] = [
  { label: "Every minute", expr: "* * * * *" },
  { label: "Every 15 min", expr: "*/15 * * * *" },
  { label: "Hourly", expr: "0 * * * *" },
  { label: "Daily at midnight", expr: "0 0 * * *" },
  { label: "Weekdays at 9 AM", expr: "0 9 * * 1-5" },
  { label: "Sunday midnight", expr: "0 0 * * 0" },
  { label: "1st of the month", expr: "0 0 1 * *" },
];

export const isMacro = (expr: string) => Object.hasOwn(CRON_MACROS, expr.trim().toLowerCase());
