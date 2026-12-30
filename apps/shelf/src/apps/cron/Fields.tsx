import { useState } from "react";
import type { CronResult } from "@/engines/cron/cron.ts";
import { describeField, FIELDS, splitFields, withField } from "@/engines/cron/fields.ts";
import styles from "./schedule.module.css";

interface FieldsProps {
  expr: string;
  parsed: CronResult;
  onExpr: (expr: string) => void;
}

/** The five fields of the expression, each with what it means, and suggestions for the one in use. */
export function Fields({ expr, parsed, onExpr }: FieldsProps) {
  const [active, setActive] = useState(0);
  // An emptied field counts as "every" and stays empty until it is left, so that a new value can be typed into it.
  const [emptied, setEmptied] = useState<number | null>(null);
  const typed = splitFields(expr);
  const field = FIELDS[active]!;

  return (
    <div className={styles.fields}>
      <div className={styles.fieldRow} role="group" aria-label="The five fields">
        {FIELDS.map((entry, i) => (
          <label key={entry.key} className={i === active ? styles.fieldActive : styles.field}>
            <span>{entry.label}</span>
            <input
              value={emptied === i && typed[i] === "*" ? "" : typed[i]}
              placeholder="*"
              spellCheck={false}
              autoComplete="off"
              autoCapitalize="off"
              aria-describedby={`meaning-${entry.key}`}
              onFocus={() => setActive(i)}
              onBlur={() => setEmptied(null)}
              onChange={(event) => {
                setEmptied(event.target.value ? null : i);
                onExpr(withField(expr, i, event.target.value));
              }}
            />
            <span id={`meaning-${entry.key}`} className={styles.meaning}>
              {parsed.valid ? describeField(entry, typed[i]!, parsed.fields[entry.values]) : ""}
            </span>
          </label>
        ))}
      </div>
      <div className={styles.chips} role="group" aria-label={`Suggestions for ${field.label.toLowerCase()}`}>
        <span aria-hidden="true">{field.label}</span>
        {field.suggestions.map(({ value, label }) => (
          <button
            key={value}
            type="button"
            className={styles.chip}
            aria-pressed={typed[active] === value}
            onClick={() => onExpr(withField(expr, active, value))}
          >
            {label}
          </button>
        ))}
      </div>
    </div>
  );
}
