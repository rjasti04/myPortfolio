import { useRef, useState } from "react";
import { CodeView } from "@/code/CodeView.tsx";
import { download } from "@/code/files.ts";
import { writePatch } from "@/engines/diff/patch.ts";
import {
  INDENTS,
  NEW_STEPS,
  type IndentName,
  type Output,
  type Run,
  type Step,
  type StepResult,
} from "@/engines/json/recipe.ts";
import { DELIMITERS, type Delimiter } from "@/engines/json/recognise.ts";
import { groupRepairs } from "@/engines/json/repairs.ts";
import { LONGEST_QUERY } from "@/engines/json/share.ts";
import { Icon } from "@/shell/Icon.tsx";
import { announce, CopyButton, notify } from "@/shell/notes.tsx";
import { CompareBody } from "./CompareBody.tsx";
import { PasteCard } from "./PasteCard.tsx";
import { Matches } from "./QueryBody.tsx";
import styles from "./recipe.module.css";
import { EXAMPLE_QUERIES } from "./samples.ts";
import { otherOf, type Dialect, type useJsonPage } from "./state.ts";
import { FaultNote, Handle, StepCard } from "./StepCard.tsx";
import { Tree } from "./Tree.tsx";
import { DELIMITER_NAMES, FILES, FORMAT_NAMES, stepNote, TITLES } from "./words.ts";

interface StepsProps {
  page: ReturnType<typeof useJsonPage>;
  run: Run;
  /** The text the run was made from, which may be a moment behind what is being typed. */
  text: string;
}

/** Every card from the document down to the result, on the line that joins them. */
export function Steps({ page, run, text }: StepsProps) {
  const { state, change, setSteps, setText, setOther, add } = page;
  const { recipe, dialect } = state.kept;
  const { ids } = state;
  const { steps } = recipe;
  const list = useRef<HTMLOListElement>(null);
  const [shown, setShown] = useState<ReadonlySet<number>>(new Set());
  const [trees, setTrees] = useState<ReadonlyMap<number, boolean>>(new Map());
  const failedAt = run.source.fault && run.steps[0]?.status === "waiting" ? 1 : failedCard(run.steps);

  const move = (from: number, to: number) => {
    const at = <T,>(items: readonly T[]) => items.toSpliced(from, 1).toSpliced(to, 0, items[from]!);
    setSteps(at(steps), at(ids));
  };
  /** The dragged card takes the place of the last one whose middle the pointer is under. */
  const drag = (from: number) => (y: number) => {
    const cards = [...(list.current?.children ?? [])].slice(1).filter((_, index) => index !== from);
    const to = cards.filter((card) => {
      const { top, height } = card.getBoundingClientRect();
      return top + height / 2 < y;
    }).length;
    if (to !== from) move(from, to);
  };
  const remove = (index: number) => {
    const { kind } = steps[index]!;
    setSteps(steps.toSpliced(index, 1), ids.toSpliced(index, 1));
    notify(`Removed: ${TITLES[kind]}`, () => change({ recipe }, ids));
    // The button that was pressed is gone. The list it was in is the nearest place to go on from.
    list.current?.focus();
  };
  const set = (index: number, step: Step) => setSteps(steps.with(index, step), ids);
  const swap = () => {
    const other = otherOf(state);
    const put = (text: string, next: string | null) => {
      setText(text);
      setOther(next);
    };
    put(other, state.text);
    notify("The two documents changed places", () => put(state.text, state.other));
  };
  const canRepair = steps[0]?.kind !== "repair" && run.source.format === "json";

  return (
    <ol ref={list} className={styles.steps} tabIndex={-1} aria-label="Steps">
      <PasteCard
        text={state.text}
        onText={setText}
        recipe={recipe}
        onRecipe={(recipe) => change({ recipe })}
        run={run}
        onRepair={canRepair ? () => add(NEW_STEPS.repair) : null}
      />
      {steps.map((step, index) => {
        const result: StepResult = run.steps[index] ?? { status: "waiting" };
        const id = ids[index]!;
        const isLast = index === steps.length - 1;
        const isShown = shown.has(id);
        const isTreeOpen = trees.get(id) ?? state.opensTree;
        const above = index === 0 ? run.source.output : outputOf(run.steps[index - 1]);
        const title = TITLES[step.kind];
        return (
          <StepCard
            key={id}
            stepId={id}
            number={index + 2}
            title={title}
            note={stepNote(step, result, () => above?.text().length ?? 0, failedAt)}
            state={result.status}
            isLast={isLast}
            settings={
              <Settings
                step={step}
                result={result}
                onStep={(next) => set(index, next)}
                isTreeOpen={isTreeOpen}
                onTree={() => setTrees(new Map(trees).set(id, !isTreeOpen))}
              />
            }
            handle={
              <Handle
                title={title}
                isFirst={index === 0}
                isLast={isLast}
                isShown={isLast || result.status !== "done" ? null : isShown}
                onShow={() => {
                  const next = new Set(shown);
                  if (!next.delete(id)) next.add(id);
                  setShown(next);
                }}
                onMove={(by) => {
                  move(index, index + by);
                  announce(`${title} is now step ${index + 2 + by}`);
                }}
                onRemove={() => remove(index)}
                onDrag={drag(index)}
              />
            }
          >
            {step.kind === "query" && (
              <QueryPicker
                expression={step.expression}
                onExpression={(expression) => set(index, { ...step, expression })}
                result={result}
                isTreeOpen={isTreeOpen}
                dialect={dialect}
                onDialect={(dialect) => change({ dialect })}
              />
            )}
            {result.status === "failed" && <FaultNote fault={result.fault} />}
            {result.status === "done" && <Findings result={result} dialect={dialect} />}
            {step.kind === "compare" && (
              <CompareBody
                step={step}
                onStep={(next) => set(index, next)}
                other={otherOf(state)}
                onOther={setOther}
                onSwap={swap}
                comparison={
                  result.status === "done" && result.detail?.kind === "compare" ? result.detail.comparison : null
                }
              />
            )}
            {result.status === "done" && (isLast || isShown) && (
              <Result step={step} result={result} isLast={isLast} isEmpty={text.trim() === ""} />
            )}
          </StepCard>
        );
      })}
    </ol>
  );
}

