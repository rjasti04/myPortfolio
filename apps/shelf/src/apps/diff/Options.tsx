import type { IgnoreOption, Kept } from "./state.ts";
import styles from "./threads.module.css";

const IGNORE: readonly [IgnoreOption, string][] = [
  ["ignoreWhitespace", "All spaces"],
  ["trimTrailing", "Spaces at line ends"],
  ["ignoreCase", "Capitals"],
  ["ignoreBlankLines", "Blank lines"],
];

interface OptionsProps {
  kept: Kept;
  change: (next: Partial<Kept>) => void;
  byWord: boolean;
  onByWord: (byWord: boolean) => void;
}

export function Options({ kept, change, byWord, onByWord }: OptionsProps) {
  return (
    <div className={styles.options}>
      <fieldset>
        <legend>Ignore</legend>
        {IGNORE.map(([option, label]) => (
          <Choice key={option} label={label} isOn={kept[option]} onChange={(isOn) => change({ [option]: isOn })} />
        ))}
      </fieldset>
      <fieldset>
        <legend>Show</legend>
        <Choice label="Wrap long lines" isOn={kept.wraps} onChange={(wraps) => change({ wraps })} />
        <Choice label="Compare whole words" isOn={byWord} onChange={onByWord} />
        <Choice
          label="One list, not two sides"
          className={styles.wideOnly}
          isOn={kept.isList}
          onChange={(isList) => change({ isList })}
        />
      </fieldset>
      <fieldset>
        <legend>On your next visit</legend>
        <Choice label="Remember both texts" isOn={kept.remembers} onChange={(remembers) => change({ remembers })} />
        <p>In this browser only. Switched off, what was kept is deleted.</p>
      </fieldset>
    </div>
  );
}

interface ChoiceProps {
  label: string;
  isOn: boolean;
  onChange: (isOn: boolean) => void;
  className?: string;
}

const Choice = ({ label, isOn, onChange, className = "" }: ChoiceProps) => (
  <label className={`${styles.choice} ${className}`}>
    <input type="checkbox" checked={isOn} onChange={(event) => onChange(event.target.checked)} />
    <span>{label}</span>
  </label>
);
