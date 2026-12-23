import { useQuery } from "@tanstack/react-query";
import { clsx } from "clsx";
import { Plus, RotateCw, Trash2 } from "lucide-react";
import { type FormEvent, useId, useRef, useState } from "react";
import { HunterError, messageOf } from "@/api/client";
import { useAddAIKey, useChooseAIKey, useDeleteAIKey, useTestAIKey } from "@/api/profile";
import { aiKeysQuery } from "@/api/queries";
import type { AIKey, AIKeys, NewAIKey } from "@/api/types";
import { useNotify } from "@/app/notices";
import { useAsk } from "@/app/questions";
import {
  activeChoice,
  ADD_HINTS,
  ADD_RULES,
  ADD_TITLE,
  addFormState,
  chosenText,
  defaultRegion,
  deletedText,
  deleteQuestion,
  INTRO,
  keyErrorText,
  keyIdOf,
  keyLine,
  LOAD_FAILED,
  maxKeysText,
  missingField,
  NOT_CONFIGURED,
  readsText,
  savedText,
  SYSTEM,
  SYSTEM_USE,
  testedText,
  usageText,
} from "@/domain/ai-keys";
import { NOT_SAVED } from "@/domain/stepup";
import { useFocusLater } from "@/lib/focus-later";
import { Button } from "@/ui/Button";
import { Field, Select, TextInput } from "@/ui/Field";
import { Panel } from "@/ui/Panel";
import { Loading } from "@/ui/States";
import { Tag } from "@/ui/Tag";

const TITLE = "ai-model-title";
const radioId = (choice: string) => `ai-key-${choice}`;

type Tone = "ok" | "error" | "info";
interface Said {
  tone: Tone;
  text: string;
}

const isDenied = (error: unknown) => error instanceof HunterError && error.isDenied;

/** A line that is read out politely, never as an alert: it sits among controls the reader is using. */
function Slot({ said }: { said: Said | null }) {
  return (
    <div role="status">
      {said && (
        <p
          className={clsx(
            "mt-2 rounded-md px-3 py-2 text-sm text-ink",
            said.tone === "error" ? "bg-bad-tint" : said.tone === "ok" ? "bg-brand-tint" : "bg-blaze-tint",
          )}
        >
          {said.text}
        </p>
      )}
    </div>
  );
}

/**
 * Which Amazon Bedrock key Hunter's AI features run on: the System key or one of the user's
 * own. Outside the profile form: none of it is a draft, and the key that is typed lives in
 * this part's own state until it is sent.
 */
export function AIModel() {
  const query = useQuery(aiKeysQuery);
  return (
    <Panel title="AI model" id="ai-model">
      <div className="px-4 pb-5 sm:px-5">
        <p className="max-w-prose text-sm text-soft">{INTRO}</p>
        {query.data ? (
          <Keys list={query.data} />
        ) : query.error ? (
          <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-md bg-blaze-tint px-3 py-2">
            <p className="text-sm">{LOAD_FAILED}</p>
            <Button look="quiet" icon={RotateCw} onClick={() => void query.refetch()}>
              Retry
            </Button>
          </div>
        ) : (
          <div className="-mx-4 sm:-mx-5">
            <Loading rows={2} label="Loading your AI keys…" />
          </div>
        )}
      </div>
    </Panel>
  );
}

function Keys({ list }: { list: AIKeys }) {
  const choose = useChooseAIKey();
  const [picked, setPicked] = useState<string | null>(null);
  const [said, setSaid] = useState<Said | null>(null);
  const turn = useRef(0);
  const notify = useNotify();
  const focusLater = useFocusLater();
  const active = picked ?? activeChoice(list);
  const form = addFormState(list);

  const pick = async (choice: string) => {
    if (choice === active) return;
    const mine = ++turn.current;
    setPicked(choice);
    setSaid(null);
    try {
      const now = await choose.mutateAsync(keyIdOf(choice));
      if (mine !== turn.current) return;
      setPicked(null);
      notify({ text: chosenText(now.keys.find((key) => key.id === now.active_key_id)) });
    } catch (error) {
      if (mine !== turn.current) return;
      // The choice that is saved is the one shown again.
      setPicked(null);
      if (!isDenied(error)) setSaid({ tone: "error", text: messageOf(error) });
    }
  };

  return (
    <>
      <div role="radiogroup" aria-labelledby={TITLE} className="mt-3 grid">
        <div className="flex min-h-11 items-start gap-2.5 border-t border-line py-3">
          <input
            id={radioId(SYSTEM)}
            type="radio"
            name="ai-key"
            value={SYSTEM}
            checked={active === SYSTEM}
            onChange={() => void pick(SYSTEM)}
            className="mt-1 size-4 shrink-0 accent-brand"
          />
          <label htmlFor={radioId(SYSTEM)} className="grid min-w-0 text-sm [overflow-wrap:anywhere]">
            <span className="font-semibold">System key</span>
            <span className="text-soft">{list.system_model_id}</span>
            <span className="text-soft">{SYSTEM_USE}</span>
          </label>
        </div>
        {list.keys.map((key) => (
          <KeyRow
            key={key.id}
            item={key}
            isActive={active === key.id}
            onPick={() => void pick(key.id)}
            onSaid={setSaid}
            onDeleted={() => focusLater(radioId(list.active_key_id === key.id ? SYSTEM : active), TITLE)}
          />
        ))}
      </div>
      <Slot said={said} />
      {form === "off" && <p className="mt-3 text-sm text-soft">{NOT_CONFIGURED}</p>}
      {form === "full" && <p className="mt-3 text-sm text-soft">{maxKeysText(Number(list.max_keys) || 10)}</p>}
      {form === "open" && <AddKey list={list} onFull={setSaid} />}
    </>
  );
}

