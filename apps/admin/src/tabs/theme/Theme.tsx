import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { clsx } from "clsx";
import { Check, RotateCcw, WandSparkles } from "lucide-react";
import { type FormEvent, useEffect, useLayoutEffect, useRef, useState } from "react";
import { request } from "@/api/client";
import { tabKey } from "@/api/queries";
import { useNotify } from "@/app/notices";
import { PageHead } from "@/app/PageHead";
import { useAsk } from "@/app/questions";
import { formatDate } from "@/domain/format";
import { THEME_COLOURS, THEME_MODES } from "@/domain/labels/theme";
import {
  bodyOf,
  type ColourKey,
  type Colours,
  type Draft,
  draftOf,
  inkFor,
  invalidColours,
  isColourValid,
  isHexColor,
  loadedText,
  parseSiteTheme,
  type Preset,
  publishedOf,
  randomised,
  randomPalette,
  recordKey,
  recordOf,
  type SiteTheme,
  type SiteThemeBody,
  savedLabel,
  THEME_WORDS,
  type ThemeMode,
  withColours,
  withPreset,
  withTyped,
} from "@/domain/theme";
import { BUILT_IN_COLOURS } from "@/styles/site-palette";
import { FIELD } from "@/ui/box";
import { Button } from "@/ui/Button";
import { Select } from "@/ui/Field";
import { Panel } from "@/ui/Panel";
import { Failure, Loading } from "@/ui/States";
import { SaveAs, SavedThemes, useSavedThemes } from "./Library";
import { failureText, INK, isDenied, isGone, paint } from "./paint";

const SITE_KEY = tabKey("theme", "site");

/**
 * The admin page's Theme tab, ported from `frontend/js/admin-theme.js`: the site default palette
 * and light or dark mode, which every visitor wears until they choose their own (ADR-033).
 * Admin only; the server asks the same, and checks every colour as this page does. Save is the
 * one thing that publishes: Randomize, a saved theme's Load and the preview change nothing
 * outside this tab.
 */
