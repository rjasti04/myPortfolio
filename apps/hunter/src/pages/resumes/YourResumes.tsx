import { ArrowUpRight, Check, Download, Pencil, RotateCw, Trash2 } from "lucide-react";
import { type FormEvent, type KeyboardEvent, useEffect, useRef, useState } from "react";
import { messageOf } from "@/api/client";
import { useDeleteDocument, useDocumentFile, useRename, useResumeStep } from "@/api/resumes";
import type { ResumeFile } from "@/api/types";
import { useNotify } from "@/app/notices";
import { useAsk } from "@/app/questions";
import { dayOf } from "@/lib/dates";
import { COPY_STATES, DELETE_BLOCKED, label, rewriteLevelLabel } from "@/domain/labels";
import { deleteQuestionBody, grouped, jobOf, NAME_MAX, nameOf, plural, sizeText } from "@/domain/resumes";
import { useFocusLater } from "@/lib/focus-later";
import { Button, ButtonLink } from "@/ui/Button";
import { Field, TextInput } from "@/ui/Field";
import { Panel } from "@/ui/Panel";
import { Empty, Message } from "@/ui/States";
import { Tag } from "@/ui/Tag";
import { StatusName } from "@/ui/Trail";
import { Upload } from "./Upload";

const LIST_TITLE = "yours-title";
const titleOf = (id: string) => `resume-${id}`;
const renameOf = (id: string) => `rename-${id}`;
const copiesOf = (id: string) => `copies-${id}`;

/** Every base resume, each with the copies made of it, and a way to add one. */
export function YourResumes({ items }: { items: ResumeFile[] }) {
  const { bases, others } = grouped(items);
  const focusLater = useFocusLater();
  const hasNoDefault = bases.length > 0 && !bases.some(({ base }) => base.active);

  return (
    <Panel title="Your resumes" id="yours" count={bases.length || undefined}>
      {hasNoDefault && (
        <div className="px-4 pb-3 sm:px-5">
          <Message tone="warn">Choose a default resume: Hunter tailors from it.</Message>
        </div>
      )}
      {bases.length ? (
        <ul>
          {bases.map(({ base, copies }) => (
            <Base key={base.id} base={base} copies={copies} focusLater={focusLater} />
          ))}
        </ul>
      ) : (
        <Empty title="No base resumes yet">Upload one below and Hunter tailors from it.</Empty>
      )}
      {others.length > 0 && (
        <div className="border-t border-line px-4 py-3 sm:px-5">
          <h3 className="font-bold">Other tailored copies</h3>
          <p className="text-sm text-soft">Their base resume is gone.</p>
          <Copies
            id="copies-others"
            title={`Other tailored copies (${others.length})`}
            copies={others}
            focusLater={focusLater}
          />
        </div>
      )}
      <Upload />
    </Panel>
  );
}

type FocusLater = ReturnType<typeof useFocusLater>;

