import { useMemo, type DragEvent, type Ref } from "react";
import { CodeLine, commentsOver } from "./CodeLine.tsx";
import styles from "./code.module.css";

/** A longer text is typed into a plain field: painting it again with each key would hold the typing up. */
const LONGEST_PAINTED = 100_000;

interface CodeFieldProps {
  label: string;
  id?: string;
  ref?: Ref<HTMLTextAreaElement>;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  /** The field the `/` key goes to. */
  isMain?: boolean;
  isData?: boolean;
  /** Text in no language, which keeps one colour. */
  isPlain?: boolean;
  /** Lines to point out, counted from 1. */
  marked?: ReadonlySet<number>;
  markedAs?: "note" | "fault";
  onDrop?: (files: File[]) => void;
  describedBy?: string;
  className?: string;
}

/** From a button that empties a field to that field, for an empty one switches its button off. */
export const focusField = (button: HTMLElement) => button.closest("section")?.querySelector("textarea")?.focus();

/**
 * A field for code, with line numbers and colours. The text the visitor sees is painted
 * under the field, whose own is clear, so what is typed, selected and read out is a plain
 * text field's. The frame scrolls both.
 */
export function CodeField(props: CodeFieldProps) {
  const { label, id, ref, value, onChange, placeholder, isMain, isData, isPlain, marked, markedAs = "note" } = props;
  const { onDrop, describedBy, className = "" } = props;
  const isPainted = value.length <= LONGEST_PAINTED;
  const lines = useMemo(() => (isPainted ? value.split("\n") : []), [isPainted, value]);
  const inComment = useMemo(() => commentsOver(lines), [lines]);

  const drop = onDrop && {
    onDragOver: (event: DragEvent) => {
      if (event.dataTransfer.types.includes("Files")) event.preventDefault();
    },
    onDrop: (event: DragEvent) => {
      if (!event.dataTransfer.files.length) return;
      event.preventDefault();
      onDrop([...event.dataTransfer.files]);
    },
  };
  return (
    <div className={`${styles.field} ${className}`} data-frame data-painted={isPainted || undefined} {...drop}>
      <div className={styles.sheet}>
        {isPainted && (
          <pre className={styles.numbers} aria-hidden="true">
            {lines.map((_, index) =>
              marked?.has(index + 1) ? (
                <span key={index} className={styles.line} data-marked={markedAs}>{`${index + 1}\n`}</span>
              ) : (
                `${index + 1}\n`
              ),
            )}
          </pre>
        )}
        <div className={styles.stack}>
          {isPainted && (
            <pre className={styles.paint} aria-hidden="true">
              {lines.map((line, index) => (
                <span key={index} className={styles.line} data-marked={marked?.has(index + 1) ? markedAs : undefined}>
                  <CodeLine text={line} isInComment={inComment[index]} isData={isData} isPlain={isPlain} />
                  {"\n"}
                </span>
              ))}
            </pre>
          )}
          <textarea
            ref={ref}
            id={id}
            aria-label={label}
            aria-describedby={describedBy}
            data-main-input={isMain || undefined}
            value={value}
            placeholder={placeholder}
            wrap="off"
            spellCheck={false}
            autoComplete="off"
            autoCapitalize="off"
            autoCorrect="off"
            onChange={(event) => onChange(event.target.value)}
          />
        </div>
      </div>
    </div>
  );
}
