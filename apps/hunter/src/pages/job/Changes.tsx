import { useQuery } from "@tanstack/react-query";
import { CircleCheck, Download, Pencil } from "lucide-react";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { messageOf } from "@/api/client";
import { documentsQuery } from "@/api/queries";
import { type FileFormat, useDownload, useHeadline } from "@/api/steps";
import type { Change, JobDetail, Package } from "@/api/types";
import { useNotify } from "@/app/notices";
import { bySection } from "@/domain/detail";
import { fallbackReasonLabel, flagLabel, rewriteLevelLabel } from "@/domain/labels";
import { Button } from "@/ui/Button";
import { Field, TextInput } from "@/ui/Field";
import { Panel } from "@/ui/Panel";
import { Message } from "@/ui/States";
import { Tag } from "@/ui/Tag";
import type { Claims } from "./claims";
import type { Steps } from "./steps";

/** The resume for this job, and how it differs from the one it was made from. */
export function Changes({ detail, claims, steps }: { detail: JobDetail; claims: Claims; steps: Steps }) {
  const resume = detail.package;
  if (!resume) {
    return (
      <Panel title="Resume for this job">
        <p className="border-t border-line px-4 py-5 text-soft sm:px-5">No tailored resume yet.</p>
      </Panel>
    );
  }
  const changed = resume.diff.filter(({ kind }) => kind !== "kept");
  const kept = resume.diff.filter(({ kind }) => kind === "kept");
  const { tailoring } = resume.verification;
  // This copy is then about to be replaced.
  const isTailoring = detail.application.status === "tailoring" || steps.taking?.is === "tailor";
  return (
    <Panel title="Resume for this job" actions={<Downloads resume={resume} />}>
      <div className="space-y-3 border-t border-line px-4 py-3 sm:px-5">
        <p className="text-sm [overflow-wrap:anywhere] text-soft">
          {resume.filename} · {rewriteLevelLabel(resume.rewrite_level)}
        </p>
        {resume.target_title && <Headline resume={resume} claims={claims} canEdit={!isTailoring} />}
        {tailoring?.fallback_reason && (
          <Message tone="warn">
            You asked for L{tailoring.requested_level}, but this resume is L{tailoring.applied_level}, a reorder of your
            own bullets, because {fallbackReasonLabel(tailoring.fallback_reason)}. Tailor it again to try once more.
          </Message>
        )}
        {tailoring?.jd_truncated && (
          <Message tone="warn">
            The job description exceeded 30,000 characters. Tailoring used the first 30,000 characters.
          </Message>
        )}
        <Coverage resume={resume} />
        {!resume.unverified_claims.length && (
          <p className="flex items-center gap-2 text-sm font-semibold text-brand-text">
            <CircleCheck aria-hidden size={16} /> Every change traces to your resume
          </p>
        )}
      </div>
      {changed.length ? (
        <ChangeList changes={changed} />
      ) : (
        <p className="border-t border-line px-4 py-4 text-soft sm:px-5">
          {kept.length ? "No bullets changed." : "No changes from the base resume."}
        </p>
      )}
      {kept.length > 0 && (
        <details className="border-t border-line">
          <summary className="px-4 py-3 text-sm font-semibold text-brand-text sm:px-5">
            Show unchanged ({kept.length})
          </summary>
          <ChangeList changes={kept} />
        </details>
      )}
    </Panel>
  );
}

const FORMATS: Record<FileFormat, string> = { pdf: "PDF", docx: "Word" };

function Downloads({ resume }: { resume: Package }) {
  const { mutateAsync, isPending, variables } = useDownload();
  const notify = useNotify();
  // The format it is in comes first.
  const formats: FileFormat[] = /\.pdf$/i.test(resume.filename) ? ["pdf", "docx"] : ["docx", "pdf"];

  const download = async (format: FileFormat) => {
    if (isPending) return;
    try {
      notify({ text: `Downloaded ${await mutateAsync({ file: resume, format })}.` });
    } catch (error) {
      notify({ text: messageOf(error), tone: "error" });
    }
  };

  return (
    <div className="flex gap-1">
      {formats.map((format) => (
        <Button
          key={format}
          look="quiet"
          icon={Download}
          aria-label={`Download the resume (${FORMATS[format]})`}
          isBusy={isPending && variables.format === format}
          onClick={() => void download(format)}
        >
          {FORMATS[format]}
        </Button>
      ))}
    </div>
  );
}

