import { useQuery } from "@tanstack/react-query";
import { Check, CirclePause, Play } from "lucide-react";
import { type FormEvent, useId, useRef, useState } from "react";
import { messageOf } from "@/api/client";
import { experimentsQuery, searchesQuery } from "@/api/queries";
import { useStartExperiment, useStopExperiment } from "@/api/resumes";
import type { Experiment, ResumeFile } from "@/api/types";
import { useNotify } from "@/app/notices";
import { useAsk } from "@/app/questions";
import {
  leaderOf,
  MIN_DEFAULT,
  MIN_HIGH,
  MIN_LOW,
  NAME_MAX,
  rateWithInterval,
  variantName,
  verdictText,
} from "@/domain/experiments";
import { EXPERIMENT_STATES, label } from "@/domain/labels";
import { nameOf } from "@/domain/resumes";
import { dayOf } from "@/lib/dates";
import { useFocusLater } from "@/lib/focus-later";
import { Button } from "@/ui/Button";
import { Field, Select, TextInput } from "@/ui/Field";
import { Panel } from "@/ui/Panel";
import { Empty, Failure, Loading, Message } from "@/ui/States";
import { Tag } from "@/ui/Tag";

const TITLE = "experiments-title";

/** Two or three base resumes, sent in turn to new jobs, and which one employers answer more. */
export function Experiments({ bases }: { bases: ResumeFile[] }) {
  const query = useQuery(experimentsQuery);
  // Without them, a scope is "one search": nothing else is lost.
  const { data: searches = [] } = useQuery(searchesQuery);
  const names = new Map(searches.map(({ id, name }) => [String(id), name || "Search"]));
  const focusLater = useFocusLater();
  const items = query.data;

  return (
    <Panel title="Experiments" id="experiments">
      <p className="max-w-prose px-4 pb-3 text-sm text-soft sm:px-5">
        Compare two or three base resumes. Hunter alternates them on new applications and shows which one employers
        answer more.
      </p>
      {items ? (
        <>
          {items.length ? (
            <ul>
              {items.map((experiment) => (
                <Item
                  key={experiment.id}
                  experiment={experiment}
                  bases={bases}
                  names={names}
                  onDone={() => focusLater(TITLE)}
                />
              ))}
            </ul>
          ) : (
            <Empty title="No experiments yet" />
          )}
          <div className="border-t border-line px-4 py-3 sm:px-5">
            {items.some(({ status }) => status === "active") ? (
              <p className="text-sm text-soft">Stop the running experiment to start another.</p>
            ) : bases.length < 2 ? (
              <p className="text-sm text-soft">Upload at least two base resumes to run an experiment.</p>
            ) : (
              <details>
                <summary className="w-fit rounded py-1 text-sm font-semibold text-brand-text">
                  Start an experiment
                </summary>
                <StartForm bases={bases} searches={[...names]} onDone={() => focusLater(TITLE)} />
              </details>
            )}
          </div>
        </>
      ) : query.error ? (
        <Failure what="Could not load your experiments." error={query.error} onRetry={() => void query.refetch()} />
      ) : (
        <Loading label="Loading your experiments…" rows={2} />
      )}
    </Panel>
  );
}

interface ItemProps {
  experiment: Experiment;
  bases: ResumeFile[];
  names: Map<string, string>;
  onDone: () => void;
}

