import { useMemo, useState, type DragEvent, type Ref } from "react";
import { CodeField, focusField } from "@/code/CodeField.tsx";
import { count, download, sizeOf } from "@/code/files.ts";
import { OpenFile } from "@/code/OpenFile.tsx";
import { useSettled } from "@/code/useSettled.ts";
import { diffLines, splitLines } from "@/engines/diff/lines.ts";
import { writePatch } from "@/engines/diff/patch.ts";
import { refineChanges } from "@/engines/diff/refine.ts";
import { looksLikeProse } from "@/engines/diff/view.ts";
import { Icon } from "@/shell/Icon.tsx";
import { CopyButton } from "@/shell/notes.tsx";
import { Comparison, type ComparisonHandle } from "./Comparison.tsx";
import type { Side } from "./Lines.tsx";
import { Options } from "./Options.tsx";
import { EXAMPLE, isExample, isNothing, NOTHING, type DiffPage } from "./state.ts";
import styles from "./threads.module.css";
import { useOpenFiles } from "./useOpenFiles.ts";
import { headline, notesOn } from "./words.ts";

const SIDES: readonly { side: Side; title: string; asks: string }[] = [
  { side: "left", title: "Original", asks: "Paste or drop the original" },
  { side: "right", title: "Changed", asks: "Paste or drop the new version" },
];

const describe = (text: string) =>
  text ? `${count(splitLines(text).lines.length, "line")}, ${sizeOf(text)}` : "Empty";

interface CompareProps {
  page: DiffPage;
  comparison: Ref<ComparisonHandle>;
  onEdit: (isEditing: boolean) => void;
}

/** Two texts, drawn side by side with what joins them, or open to be typed and pasted. */
export function Compare({ page, comparison, onEdit }: CompareProps) {
  const { state, change, setTexts, replaceTexts } = page;
  const { kept, texts } = state;
  const isEmpty = isNothing(texts);
  const isEditing = state.isEditing || isEmpty;
  const openFiles = useOpenFiles(page);
  const [areOptionsOpen, setAreOptionsOpen] = useState(false);
  /** Null follows what the texts look like. */
  const [choosesWords, setChoosesWords] = useState<boolean | null>(null);

  const left = useSettled(texts.left.text);
  const right = useSettled(texts.right.text);
  const { ignoreWhitespace, trimTrailing, ignoreCase, ignoreBlankLines } = kept;
  const byWord = useMemo(() => choosesWords ?? looksLikeProse(right || left), [choosesWords, left, right]);
  const result = useMemo(() => {
    const result = diffLines(left, right, { ignoreWhitespace, trimTrailing, ignoreCase, ignoreBlankLines });
    refineChanges(result.changes, { byWord });
    return result;
  }, [left, right, ignoreWhitespace, trimTrailing, ignoreCase, ignoreBlankLines, byWord]);
  const notes = notesOn(result);

  const patch = () => {
    // A name with a line break in it would end the patch's first line.
    const label = (name: string) => name.replace(/[\p{Cc}]+/gu, " ");
    const { name: from } = texts.left;
    const { name: to } = texts.right;
    return writePatch(result, {
      leftLabel: from ? `a/${label(from)}` : undefined,
      rightLabel: to ? `b/${label(to)}` : undefined,
    });
  };

  const isShowingExample = isExample(texts);
  const drop = {
    onDragOver: (event: DragEvent) => {
      if (event.dataTransfer.types.includes("Files")) event.preventDefault();
    },
    onDrop: (event: DragEvent<HTMLElement>) => {
      if (!event.dataTransfer.files.length) return;
      event.preventDefault();
      const { left, width } = event.currentTarget.getBoundingClientRect();
      void openFiles([...event.dataTransfer.files], event.clientX < left + width / 2 ? "left" : "right");
    },
  };

  return (
    <>
      <div className={styles.top}>
        <div aria-live="polite">
          <h2 className={styles.headline}>{headline(texts, result, isEditing)}</h2>
        </div>
        <div className={styles.tools}>
          {isEditing ? (
            <button type="button" className={styles.mainTool} disabled={isEmpty} onClick={() => onEdit(false)}>
              <Icon name="check" size={16} />
              <span>Compare</span>
            </button>
          ) : (
            <button
              type="button"
              className={styles.mainTool}
              onClick={() => {
                if (isShowingExample) setTexts(NOTHING);
                onEdit(true);
              }}
            >
              <Icon name="edit" size={16} />
              <span>{isShowingExample ? "Paste yours" : "Edit"}</span>
            </button>
          )}
          <button
            type="button"
            className={`${styles.tool} ${styles.icon}`}
            title="Swap the two sides"
            disabled={isEmpty}
            onClick={() => setTexts({ left: texts.right, right: texts.left })}
          >
            <Icon name="swap" size={16} />
            <span>Swap</span>
          </button>
          <OpenFile className={styles.tool} isMultiple onFiles={(files) => void openFiles(files)}>
            Open files
          </OpenFile>
          <button
            type="button"
            className={styles.tool}
            aria-expanded={areOptionsOpen}
            onClick={() => setAreOptionsOpen(!areOptionsOpen)}
          >
            <Icon name="options" size={16} />
            <span>Options</span>
          </button>
          <CopyButton className={styles.tool} what="Patch" text={result.identical ? "" : patch}>
            Copy patch
          </CopyButton>
          <button
            type="button"
            className={`${styles.tool} ${styles.icon}`}
            title="Download the patch"
            disabled={result.identical}
            onClick={() => download(patch(), "changes.patch", "text/x-patch")}
          >
            <Icon name="download" size={16} />
            <span>Download patch</span>
          </button>
        </div>
      </div>
      {areOptionsOpen && <Options kept={kept} change={change} byWord={byWord} onByWord={setChoosesWords} />}
      {notes.length > 0 && (
        <ul className={styles.notes}>
          {notes.map((note) => (
            <li key={note}>{note}</li>
          ))}
        </ul>
      )}
      {isEditing ? (
        <div className={styles.fields}>
          {SIDES.map(({ side, title, asks }) => {
            const { text, name } = texts[side];
            const id = `about-${side}`;
            return (
              <section key={side} aria-label={title}>
                <div className={styles.fieldHead}>
                  <h3>
                    {title}
                    {name && <span className={styles.name}>{name}</span>}
                  </h3>
                  <p id={id}>{describe(text)}</p>
                  <button
                    type="button"
                    disabled={!text}
                    aria-label={`Clear ${title.toLowerCase()}`}
                    onClick={(event) => {
                      focusField(event.currentTarget);
                      replaceTexts({ [side]: NOTHING[side] }, true, `${title} cleared`);
                    }}
                  >
                    Clear
                  </button>
                </div>
                <CodeField
                  label={title}
                  value={text}
                  placeholder={asks}
                  isMain={side === "left"}
                  describedBy={id}
                  className={styles.field}
                  onChange={(text) => setTexts({ ...texts, [side]: { text, name } })}
                  onDrop={(files) => void openFiles(files, side)}
                />
              </section>
            );
          })}
          {isEmpty && (
            <button
              type="button"
              className={styles.example}
              onClick={() => {
                setTexts(EXAMPLE);
                onEdit(false);
              }}
            >
              Show the example again
            </button>
          )}
        </div>
      ) : (
        <div {...drop}>
          <Comparison
            ref={comparison}
            result={result}
            names={{ left: texts.left.name, right: texts.right.name }}
            isProse={byWord}
            wraps={kept.wraps}
            isList={kept.isList}
          />
        </div>
      )}
    </>
  );
}