function Base({ base, copies, focusLater }: { base: ResumeFile; copies: ResumeFile[]; focusLater: FocusLater }) {
  const name = nameOf(base);
  const step = useResumeStep();
  const removing = useDeleteDocument();
  const [isRenaming, setIsRenaming] = useState(false);
  const notify = useNotify();
  const ask = useAsk();
  const [problem, setProblem] = useState<string | null>(null);
  const count = Number(base.tailored_count) || 0;
  const facts = [
    base.label && base.filename,
    base.created_at && `Uploaded ${dayOf(base.created_at)}`,
    sizeText(base.size_bytes),
  ].filter(Boolean);

  const take = async (which: "activate" | "parse") => {
    if (step.isPending) return;
    setProblem(null);
    try {
      await step.mutateAsync({ id: base.id, step: which });
      notify({
        text: which === "activate" ? `${name} is now your default resume.` : `${name} was parsed successfully.`,
      });
      focusLater(titleOf(base.id));
    } catch (error) {
      setProblem(messageOf(error));
    }
  };

  const remove = async () => {
    if (removing.isPending) return;
    const drafts = copies.filter(({ state }) => state === "draft");
    const isSure = await ask({
      title: `Delete “${name}”?`,
      body: deleteQuestionBody(drafts),
      confirm: "Delete resume",
      isDestructive: true,
    });
    if (!isSure) return;
    setProblem(null);
    try {
      await removing.mutateAsync(base.id);
      notify({ text: `Deleted “${name}”.` });
      focusLater(LIST_TITLE);
    } catch (error) {
      setProblem(messageOf(error));
    }
  };

  return (
    <li className="border-t border-line px-4 py-3 sm:px-5">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1">
        <div className="min-w-0 [overflow-wrap:anywhere]">
          <h3 id={titleOf(base.id)} tabIndex={-1} className="font-bold">
            {name}
          </h3>
          <p className="text-sm text-soft">{facts.join(" · ")}</p>
          <p className="text-sm">
            {count ? plural(count, "tailored copy", "tailored copies") : "No tailored copies yet"}
          </p>
        </div>
        <p className="flex flex-wrap gap-1.5">
          {base.active && <Tag tone="good">Default</Tag>}
          {base.archived_at && <Tag>Archived</Tag>}
          {base.parsed === false && <Tag tone="you">Could not be read</Tag>}
        </p>
      </div>
      <div className="mt-2 -ml-3 flex flex-wrap items-center gap-x-1 gap-y-1">
        {!base.active && !base.archived_at && (
          <Button
            look="quiet"
            icon={Check}
            aria-label={`Make default: ${name}`}
            isBusy={step.isPending && step.variables.step === "activate"}
            onClick={() => void take("activate")}
          >
            Make default
          </Button>
        )}
        {base.parsed === false && (
          <Button
            look="quiet"
            icon={RotateCw}
            aria-label={`Retry reading: ${name}`}
            isBusy={step.isPending && step.variables.step === "parse"}
            onClick={() => void take("parse")}
          >
            Retry reading
          </Button>
        )}
        <Button
          id={renameOf(base.id)}
          look="quiet"
          icon={Pencil}
          aria-label={`Rename ${name}`}
          aria-expanded={isRenaming}
          aria-controls={isRenaming ? `${renameOf(base.id)}-form` : undefined}
          onClick={() => setIsRenaming(!isRenaming)}
        >
          Rename
        </Button>
        <DownloadButton document={base} hint={`Download ${name}`} onProblem={setProblem} />
        {base.deletable === false ? (
          <span className="px-3 text-sm text-soft">
            {base.delete_blocked ? label(DELETE_BLOCKED, base.delete_blocked) : "Cannot be deleted"}
          </span>
        ) : (
          <Button
            look="quiet"
            icon={Trash2}
            className="text-bad-text hover:bg-bad-tint"
            aria-label={`Delete ${name}`}
            isBusy={removing.isPending}
            onClick={() => void remove()}
          >
            Delete
          </Button>
        )}
      </div>
      {isRenaming && (
        <Rename
          id={`${renameOf(base.id)}-form`}
          base={base}
          onClose={() => {
            setIsRenaming(false);
            focusLater(renameOf(base.id));
          }}
        />
      )}
      {problem && (
        <div className="mt-2">
          <Message tone="error">{problem}</Message>
        </div>
      )}
      {copies.length > 0 && (
        <Copies
          id={copiesOf(base.id)}
          title={`Tailored copies (${copies.length})`}
          copies={copies}
          focusLater={focusLater}
        />
      )}
    </li>
  );
}

