import { CircleAlert, CircleCheck, Copy, Download, Languages, WandSparkles } from "lucide-react";
import { type FormEvent, type RefObject, useEffect, useId, useRef, useState } from "react";
import { copyText } from "@shared/utils/clipboard.ts";
import { messageOf } from "@/api/client";
import { useLinkedInText, useTranslate, useTranslationFile } from "@/api/resumes";
import type { LinkedInText, NewLinkedInText, NewTranslation, ResumeFile, Translation } from "@/api/types";
import { useNotify } from "@/app/notices";
import { label, LANGUAGES, LINKEDIN_TONES } from "@/domain/labels";
import { nameOf } from "@/domain/resumes";
import { ABOUT_MAX, chars, HEADLINE_MAX, linkedinIssues, TEXT_MAX, translationIssues } from "@/domain/translate";
import { useDraft, useKept } from "@/lib/draft";
import { Button } from "@/ui/Button";
import { Field, Select, TextArea } from "@/ui/Field";
import { Panel } from "@/ui/Panel";
import { Message } from "@/ui/States";
import { Tag } from "@/ui/Tag";

const LANGUAGE_OPTIONS = Object.keys(LANGUAGES).map((code): [string, string] => [code, label(LANGUAGES, code)]);

/** A resume or some text in another language, and a LinkedIn headline and About. Hunter posts none of it. */
export function Translate({ bases }: { bases: ResumeFile[] }) {
  return (
    <Panel title="Translate & LinkedIn" id="translate">
      <TranslateForm bases={bases} />
      <LinkedInForm bases={bases} />
    </Panel>
  );
}

/** Says that the check passed, or what it found. It stops nothing. */
function CheckResult({ passed, issues }: { passed: boolean | undefined; issues: string[] }) {
  if (passed && !issues.length) {
    return (
      <p className="flex items-center gap-2 text-sm font-semibold text-brand-text">
        <CircleCheck aria-hidden size={16} /> Check passed
      </p>
    );
  }
  return (
    <div className="rounded-md bg-blaze-tint px-3 py-2 text-sm">
      <p className="flex items-center gap-2 font-semibold">
        <CircleAlert aria-hidden size={16} /> Check found issues
      </p>
      <ul className="mt-1 list-disc pl-5">
        {issues.map((issue) => (
          <li key={issue}>{issue}.</li>
        ))}
      </ul>
      <p className="mt-1 text-soft">Nothing is blocked: read the text, fix what needs fixing, and decide.</p>
    </div>
  );
}

function CopyButton({ text, hint }: { text: string; hint: string }) {
  const notify = useNotify();
  const copy = async () => {
    try {
      await copyText(text);
      notify({ text: "Copied." });
    } catch {
      notify({ text: "Copy is not available here; select the text instead.", tone: "error" });
    }
  };
  return (
    <Button look="quiet" icon={Copy} aria-label={hint} onClick={() => void copy()}>
      Copy
    </Button>
  );
}

