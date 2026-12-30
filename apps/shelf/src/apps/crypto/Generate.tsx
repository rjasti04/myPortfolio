import { useMemo, useState } from "react";
import {
  BATCHES,
  CHAR_SETS,
  entropyBits,
  generate,
  KINDS,
  LENGTH,
  timeOfUuidV7,
  type CharSet,
} from "@/engines/crypto/generate.ts";
import { useIsHydrated } from "@/shell/hydrated.ts";
import { Icon } from "@/shell/Icon.tsx";
import { CopyButton } from "@/shell/notes.tsx";
import styles from "./bench.module.css";
import { Card, Check, Choice } from "./parts.tsx";
import type { CryptoSettings } from "./state.ts";
import type { SetTyped, Typed } from "./typed.ts";

interface GenerateProps {
  settings: CryptoSettings;
  typed: Typed;
  setTyped: SetTyped;
  onChange: (next: Partial<CryptoSettings>) => void;
}

export function Generate({ settings, typed, setTyped, onChange }: GenerateProps) {
  const { kind, count, length } = settings;
  const { sets } = typed;
  const isHydrated = useIsHydrated();
  const [round, setRound] = useState(0);
  const values = useMemo(
    () => (isHydrated ? generate({ kind, count, length, sets }) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- a new round makes new values from the same settings
    [isHydrated, kind, count, length, sets, round],
  );
  const hasLength = kind !== "uuidv7" && kind !== "uuidv4";
  const { note } = KINDS.find(({ id }) => id === kind)!;

  const toggleSet = (set: CharSet, isOn: boolean) =>
    setTyped({ sets: isOn ? [...sets, set] : sets.filter((other) => other !== set) });

  return (
    <div className={styles.bench}>
      <div className={styles.column}>
        <Card id="kind" title="What to make">
          <div className={styles.kinds} role="radiogroup" aria-labelledby="kind">
            {KINDS.map(({ id, label }) => (
              <label key={id}>
                <input type="radio" name="kind" checked={kind === id} onChange={() => onChange({ kind: id })} />
                <span>{label}</span>
              </label>
            ))}
          </div>
          <p className={styles.hint}>{note}</p>

          <h3>How many</h3>
          <Choice
            label="How many"
            options={BATCHES.map((size) => ({ value: String(size), label: String(size) }))}
            value={String(count)}
            onChange={(size) => onChange({ count: Number(size) })}
          />

          {hasLength && (
            <>
              <h3>
                <label htmlFor="length">Length</label>
              </h3>
              <div className={styles.length}>
                <input
                  id="length"
                  type="range"
                  min={LENGTH.min}
                  max={LENGTH.max}
                  value={length}
                  onChange={(event) => onChange({ length: Number(event.target.value) })}
                />
                <output htmlFor="length">{length}</output>
              </div>
            </>
          )}
          {kind === "password" && (
            <div className={styles.checks} role="group" aria-label="Characters to use">
              {(Object.keys(CHAR_SETS) as CharSet[]).map((set) => (
                <Check
                  key={set}
                  label={CHAR_SETS[set].label}
                  isOn={sets.includes(set)}
                  onChange={(isOn) => toggleSet(set, isOn)}
                />
              ))}
            </div>
          )}
        </Card>
      </div>

      <div className={styles.wide}>
        <Card
          id="made"
          title={count === 1 ? "Your new value" : `Your ${count} new values`}
          className={styles.rows}
          aside={
            <div className={styles.buttons}>
              {count > 1 && (
                <CopyButton className={styles.button} text={values.join("\n")} what="All values">
                  Copy all
                </CopyButton>
              )}
              <button type="button" className={styles.primary} onClick={() => setRound(round + 1)}>
                <Icon name="refresh" size={16} />
                Make new
              </button>
            </div>
          }
        >
          <ol className={styles.values}>
            {Array.from({ length: count }, (_, i) => {
              const value = values[i];
              const made = value ? timeOfUuidV7(value) : null;
              return (
                <li key={i}>
                  <code>{value ?? "…"}</code>
                  {made !== null && count === 1 && (
                    <span className={styles.hint}>Made at {new Date(made).toISOString()}, which it carries</span>
                  )}
                  <CopyButton
                    className={styles.iconButton}
                    text={value ?? ""}
                    what={count === 1 ? "Value" : `Value ${i + 1}`}
                  />
                </li>
              );
            })}
          </ol>
          <p className={styles.bottom}>
            {entropyBits({ kind, length, sets })} random bits in each, from <code>crypto.getRandomValues</code>. Nothing
            here is kept.
          </p>
        </Card>
      </div>
    </div>
  );
}