/** The line under the name on the resume. It can change until the resume is approved. */
function Headline({ resume, claims, canEdit }: { resume: Package; claims: Claims; canEdit: boolean }) {
  const current = resume.target_title ?? "";
  const [text, setText] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const edit = useRef<HTMLButtonElement>(null);
  const { data: documents } = useQuery(documentsQuery);
  const { mutateAsync, isPending } = useHeadline();
  const notify = useNotify();
  const copy = documents?.find((document) => document.id === resume.document_id);
  const isEditing = text !== null;

  useEffect(() => {
    if (!isEditing) return;
    input.current?.focus();
    input.current?.select();
  }, [isEditing]);

  const close = () => {
    setText(null);
    setProblem(null);
    // The button is back once this has been drawn.
    requestAnimationFrame(() => edit.current?.focus());
  };

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (isPending) return;
    const target_title = text?.trim();
    if (!target_title) return setProblem("Enter a headline.");
    if (target_title === current) return close();
    try {
      await claims.own(() => mutateAsync({ document: resume.document_id, target_title }));
      notify({ text: "Target headline updated." });
      close();
    } catch (error) {
      setProblem(messageOf(error));
    }
  };

  if (!isEditing) {
    return (
      <p className="flex flex-wrap items-center gap-x-2">
        <span className="[overflow-wrap:anywhere]">
          <span className="text-sm text-soft">Target headline: </span>
          <span className="font-semibold">{current}</span>
        </span>
        {canEdit && copy?.state === "draft" && (
          <Button ref={edit} look="quiet" icon={Pencil} onClick={() => setText(current)}>
            Edit headline
          </Button>
        )}
      </p>
    );
  }
  return (
    <form
      noValidate
      onSubmit={(event) => void save(event)}
      onKeyDown={(event) => {
        if (event.key === "Escape" && !isPending) close();
      }}
      className="flex flex-wrap items-end gap-2"
    >
      <Field label="Target headline" problem={problem} className="min-w-0 flex-[1_1_18rem]">
        {(control) => (
          <TextInput
            {...control}
            ref={input}
            name="target_title"
            maxLength={200}
            value={text}
            onChange={(event) => setText(event.target.value)}
          />
        )}
      </Field>
      <Button type="submit" look="primary" isBusy={isPending}>
        Save
      </Button>
      <Button look="quiet" onClick={close}>
        Cancel
      </Button>
    </form>
  );
}

/** How much of what the job asks for, and the user has, is in this resume. */
function Coverage({ resume }: { resume: Package }) {
  const { coverage } = resume.verification;
  if (!coverage?.supported.length) return null;
  const { supported, covered, missing, score } = coverage;
  if (!missing.length) return <p className="text-sm">Covers all {supported.length} job requirements you have.</p>;
  return (
    <div className="text-sm">
      <p>
        Covers {covered.length} of {supported.length} job requirements you have ({Math.round(score * 100)}%). Not in
        this resume:
      </p>
      <ul className="my-1.5 flex flex-wrap gap-1.5">
        {missing.map((term) => (
          <li key={term}>
            <Tag tone="you">{term}</Tag>
          </li>
        ))}
      </ul>
      <p className="text-soft">Add any you truly have to your skills inventory, then tailor it again.</p>
    </div>
  );
}

const KINDS = {
  kept: { name: "Kept", tone: "plain" },
  reworded: { name: "Reworded", tone: "good" },
  added: { name: "Added", tone: "good" },
  removed: { name: "Removed", tone: "bad" },
} as const;

function ChangeList({ changes }: { changes: Change[] }) {
  return bySection(changes).map(({ name, changes: own }) => (
    <section key={name} aria-label={name} className="border-t border-line px-4 py-3 sm:px-5">
      <h3 className="mb-1 font-bold [overflow-wrap:anywhere]">{name}</h3>
      <ul>
        {own.map((change, at) => (
          <li
            // The same bullet can be in it twice: as it is now, and as it was.
            key={`${change.bullet_id}-${change.kind}-${at}`}
            className="grid gap-x-4 gap-y-1 py-2 sm:grid-cols-[5.5rem_minmax(0,1fr)]"
          >
            <span>
              <Tag tone={KINDS[change.kind]?.tone}>{KINDS[change.kind]?.name ?? change.kind}</Tag>
            </span>
            <div className="min-w-0 max-w-[75ch] space-y-1 [overflow-wrap:anywhere]">
              <Wording change={change} />
              {Boolean(change.flags?.length) && (
                <p className="flex flex-wrap gap-1.5">
                  {change.flags?.map((flag) => (
                    <Tag key={flag} tone="you">
                      {flagLabel(flag)}
                    </Tag>
                  ))}
                </p>
              )}
            </div>
          </li>
        ))}
      </ul>
    </section>
  ));
}

function Wording({ change: { kind, text, master_text } }: { change: Change }) {
  if (kind === "kept") return <p>{text}</p>;
  if (kind === "removed") return <Before>{text}</Before>;
  return (
    <>
      <p>
        <ins className="no-underline">{text}</ins>
      </p>
      {kind === "reworded" && master_text && <Before>{master_text}</Before>}
    </>
  );
}

const Before = ({ children }: { children: string }) => (
  <p className="text-sm text-soft">
    <span className="sr-only">Your base resume says: </span>
    <del className="decoration-edge">{children}</del>
  </p>
);
