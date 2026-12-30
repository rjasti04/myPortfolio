import type { ReactNode } from "react";
import { Icon } from "@/shell/Icon.tsx";
import { CopyButton } from "@/shell/notes.tsx";
import styles from "./bench.module.css";

/** What a row shows at most. A longer value is copied whole. */
export const SHOWN = 4000;

interface CardProps {
  title: string;
  id: string;
  aside?: ReactNode;
  className?: string;
  children: ReactNode;
}

export function Card({ title, id, aside, className = styles.padded, children }: CardProps) {
  return (
    <section className={`${styles.card} ${className}`} aria-labelledby={id}>
      <div className={styles.cardHead}>
        <h2 id={id}>{title}</h2>
        {aside}
      </div>
      {children}
    </section>
  );
}

interface RowProps {
  label: string;
  /** What is shown. Null while it is being worked out. */
  value: string | null;
  /** What is copied, when that is more than is shown. */
  full?: () => string;
  badge?: string;
  isMarked?: boolean;
  /** Words rather than code: they wrap. */
  isProse?: boolean;
  /** Puts the value where the text is typed. */
  onUse?: () => void;
}

/** One value: its name, the value, and what can be done with it. */
export function Row({ label, value, full, badge, isMarked, isProse, onUse }: RowProps) {
  const isCut = value !== null && value.length > SHOWN;
  return (
    <div className={styles.row} data-marked={isMarked || undefined}>
      <dt>{label}</dt>
      <dd>
        {/* Focusable, so that a long value can be scrolled by keyboard. */}
        <code
          tabIndex={0}
          role="textbox"
          aria-readonly="true"
          aria-label={`${label} value`}
          data-prose={isProse || undefined}
        >
          {value === null ? "…" : isCut ? `${value.slice(0, SHOWN)}…` : value}
        </code>
        {(isCut || full) && <span className={styles.badge}>shown in part</span>}
        {badge && <span className={styles.warn}>{badge}</span>}
        {onUse && (
          <button
            type="button"
            className={styles.iconButton}
            aria-label={`Use the ${label} as the text`}
            title="Use it as the text"
            disabled={!value}
            onClick={onUse}
          >
            <Icon name="reuse" size={16} />
          </button>
        )}
        <CopyButton className={styles.iconButton} text={full ?? value ?? ""} what={label} />
      </dd>
    </div>
  );
}

interface ChoiceProps<Value extends string> {
  label: string;
  /** Names the buttons, as in `mode-decode`, for `focusOn`. */
  id?: string;
  options: readonly { value: Value; label: string }[];
  value: Value;
  onChange: (value: Value) => void;
}

/** A few choices side by side, of which one is on. */
export function Choice<Value extends string>({ label, id, options, value, onChange }: ChoiceProps<Value>) {
  return (
    <div className={styles.choice} role="group" aria-label={label}>
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          id={id && `${id}-${option.value}`}
          aria-pressed={option.value === value}
          onClick={() => onChange(option.value)}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

export function Check({ label, isOn, onChange }: { label: string; isOn: boolean; onChange: (isOn: boolean) => void }) {
  return (
    <label className={styles.check}>
      <input type="checkbox" checked={isOn} onChange={(event) => onChange(event.target.checked)} />
      <span>{label}</span>
    </label>
  );
}

interface VerdictProps {
  state: "good" | "bad" | "plain";
  children: ReactNode;
  /** What changes by itself, such as how long ago it was. It is shown, and not read out each time. */
  passing?: string;
}

/** The outcome of a check, in words with a sign beside them. */
export function Verdict({ state, children, passing }: VerdictProps) {
  return (
    <p className={styles.verdict} data-state={state}>
      {state !== "plain" && <Icon name={state === "good" ? "check" : "close"} size={18} />}
      <span>
        <span role="status">{children}</span>
        {passing}
      </span>
    </p>
  );
}

/** For a control that is gone once it is used: the keyboard's place moves to where its work went on. */
export const focusOn = (id: string) => document.getElementById(id)?.focus();