function Item({ experiment, bases, names, onDone }: ItemProps) {
  const stopping = useStopExperiment();
  const ask = useAsk();
  const notify = useNotify();
  const [problem, setProblem] = useState<string | null>(null);
  const state = EXPERIMENT_STATES[experiment.status] ?? EXPERIMENT_STATES.stopped;
  const winner = leaderOf(experiment, bases);
  const scope = experiment.search_id
    ? `Applications from “${names.get(String(experiment.search_id)) || "one search"}”`
    : "All applications";
  const facts = [scope, `Started ${dayOf(experiment.started_at || experiment.created_at) ?? "—"}`];
  if (experiment.stopped_at) facts.push(`stopped ${dayOf(experiment.stopped_at)}`);

  const stop = async (isAdopted: boolean) => {
    if (stopping.isPending) return;
    const isSure = await ask(
      isAdopted
        ? {
            title: `Stop “${experiment.name}” and make ${winner} active?`,
            body: `${winner} becomes your default resume. New applications stop alternating between resumes.`,
            confirm: "Stop and make active",
          }
        : {
            title: `Stop “${experiment.name}”?`,
            body: "New applications stop alternating between resumes. The results so far are kept.",
            confirm: "Stop experiment",
          },
    );
    if (!isSure) return;
    setProblem(null);
    try {
      await stopping.mutateAsync({ id: experiment.id, isAdopted });
      notify({
        text: isAdopted
          ? `Stopped “${experiment.name}”. ${winner} is now your default resume.`
          : `Stopped “${experiment.name}”.`,
      });
      onDone();
    } catch (error) {
      setProblem(messageOf(error));
    }
  };

  return (
    <li className="border-t border-line px-4 py-3 sm:px-5">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <h3 className="min-w-0 font-bold [overflow-wrap:anywhere]">{experiment.name || "Experiment"}</h3>
        <Tag tone={state?.tone === "ok" ? "good" : "plain"}>{label(EXPERIMENT_STATES, experiment.status)}</Tag>
      </div>
      <p className="text-sm text-soft">{facts.join(" · ")}</p>
      <p className="mt-1 font-semibold">{verdictText(experiment, bases)}</p>
      <div className="mt-2">
        <table className="w-full text-left text-sm">
          <caption className="sr-only">Results for {experiment.name}</caption>
          <thead className="text-xs text-faint">
            <tr>
              <th scope="col" className="py-1.5 pr-3 font-semibold">
                Resume
              </th>
              <th scope="col" className="py-1.5 pr-3 text-right font-semibold">
                Sent
              </th>
              <th scope="col" className="py-1.5 pr-3 text-right font-semibold">
                Answered
              </th>
              <th scope="col" className="py-1.5 text-right font-semibold">
                Response rate (95% range)
              </th>
            </tr>
          </thead>
          <tbody>
            {experiment.variants.map((variant) => (
              <tr key={variant.document_id} className="border-t border-line">
                <th scope="row" className="py-1.5 pr-3 font-medium [overflow-wrap:anywhere]">
                  <span className="mr-2">{variant.label || variantName(experiment, variant.document_id, bases)}</span>
                  {experiment.leader_document_id === variant.document_id && <Tag tone="good">Ahead</Tag>}
                  {experiment.winner_document_id === variant.document_id && <Tag tone="good">Made active</Tag>}
                </th>
                <td className="py-1.5 pr-3 text-right tabular-nums">{Number(variant.submitted) || 0}</td>
                <td className="py-1.5 pr-3 text-right tabular-nums">{Number(variant.responded) || 0}</td>
                <td className="py-1.5 text-right tabular-nums">{rateWithInterval(variant)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {experiment.status === "active" && (
        <div className="mt-2 flex flex-wrap gap-2">
          {winner && (
            <Button
              look="outline"
              icon={Check}
              isBusy={stopping.isPending && stopping.variables.isAdopted}
              onClick={() => void stop(true)}
            >
              Stop and make {winner} active
            </Button>
          )}
          <Button
            look="quiet"
            icon={CirclePause}
            aria-label={`Stop the experiment ${experiment.name}`}
            isBusy={stopping.isPending && !stopping.variables.isAdopted}
            onClick={() => void stop(false)}
          >
            Stop
          </Button>
        </div>
      )}
      {problem && (
        <div className="mt-2">
          <Message tone="error">{problem}</Message>
        </div>
      )}
    </li>
  );
}

interface StartFormProps {
  bases: ResumeFile[];
  searches: [id: string, name: string][];
  onDone: () => void;
}

function StartForm({ bases, searches, onDone }: StartFormProps) {
  const [name, setName] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const [scope, setScope] = useState("");
  const [minimum, setMinimum] = useState(String(MIN_DEFAULT));
  const [problems, setProblems] = useState<{ name?: string; picks?: string; minimum?: string; form?: string }>({});
  const nameBox = useRef<HTMLInputElement>(null);
  const firstPick = useRef<HTMLInputElement>(null);
  const minimumBox = useRef<HTMLInputElement>(null);
  const picksId = useId();
  const { mutateAsync, isPending } = useStartExperiment();
  const notify = useNotify();

  const toggle = (id: string, isOn: boolean) =>
    setPicked((now) => (isOn ? [...now, id] : now.filter((other) => other !== id)));

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (isPending) return;
    const value = name.trim();
    if (!value) {
      setProblems({ name: "Give the experiment a name." });
      nameBox.current?.focus();
      return;
    }
    // In the order of the list, as the live page sends them.
    const chosen = bases.map(({ id }) => id).filter((id) => picked.includes(id));
    if (chosen.length < 2 || chosen.length > 3) {
      setProblems({ picks: "Choose two or three resumes to compare." });
      firstPick.current?.focus();
      return;
    }
    const min = Number(minimum);
    if (!Number.isInteger(min) || min < MIN_LOW || min > MIN_HIGH) {
      setProblems({ minimum: `Choose a minimum from ${MIN_LOW} to ${MIN_HIGH}.` });
      minimumBox.current?.focus();
      return;
    }
    setProblems({});
    try {
      await mutateAsync({ name: value, variant_document_ids: chosen, search_id: scope || null, min_per_variant: min });
      notify({ text: `Started “${value}”. New applications now alternate between the resumes you chose.` });
      onDone();
    } catch (error) {
      setProblems({ form: messageOf(error) });
    }
  };

  return (
    <form noValidate onSubmit={(event) => void submit(event)} className="mt-3 grid max-w-xl gap-3">
      <Field label="Name" problem={problems.name}>
        {(control) => (
          <TextInput
            {...control}
            ref={nameBox}
            name="name"
            required
            maxLength={NAME_MAX}
            autoComplete="off"
            placeholder="Platform vs data focus"
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        )}
      </Field>
      <fieldset aria-describedby={problems.picks ? `${picksId}-problem` : undefined}>
        <legend className="mb-1 text-sm font-semibold">Resumes to compare (choose 2 or 3)</legend>
        {bases.map((base, at) => (
          <label key={base.id} className="flex min-h-9 items-center gap-2.5 text-sm pointer-coarse:min-h-11">
            <input
              ref={at === 0 ? firstPick : undefined}
              type="checkbox"
              name="variant_document_ids"
              value={base.id}
              checked={picked.includes(base.id)}
              aria-invalid={problems.picks ? true : undefined}
              onChange={(event) => toggle(base.id, event.target.checked)}
              className="size-4 accent-brand"
            />
            {nameOf(base)}
          </label>
        ))}
        {problems.picks && (
          <p id={`${picksId}-problem`} role="alert" className="mt-1 text-sm font-semibold text-bad-text">
            {problems.picks}
          </p>
        )}
      </fieldset>
      <Field label="Applications from" hint="Only applications from this search take part.">
        {(control) => (
          <Select
            {...control}
            name="search_id"
            value={scope}
            options={[["", "All searches"], ...searches]}
            onPick={setScope}
          />
        )}
      </Field>
      <Field
        label="Minimum sent per resume"
        hint={`Hunter names no winner until each resume has been sent this many times (${MIN_LOW}-${MIN_HIGH}).`}
        problem={problems.minimum}
      >
        {(control) => (
          <TextInput
            {...control}
            ref={minimumBox}
            type="number"
            name="min_per_variant"
            min={MIN_LOW}
            max={MIN_HIGH}
            step={1}
            inputMode="numeric"
            className="max-w-32"
            value={minimum}
            onChange={(event) => setMinimum(event.target.value)}
          />
        )}
      </Field>
      {problems.form && <Message tone="error">{problems.form}</Message>}
      <div>
        <Button type="submit" icon={Play} isBusy={isPending}>
          Start experiment
        </Button>
      </div>
    </form>
  );
}
