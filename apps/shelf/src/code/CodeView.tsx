import { useMemo, useState } from "react";
import { CodeLine, commentsOver } from "./CodeLine.tsx";
import styles from "./code.module.css";

/** How many lines are drawn at first, and with each press of the button after that. */
const STEP = 400;

interface CodeViewProps {
  label: string;
  text: string;
  isData?: boolean;
  className?: string;
}

/** A text to read and copy. A long one is drawn a part at a time. */
export function CodeView({ label, text, isData, className = "" }: CodeViewProps) {
  const [shown, setShown] = useState({ of: text, lines: STEP });
  // Another text starts from its top again.
  const limit = shown.of === text ? shown.lines : STEP;
  const all = useMemo(() => text.replace(/\n$/, "").split("\n"), [text]);
  const lines = useMemo(() => all.slice(0, limit), [all, limit]);
  const inComment = useMemo(() => commentsOver(lines), [lines]);
  const rest = all.length - lines.length;

  return (
    <div className={`${styles.view} ${className}`} role="region" aria-label={label} tabIndex={0}>
      <pre>
        {lines.map((line, index) => (
          <span key={index} className={styles.line}>
            <CodeLine text={line} isInComment={inComment[index]} isData={isData} />
            {"\n"}
          </span>
        ))}
      </pre>
      {rest > 0 && (
        <button type="button" className={styles.more} onClick={() => setShown({ of: text, lines: limit + STEP * 5 })}>
          Show {Math.min(rest, STEP * 5).toLocaleString("en")} more of {rest.toLocaleString("en")} lines
        </button>
      )}
    </div>
  );
}