/** A new name in a field of its own, under the resume. Escape gives it up. */
function Rename({ id, base, onClose }: { id: string; base: ResumeFile; onClose: () => void }) {
  const name = nameOf(base);
  const [text, setText] = useState(base.label ?? "");
  const [problem, setProblem] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const { mutateAsync, isPending } = useRename();
  const notify = useNotify();

  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, []);

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (isPending) return;
    const value = text.trim();
    if (!value) {
      setProblem("Enter a name for this resume.");
      input.current?.focus();
      return;
    }
    setProblem(null);
    try {
      await mutateAsync({ id: base.id, label: value });
      notify({ text: `Renamed to “${value}”.` });
      onClose();
    } catch (error) {
      setProblem(messageOf(error));
      input.current?.focus();
    }
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || event.defaultPrevented) return;
    event.preventDefault();
    onClose();
  };

  return (
    <form
      id={id}
      noValidate
      onSubmit={save}
      onKeyDown={onKeyDown}
      className="mt-2 flex max-w-xl flex-wrap items-end gap-2"
    >
      <Field label={`New name for ${name}`} problem={problem} className="min-w-0 flex-1 basis-56">
        {(control) => (
          <TextInput
            {...control}
            ref={input}
            name="label"
            required
            maxLength={NAME_MAX}
            autoComplete="off"
            value={text}
            onChange={(event) => setText(event.target.value)}
          />
        )}
      </Field>
      {/* Beside the field, not below a problem it may have. */}
      <div className="flex gap-2 self-start pt-6">
        <Button
          type="submit"
          look="primary"
          icon={Check}
          isBusy={isPending}
          aria-label={`Save the new name for ${name}`}
        >
          Save
        </Button>
        <Button aria-label={`Cancel renaming ${name}`} onClick={onClose}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

/** The copies made of one resume, folded. */
function Copies({
  id,
  title,
  copies,
  focusLater,
}: {
  id: string;
  title: string;
  copies: ResumeFile[];
  focusLater: FocusLater;
}) {
  return (
    <details className="mt-2">
      <summary id={id} tabIndex={-1} className="w-fit rounded py-1 text-sm font-semibold text-brand-text">
        {title}
      </summary>
      <ul className="mt-1">
        {copies.map((copy) => (
          // The last one takes its fold with it.
          <Copy key={copy.id} copy={copy} after={copies.length > 1 ? id : LIST_TITLE} focusLater={focusLater} />
        ))}
      </ul>
    </details>
  );
}

function Copy({ copy, after, focusLater }: { copy: ResumeFile; after: string; focusLater: FocusLater }) {
  const job = jobOf(copy);
  const removing = useDeleteDocument();
  const notify = useNotify();
  const ask = useAsk();
  const [problem, setProblem] = useState<string | null>(null);
  const state = copy.state && Object.hasOwn(COPY_STATES, copy.state) ? COPY_STATES[copy.state] : null;
  const isCoverLetter = copy.kind === "cover_letter";
  const facts = [
    (isCoverLetter || !copy.application) && nameOf(copy),
    copy.rewrite_level !== null && copy.rewrite_level !== undefined && rewriteLevelLabel(copy.rewrite_level),
    copy.created_at && `Made ${dayOf(copy.created_at)}`,
  ].filter(Boolean);

  const remove = async () => {
    if (removing.isPending) return;
    const isSure = await ask({
      title: `Delete the draft copy for ${job}?`,
      body: "The job goes back to the queue, to be tailored again.",
      confirm: "Delete draft",
      isDestructive: true,
    });
    if (!isSure) return;
    setProblem(null);
    try {
      await removing.mutateAsync(copy.id);
      notify({ text: "Draft copy deleted. Its job is back in the queue." });
      focusLater(after, LIST_TITLE);
    } catch (error) {
      setProblem(messageOf(error));
    }
  };

  return (
    <li className="border-t border-line py-2.5 first:border-t-0">
      <p className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
        <span className="min-w-0 font-semibold [overflow-wrap:anywhere]">{job}</span>
        {state && <Tag tone={state.tone === "ok" ? "good" : "plain"}>{state.label}</Tag>}
        {copy.application?.status && <StatusName status={copy.application.status} />}
      </p>
      {facts.length > 0 && <p className="text-sm text-soft">{facts.join(" · ")}</p>}
      <div className="mt-1 -ml-3 flex flex-wrap gap-x-1">
        {copy.application && (
          <ButtonLink
            look="quiet"
            icon={ArrowUpRight}
            to={`/jobs/${encodeURIComponent(copy.application.id)}`}
            aria-label={`Open the job ${job}`}
          >
            Open job
          </ButtonLink>
        )}
        <DownloadButton
          document={copy}
          hint={isCoverLetter ? `Download cover letter ${nameOf(copy)}` : `Download tailored resume for ${job}`}
          onProblem={setProblem}
        />
        {copy.state === "draft" && copy.deletable !== false && (
          <Button
            look="quiet"
            icon={Trash2}
            className="text-bad-text hover:bg-bad-tint"
            aria-label={`Delete the draft copy for ${job}`}
            isBusy={removing.isPending}
            onClick={() => void remove()}
          >
            Delete
          </Button>
        )}
      </div>
      {problem && <Message tone="error">{problem}</Message>}
    </li>
  );
}

function DownloadButton({
  document,
  hint,
  onProblem,
}: {
  document: ResumeFile;
  hint: string;
  onProblem: (problem: string | null) => void;
}) {
  const { mutateAsync, isPending } = useDocumentFile();
  const notify = useNotify();
  const download = async () => {
    if (isPending) return;
    onProblem(null);
    try {
      notify({ text: `Downloaded ${await mutateAsync(document)}.` });
    } catch (error) {
      onProblem(messageOf(error));
    }
  };
  return (
    <Button look="quiet" icon={Download} aria-label={hint} isBusy={isPending} onClick={() => void download()}>
      Download
    </Button>
  );
}