const outputOf = (result: StepResult | undefined): Output | null => (result?.status === "done" ? result.output : null);

/** The number on the card that holds the others up. */
function failedCard(results: readonly StepResult[]): number | null {
  const index = results.findIndex(({ status }) => status === "failed");
  return index < 0 ? null : index + 2;
}

interface SettingsProps {
  step: Step;
  result: StepResult;
  onStep: (step: Step) => void;
  isTreeOpen: boolean;
  onTree: () => void;
}

/** What a step can be told, beside its name. */
function Settings({ step, result, onStep, isTreeOpen, onTree }: SettingsProps) {
  switch (step.kind) {
    case "query":
      return (
        <div className={styles.query}>
          <input
            type="text"
            aria-label="Query"
            value={step.expression}
            placeholder="members[0].name"
            maxLength={LONGEST_QUERY}
            autoComplete="off"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            aria-invalid={result.status === "failed" || undefined}
            onChange={(event) => onStep({ ...step, expression: event.target.value })}
          />
          <button
            type="button"
            className={styles.square}
            aria-label="Pick from the document"
            title="Pick from the document"
            aria-expanded={isTreeOpen}
            onClick={onTree}
          >
            <Icon name="tree" />
          </button>
        </div>
      );
    case "format":
      return (
        <label className={styles.inline}>
          <span>Indent</span>
          <select
            value={step.indent}
            onChange={(event) => onStep({ ...step, indent: event.target.value as IndentName })}
          >
            {INDENTS.map((indent) => (
              <option key={indent} value={indent}>
                {indent === "tab" ? "Tabs" : `${indent} spaces`}
              </option>
            ))}
          </select>
        </label>
      );
    case "csv":
      return (
        <label className={styles.inline}>
          Split by
          <select
            value={step.delimiter}
            onChange={(event) => onStep({ ...step, delimiter: event.target.value as Delimiter })}
          >
            {DELIMITERS.map((delimiter) => (
              <option key={delimiter} value={delimiter}>
                {DELIMITER_NAMES[delimiter]}
              </option>
            ))}
          </select>
        </label>
      );
    case "typescript": {
      const detail = result.status === "done" ? result.detail : null;
      return (
        <label className={styles.inline}>
          <span>Name</span>
          <input
            type="text"
            className={styles.name}
            value={step.name}
            placeholder={detail?.kind === "typescript" ? detail.name : "Root"}
            maxLength={80}
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => onStep({ ...step, name: event.target.value })}
          />
        </label>
      );
    }
    default:
      return null;
  }
}