function TranslateForm({ bases }: { bases: ResumeFile[] }) {
  const sourceName = useId();
  const [source, setSource] = useState<"document" | "text">(bases.length ? "document" : "text");
  const fallback = bases.find(({ active }) => active)?.id ?? bases[0]?.id ?? "";
  const [picked, setPicked] = useState<string | null>(null);
  const document = picked !== null && bases.some(({ id }) => id === picked) ? picked : fallback;
  const [text, setText] = useDraft("translate:text");
  const [lang, setLang] = useState("es");
  const [problem, setProblem] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [result, setResult] = useKept<Translation | null>("translate:result", null);
  const area = useRef<HTMLTextAreaElement>(null);
  const textChoice = useRef<HTMLInputElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const [isNew, setIsNew] = useState(false);
  const { mutateAsync, isPending } = useTranslate();
  const notify = useNotify();

  useEffect(() => {
    if (!isNew) return;
    heading.current?.focus();
    setIsNew(false);
  }, [isNew]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (isPending) return;
    setProblem(null);
    setFailure(null);
    const json: NewTranslation = { source, target_lang: lang };
    if (source === "text") {
      if (!text.trim()) {
        setProblem("Paste the text to translate.");
        area.current?.focus();
        return;
      }
      json.text = text;
    } else {
      if (!document) {
        setFailure("Upload a base resume first, or paste text instead.");
        textChoice.current?.focus();
        return;
      }
      json.document_id = document;
    }
    try {
      const answer = await mutateAsync(json);
      notify({ text: `Translated into ${label(LANGUAGES, lang)}.` });
      setResult(answer);
      setIsNew(true);
    } catch (error) {
      setFailure(messageOf(error));
    }
  };

  return (
    <section aria-labelledby={`${sourceName}-title`} className="border-t border-line px-4 py-3 sm:px-5">
      <h3 id={`${sourceName}-title`} className="font-bold">
        Translate
      </h3>
      <p className="max-w-prose text-sm text-soft">
        Hunter keeps employers, schools, dates and skills as written and checks every number came across.
      </p>
      <form noValidate onSubmit={(event) => void submit(event)} className="mt-3 grid max-w-xl gap-3">
        <fieldset>
          <legend className="mb-1 text-sm font-semibold">What to translate</legend>
          <div className="flex flex-wrap gap-x-5">
            {(
              [
                ["document", "A base resume"],
                ["text", "Text I paste"],
              ] as const
            ).map(([value, words]) => (
              <label key={value} className="flex min-h-9 items-center gap-2 text-sm pointer-coarse:min-h-11">
                <input
                  ref={value === "text" ? textChoice : undefined}
                  type="radio"
                  name={sourceName}
                  value={value}
                  checked={source === value}
                  onChange={() => setSource(value)}
                  className="size-4 accent-brand"
                />
                {words}
              </label>
            ))}
          </div>
        </fieldset>
        {source === "document" ? (
          <Field label="Resume">
            {(control) => (
              <Select
                {...control}
                name="document_id"
                value={document}
                options={bases.map((base): [string, string] => [base.id, nameOf(base)])}
                onPick={setPicked}
              />
            )}
          </Field>
        ) : (
          <Field label="Text to translate" hint="Up to 20,000 characters." problem={problem}>
            {(control) => (
              <TextArea
                {...control}
                ref={area}
                name="text"
                rows={6}
                maxLength={TEXT_MAX}
                value={text}
                onChange={(event) => setText(event.target.value)}
              />
            )}
          </Field>
        )}
        <Field label="Language">
          {(control) => (
            <Select {...control} name="target_lang" value={lang} options={LANGUAGE_OPTIONS} onPick={setLang} />
          )}
        </Field>
        {failure && <Message tone="error">{failure}</Message>}
        <div>
          <Button type="submit" icon={Languages} isBusy={isPending}>
            Translate
          </Button>
        </div>
      </form>
      {result && <TranslationResult key={result.id} result={result} heading={heading} />}
    </section>
  );
}

function TranslationResult({
  result,
  heading,
}: {
  result: Translation;
  heading: RefObject<HTMLHeadingElement | null>;
}) {
  const lang = label(LANGUAGES, result.target_lang);
  const text = typeof result.output?.text === "string" ? result.output.text : null;
  const { mutateAsync, isPending } = useTranslationFile();
  const notify = useNotify();
  const [problem, setProblem] = useState<string | null>(null);

  const download = async () => {
    if (isPending) return;
    setProblem(null);
    try {
      notify({ text: `Downloaded ${await mutateAsync(result)}.` });
    } catch (error) {
      setProblem(messageOf(error));
    }
  };

  return (
    <div className="mt-4 grid max-w-3xl gap-3 rounded-lg bg-inset p-4">
      <h4 ref={heading} tabIndex={-1} className="font-bold">
        Translation into {lang}
      </h4>
      <CheckResult
        passed={result.check_result?.passed ?? result.passed}
        issues={translationIssues(result.check_result, result.target_lang)}
      />
      {text !== null ? (
        <>
          <Field label={`Translated text (${lang})`}>
            {(control) => (
              <TextArea {...control} readOnly name="translation" rows={8} lang={result.target_lang} value={text} />
            )}
          </Field>
          <div className="-ml-3">
            <CopyButton text={text} hint={`Copy the ${lang} translation`} />
          </div>
        </>
      ) : (
        <>
          <p className="text-sm text-soft">
            Your resume was translated section by section. Download it to read and edit it.
          </p>
          <div>
            <Button
              look="primary"
              icon={Download}
              isBusy={isPending}
              aria-label={`Download the ${lang} resume as a Word file`}
              onClick={() => void download()}
            >
              Download Word file
            </Button>
          </div>
        </>
      )}
      {problem && <Message tone="error">{problem}</Message>}
    </div>
  );
}

interface Written {
  text: LinkedInText;
  lang: string;
}

