import { Check, Eye, EyeOff } from "lucide-react";
import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import { HunterError, messageOf } from "@/api/client";
import { useSaveAnswer } from "@/api/profile";
import type { CatalogQuestion, NewAnswer, StoredAnswer } from "@/api/types";
import { useNotify } from "@/app/notices";
import {
  answerBody,
  choicesOf,
  isSpecial,
  NO_VALUE,
  questionControl,
  questionText,
  sealedText,
  sentValue,
  shownValue,
  SPECIAL_HINT,
  startMode,
} from "@/domain/answers";
import { ANSWER_MODES, ANSWER_SOURCES, label } from "@/domain/labels";
import { Button } from "@/ui/Button";
import { ChoiceGroup } from "@/ui/ChoiceGroup";
import { Field, Select, TextArea, TextInput } from "@/ui/Field";
import { Message } from "@/ui/States";
import { Tag } from "@/ui/Tag";

type Mode = NewAnswer["answer_mode"];

/** The answer's control on a form: the ticked choice, else the first of it. */
const CONTROL = "[data-answer] input:checked";
const FIRST_CONTROL = "[data-answer] input, [data-answer] select, [data-answer] textarea";

function focusControl(root: Element | null): void {
  (root?.querySelector<HTMLElement>(CONTROL) ?? root?.querySelector<HTMLElement>(FIRST_CONTROL))?.focus();
}

/**
 * One question of the catalog with its answer. A special-category one shows neither its
 * control nor its value until Show, and Hide takes both off the page again.
 */
export function Question({ question, saved }: { question: CatalogQuestion; saved: StoredAnswer | undefined }) {
  const isSealable = isSpecial(question);
  const [isRevealed, setIsRevealed] = useState(false);
  const item = useRef<HTMLLIElement>(null);
  const focusNext = useRef<"control" | "show" | null>(null);

  // After Show the answer's control has the focus, and after Hide the Show button.
  useEffect(() => {
    const next = focusNext.current;
    focusNext.current = null;
    if (next === "control") focusControl(item.current);
    if (next === "show") item.current?.querySelector<HTMLElement>("button")?.focus();
  }, [isRevealed]);

  const reveal = (isOn: boolean) => {
    focusNext.current = isOn ? "control" : "show";
    setIsRevealed(isOn);
  };

  return (
    <li ref={item} data-key={question.key} className="border-t border-line px-4 py-3 sm:px-5">
      {isSealable && !isRevealed ? (
        <Sealed question={question} saved={saved} onShow={() => reveal(true)} />
      ) : (
        <AnswerForm question={question} saved={saved} onHide={isSealable ? () => reveal(false) : undefined} />
      )}
    </li>
  );
}

/** A special-category question before Show: a line, never the value. */
function Sealed({
  question,
  saved,
  onShow,
}: {
  question: CatalogQuestion;
  saved: StoredAnswer | undefined;
  onShow: () => void;
}) {
  const text = questionText(question);
  return (
    <>
      <p className="text-sm font-semibold [overflow-wrap:anywhere]">{text}</p>
      <Tags question={question} saved={saved} />
      <p className="mt-1 text-sm text-soft">{sealedText(question, saved)}</p>
      <div className="mt-1 -ml-3">
        <Button look="quiet" icon={Eye} aria-label={`Show answer: ${text}`} onClick={onShow}>
          Show
        </Button>
      </div>
    </>
  );
}

/** Where an answer came from, in the colours of a tag. */
function sourceTone(source: string): "good" | "you" | "plain" {
  const tone = Object.hasOwn(ANSWER_SOURCES, source) ? ANSWER_SOURCES[source]?.tone : undefined;
  return tone === "ok" ? "good" : tone === "warn" ? "you" : "plain";
}

function Tags({ question, saved }: { question: CatalogQuestion; saved: StoredAnswer | undefined }) {
  const source = saved?.source && saved.source !== "user" ? saved.source : null;
  const tags = [
    isSpecial(question) && <Tag key="special">Special category</Tag>,
    question.voluntary && <Tag key="voluntary">Voluntary</Tag>,
    question.truth_critical && <Tag key="true">Must be true</Tag>,
    saved && (
      <Tag key="saved" tone="good">
        Saved · {label(ANSWER_MODES, saved.answer_mode)}
      </Tag>
    ),
    source && (
      <Tag key="source" tone={sourceTone(source)}>
        {label(ANSWER_SOURCES, source)}
      </Tag>
    ),
  ].filter(Boolean);
  return tags.length ? <p className="mt-2 flex flex-wrap gap-1.5">{tags}</p> : null;
}

/** What a form holds, as it would be saved: the mode, and the value only where it is used. */
const snapshot = (question: CatalogQuestion, mode: Mode, picked: string[]) =>
  JSON.stringify([mode, mode === "saved" ? sentValue(question, picked) : null]);

const valueOf = (saved: StoredAnswer | undefined): unknown => (saved && saved.value !== undefined ? saved.value : null);

/**
 * A question's control, how it is answered, and its Save. Save is live only while the form
 * differs from what is saved. Once saved, the form starts again from what the server stored.
 */