interface QueryPickerProps {
  expression: string;
  onExpression: (expression: string) => void;
  result: StepResult;
  isTreeOpen: boolean;
  dialect: Dialect;
  onDialect: (dialect: Dialect) => void;
}

/** Ways to a query other than typing one. */
function QueryPicker({ expression, onExpression, result, isTreeOpen, dialect, onDialect }: QueryPickerProps) {
  // The tree goes on showing the document while a query is half typed and finds nothing.
  const [lastDone, setLastDone] = useState<StepResult | null>(null);
  if (result.status === "done" && result !== lastDone) setLastDone(result);
  const known = result.status === "waiting" || lastDone?.status !== "done" ? null : lastDone.detail;
  const document = known?.kind === "query" ? known.input : undefined;

  return (
    <>
      {(expression.trim() === "" || result.status === "failed") && (
        <p className={styles.examples}>
          Try{" "}
          {EXAMPLE_QUERIES.map((example) => (
            <button key={example} type="button" className={styles.small} onClick={() => onExpression(example)}>
              <code>{example}</code>
            </button>
          ))}
        </p>
      )}
      {isTreeOpen &&
        (document === undefined ? (
          <p className={styles.examples}>The document shows here once the steps above can read it.</p>
        ) : (
          <Tree value={document} dialect={dialect} onDialect={onDialect} onPick={onExpression} />
        ))}
    </>
  );
}

/** What a step found on its way. */
function Findings({ result, dialect }: { result: Extract<StepResult, { status: "done" }>; dialect: Dialect }) {
  const { detail } = result;
  if (detail?.kind === "query") return <Matches detail={detail} dialect={dialect} />;
  if (detail?.kind !== "repair" || !detail.repairs.length) return null;
  return (
    <ul className={styles.repairs}>
      {groupRepairs(detail.repairs).map(({ line, column, says, lossy }) => (
        <li key={`${line}:${column}:${says}`}>
          <code title={`Line ${line}, column ${column}`}>
            {line}:{column}
          </code>
          <span>
            {says}
            {lossy && <strong> (this loses information)</strong>}
          </span>
        </li>
      ))}
    </ul>
  );
}

/** What the page cannot carry over, said where it matters. */
const LIMITS: Partial<Record<Step["kind"], string>> = {
  yaml: "Strings that YAML would read as a boolean, null or number are quoted, so “no” stays the text “no”.",
  csv: "Nested objects flatten to dotted columns. CSV cannot tell null from an empty string: both are an empty cell.",
  typescript: "Taken from this one document. A key missing from some items becomes optional.",
};

interface ResultProps {
  step: Step;
  result: Extract<StepResult, { status: "done" }>;
  isLast: boolean;
  isEmpty: boolean;
}

/** What a step hands on, to read and to take away. */
function Result({ step, result, isLast, isEmpty }: ResultProps) {
  const { output, detail } = result;
  if (isEmpty) return null;
  if (detail?.kind === "compare" && isLast) {
    if (!detail.comparison || detail.comparison.identical) return null;
    const patch = () =>
      writePatch(detail.comparison!.result, { leftLabel: "a/first.json", rightLabel: "b/other.json" });
    return (
      <div className={styles.take}>
        <CopyButton className={styles.primary} text={patch} what="Differences">
          Copy differences
        </CopyButton>
        <button type="button" className={styles.small} onClick={() => download(patch(), "changes.patch", "text/plain")}>
          <Icon name="download" size={16} />
          Download
        </button>
      </div>
    );
  }
  const text = output.text();
  const { name, type } = FILES[output.format];
  return (
    <div className={styles.result} data-result={isLast || undefined}>
      <CodeView
        label={isLast ? `Result, ${FORMAT_NAMES[output.format]}` : `What ${TITLES[step.kind]} hands on`}
        text={text}
        isData={output.format !== "typescript"}
      />
      <div className={styles.take}>
        <CopyButton className={isLast ? styles.primary : styles.small} text={text} what={isLast ? "Result" : "Text"}>
          {isLast ? "Copy result" : "Copy"}
        </CopyButton>
        {isLast && (
          <button type="button" className={styles.small} onClick={() => download(text, name, type)}>
            <Icon name="download" size={16} />
            Download
          </button>
        )}
        {LIMITS[step.kind] && <p>{LIMITS[step.kind]}</p>}
      </div>
    </div>
  );
}
