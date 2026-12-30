import { useMemo, useState } from "react";
import { CodeField } from "@/code/CodeField.tsx";
import { readTextFile } from "@/code/files.ts";
import { OpenFile } from "@/code/OpenFile.tsx";
import type { Recipe, Run } from "@/engines/json/recipe.ts";
import { DELIMITERS, FORMATS } from "@/engines/json/recognise.ts";
import { Icon } from "@/shell/Icon.tsx";
import { notify } from "@/shell/notes.tsx";
import styles from "./recipe.module.css";
import { SAMPLE } from "./samples.ts";
import { FaultNote, StepCard } from "./StepCard.tsx";
import { DELIMITER_NAMES, FORMAT_NAMES, lineCount, sourceNote, statsNote } from "./words.ts";

/** Lines the field shows before it is made taller. */
const FOLDED = 4;

interface PasteCardProps {
  text: string;
  onText: (text: string) => void;
  recipe: Recipe;
  onRecipe: (recipe: Recipe) => void;
  run: Run;
  /** Puts a Repair step first. Null where there is one, or where it would not help. */
  onRepair: (() => void) | null;
}

/** The first card: what goes in. */
export function PasteCard({ text, onText, recipe, onRecipe, run, onRepair }: PasteCardProps) {
  const [isTall, setIsTall] = useState(false);
  const { source, steps } = run;
  const lines = lineCount(text);
  const isRepaired = recipe.steps[0]?.kind === "repair" && steps[0]?.status === "done";
  // Under a Repair step a fault is that step's to report, with what it could not mend.
  const fault = source.fault && (recipe.steps[0]?.kind !== "repair" || source.format !== "json") ? source.fault : null;

  const marked = useMemo(() => {
    const [first] = steps;
    if (first?.status === "done" && first.detail?.kind === "repair") {
      return new Set(first.detail.repairs.map(({ line }) => line));
    }
    const line = first?.status === "failed" && recipe.steps[0]?.kind === "repair" ? first.fault.line : fault?.line;
    return new Set(line ? [line] : []);
  }, [steps, recipe.steps, fault]);

  const replace = (next: string, says: string) => {
    onText(next);
    notify(says, () => onText(text));
  };
  const open = async ([file]: File[]) => {
    if (!file) return;
    const read = await readTextFile(file);
    if (!read.ok) return notify(read.error);
    setIsTall(true);
    replace(read.text, `Opened ${read.name}`);
  };

  return (
    <StepCard
      number={1}
      title="Paste"
      note={sourceNote(source, text)}
      state="done"
      isLast={recipe.steps.length === 0}
      settings={
        <div className={styles.settings}>
          <OpenFile className={styles.small} onFiles={open}>
            Open file
          </OpenFile>
          {text === "" ? (
            <button type="button" className={styles.small} onClick={() => replace(SAMPLE, "This is the sample")}>
              Sample
            </button>
          ) : (
            <button type="button" className={styles.small} onClick={() => replace("", "Cleared")}>
              <Icon name="close" size={16} />
              <span>Clear</span>
            </button>
          )}
          <select
            aria-label="Read as"
            value={recipe.reads}
            onChange={(event) => onRecipe({ ...recipe, reads: event.target.value as Recipe["reads"] })}
          >
            <option value="auto">Auto</option>
            {FORMATS.map((format) => (
              <option key={format} value={format}>
                {FORMAT_NAMES[format]}
              </option>
            ))}
          </select>
          {(lines > FOLDED || isTall) && (
            <button
              type="button"
              className={styles.square}
              aria-label={isTall ? "Show less" : `Show all ${lines.toLocaleString("en")} lines`}
              title={isTall ? "Show less" : `Show all ${lines.toLocaleString("en")} lines`}
              onClick={() => setIsTall(!isTall)}
            >
              <Icon name={isTall ? "up" : "down"} />
            </button>
          )}
        </div>
      }
    >
      {source.format === "csv" && text.trim() !== "" && (
        <div className={styles.row}>
          <label className={styles.inline}>
            Cells are split by
            <select
              value={recipe.delimiter}
              onChange={(event) => onRecipe({ ...recipe, delimiter: event.target.value as Recipe["delimiter"] })}
            >
              <option value="auto">Auto ({DELIMITER_NAMES[source.delimiter ?? ","].toLowerCase()})</option>
              {DELIMITERS.map((delimiter) => (
                <option key={delimiter} value={delimiter}>
                  {DELIMITER_NAMES[delimiter]}
                </option>
              ))}
            </select>
          </label>
          <label className={styles.check}>
            <input
              type="checkbox"
              checked={recipe.infersTypes}
              onChange={(event) => onRecipe({ ...recipe, infersTypes: event.target.checked })}
            />
            Read numbers, true and false
          </label>
        </div>
      )}
      <div onPaste={() => setIsTall(true)}>
        <CodeField
          label="Your document"
          isMain
          isData
          value={text}
          onChange={onText}
          onDrop={open}
          placeholder={"Paste JSON, YAML or CSV,\nor drop a file here"}
          marked={marked}
          markedAs={isRepaired ? "note" : "fault"}
          className={isTall ? styles.tall : styles.folded}
        />
      </div>
      {fault && <FaultNote fault={fault} />}
      {(source.stats || (fault && onRepair)) && (
        <div className={styles.foot}>
          {fault && onRepair && (
            <button type="button" className={styles.primary} onClick={onRepair}>
              Repair it
            </button>
          )}
          <p>{statsNote(source)}</p>
        </div>
      )}
    </StepCard>
  );
}