function LinkedInForm({ bases }: { bases: ResumeFile[] }) {
  const titleId = useId();
  const [document, setDocument] = useState("");
  const [lang, setLang] = useState("en");
  const [tone, setTone] = useState("neutral");
  const [failure, setFailure] = useState<string | null>(null);
  const [written, setWritten] = useKept<Written | null>("linkedin:result", null);
  const heading = useRef<HTMLHeadingElement>(null);
  const [isNew, setIsNew] = useState(false);
  const { mutateAsync, isPending } = useLinkedInText();
  const notify = useNotify();
  // A resume that has gone since it was picked is not sent.
  const chosen = bases.some(({ id }) => id === document) ? document : "";

  useEffect(() => {
    if (!isNew) return;
    heading.current?.focus();
    setIsNew(false);
  }, [isNew]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (isPending) return;
    setFailure(null);
    const json: NewLinkedInText = { target_lang: lang, tone };
    if (chosen) json.document_id = chosen;
    try {
      const text = await mutateAsync(json);
      setWritten({ text, lang });
      notify({ text: "Your LinkedIn headline and About are ready to copy." });
      setIsNew(true);
    } catch (error) {
      setFailure(messageOf(error));
    }
  };

  return (
    <section aria-labelledby={titleId} className="border-t border-line px-4 py-3 sm:px-5">
      <h3 id={titleId} className="font-bold">
        LinkedIn headline and About
      </h3>
      <p role="note" className="max-w-prose text-sm text-soft">
        Hunter never posts to LinkedIn or reads it. Copy the text into your profile yourself.
      </p>
      <form noValidate onSubmit={(event) => void submit(event)} className="mt-3 grid max-w-xl gap-3">
        <Field label="Resume">
          {(control) => (
            <Select
              {...control}
              name="document_id"
              value={chosen}
              options={[["", "Your default resume"], ...bases.map((base): [string, string] => [base.id, nameOf(base)])]}
              onPick={setDocument}
            />
          )}
        </Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Language">
            {(control) => (
              <Select
                {...control}
                name="target_lang"
                value={lang}
                options={[["en", "English"], ...LANGUAGE_OPTIONS]}
                onPick={setLang}
              />
            )}
          </Field>
          <Field label="Tone">
            {(control) => (
              <Select {...control} name="tone" value={tone} options={Object.entries(LINKEDIN_TONES)} onPick={setTone} />
            )}
          </Field>
        </div>
        {failure && <Message tone="error">{failure}</Message>}
        {!bases.length && (
          <p className="text-sm text-soft">Upload a base resume first: the LinkedIn text is written from it.</p>
        )}
        <div>
          <Button type="submit" icon={WandSparkles} isBusy={isPending}>
            Write LinkedIn text
          </Button>
        </div>
      </form>
      {written && (
        <div className="mt-4 grid max-w-3xl gap-4 rounded-lg bg-inset p-4">
          <h4 ref={heading} tabIndex={-1} className="font-bold">
            Your LinkedIn text
          </h4>
          <Part row={written.text.headline} title="Headline" which="headline" max={HEADLINE_MAX} lang={written.lang} />
          <Part row={written.text.about} title="About" which="About section" max={ABOUT_MAX} lang={written.lang} />
        </div>
      )}
    </section>
  );
}

interface PartProps {
  row: Translation;
  title: string;
  /** For the check's sentences. */
  which: string;
  max: number;
  lang: string;
}

/** One text to copy, with its length against LinkedIn's limit. It can be edited first. */
function Part({ row, title, which, max, lang }: PartProps) {
  const written = typeof row.output?.text === "string" ? row.output.text : "";
  const [text, setText] = useDraft(`linkedin:${row.id}`, written);
  const countId = useId();
  const used = chars(text);
  const isOver = used > max;
  const english = typeof row.output?.english === "string" ? row.output.english : null;

  return (
    <section aria-label={title} className="grid gap-2">
      <Field label={title}>
        {(control) => (
          <TextArea
            {...control}
            aria-describedby={countId}
            aria-invalid={isOver || undefined}
            name={which === "headline" ? "headline" : "about"}
            rows={which === "headline" ? 2 : 8}
            maxLength={max * 2}
            lang={lang}
            value={text}
            onChange={(event) => setText(event.target.value)}
          />
        )}
      </Field>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p id={countId} aria-live="polite" className="text-sm">
          <Tag tone={isOver ? "you" : "plain"}>
            {used.toLocaleString("en-US")} of {max.toLocaleString("en-US")} characters
          </Tag>
        </p>
        <CopyButton text={text} hint={`Copy the LinkedIn ${title}`} />
      </div>
      <CheckResult
        passed={row.check_result?.passed ?? row.passed}
        issues={linkedinIssues(row.check_result, which, lang)}
      />
      {english && lang !== "en" && (
        <details>
          <summary className="w-fit rounded py-1 text-sm font-semibold text-brand-text">{title} in English</summary>
          <p lang="en" className="mt-1 text-sm whitespace-pre-wrap [overflow-wrap:anywhere]">
            {english}
          </p>
        </details>
      )}
    </section>
  );
}