interface KeyRowProps {
  item: AIKey;
  isActive: boolean;
  onPick: () => void;
  onSaid: (said: Said | null) => void;
  onDeleted: () => void;
}

function KeyRow({ item, isActive, onPick, onSaid, onDeleted }: KeyRowProps) {
  const test = useTestAIKey();
  const removing = useDeleteAIKey();
  const ask = useAsk();
  const notify = useNotify();

  const probe = async () => {
    if (test.isPending) return;
    onSaid(null);
    try {
      const tested = await test.mutateAsync(item.id);
      const { text, isOk } = testedText(tested);
      onSaid({ tone: isOk ? "ok" : "error", text });
    } catch (error) {
      if (!isDenied(error)) onSaid({ tone: "error", text: messageOf(error) });
    }
  };

  const remove = async () => {
    if (removing.isPending || !(await ask(deleteQuestion(item)))) return;
    onSaid(null);
    try {
      await removing.mutateAsync(item.id);
      notify({ text: deletedText(item) });
      onDeleted();
    } catch (error) {
      if (!isDenied(error)) onSaid({ tone: "error", text: messageOf(error) });
    }
  };

  return (
    <div data-key-id={item.id} className="flex flex-wrap items-start gap-x-4 gap-y-2 border-t border-line py-3">
      <div className="flex min-w-0 flex-1 basis-64 items-start gap-2.5">
        <input
          id={radioId(item.id)}
          type="radio"
          name="ai-key"
          value={item.id}
          checked={isActive}
          onChange={onPick}
          className="mt-1 size-4 shrink-0 accent-brand"
        />
        <label htmlFor={radioId(item.id)} className="grid min-w-0 gap-0.5 text-sm [overflow-wrap:anywhere]">
          <span className="flex flex-wrap items-center gap-1.5">
            <span className="font-semibold">{item.label}</span>
            <Tag tone={item.reads_documents ? "good" : "you"}>{readsText(item)}</Tag>
            {item.last_error && <Tag tone="bad">{keyErrorText(item.last_error)}</Tag>}
          </span>
          <span className="text-soft">{keyLine(item)}</span>
          <span className="text-soft">{usageText(item)}</span>
        </label>
      </div>
      <div className="-ml-3 flex flex-wrap gap-1 sm:ml-0">
        <Button
          look="quiet"
          icon={RotateCw}
          aria-label={`Test ${item.label}`}
          isBusy={test.isPending}
          onClick={() => void probe()}
        >
          Test
        </Button>
        <Button
          look="quiet"
          icon={Trash2}
          className="text-bad-text hover:bg-bad-tint"
          aria-label={`Delete ${item.label}`}
          isBusy={removing.isPending}
          onClick={() => void remove()}
        >
          Delete
        </Button>
      </div>
    </div>
  );
}

type KeyField = "label" | "region" | "model_id" | "api_key";
const KEY_LABELS: Record<KeyField, string> = {
  label: "Name",
  region: "Region",
  model_id: "Model ID",
  api_key: "Bedrock API key",
};

/**
 * Adds a key. The key field is emptied on every submit, before the request leaves, whatever
 * the answer; nothing the server sends back carries it.
 */