export default function Theme() {
  const client = useQueryClient();
  const notify = useNotify();
  const ask = useAsk();
  const [draft, setDraft] = useState<Draft | null>(null);
  // The record the draft was last filled from: a refetch of the same answer keeps what was typed.
  const [seen, setSeen] = useState<string | null>(null);
  const [status, setStatus] = useState("");
  const [focusTo, setFocusTo] = useState<"save" | "reset" | null>(null);
  const saveButton = useRef<HTMLButtonElement>(null);
  const resetButton = useRef<HTMLButtonElement>(null);
  const hexFields = useRef<Partial<Record<ColourKey, HTMLInputElement | null>>>({});
  const isMounted = useRef(true);

  const site = useQuery({
    queryKey: SITE_KEY,
    // `no-store`: the public answer is cacheable for five minutes, and the admin must see what
    // was saved, not what was cached.
    queryFn: async ({ signal }) => {
      const saved = parseSiteTheme(await request<unknown>("/theme", { cache: "no-store", signal }));
      if (saved === undefined) throw new Error("The site theme could not be read.");
      return saved;
    },
  });

  const publish = useMutation({
    mutationFn: (body: SiteThemeBody) => request<unknown>("/admin/theme", { method: "PUT", json: body }),
  });
  const unpublish = useMutation({
    mutationFn: () => request("/admin/theme", { method: "DELETE" }),
  });

  const saved = site.data;
  if (saved !== undefined && recordKey(saved) !== seen) {
    setSeen(recordKey(saved));
    setDraft(draftOf(saved));
  }

  useEffect(() => {
    isMounted.current = true;
    return () => {
      isMounted.current = false;
    };
  }, []);

  useEffect(() => {
    if (!focusTo) return;
    (focusTo === "save" ? saveButton : resetButton).current?.focus();
    setFocusTo(null);
  }, [focusTo]);

  /**
   * The editor's values for a write, or null when a colour fails the check: then the first bad
   * field takes the focus and a notice says so, for Save and for "Save as theme" alike.
   */
  function readDraft(): SiteThemeBody | null {
    if (!draft) return null;
    const [bad] = invalidColours(draft);
    if (bad) {
      hexFields.current[bad]?.focus();
      notify({ text: THEME_WORDS.fixColour, tone: "error" });
      return null;
    }
    return bodyOf(draft);
  }

  const library = useSavedThemes({ readDraft, isEnabled: saved !== undefined });

  async function save(event: FormEvent) {
    event.preventDefault();
    if (publish.isPending) return;
    const body = readDraft();
    if (!body) return;
    let answer: unknown;
    try {
      answer = await publish.mutateAsync(body);
    } catch (error) {
      if (!isMounted.current || isDenied(error)) return;
      notify({ text: failureText(error, THEME_WORDS.saveFailed), tone: "error" });
      return;
    }
    if (!isMounted.current) return;
    const record = parseSiteTheme(answer) || recordOf(body, new Date().toISOString());
    // The editor already shows what was saved; what was typed since stays.
    setSeen(recordKey(record));
    client.setQueryData<SiteTheme | null>(SITE_KEY, record);
    notify({ text: THEME_WORDS.saved, tone: "ok" });
  }

  async function reset() {
    const isSure = await ask({
      title: THEME_WORDS.resetTitle,
      body: THEME_WORDS.resetBody,
      confirm: THEME_WORDS.resetConfirm,
      isDestructive: true,
    });
    // On Cancel the question gives the focus back to Reset itself.
    if (!isSure || !isMounted.current) return;
    try {
      await unpublish.mutateAsync();
    } catch (error) {
      if (!isMounted.current || isDenied(error)) return;
      if (!isGone(error)) {
        setFocusTo("reset");
        notify({ text: failureText(error, THEME_WORDS.resetFailed), tone: "error" });
        return;
      }
    }
    if (!isMounted.current) return;
    setSeen(recordKey(null));
    setDraft(draftOf(null));
    client.setQueryData<SiteTheme | null>(SITE_KEY, null);
    // Reset is disabled now there is nothing to reset; Save is where focus goes.
    setFocusTo("save");
    notify({ text: THEME_WORDS.reset, tone: "ok" });
  }

  function randomize() {
    if (!draft) return;
    const current = draft.typed.primary.trim();
    const next = randomPalette(isHexColor(current) ? current : BUILT_IN_COLOURS.primary);
    setDraft(withColours(draft, next));
    setStatus(randomised(next));
  }

  function load(preset: Preset) {
    setDraft((before) => before && withPreset(before, preset));
    setStatus(loadedText(preset.name));
  }

  return (
    <>
      <PageHead title="Theme" />
      {site.isError ? (
        <Panel title={THEME_WORDS.title}>
          <Failure onRetry={() => void site.refetch()} />
        </Panel>
      ) : saved === undefined || !draft ? (
        <Panel title={THEME_WORDS.title}>
          <Loading rows={4} />
        </Panel>
      ) : (
        <div className="grid items-start gap-3.5 lg:grid-cols-[minmax(0,1fr)_22rem] xl:grid-cols-[minmax(0,1fr)_25rem]">
          <Panel title={THEME_WORDS.title} meta={savedLabel(saved, formatDate(saved?.updated_at))}>
            <p className="max-w-prose text-fg-soft">{THEME_WORDS.intro}</p>
            <form noValidate className="mt-4" onSubmit={(event) => void save(event)}>
              <div className="grid gap-x-8 gap-y-4 md:grid-cols-2">
                <div className="flex min-w-0 flex-col gap-4">
                  <Select
                    label="Mode"
                    value={draft.mode}
                    options={THEME_MODES}
                    onChange={(mode) => setDraft({ ...draft, mode: mode as "" | ThemeMode })}
                  />
                  <fieldset className="min-w-0">
                    <legend className="mb-2 font-semibold">Colours</legend>
                    <div className="space-y-2.5">
                      {THEME_COLOURS.map(([key, label]) => (
                        <ColourField
                          key={key}
                          id={`admin-theme-${key}`}
                          label={label}
                          typed={draft.typed[key]}
                          good={draft.good[key]}
                          isValid={isColourValid(draft, key)}
                          field={(node) => {
                            hexFields.current[key] = node;
                          }}
                          onType={(value) => setDraft(withTyped(draft, key, value))}
                          onPick={(value) => setDraft(withColours(draft, { [key]: value }))}
                        />
                      ))}
                    </div>
                  </fieldset>
                </div>
                <Preview colours={draft.good} />
              </div>
              <div className="mt-5 flex flex-wrap gap-2">
                <Button icon={WandSparkles} onClick={randomize}>
                  Randomize
                </Button>
                <Button
                  ref={resetButton}
                  icon={RotateCcw}
                  disabled={!saved}
                  isBusy={unpublish.isPending}
                  onClick={() => void reset()}
                >
                  Reset to built-in
                </Button>
                <Button
                  ref={saveButton}
                  type="submit"
                  look="primary"
                  icon={Check}
                  isBusy={publish.isPending}
                  className="ml-auto max-sm:w-full"
                >
                  Save
                </Button>
              </div>
              <p role="status" className="sr-only">
                {status}
              </p>
            </form>
            <SaveAs library={library} />
          </Panel>
          <SavedThemes library={library} published={publishedOf(saved)} onLoad={load} />
        </div>
      )}
    </>
  );
}

