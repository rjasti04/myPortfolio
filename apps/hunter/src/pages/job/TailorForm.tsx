import { useQuery } from "@tanstack/react-query";
import { RotateCw, WandSparkles } from "lucide-react";
import { type FormEvent, useRef, useState } from "react";
import { documentsQuery } from "@/api/queries";
import { messageOf } from "@/api/client";
import { useEnrichJob, useFetchDescription } from "@/api/steps";
import type { JobDetail } from "@/api/types";
import { useNotify } from "@/app/notices";
import { REWRITE_LEVELS } from "@/domain/labels";
import { useDraft } from "@/lib/draft";
import { Button } from "@/ui/Button";
import { Field, Select, TextArea } from "@/ui/Field";
import { Message } from "@/ui/States";
import type { Steps } from "./steps";

/** The server's bounds for a job description. */
const SHORTEST = 50;
const LONGEST = 200_000;

interface TailorFormProps {
  id: string;
  detail: JobDetail;
  isFirst: boolean;
  steps: Steps;
}

/** Makes the resume for this job: from which one, how freely, and from what text. */
export function TailorForm({ id, detail, isFirst, steps }: TailorFormProps) {
  const { application, package: resume } = detail;
  const { data: documents } = useQuery(documentsQuery);
  const bases = documents?.filter(({ kind }) => kind === "master_resume") ?? [];
  const [base, setBase] = useState("");
  // After a fallback the stored level is L1. Trying again means the one that was asked for.
  const last = resume?.verification.tailoring?.requested_level ?? application.rewrite_level;
  const [picked, setPicked] = useState<string | null>(null);
  const level = picked ?? (last === null ? "" : String(last));
  const needsText = application.block_reason === "jd_text_required";
  const [text, setText] = useDraft(`description:${id}`);
  const [problem, setProblem] = useState<string | null>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  const isBusy = steps.taking?.is === "tailor";

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (isBusy) return;
    const description = text.trim();
    if (needsText && description.length < SHORTEST) {
      setProblem(`Paste at least ${SHORTEST} characters of the job description.`);
      area.current?.focus();
      return;
    }
    setProblem(null);
    steps.take({
      is: "tailor",
      ...(base && { master_document_id: base }),
      ...(level && { rewrite_level: Number(level) }),
      ...(needsText && { jd_text: description }),
    });
  };

  return (
    <form noValidate onSubmit={submit} className="space-y-3">
      {needsText && (
        <>
          <Field
            label="Job description"
            hint="Hunter could not read this posting. Paste its description, or try the site again."
            problem={problem}
          >
            {(control) => (
              <TextArea
                {...control}
                ref={area}
                name="jd_text"
                rows={7}
                maxLength={LONGEST}
                value={text}
                onChange={(event) => setText(event.target.value)}
              />
            )}
          </Field>
          <Sources detail={detail} />
        </>
      )}
      {bases.length > 0 && (
        <Field label="Base resume">
          {(control) => (
            <Select
              {...control}
              value={base}
              options={[
                ["", "Default resume"],
                ...bases.map(({ id: document, label, filename, active }): [string, string] => [
                  document,
                  `${label || filename}${active ? " (default)" : ""}`,
                ]),
              ]}
              onPick={setBase}
            />
          )}
        </Field>
      )}
      <Field label="Rewrite level">
        {(control) => (
          <Select
            {...control}
            value={level}
            options={[["", "Profile default"], ...Object.entries(REWRITE_LEVELS)]}
            onPick={setPicked}
          />
        )}
      </Field>
      <Button
        type="submit"
        look={isFirst ? "primary" : "outline"}
        icon={WandSparkles}
        isBusy={isBusy}
        data-keep="tailor"
      >
        {resume ? "Tailor again" : "Tailor resume"}
      </Button>
      {isBusy && (
        <p role="status" className="text-sm text-soft">
          Tailoring your resume. This can take a while, and you can go on to another page meanwhile.
        </p>
      )}
    </form>
  );
}

/** Other ways to the job description than pasting it. */
function Sources({ detail: { application, posting } }: { detail: JobDetail }) {
  const fetching = useFetchDescription();
  const enriching = useEnrichJob();
  const notify = useNotify();
  const isLinkedIn =
    posting.target === "linkedin" ||
    [posting.canonical_url, posting.shared_url].some((url) => url?.includes("linkedin"));

  const instead = "Paste the description instead.";
  const problem =
    (fetching.error && messageOf(fetching.error)) ||
    (enriching.error && messageOf(enriching.error)) ||
    (fetching.data?.status === "blocked" &&
      (fetching.data.message || `The job site did not give the description. ${instead}`)) ||
    (enriching.data?.enriched === 0 &&
      (enriching.data.processed ? `LinkedIn did not give the description. ${instead}` : enriching.data.message));

  // The job may need no description any more by the time these are done, and this is gone then.
  const fetchAgain = async () => {
    enriching.reset();
    try {
      const { status } = await fetching.mutateAsync(application.id);
      if (status === "ok") notify({ text: "Job description fetched." });
    } catch {
      // Said below the buttons.
    }
  };
  const fillIn = async () => {
    fetching.reset();
    try {
      const { enriched } = await enriching.mutateAsync(application.id);
      if (enriched) notify({ text: "Job details fetched from LinkedIn." });
    } catch {
      // Said below the buttons.
    }
  };

  return (
    <>
      <div className="flex flex-wrap gap-2">
        <Button icon={RotateCw} isBusy={fetching.isPending} onClick={() => void fetchAgain()} data-keep="fetch">
          Try the site again
        </Button>
        {isLinkedIn && (
          <Button icon={WandSparkles} isBusy={enriching.isPending} onClick={() => void fillIn()} data-keep="enrich">
            Fill in from LinkedIn
          </Button>
        )}
      </div>
      {problem && <Message tone="warn">{problem}</Message>}
    </>
  );
}