function AnswerForm({
  question,
  saved,
  onHide,
}: {
  question: CatalogQuestion;
  saved: StoredAnswer | undefined;
  /** For a special-category question. */
  onHide?: () => void;
}) {
  const text = questionText(question);
  const [from, setFrom] = useState(saved);
  const [mode, setMode] = useState<Mode>(() => startMode(question, saved));
  const [picked, setPicked] = useState<string[]>(() => shownValue(question, valueOf(saved)));
  /** What is wrong with the answer. It goes with the control. */
  const [problem, setProblem] = useState<string | null>(null);
  /** Why the save failed otherwise. */
  const [failure, setFailure] = useState<string | null>(null);
  const form = useRef<HTMLFormElement>(null);
  const modeId = useId();
  const { mutateAsync, isPending } = useSaveAnswer();
  const notify = useNotify();

  // The saved answer changed: this one was saved, or another tab saved it.
  if (from !== saved) {
    setFrom(saved);
    setMode(startMode(question, saved));
    setPicked(shownValue(question, valueOf(saved)));
    setProblem(null);
    setFailure(null);
  }

  const isChanged =
    snapshot(question, mode, picked) !==
    snapshot(question, startMode(question, saved), shownValue(question, valueOf(saved)));

  /** A value typed or chosen is one to use. */
  const pick = (next: string[]) => {
    setPicked(next);
    setMode("saved");
    setProblem(null);
  };

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (isPending || !isChanged) return;
    setProblem(null);
    setFailure(null);
    const answer = answerBody(question, mode, picked);
    if (!answer) {
      setProblem(NO_VALUE);
      focusControl(form.current);
      return;
    }
    try {
      await mutateAsync({ key: question.key, answer });
      notify({ text: "Answer saved." });
      // Save is off again, as nothing differs: the answer has the focus.
      focusControl(form.current);
    } catch (error) {
      if (error instanceof HunterError && error.status === 422) setProblem(messageOf(error));
      else setFailure(messageOf(error));
    }
  };

  return (
    <form ref={form} noValidate onSubmit={(event) => void save(event)} className="max-w-2xl">
      <div data-answer>
        <Control question={question} picked={picked} problem={problem} onPick={pick} />
      </div>
      <Tags question={question} saved={saved} />
      <div className="mt-3 flex flex-wrap items-end gap-x-2 gap-y-2">
        <div className="min-w-0 basis-56">
          <label htmlFor={modeId} className="mb-1 block text-sm font-semibold">
            How to answer<span className="sr-only">: {text}</span>
          </label>
          <Select
            id={modeId}
            name="answer_mode"
            value={mode}
            options={Object.entries(ANSWER_MODES)}
            onPick={(value) => setMode(value as Mode)}
          />
        </div>
        <Button
          type="submit"
          look="quiet"
          icon={Check}
          disabled={!isChanged}
          isBusy={isPending}
          aria-label={`Save answer: ${text}`}
        >
          Save
        </Button>
        {onHide && (
          <Button look="quiet" icon={EyeOff} aria-label={`Hide answer: ${text}`} onClick={onHide}>
            Hide
          </Button>
        )}
      </div>
      {failure && (
        <div className="mt-2">
          <Message tone="error">{failure}</Message>
        </div>
      )}
    </form>
  );
}

/** The control for the question, named by it: a label for one control, a legend for a group. */
function Control({
  question,
  picked,
  problem,
  onPick,
}: {
  question: CatalogQuestion;
  picked: string[];
  problem: string | null;
  onPick: (picked: string[]) => void;
}) {
  const { control } = questionControl(question);
  const text = questionText(question);
  const hint = isSpecial(question) ? SPECIAL_HINT : undefined;
  const value = picked[0] ?? "";

  if (control === "radios" || control === "yesno" || control === "checkboxes") {
    return (
      <ChoiceGroup
        legend={text}
        type={control === "checkboxes" ? "checkbox" : "radio"}
        name="value"
        choices={choicesOf(question)}
        picked={picked}
        onPick={onPick}
        hint={hint}
        problem={problem}
      />
    );
  }

  if (control === "select") {
    return (
      <Field label={text} hint={hint} problem={problem}>
        {(props) => (
          <Select
            {...props}
            name="value"
            value={value}
            options={[["", "Choose…"], ...choicesOf(question)]}
            onPick={(next) => onPick([next])}
          />
        )}
      </Field>
    );
  }

  if (control === "lines" || control === "textarea") {
    const isLines = control === "lines";
    return (
      <Field label={text} hint={isLines ? (hint ? `One per line. ${hint}` : "One per line.") : hint} problem={problem}>
        {(props) => (
          <TextArea
            {...props}
            name="value"
            rows={isLines ? 5 : 4}
            maxLength={5000}
            value={value}
            onChange={(event) => onPick([event.target.value])}
          />
        )}
      </Field>
    );
  }

  const type = control === "number" || control === "date" || control === "url" ? control : "text";
  return (
    <Field label={text} hint={hint} problem={problem}>
      {(props) => (
        <TextInput
          {...props}
          type={type}
          name="value"
          autoComplete="off"
          maxLength={type === "text" || type === "url" ? 2000 : undefined}
          value={value}
          onChange={(event) => onPick([event.target.value])}
        />
      )}
    </Field>
  );
}