interface ColourFieldProps {
  id: string;
  label: string;
  typed: string;
  good: string;
  isValid: boolean;
  field: (node: HTMLInputElement | null) => void;
  onType: (value: string) => void;
  onPick: (value: string) => void;
}

/** A colour's hex field and its picker, in step: the picker follows the field once it passes. */
function ColourField({ id, label, typed, good, isValid, field, onType, onPick }: ColourFieldProps) {
  const errorId = `${id}-error`;
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_auto_7rem] items-center gap-x-2">
      <label htmlFor={id}>{label}</label>
      <input
        type="color"
        id={`${id}-picker`}
        aria-label={`${label} colour picker`}
        value={good}
        onChange={(event) => onPick(event.target.value)}
        className="h-9 w-12 rounded-md border border-edge bg-surface p-0.5 pointer-coarse:h-11"
      />
      <input
        ref={field}
        type="text"
        id={id}
        name={id.replace("admin-theme-", "")}
        inputMode="text"
        maxLength={7}
        autoComplete="off"
        spellCheck={false}
        required
        value={typed}
        aria-invalid={isValid ? undefined : true}
        aria-describedby={errorId}
        onChange={(event) => onType(event.target.value)}
        className={clsx(FIELD, "font-mono uppercase")}
      />
      <p id={errorId} hidden={isValid} className="col-span-full mt-1 text-sm text-bad-fg">
        {isValid ? "" : THEME_WORDS.hexError}
      </p>
    </div>
  );
}

/**
 * The three colours as a visitor's page would wear them: fills with the ink that reads on each.
 * Each colour reaches it only after the check, as a custom property on this element alone.
 */
function Preview({ colours }: { colours: Colours }) {
  const node = useRef<HTMLElement>(null);
  const { primary, secondary, accent } = colours;
  useLayoutEffect(() => {
    paint(node.current, { "--preview-primary": primary, "--preview-secondary": secondary, "--preview-accent": accent });
  }, [primary, secondary, accent]);
  const chip = "inline-flex min-h-9 items-center rounded-md px-3.5 font-medium";
  return (
    <section
      ref={node}
      aria-label="Preview"
      data-preview
      className="flex min-w-0 flex-col justify-center gap-5 rounded-lg bg-sunken p-5"
    >
      <span className="text-sm text-fg-soft">Live preview</span>
      <span>
        <span className="block text-2xl font-semibold tracking-tight">Rajeev Jasti</span>
        <span aria-hidden className="mt-2 block h-1.5 w-16 rounded-sm bg-(--preview-primary)" />
      </span>
      <span className="flex flex-wrap gap-2">
        <span className={clsx(chip, "bg-(--preview-primary)", INK[inkFor(primary)])}>Primary action</span>
        <span className={clsx(chip, "bg-(--preview-secondary)", INK[inkFor(secondary)])}>Secondary</span>
        <span className={clsx(chip, "bg-(--preview-accent)", INK[inkFor(accent)])}>Highlight</span>
      </span>
    </section>
  );
}