function AddKey({ list, onFull }: { list: AIKeys; onFull: (said: Said) => void }) {
  const adding = useAddAIKey();
  const id = useId();
  const [name, setName] = useState("");
  const [region, setRegion] = useState(() => defaultRegion(list.regions ?? []));
  const [model, setModel] = useState("");
  const [secret, setSecret] = useState("");
  const [isActivating, setIsActivating] = useState(false);
  const [invalid, setInvalid] = useState<KeyField | null>(null);
  const [said, setSaid] = useState<Said | null>(null);
  const boxes = {
    label: useRef<HTMLInputElement>(null),
    region: useRef<HTMLSelectElement>(null),
    model_id: useRef<HTMLInputElement>(null),
    api_key: useRef<HTMLInputElement>(null),
  };
  const max = Number(list.max_keys) || 10;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (adding.isPending) return;
    const key: NewAIKey = {
      label: name.trim(),
      region,
      model_id: model.trim(),
      api_key: secret,
      activate: isActivating,
    };
    // Gone from the page before anything is sent.
    setSecret("");
    if (boxes.api_key.current) boxes.api_key.current.value = "";
    setSaid(null);
    setInvalid(null);
    const missing = missingField(key);
    if (missing) {
      key.api_key = "";
      setInvalid(missing.field);
      setSaid({ tone: "error", text: missing.text });
      boxes[missing.field].current?.focus();
      return;
    }
    try {
      const outcome = await adding.add(key);
      if (!outcome.isDone) return setSaid({ tone: "info", text: NOT_SAVED });
      const text = savedText(outcome.value);
      setName("");
      setModel("");
      setIsActivating(false);
      // At the most keys allowed this form goes, so the list says it.
      if (list.keys.length + 1 >= max) onFull({ tone: "ok", text });
      else setSaid({ tone: "ok", text });
    } catch (error) {
      if (isDenied(error)) return;
      const named =
        error instanceof HunterError
          ? error.problems
              .map(({ path, message }) => ({
                field: [...path].reverse().find((part): part is KeyField => Object.hasOwn(KEY_LABELS, part)),
                message,
              }))
              .find(({ field }) => field)
          : undefined;
      if (named?.field) {
        setInvalid(named.field);
        setSaid({ tone: "error", text: `Check ${KEY_LABELS[named.field]}: ${named.message}.` });
        boxes[named.field].current?.focus();
      } else {
        setSaid({ tone: "error", text: messageOf(error) });
      }
    }
  };

  const marked = (field: KeyField) => (invalid === field ? true : undefined);

  return (
    <details open={list.keys.length === 0} className="mt-4 rounded-md border border-line">
      <summary className="flex min-h-11 cursor-pointer items-center px-3 font-semibold">{ADD_TITLE}</summary>
      <form id="ai-key-add" noValidate onSubmit={(event) => void submit(event)} className="grid gap-4 px-3 pb-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={KEY_LABELS.label} hint={ADD_HINTS.label}>
            {(control) => (
              <TextInput
                {...control}
                ref={boxes.label}
                aria-invalid={marked("label")}
                type="text"
                name="label"
                required
                maxLength={ADD_RULES.label.maxLength}
                autoComplete="off"
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
            )}
          </Field>
          <Field label={KEY_LABELS.region}>
            {(control) => (
              <Select
                {...control}
                ref={boxes.region}
                aria-invalid={marked("region")}
                name="region"
                value={region}
                options={(list.regions ?? []).map((code): [string, string] => [code, code])}
                onPick={setRegion}
              />
            )}
          </Field>
          <Field label={KEY_LABELS.model_id} hint={ADD_HINTS.model_id}>
            {(control) => (
              <TextInput
                {...control}
                ref={boxes.model_id}
                aria-invalid={marked("model_id")}
                type="text"
                name="model_id"
                required
                maxLength={ADD_RULES.model_id.maxLength}
                autoComplete="off"
                spellCheck={false}
                autoCapitalize="off"
                value={model}
                onChange={(event) => setModel(event.target.value)}
              />
            )}
          </Field>
          <Field label={KEY_LABELS.api_key} hint={ADD_HINTS.api_key}>
            {(control) => (
              <TextInput
                {...control}
                ref={boxes.api_key}
                aria-invalid={marked("api_key")}
                type="password"
                name="api_key"
                required
                maxLength={ADD_RULES.api_key.maxLength}
                autoComplete="off"
                spellCheck={false}
                autoCapitalize="off"
                value={secret}
                onChange={(event) => setSecret(event.target.value)}
              />
            )}
          </Field>
        </div>
        <div className="flex min-h-11 items-center gap-2.5">
          <input
            id={`${id}-activate`}
            type="checkbox"
            name="activate"
            checked={isActivating}
            onChange={(event) => setIsActivating(event.target.checked)}
            className="size-4 shrink-0 accent-brand"
          />
          <label htmlFor={`${id}-activate`} className="text-sm">
            Make it active
          </label>
        </div>
        <div>
          <Button type="submit" look="primary" icon={Plus} isBusy={adding.isPending}>
            Save key
          </Button>
        </div>
        <Slot said={said} />
      </form>
    </details>
  );
}
