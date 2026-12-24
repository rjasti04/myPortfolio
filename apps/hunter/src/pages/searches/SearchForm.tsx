import { Check as Tick, X } from "lucide-react";
import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import { hasCode, HunterError, messageOf } from "@/api/client";
import { useCreateSearch, useUpdateSearch } from "@/api/searches";
import type { DiscoveryStatus, Search, SearchScope } from "@/api/types";
import { useNotify } from "@/app/notices";
import { WORKPLACE_TYPES, workplaceLabel } from "@/domain/labels";
import { problemOf } from "@/domain/profile";
import {
  CURRENCY_PLACEHOLDER,
  DONE,
  draftOf,
  FILTERS,
  HINTS,
  LABELS,
  LIST_FIELDS,
  NAME_MISSING,
  newSearchBody,
  NOTHING_CHANGED,
  offersSearchApi,
  opensAdvanced,
  readDraft,
  SCOPES,
  SEARCH_API,
  SEARCH_RULES,
  searchChange,
  type SearchDraft,
  SPONSOR_EMPTY,
  tokenProblem,
} from "@/domain/searches";
import { Button } from "@/ui/Button";
import { Check } from "@/ui/Check";
import { Field, Select, TextInput } from "@/ui/Field";
import { Message } from "@/ui/States";
import { Boards, type KeyedRow, newRow, tokenKey } from "./Boards";

/** The form as typed: `draftOf()`'s, with a key on each board row. */
interface Draft extends Omit<SearchDraft, "boards"> {
  boards: KeyedRow[];
}

const draftFor = (search: Search | null): Draft => {
  const draft = draftOf(search);
  return { ...draft, boards: draft.boards.map(newRow) };
};

/** The fields typed as text. */
type TextKey = "name" | (typeof LIST_FIELDS)[number]["key"] | "min_salary" | "salary_currency" | "max_new_per_day";
const CHECKED = ["min_salary", "salary_currency", "max_new_per_day"] as const;

/** What is wrong with each field, by its name, and with each board's token by `board:{key}`. */
function problemsOf(draft: Draft): Record<string, string> {
  const found: Record<string, string> = {};
  const name = problemOf(draft.name, SEARCH_RULES.name);
  if (name) found.name = draft.name.trim() ? name : NAME_MISSING;
  for (const field of CHECKED) {
    const problem = problemOf(draft[field], SEARCH_RULES[field]);
    if (problem) found[field] = problem;
  }
  for (const row of draft.boards) {
    const problem = tokenProblem(row.token);
    if (problem) found[tokenKey(row)] = problem;
  }
  return found;
}

const SCOPE_OPTIONS = Object.entries(SCOPES);

interface SearchFormProps {
  /** The search to edit, or null for a new one. */
  search: Search | null;
  /** `/discovery/status`'s `search_api`, or null when the status could not be read. */
  searchApi: DiscoveryStatus["search_api"] | null;
  /** No H-1B sponsor data is loaded, so the filter does nothing yet. */
  isSponsorMissing: boolean;
  /** Where the focus goes when the form opens. */
  focusAt?: "name" | "boards" | null;
  /** Saved, or null when an edit changed nothing. */
  onDone: (saved: Search | null) => void;
  onCancel?: () => void;
}

/**
 * "New search" and Edit: every field the old form had, with its limits, checked while it is
 * typed. A new search is sent whole, an edit only what changed (ported from `hunter-searches.js`).
 */
