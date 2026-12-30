import { useMemo, useState, type KeyboardEvent } from "react";
import { childrenOf, formatPath, type JsonPath } from "@/engines/json/query.ts";
import type { Json } from "@/engines/json/value.ts";
import { Icon } from "@/shell/Icon.tsx";
import { CopyButton } from "@/shell/notes.tsx";
import styles from "./recipe.module.css";
import type { Dialect } from "./state.ts";

/** Members drawn at a time, and the most the page opens at once. */
const PAGE = 200;
const MOST_OPENED = 5000;

const keyOf = (path: JsonPath) => JSON.stringify(path);
const isBranch = (value: Json): value is Exclude<Json, null | boolean | number | string> =>
  typeof value === "object" && value !== null;

function previewOf(value: Json): string {
  if (Array.isArray(value)) return value.length ? `[${value.length}]` : "[]";
  if (isBranch(value)) {
    const size = Object.keys(value).length;
    return size ? `{${size}}` : "{}";
  }
  const text = JSON.stringify(value);
  return text.length > 80 ? `${text.slice(0, 79)}…` : text;
}

/** Every branch of the document, or null when there are too many to open at once. */
function branchesOf(root: Json): Set<string> | null {
  const open = new Set<string>();
  let nodes = 0;
  const queue: { path: JsonPath; value: Json }[] = [{ path: [], value: root }];
  for (const { path, value } of queue) {
    if (!isBranch(value)) continue;
    open.add(keyOf(path));
    for (const [key, child] of childrenOf(value)) {
      if ((nodes += 1) > MOST_OPENED) return null;
      queue.push({ path: [...path, key], value: child });
    }
  }
  return open;
}

interface TreeProps {
  value: Json;
  dialect: Dialect;
  onDialect: (dialect: Dialect) => void;
  /** The path is put into the query. */
  onPick: (path: string) => void;
}

/** The document as branches to open, to find a path by its place instead of by its name. */
export function Tree({ value, dialect, onDialect, onPick }: TreeProps) {
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set([keyOf([])]));
  const [picked, setPicked] = useState<JsonPath | null>(null);
  const [refusal, setRefusal] = useState("");
  const path = formatPath(picked ?? [], dialect);

  const toggle = (key: string) => {
    const next = new Set(open);
    if (!next.delete(key)) next.add(key);
    setOpen(next);
  };
  const expandAll = () => {
    const all = branchesOf(value);
    if (all) setOpen(all);
    setRefusal(all ? "" : `More than ${MOST_OPENED.toLocaleString("en")} members. Open the branches one by one.`);
  };

  return (
    <div className={styles.tree}>
      <div className={styles.row}>
        <button type="button" className={styles.small} onClick={expandAll}>
          Open all
        </button>
        <button type="button" className={styles.small} onClick={() => setOpen(new Set([keyOf([])]))}>
          Close all
        </button>
        <label className={styles.inline}>
          Paths as
          <select value={dialect} onChange={(event) => onDialect(event.target.value as Dialect)}>
            <option value="jsonpath">JSONPath</option>
            <option value="dot">Dots</option>
          </select>
        </label>
        {picked && (
          <CopyButton className={styles.small} text={path} what="path">
            Copy path
          </CopyButton>
        )}
      </div>
      {refusal && <p role="status">{refusal}</p>}
      <ul className={styles.branches} aria-label="The document">
        <Branch
          name="$"
          path={[]}
          value={value}
          open={open}
          picked={picked ? keyOf(picked) : null}
          onToggle={toggle}
          onPick={(path) => {
            setPicked(path);
            onPick(formatPath(path, dialect) || "$");
          }}
        />
      </ul>
    </div>
  );
}

interface BranchProps {
  name: string;
  path: JsonPath;
  value: Json;
  open: ReadonlySet<string>;
  picked: string | null;
  onToggle: (key: string) => void;
  onPick: (path: JsonPath) => void;
}

function Branch({ name, path, value, open, picked, onToggle, onPick }: BranchProps) {
  const [shown, setShown] = useState(PAGE);
  const key = keyOf(path);
  const isOpen = open.has(key);
  const children = useMemo(() => (isOpen ? childrenOf(value) : []), [isOpen, value]);
  const rest = children.length - shown;
  const openByKey = (event: KeyboardEvent) => {
    if (!isBranch(value) || event.key !== (isOpen ? "ArrowLeft" : "ArrowRight")) return;
    event.preventDefault();
    onToggle(key);
  };

  return (
    <li>
      <div className={styles.branch}>
        {isBranch(value) ? (
          <button
            type="button"
            className={styles.toggle}
            aria-expanded={isOpen}
            aria-label={`Members of ${name}`}
            onClick={() => onToggle(key)}
            onKeyDown={openByKey}
          >
            <Icon name={isOpen ? "minus" : "plus"} size={14} />
          </button>
        ) : (
          <span className={styles.toggle} />
        )}
        <button
          type="button"
          className={styles.leaf}
          aria-pressed={picked === key}
          onClick={() => onPick(path)}
          onKeyDown={openByKey}
        >
          <b>{name}</b> <span>{previewOf(value)}</span>
        </button>
      </div>
      {isOpen && children.length > 0 && (
        <ul>
          {children.slice(0, shown).map(([childKey, child]) => (
            <Branch
              key={childKey}
              name={String(childKey)}
              path={[...path, childKey]}
              value={child}
              open={open}
              picked={picked}
              onToggle={onToggle}
              onPick={onPick}
            />
          ))}
          {rest > 0 && (
            <li>
              <button
                type="button"
                className={styles.small}
                onClick={(event) => {
                  // With the last of them this button goes. The keyboard stays with the one before it.
                  const before = event.currentTarget.closest("li")!.previousElementSibling;
                  if (rest <= PAGE) before?.querySelector<HTMLElement>("[aria-pressed]")?.focus();
                  setShown(shown + PAGE);
                }}
              >
                Show {Math.min(rest, PAGE)} more of {rest.toLocaleString("en")}
              </button>
            </li>
          )}
        </ul>
      )}
    </li>
  );
}
