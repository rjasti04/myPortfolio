import { useQuery } from "@tanstack/react-query";
import { clsx } from "clsx";
import { CircleCheck } from "lucide-react";
import { useMemo, useState } from "react";
import { answersQuery, catalogQuery, profileQuery } from "@/api/queries";
import type { CatalogQuestion, StoredAnswer } from "@/api/types";
import {
  type Category,
  categories,
  globalAnswers,
  KEY_DONE,
  KEY_INTRO,
  keyProgress,
  NO_QUESTIONS,
  openCategory,
} from "@/domain/answers";
import { PageHead } from "@/ui/PageHead";
import { Panel } from "@/ui/Panel";
import { Empty, Failure, Loading, OutOfDate } from "@/ui/States";
import { Question } from "./Question";

/**
 * The questions of the catalog for the profile's regions, with the answers saved for every
 * employer: the key questions first with their progress, then the rest by category.
 */
export default function Answers() {
  const profile = useQuery(profileQuery);
  // Without a profile, the questions for no region in particular, as the live page does.
  const hasRegions = profile.data !== undefined || profile.isError;
  const catalog = useQuery({ ...catalogQuery(profile.data?.regions ?? []), enabled: hasRegions });
  const saved = useQuery(answersQuery);
  const answers = useMemo(() => globalAnswers(saved.data ?? []), [saved.data]);
  // Without the saved answers no question is shown, so that none is saved over one it did not show.
  const isReady = catalog.data !== undefined && saved.data !== undefined;
  const questions = catalog.data?.questions ?? [];
  const failed =
    catalog.data === undefined && catalog.error ? catalog : saved.data === undefined && saved.error ? saved : null;

  return (
    <>
      <PageHead name="Answers" title="Answers" />
      <OutOfDate queries={[catalog, saved]} />
      <div className="mt-5 grid gap-5">
        {!isReady ? (
          <Panel title="Key questions" id="key">
            {failed ? (
              <Failure
                what={
                  failed === catalog ? "The questions could not be loaded." : "Your saved answers could not be loaded."
                }
                error={failed.error}
                onRetry={() => {
                  // Both, where both failed.
                  for (const query of [catalog, saved]) if (query.error) void query.refetch();
                }}
              />
            ) : (
              <Loading label="Loading the questions…" rows={4} />
            )}
          </Panel>
        ) : questions.length ? (
          <>
            <KeyQuestions questions={questions} answers={answers} />
            <MoreQuestions questions={questions} answers={answers} />
          </>
        ) : (
          <Panel title="Questions">
            <Empty title={NO_QUESTIONS} />
          </Panel>
        )}
      </div>
    </>
  );
}

interface ListProps {
  questions: CatalogQuestion[];
  answers: Map<string, StoredAnswer>;
}

function QuestionList({ questions, answers }: ListProps) {
  return (
    <ol>
      {questions.map((question) => (
        <Question key={question.key} question={question} saved={answers.get(question.key)} />
      ))}
    </ol>
  );
}

/** The questions nearly every application asks, with how many are answered. */
function KeyQuestions({ questions, answers }: ListProps) {
  const core = questions.filter((question) => question.core);
  if (!core.length) return null;
  const progress = keyProgress(questions, answers);
  return (
    <Panel title="Key questions" id="key" actions={<span className="text-sm text-soft">{progress.text}</span>}>
      <div className="px-4 pb-3 sm:px-5">
        {progress.isDone ? (
          <p className="flex items-start gap-2 font-semibold text-brand-text">
            <CircleCheck aria-hidden size={20} className="mt-0.5 shrink-0" />
            <span>{KEY_DONE}</span>
          </p>
        ) : (
          <p className="text-sm text-soft">{KEY_INTRO}</p>
        )}
      </div>
      <QuestionList questions={core} answers={answers} />
    </Panel>
  );
}

/**
 * The rest, one category at a time behind a filter with a count on each. A category once
 * opened stays on the page, out of sight, so that what was typed in it is there on return.
 */
function MoreQuestions({ questions, answers }: ListProps) {
  const list = categories(questions, answers);
  // Chosen once, when the page has its answers: the first with a question to answer.
  const [chosen, setChosen] = useState(() => openCategory(list, answers));
  const [opened, setOpened] = useState<string[]>(() => (chosen ? [chosen] : []));
  const active = openCategory(list, answers, chosen);
  if (!list.length) return null;

  const choose = (code: string) => {
    setChosen(code);
    setOpened((codes) => (codes.includes(code) ? codes : [...codes, code]));
  };
  const shown = list.filter(({ code }) => code === active || opened.includes(code));

  return (
    <Panel title="More questions" id="more">
      <div role="group" aria-label="Question categories" className="flex flex-wrap gap-2 px-4 pb-3 sm:px-5">
        {list.map((category) => (
          <CategoryButton
            key={category.code}
            category={category}
            answers={answers}
            isOn={category.code === active}
            onChoose={() => choose(category.code)}
          />
        ))}
      </div>
      {shown.map(({ code, label, questions: inCategory }) => (
        <div key={code} hidden={code !== active} data-category={code}>
          <h3 className="border-t border-line px-4 pt-3 pb-1 font-bold sm:px-5">{label}</h3>
          <QuestionList questions={inCategory} answers={answers} />
        </div>
      ))}
    </Panel>
  );
}

function CategoryButton({
  category,
  answers,
  isOn,
  onChoose,
}: {
  category: Category;
  answers: Map<string, StoredAnswer>;
  isOn: boolean;
  onChoose: () => void;
}) {
  const answered = category.questions.filter((question) => answers.has(question.key)).length;
  return (
    <button
      type="button"
      aria-pressed={isOn}
      onClick={onChoose}
      className={clsx(
        "inline-flex min-h-9 items-center gap-2 rounded-full border px-3.5 text-sm font-semibold pointer-coarse:min-h-11",
        isOn ? "border-brand bg-brand text-on-brand" : "border-edge bg-panel hover:bg-brand-tint",
      )}
    >
      {category.label}
      <span aria-hidden className={clsx("font-medium", !isOn && "text-faint")}>
        {category.count}
      </span>
      <span className="sr-only">
        , {answered} of {category.questions.length} saved
      </span>
    </button>
  );
}