export function SearchForm({ search, searchApi, isSponsorMissing, focusAt = null, onDone, onCancel }: SearchFormProps) {
  const id = useId();
  const [draft, setDraft] = useState(() => draftFor(search));
  const latest = useRef(draft);
  latest.current = draft;
  const [isAdvanced, setIsAdvanced] = useState(() => opensAdvanced(search) || focusAt === "boards");
  const [touched, setTouched] = useState<ReadonlySet<string>>(new Set());
  const [isAttempted, setIsAttempted] = useState(false);
  const [refused, setRefused] = useState<Record<string, string>>({});
  const [said, setSaid] = useState<string | null>(null);
  const [toInvalid, setToInvalid] = useState(0);
  const formRef = useRef<HTMLFormElement>(null);
  const creating = useCreateSearch();
  const updating = useUpdateSearch();
  const notify = useNotify();
  const isBusy = creating.isPending || updating.isPending;
  const addId = `${id}-add-board`;
  const hasSearchApi = offersSearchApi(searchApi, search?.criteria);

  // An edit opens at its name, or, for a search with no boards, at "Add a job board".
  useEffect(() => {
    if (focusAt === "boards") document.getElementById(addId)?.focus();
    else if (focusAt === "name") formRef.current?.querySelector<HTMLElement>('[name="name"]')?.focus();
    // Once, when the form opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // After a refused Save, the first field marked takes the focus.
  useEffect(() => {
    if (!toInvalid) return;
    formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [toInvalid]);

  const problems = problemsOf(draft);
  const problem = (name: string): string | null =>
    refused[name] ?? (problems[name] && (isAttempted || touched.has(name)) ? problems[name] : null);

  const edit = (patch: Partial<Draft>, field?: string) => {
    const next = { ...latest.current, ...patch };
    latest.current = next;
    setDraft(next);
    if (field) {
      setTouched((now) => (now.has(field) ? now : new Set(now).add(field)));
      if (refused[field]) setRefused(({ [field]: _, ...rest }) => rest);
    }
  };

  const text = (name: TextKey) => (value: string) => edit({ [name]: value } as Partial<Draft>, name);

  /** Save waits for every field: Advanced opens if a board is wrong, and the first one marked takes the focus. */
  const block = (found: Record<string, string>) => {
    setIsAttempted(true);
    if (Object.keys(found).some((key) => key.startsWith("board:"))) setIsAdvanced(true);
    setToInvalid((count) => count + 1);
  };

  const refuse = (error: unknown) => {
    // A refusal of the account goes to the gate.
    if (error instanceof HunterError && error.isDenied) return;
    if (hasCode(error, "search_name_taken")) {
      setRefused({ name: messageOf(error) });
      setToInvalid((count) => count + 1);
    } else {
      setSaid(messageOf(error));
    }
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (isBusy) return;
    setSaid(null);
    setRefused({});
    const now = latest.current;
    const found = problemsOf(now);
    if (Object.keys(found).length) return block(found);
    const read = readDraft(now, search?.criteria ?? null);
    if (read.problem) return block(found);
    const { name } = read.search;
    try {
      if (!search) {
        const saved = await creating.mutateAsync(newSearchBody(read.search));
        notify({ text: DONE.saved(name) });
        onDone(saved);
        return;
      }
      const change = searchChange(search, read.search);
      if (!change) {
        notify({ text: NOTHING_CHANGED });
        onDone(null);
        return;
      }
      const saved = await updating.mutateAsync({ id: search.id, change });
      notify({ text: DONE.updated(name) });
      onDone(saved);
    } catch (error) {
      refuse(error);
    }
  };

  const onScope = (scope: string) => {
    edit({ scope: scope as SearchScope });
    // Choosing "only the boards listed" shows where to list them.
    if (scope === "listed") setIsAdvanced(true);
  };

  const toggleWorkplace = (type: string, isOn: boolean) =>
    edit({
      workplace_types: Object.keys(WORKPLACE_TYPES).filter((value) =>
        value === type ? isOn : draft.workplace_types.includes(value),
      ),
    });

  const numberField = (name: "min_salary" | "max_new_per_day", hint: string) => {
    const rule = SEARCH_RULES[name];
    return (
      <Field label={LABELS[name]} hint={hint} problem={problem(name)}>
        {(control) => (
          <TextInput
            {...control}
            type="number"
            name={name}
            inputMode="numeric"
            min={rule.min}
            max={rule.max}
            step={rule.step}
            value={draft[name]}
            onChange={(event) => text(name)(event.target.value)}
          />
        )}
      </Field>
    );
  };

  return (
    <form
      ref={formRef}
      noValidate
      aria-label={search ? `Edit ${search.name}` : LABELS.newSearch}
      className="grid gap-5"
      onSubmit={(event) => void submit(event)}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={LABELS.name} problem={problem("name")} className="sm:col-span-2">
          {(control) => (
            <TextInput
              {...control}
              name="name"
              required
              autoComplete="off"
              maxLength={SEARCH_RULES.name.maxLength}
              className="max-w-md"
              value={draft.name}
              onChange={(event) => text("name")(event.target.value)}
            />
          )}
        </Field>
        {LIST_FIELDS.map((item) => (
          <Field key={item.key} label={item.label} hint={"hint" in item ? item.hint : undefined}>
            {(control) => (
              <TextInput
                {...control}
                name={item.key}
                autoComplete="off"
                placeholder={"placeholder" in item ? item.placeholder : undefined}
                value={draft[item.key]}
                onChange={(event) => text(item.key)(event.target.value)}
              />
            )}
          </Field>
        ))}
        {numberField("min_salary", HINTS.min_salary)}
        <Field label={LABELS.salary_currency} hint={HINTS.salary_currency} problem={problem("salary_currency")}>
          {(control) => (
            <TextInput
              {...control}
              name="salary_currency"
              autoComplete="off"
              maxLength={SEARCH_RULES.salary_currency.maxLength}
              placeholder={CURRENCY_PLACEHOLDER}
              className="max-w-32"
              value={draft.salary_currency}
              onChange={(event) => text("salary_currency")(event.target.value)}
            />
          )}
        </Field>
        {numberField("max_new_per_day", HINTS.max_new_per_day)}
      </div>

      <fieldset className="min-w-0">
        <legend className="font-bold">{LABELS.workplace}</legend>
        <div className="flex flex-wrap gap-x-6">
          {Object.keys(WORKPLACE_TYPES).map((type) => (
            <Check
              key={type}
              name="workplace_types"
              value={type}
              label={workplaceLabel(type)}
              checked={draft.workplace_types.includes(type)}
              onChange={(event) => toggleWorkplace(type, event.target.checked)}
            />
          ))}
        </div>
      </fieldset>

      <fieldset className="min-w-0">
        <legend className="font-bold">{LABELS.filters}</legend>
        {FILTERS.map(({ key, label, help }) => {
          const controlId = `${id}-${key}`;
          const isEmpty = key === "require_sponsor" && isSponsorMissing;
          return (
            <div key={key}>
              <Check
                id={controlId}
                name={key}
                label={label}
                hint={help}
                aria-describedby={isEmpty ? `${controlId}-hint ${controlId}-empty` : `${controlId}-hint`}
                checked={draft[key]}
                onChange={(event) => edit({ [key]: event.target.checked } as Partial<Draft>)}
              />
              {isEmpty && (
                <p id={`${controlId}-empty`} className="mb-1 ml-6.5 text-sm font-semibold text-blaze-text">
                  {SPONSOR_EMPTY}
                </p>
              )}
            </div>
          );
        })}
      </fieldset>

      <Field label={LABELS.scope} hint={HINTS.scope}>
        {(control) => (
          <Select
            {...control}
            name="scope"
            className="max-w-md"
            value={draft.scope}
            options={SCOPE_OPTIONS}
            onPick={onScope}
          />
        )}
      </Field>

      {hasSearchApi && (
        <fieldset className="min-w-0">
          <legend className="font-bold">{SEARCH_API.legend}</legend>
          <Check
            id={`${id}-use_search_api`}
            name="use_search_api"
            label={SEARCH_API.label}
            hint={SEARCH_API.help}
            aria-describedby={
              searchApi?.enabled ? `${id}-use_search_api-hint` : `${id}-use_search_api-hint ${id}-use_search_api-off`
            }
            checked={draft.use_search_api}
            onChange={(event) => edit({ use_search_api: event.target.checked })}
          />
          {!searchApi?.enabled && (
            <p id={`${id}-use_search_api-off`} className="ml-6.5 text-sm font-semibold text-blaze-text">
              {SEARCH_API.off}
            </p>
          )}
        </fieldset>
      )}

      <details open={isAdvanced} onToggle={(event) => setIsAdvanced(event.currentTarget.open)}>
        <summary className="w-fit rounded font-semibold text-brand-text">{LABELS.advanced}</summary>
        <div className="mt-3">
          <Boards
            rows={draft.boards}
            onRows={(boards, field) => edit({ boards }, field)}
            problem={problem}
            addId={addId}
          />
        </div>
      </details>

      {search && (
        <fieldset className="min-w-0">
          <legend className="font-bold">{LABELS.status}</legend>
          <Check
            name="paused"
            label={LABELS.paused}
            checked={draft.paused}
            onChange={(event) => edit({ paused: event.target.checked })}
          />
          <Check
            name="auto_queue"
            label={LABELS.auto_queue}
            checked={draft.auto_queue}
            onChange={(event) => edit({ auto_queue: event.target.checked })}
          />
        </fieldset>
      )}

      <div className="grid justify-items-start gap-3">
        {said && <Message tone="error">{said}</Message>}
        <div className="flex flex-wrap gap-2">
          <Button type="submit" look="primary" icon={Tick} isBusy={isBusy}>
            {search ? LABELS.save : LABELS.create}
          </Button>
          {onCancel && (
            <Button icon={X} onClick={onCancel}>
              Cancel
            </Button>
          )}
        </div>
      </div>
    </form>
  );
}
