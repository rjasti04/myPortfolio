import { useRef, useState } from "react";
import { formatPath, type Match } from "@/engines/json/query.ts";
import { labelOf, type Detail } from "@/engines/json/recipe.ts";
import { copyAndSay } from "@/shell/notes.tsx";
import styles from "./recipe.module.css";
import type { Dialect } from "./state.ts";

/** Matches drawn at first, and at most. */
const FEW = 12;
const MOST = 100;

interface MatchesProps {
  detail: Extract<Detail, { kind: "query" }>;
  dialect: Dialect;
}

/** What a query found, and what a filter left out. Each copies the path to itself. */
export function Matches({ detail, dialect }: MatchesProps) {
  const [showsAll, setShowsAll] = useState(false);
  const list = useRef<HTMLUListElement>(null);
  const { matches, dropped, fields } = detail;
  const total = matches.length + dropped.length;
  if (total === 0) return null;
  const limit = showsAll ? MOST : FEW;
  const kept = matches.slice(0, limit);
  const left = dropped.slice(0, limit - kept.length);
  const shown = kept.length + left.length;

  const chip = (isKept: boolean) =>
    function Chip({ path, value }: Match) {
      const text = formatPath(path, dialect) || "$";
      const label = labelOf(value, fields);
      return (
        <li key={text}>
          <button
            type="button"
            className={isKept ? styles.kept : styles.dropped}
            title={`Copy the path: ${text}`}
            onClick={() => copyAndSay(text, "Path")}
          >
            {isKept ? label : <s>{label}</s>}
            {!isKept && " "}
            {!isKept && <span className="visually-hidden">(left out)</span>}
          </button>
        </li>
      );
    };
  return (
    <ul ref={list} tabIndex={-1} className={styles.matches} aria-label="Matches">
      {kept.map(chip(true))}
      {left.map(chip(false))}
      {total > shown && (
        <li>
          {showsAll ? (
            <span className={styles.rest}>and {(total - shown).toLocaleString("en")} more</span>
          ) : (
            <button
              type="button"
              className={styles.link}
              onClick={() => {
                setShowsAll(true);
                // This button goes, and the keyboard would start again at the top of the page.
                list.current?.focus();
              }}
            >
              Show {Math.min(total, MOST) - shown} more
            </button>
          )}
        </li>
      )}
    </ul>
  );
}
