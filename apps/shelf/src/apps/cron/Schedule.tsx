import { useId, useMemo } from "react";
import { parseCron, translateCron, wallClockAt } from "@/engines/cron/cron.ts";
import { compact, isMacro, PRESETS, WEEKDAYS, withField } from "@/engines/cron/fields.ts";
import { Icon } from "@/shell/Icon.tsx";
import { CopyButton, notify } from "@/shell/notes.tsx";
import { Dial } from "./Dial.tsx";
import { Fields } from "./Fields.tsx";
import { Runs } from "./Runs.tsx";
import styles from "./schedule.module.css";
import { zoneName, type CronState } from "./state.ts";
import { useNow } from "./useNow.ts";

interface ScheduleProps {
  expr: string;
  zone: string;
  onChange: (next: Partial<CronState>) => void;
}

const HOUR = 1;
const WEEKDAY = 4;

/** The size a sentence can be set in, by how long it is. */
const sizeOf = (sentence: string) => (sentence.length > 110 ? "long" : sentence.length > 62 ? "medium" : "short");

export function Schedule({ expr, zone, onChange }: ScheduleProps) {
  const errorId = useId();
  const now = useNow();
  const parsed = useMemo(() => parseCron(expr), [expr]);
  const sentence = useMemo(() => translateCron(expr).translation, [expr]);
  const setExpr = (next: string) => onChange({ expr: next });

  const hand = useMemo(() => {
    if (!now) return null;
    const clock = new Date(wallClockAt(now.getTime(), zoneName(zone)));
    return clock.getUTCHours() + clock.getUTCMinutes() / 60;
  }, [now, zone]);

  const isByDate = parsed.valid && parsed.rawParts.dayOfMonth !== "*";
  // With a day of the month set and no weekday, cron goes by the date alone.
  const isByDateOnly = isByDate && parsed.rawParts.dayOfWeek === "*";
  const days = new Set(parsed.valid && !isByDateOnly ? parsed.fields.daysOfWeek : []);

  const toggleDay = (day: number) => {
    const next = new Set(days);
    if (!next.delete(day)) next.add(day);
    // Without a date to go by, no weekday at all would mean every day again.
    if (!next.size && !isByDate) return notify("It has to run on at least one day.");
    setExpr(withField(expr, WEEKDAY, compact([...next], 7) || "*"));
  };

  return (
    <div className={styles.schedule}>
      <div className={styles.sentence} data-size={sizeOf(sentence ?? "")}>
        <h2 aria-live="polite">{sentence ?? "Not a schedule yet"}</h2>
      </div>

      <div className={styles.entry}>
        <div className={styles.exprRow}>
          <input
            className={styles.expr}
            data-main-input=""
            value={expr}
            spellCheck={false}
            autoComplete="off"
            autoCapitalize="off"
            aria-label="Cron expression"
            aria-invalid={!parsed.valid}
            aria-describedby={parsed.valid ? undefined : errorId}
            onChange={(event) => setExpr(event.target.value)}
          />
          <CopyButton className={styles.copy} text={expr.trim()} what="Expression">
            Copy
          </CopyButton>
        </div>
        {!parsed.valid && (
          <p id={errorId} className={styles.error}>
            <Icon name="alert" />
            {parsed.error}
          </p>
        )}
        <div className={styles.presets} role="group" aria-label="Schedules to start from">
          <span aria-hidden="true">Start from</span>
          {PRESETS.map((preset) => (
            <button
              key={preset.expr}
              type="button"
              className={styles.chip}
              aria-pressed={expr.trim() === preset.expr}
              onClick={() => setExpr(preset.expr)}
            >
              {preset.label}
            </button>
          ))}
        </div>
      </div>

      <figure className={styles.clock}>
        <Dial
          fields={parsed.valid ? parsed.fields : null}
          hand={hand}
          onHours={(hours) => setExpr(withField(expr, HOUR, compact(hours, 24)))}
        />
        <figcaption>Drag around the ring to set the hours, or press one to add or remove it.</figcaption>
      </figure>

      <div className={styles.controls}>
        <div role="group" aria-labelledby={`${errorId}-days`}>
          <h3 id={`${errorId}-days`}>Days it runs</h3>
          <div className={styles.weekdays}>
            {WEEKDAYS.map(({ day, label, name }) => (
              <button
                key={day}
                type="button"
                className={styles.day}
                aria-label={name}
                aria-pressed={days.has(day)}
                disabled={!parsed.valid}
                onClick={() => toggleDay(day)}
              >
                {label}
              </button>
            ))}
          </div>
          {isByDate && (
            <p className={styles.dayNote}>
              {isByDateOnly
                ? "It goes by the day of the month. A weekday you press here is added to those dates."
                : "It runs on these weekdays and on the days of the month below: cron takes either."}
            </p>
          )}
        </div>
        <Fields expr={expr} parsed={parsed} onExpr={setExpr} />
        {isMacro(expr) && parsed.valid && (
          <p className={styles.dayNote}>
            {expr.trim()} is short for <code>{Object.values(parsed.rawParts).join(" ")}</code>.
          </p>
        )}
      </div>

      <Runs expr={parsed.valid ? expr : null} zone={zone} now={now} onZone={(next) => onChange({ zone: next })} />
    </div>
  );
}
