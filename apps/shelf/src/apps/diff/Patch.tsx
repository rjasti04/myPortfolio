import { useMemo, useState, type Ref } from "react";
import { CodeField, focusField } from "@/code/CodeField.tsx";
import { count, readTextFile, sizeOf } from "@/code/files.ts";
import { OpenFile } from "@/code/OpenFile.tsx";
import { useSettled } from "@/code/useSettled.ts";
import { splitLines } from "@/engines/diff/lines.ts";
import { applyPatch, parsePatch, viewOfFile, type PatchFile } from "@/engines/diff/patch.ts";
import { refineChanges } from "@/engines/diff/refine.ts";
import { headlineOf } from "@/engines/diff/view.ts";
import { Icon } from "@/shell/Icon.tsx";
import { notify } from "@/shell/notes.tsx";
import { Comparison, type ComparisonHandle } from "./Comparison.tsx";
import type { DiffPage } from "./state.ts";
import styles from "./threads.module.css";

const NOWHERE = "/dev/null";
const isPath = (path: string | null): path is string => path !== null && path !== NOWHERE;
const nameOf = (path: string | null) => (isPath(path) ? path.replace(/^[ab]\//, "") : "");

/** `src/tabs.js`, with where it came from when that was elsewhere. */
function titleOf({ oldPath, newPath }: PatchFile): string {
  const [from, to] = [nameOf(oldPath), nameOf(newPath)];
  if (from && to && from !== to) return `${from} to ${to}`;
  return to || from || "A file without a name";
}

interface PatchProps {
  page: DiffPage;
  comparison: Ref<ComparisonHandle>;
}

/** A patch as text, and under it the change it makes to a file. */
export function Patch({ page, comparison }: PatchProps) {
  const { state, change, setPatch, replaceTexts } = page;
  const { kept, patch, texts } = state;
  const text = useSettled(patch);
  const parsed = useMemo(() => parsePatch(text), [text]);
  const files = useMemo(() => (parsed.ok ? parsed.files : []), [parsed]);

  // The choice is of a file in this patch, and another patch starts at its first file with lines.
  const [chosen, setChosen] = useState({ files, index: 0 });
  const first = Math.max(
    0,
    files.findIndex(({ hunks }) => hunks.length > 0),
  );
  const index = chosen.files === files ? chosen.index : first;
  const file = files[index];
  const result = useMemo(() => {
    if (!file) return null;
    const result = viewOfFile(file);
    refineChanges(result.changes);
    return result;
  }, [file]);

  const isEmpty = text.trim() === "";
  const says = () => {
    if (isEmpty) return "Paste a patch to see it";
    if (!parsed.ok) return "This patch could not be read";
    if (!result) return "There is no change in this patch";
    return headlineOf(result.stats) || "This file’s lines stay as they are";
  };

  const open = async ([file]: File[]) => {
    if (!file) return;
    const read = await readTextFile(file);
    if (!read.ok) return notify(read.error);
    setPatch(read.text);
    notify(`${read.name} opened`, () => setPatch(patch));
  };

  const apply = () => {
    if (!file) return;
    const applied = applyPatch(texts.left.text, { ok: true, files: [file] });
    if (!applied.ok) return notify(`This does not fit the original in Compare. ${applied.error.message}`);
    replaceTexts({ right: { text: applied.text, name: nameOf(file.newPath) } }, false, "Applied to the original");
    change({ tab: "compare" });
    // The button that was pressed is gone with the panel it was in.
    window.setTimeout(() => document.getElementById("tab-compare")?.focus());
  };

  const error = parsed.ok || isEmpty ? null : parsed.error;
  return (
    <>
      <section aria-label="The patch">
        <div className={styles.fieldHead}>
          <h3>Patch</h3>
          <p id="about-patch">
            {patch ? `${count(splitLines(patch).lines.length, "line")}, ${sizeOf(patch)}` : "Empty"}
          </p>
          <OpenFile onFiles={(files) => void open(files)}>Open file</OpenFile>
          <button
            type="button"
            disabled={!patch}
            aria-label="Clear the patch"
            onClick={(event) => {
              focusField(event.currentTarget);
              setPatch("");
              notify("Patch cleared", () => setPatch(patch));
            }}
          >
            Clear
          </button>
        </div>
        <CodeField
          label="Patch"
          value={patch}
          placeholder="Paste `git diff` output here, or drop a .patch or .diff file."
          isMain
          isPlain
          describedBy="about-patch"
          className={styles.patchField}
          marked={error ? new Set([error.line]) : undefined}
          markedAs="fault"
          onChange={setPatch}
          onDrop={(files) => void open(files)}
        />
      </section>
      <div className={styles.top}>
        <div aria-live="polite">
          <h2 className={styles.headline}>{says()}</h2>
          {error && (
            <div className={styles.fault}>
              <p>{`Line ${error.line}, column ${error.column}: ${error.message}`}</p>
              {error.excerpt && <pre>{error.excerpt}</pre>}
            </div>
          )}
        </div>
        {file && (
          <div className={styles.tools}>
            {files.length > 1 && (
              <label className={styles.choose}>
                <span>File</span>
                <select value={index} onChange={(event) => setChosen({ files, index: Number(event.target.value) })}>
                  {files.map((file, index) => (
                    <option key={index} value={index}>{`${index + 1} of ${files.length}: ${titleOf(file)}`}</option>
                  ))}
                </select>
              </label>
            )}
            <button type="button" className={styles.mainTool} disabled={!file.hunks.length} onClick={apply}>
              <Icon name="check" size={16} />
              <span>Apply to the original</span>
            </button>
          </div>
        )}
      </div>
      {result && !result.identical && (
        <Comparison
          ref={comparison}
          result={result}
          names={{ left: nameOf(file!.oldPath), right: nameOf(file!.newPath) }}
          wraps={kept.wraps}
          isList={kept.isList}
        />
      )}
    </>
  );
}
