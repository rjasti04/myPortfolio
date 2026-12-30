import { useMemo } from "react";
import { CodeField } from "@/code/CodeField.tsx";
import { CodeLine } from "@/code/CodeLine.tsx";
import { readTextFile } from "@/code/files.ts";
import { OpenFile } from "@/code/OpenFile.tsx";
import { compareRows } from "@/engines/json/compare.ts";
import type { Detail, Step } from "@/engines/json/recipe.ts";
import { notify } from "@/shell/notes.tsx";
import styles from "./recipe.module.css";

const MOST_ROWS = 2000;
const SIGNS = { equal: " ", delete: "−", insert: "+" } as const;

interface CompareBodyProps {
  step: Extract<Step, { kind: "compare" }>;
  onStep: (step: Step) => void;
  other: string;
  onOther: (other: string) => void;
  /** This document and the other one change places. */
  onSwap: () => void;
  comparison: Extract<Detail, { kind: "compare" }>["comparison"];
}

/** The document to compare with, and what differs. */
export function CompareBody({ step, onStep, other, onOther, onSwap, comparison }: CompareBodyProps) {
  const rows = useMemo(() => (comparison ? compareRows(comparison.result, { maxRows: MOST_ROWS }) : []), [comparison]);
  const open = async ([file]: File[]) => {
    if (!file) return;
    const read = await readTextFile(file);
    if (!read.ok) return notify(read.error);
    onOther(read.text);
    notify(`Opened ${read.name}`, () => onOther(other));
  };

  return (
    <>
      <div className={styles.row}>
        <h4>The other document</h4>
        <OpenFile className={styles.small} onFiles={open}>
          Open the other file
        </OpenFile>
        <button type="button" className={styles.small} onClick={onSwap}>
          Swap
        </button>
        <label className={styles.check}>
          <input
            type="checkbox"
            checked={step.ignoresKeyOrder}
            onChange={(event) => onStep({ ...step, ignoresKeyOrder: event.target.checked })}
          />
          Ignore the order of keys
        </label>
      </div>
      <CodeField
        label="The other document"
        value={other}
        onChange={onOther}
        onDrop={open}
        placeholder="Paste JSON, YAML or CSV to compare with"
        className={styles.folded}
        isData
      />
      {rows.length > 0 && (
        <div className={styles.differences} role="region" aria-label="Differences" tabIndex={0}>
          <pre>
            {rows.map(({ type, left, right, text }, index) =>
              type === "hunk" ? (
                index > 0 && (
                  <span key={index} className={styles.gap} aria-hidden="true">
                    {"⋯\n"}
                  </span>
                )
              ) : (
                <span key={index} className={styles.difference} data-type={type}>
                  <span aria-hidden="true">{left}</span>
                  <span aria-hidden="true">{right}</span>
                  <span>{SIGNS[type]}</span>
                  <span>
                    <CodeLine text={text} isData />
                  </span>
                  {"\n"}
                </span>
              ),
            )}
          </pre>
          {rows.length === MOST_ROWS && (
            <p>
              The first {MOST_ROWS.toLocaleString("en")} lines. <a href="/diff">The diff checker</a> takes more.
            </p>
          )}
        </div>
      )}
    </>
  );
}
