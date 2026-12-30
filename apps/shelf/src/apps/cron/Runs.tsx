import { useMemo } from "react";
import { getNextRuns, type CronRun } from "@/engines/cron/cron.ts";
import { useIsHydrated } from "@/shell/hydrated.ts";
import { Icon } from "@/shell/Icon.tsx";
import { CopyButton } from "@/shell/notes.tsx";
import styles from "./schedule.module.css";
import { zoneName } from "./state.ts";

const dayKey = (date: Date, timeZone: string) => date.toLocaleDateString("en-CA", { timeZone });

function dayName(date: Date, now: Date, timeZone: string): string {
  const key = dayKey(date, timeZone);
  if (key === dayKey(now, timeZone)) return "Today";
  if (key === dayKey(new Date(now.getTime() + 24 * 60 * 60 * 1000), timeZone)) return "Tomorrow";
  const isThisYear = key.slice(0, 4) === dayKey(now, timeZone).slice(0, 4);
  return date.toLocaleDateString(undefined, {
    timeZone,
    weekday: "short",
    month: "short",
    day: "numeric",
    year: isThisYear ? undefined : "numeric",
  });
}

const clockTime = (date: Date, timeZone: string) =>
  date.toLocaleTimeString(undefined, { timeZone, hour: "numeric", minute: "2-digit" });

const CHANGE = {
  skipped: {
    mark: "clocks go forward",
    note: "The clocks go forward over the time it is set for, so that time does not exist that day. Cron runs it as soon as the clocks have changed, which is the time shown. Other schedulers may leave it out.",
  },
  repeated: {
    mark: "clocks go back",
    note: "The clocks go back over this time, so it comes twice that day. A job for a set time runs the first time; one that repeats through the day runs both times. Other schedulers may differ.",
  },
};

function Time({ run, zone }: { run: CronRun; zone: string }) {
  return (
    <>
      <time dateTime={run.iso} title={run.iso}>
        {clockTime(run.date, zone)}
      </time>
      <span>{run.relative}</span>
      {run.change && (
        <span className={styles.change}>
          <Icon name="alert" size={14} />
          {CHANGE[run.change].mark}
        </span>
      )}
    </>
  );
}

interface RunsProps {
  /** Null while the expression is not a schedule. */
  expr: string | null;
  zone: string;
  now: Date | null;
  onZone: (zone: string) => void;
}

export function Runs({ expr, zone, now, onZone }: RunsProps) {
  const timeZone = zoneName(zone);
  const runs = useMemo(() => (expr && now ? getNextRuns(expr, 10, now, timeZone) : null), [expr, now, timeZone]);
  const [next, ...later] = runs ?? [];

  /** The rest by day, so that a date is said once. */
  const days = useMemo(() => {
    const groups: { key: string; runs: CronRun[] }[] = [];
    for (const run of later) {
      const key = dayKey(run.date, timeZone);
      if (groups.at(-1)?.key === key) groups.at(-1)!.runs.push(run);
      else groups.push({ key, runs: [run] });
    }
    return groups;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `later` is cut from `runs` on each render
  }, [runs, timeZone]);
  const changes = [...new Set(runs?.map(({ change }) => change).filter((change) => change !== null))];

  return (
    <section className={styles.runs} aria-label="Next runs">
      <div className={styles.runsHead}>
        <div className={styles.next}>
          <h3>{next ? `Next run, ${next.relative}` : "Next run"}</h3>
          <p>
            {next && now ? (
              <time dateTime={next.iso} title={next.iso}>
                {dayName(next.date, now, timeZone)}, {clockTime(next.date, timeZone)}
              </time>
            ) : !expr ? (
              "Fix the expression to see when it runs"
            ) : runs ? (
              "Not in the next five years"
            ) : (
              "…"
            )}
          </p>
          {next?.change && (
            <span className={styles.change}>
              <Icon name="alert" size={14} />
              {CHANGE[next.change].mark}
            </span>
          )}
        </div>
        <ZoneSelect zone={zone} onZone={onZone} />
      </div>

      {now && days.length > 0 && (
        <ol className={styles.days}>
          {days.map((day) => (
            <li key={day.key}>
              <h4>{dayName(day.runs[0]!.date, now, timeZone)}</h4>
              <ol className={styles.times}>
                {day.runs.map((run) => (
                  <li key={run.iso}>
                    <Time run={run} zone={timeZone} />
                  </li>
                ))}
              </ol>
            </li>
          ))}
        </ol>
      )}
      {changes.map((change) => (
        <p key={change} className={styles.changeNote}>
          <Icon name="alert" size={16} />
          {CHANGE[change].note}
        </p>
      ))}
      {runs && runs.length > 0 && (
        <details className={styles.iso}>
          <summary>As ISO 8601, in UTC</summary>
          <pre>{runs.map(({ iso }) => iso).join("\n")}</pre>
          <CopyButton className={styles.textButton} text={runs.map(({ iso }) => iso).join("\n")} what="Times">
            Copy the times
          </CopyButton>
        </details>
      )}
    </section>
  );
}

function ZoneSelect({ zone, onZone }: { zone: string; onZone: (zone: string) => void }) {
  const isHydrated = useIsHydrated();
  // About four hundred names, so they are made once, after the page has shown.
  const zones = useMemo(
    () => (isHydrated ? Intl.supportedValuesOf("timeZone").filter((name) => name !== "UTC") : []),
    [isHydrated],
  );
  return (
    <label className={styles.zone}>
      <span>On the clock of</span>
      <select value={zone} onChange={(event) => onZone(event.target.value)}>
        <option value="">Your time zone{isHydrated ? ` (${zoneName("")})` : ""}</option>
        <option value="UTC">UTC</option>
        {/* A zone that came with a link and is not in this browser's list. */}
        {zone && zone !== "UTC" && !zones.includes(zone) && <option value={zone}>{zone}</option>}
        {zones.map((name) => (
          <option key={name} value={name}>
            {name.replaceAll("_", " ")}
          </option>
        ))}
      </select>
    </label>
  );
}
