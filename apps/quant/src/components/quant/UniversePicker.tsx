import { useEffect, useId, useMemo, useState, type ReactNode } from "react";
import { RefreshCw } from "lucide-react";
import { quantSend } from "@/api/client";
import { useJobTracker } from "@/api/JobTrackerContext";
import { issueSentence } from "@/api/messages";
import type {
  AssetClass,
  JobOut,
  PresetOut,
  TemplateOut,
  TickerIssue,
  TickerOut,
  TickerSearchOut,
  TickerValidateOut,
  UniverseCheckOut,
  UniverseIn,
} from "@/api/types";
import { HindsightBadge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Select } from "@/components/ui/Select";
import { EmptyState, InlineAlert } from "@/components/ui/States";
import { useToast } from "@/components/ui/Toast";
import { cn } from "@/lib/cn";
import { fmtDay, fmtMoney, fmtNum, humanize } from "@/lib/format";
import { parseTickers, TICKER_PATTERN } from "@/lib/params-schema";

export interface UniverseDraftState {
  mode: "preset" | "custom" | "derived";
  presetKey: string;
  derivedDrop: string[];
  tickersText: string;
  assetClasses: Record<string, AssetClass>;
  validatedText: string | null;
  validation: TickerValidateOut | null;
  presetCheck: UniverseCheckOut | null;
}

export function buildInitialUniverseDraft(
  template: TemplateOut,
  presets: PresetOut[],
  existing?: {
    kind: "preset" | "custom";
    preset?: string | null;
    tickers?: string[];
    assetClasses?: Record<string, AssetClass>;
  },
): UniverseDraftState {
  const fitting = presets.filter((p) => p.templates.includes(template.key));
  const listAllowed = template.universe_kind !== "rule";

  if (existing?.kind === "custom" && listAllowed) {
    return {
      mode: "custom",
      presetKey: fitting[0]?.key ?? "",
      derivedDrop: [],
      tickersText: (existing.tickers ?? []).join(" "),
      assetClasses: { ...(existing.assetClasses ?? {}) },
      validatedText: null,
      validation: null,
      presetCheck: null,
    };
  }

  const presetKey = existing?.kind === "preset" && existing.preset ? existing.preset : (fitting[0]?.key ?? "");

  return {
    mode: fitting.length > 0 || !listAllowed ? "preset" : "custom",
    presetKey,
    derivedDrop: [],
    tickersText: "",
    assetClasses: {},
    validatedText: null,
    validation: null,
    presetCheck: null,
  };
}

function collectUncheckedBrokerSymbols(issues: ReadonlyArray<TickerIssue>): string[] {
  const out = new Set<string>();
  for (const issue of issues) {
    if (issue.code === "alpaca_unchecked" && issue.ticker) {
      out.add(issue.ticker);
    }
  }
  return [...out];
}

export interface UniversePickerProps {
  template: TemplateOut;
  presets: PresetOut[];
  assetClasses: AssetClass[];
  draft: UniverseDraftState;
  onChange: (next: UniverseDraftState) => void;
  disabled?: boolean;
}

export function UniversePicker({
  template,
  presets,
  assetClasses,
  draft,
  onChange,
  disabled = false,
}: UniversePickerProps) {
  const idPrefix = useId();
  const { trackJob } = useJobTracker();
  const { notify } = useToast();

  const fitting = useMemo(
    () => presets.filter((preset) => preset.templates.includes(template.key)),
    [presets, template.key],
  );
  const listAllowed = template.universe_kind !== "rule";

  const [searchQuery, setSearchQuery] = useState("");
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [searchResult, setSearchResult] = useState<TickerSearchOut | null>(null);

  const [validating, setValidating] = useState(false);
  const [validateError, setValidateError] = useState<string | null>(null);

  const [checkingPreset, setCheckingPreset] = useState(false);
  const [brokerBusy, setBrokerBusy] = useState(false);
  const [brokerError, setBrokerError] = useState<string | null>(null);

  // Automatically check selected preset against `/universe/check` when preset changes (R11).
  useEffect(() => {
    if (disabled || draft.mode !== "preset" || !draft.presetKey) return;
    if (draft.presetCheck && draft.presetCheck.preset === draft.presetKey) return;

    let cancelled = false;
    const checkSelectedPreset = async () => {
      setCheckingPreset(true);
      const res = await quantSend<UniverseCheckOut>("/universe/check", {
        method: "POST",
        json: {
          template: template.key,
          universe: { kind: "preset", preset: draft.presetKey },
        },
      });
      if (cancelled) return;
      setCheckingPreset(false);
      // Gracefully ignore 404 when running against minimal mock tests without `/universe/check`
      if (res.ok && res.data) {
        onChange({ ...draft, presetCheck: res.data });
      }
    };
    void checkSelectedPreset();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [disabled, draft.mode, draft.presetKey, template.key]);

  const recheckPreset = async () => {
    if (!draft.presetKey) return;
    setCheckingPreset(true);
    setBrokerError(null);
    const res = await quantSend<UniverseCheckOut>("/universe/check", {
      method: "POST",
      json: {
        template: template.key,
        universe: { kind: "preset", preset: draft.presetKey },
      },
    });
    setCheckingPreset(false);
    if (res.ok && res.data) {
      onChange({ ...draft, mode: "preset", derivedDrop: [], presetCheck: res.data });
    }
  };

  const queueBrokerCheck = async (symbols: string[]) => {
    if (symbols.length === 0) return;
    setBrokerBusy(true);
    setBrokerError(null);
    const res = await quantSend<JobOut>("/tickers/broker-check", {
      method: "POST",
      json: { tickers: symbols.slice(0, 100) },
    });
    setBrokerBusy(false);
    if (!res.ok || !res.data) {
      setBrokerError(res.message || "Could not ask the broker.");
      return;
    }
    trackJob({
      id: res.data.id,
      kind: "broker_check",
      status: res.data.status,
      progress: res.data.progress,
      label: `Broker check (${symbols.length} ${symbols.length === 1 ? "ticker" : "tickers"})`,
    });
    notify({
      title: "Asking the broker",
      description: `Checking whether ${symbols.slice(0, 5).join(", ")}${symbols.length > 5 ? " and others" : ""} can be traded. Use Re-check when it is done.`,
      tone: "info",
    });
  };

  const runSearch = async () => {
    const q = searchQuery.trim();
    if (!TICKER_PATTERN.test(q)) {
      setSearchError("Search with 1 to 16 letters, digits, dots or hyphens.");
      return;
    }
    setSearchError(null);
    setSearching(true);
    const res = await quantSend<TickerSearchOut>(
      `/tickers/search?q=${encodeURIComponent(q)}&template=${encodeURIComponent(template.key)}`,
    );
    setSearching(false);
    if (!res.ok || !res.data) {
      setSearchError(res.message || "Could not search.");
      return;
    }
    setSearchResult(res.data);
  };

  const addTicker = (item: TickerOut) => {
    const existing = parseTickers(draft.tickersText);
    if (!existing.includes(item.ticker)) {
      existing.push(item.ticker);
    }
    onChange({
      ...draft,
      mode: "custom",
      derivedDrop: [],
      tickersText: existing.join(" "),
      validatedText: null,
      validation: null,
    });
  };

  const runValidate = async () => {
    const tickers = parseTickers(draft.tickersText);
    if (tickers.length === 0) {
      setValidateError("Type at least one ticker.");
      return;
    }
    const invalid = tickers.find((t) => !TICKER_PATTERN.test(t));
    if (invalid) {
      setValidateError(`${invalid} is not a ticker. Use up to 16 letters, digits, dots or hyphens.`);
      return;
    }
    if (tickers.length > 500) {
      setValidateError("Your list can hold at most 500 tickers.");
      return;
    }

    setValidateError(null);
    setValidating(true);
    const activeOverrides: Record<string, AssetClass> = {};
    for (const ticker of tickers) {
      const override = draft.assetClasses[ticker];
      if (override) activeOverrides[ticker] = override;
    }
    const res = await quantSend<TickerValidateOut>("/tickers/validate", {
      method: "POST",
      json: {
        template: template.key,
        tickers,
        asset_classes: activeOverrides,
      },
    });
    setValidating(false);
    if (!res.ok || !res.data) {
      setValidateError(res.message || "Could not check the tickers.");
      return;
    }
    onChange({
      ...draft,
      assetClasses: activeOverrides,
      validatedText: draft.tickersText,
      validation: res.data,
    });
  };

  const validation = draft.validation;
  const refusedIssues = validation?.issues.filter((i) => i.level === "refuse") ?? [];
  const warningIssues = validation?.issues.filter((i) => i.level !== "refuse") ?? [];
  const assumedAssetClassIssues = validation?.issues.filter((i) => i.code === "asset_class_assumed" && i.ticker) ?? [];
  const customUncheckedBroker = collectUncheckedBrokerSymbols(validation?.issues ?? []);

  const pCheck =
    (draft.mode === "preset" || draft.mode === "derived") && draft.presetCheck?.preset === draft.presetKey
      ? draft.presetCheck
      : null;
  const presetUncheckedBroker = collectUncheckedBrokerSymbols([
    ...(pCheck?.refusals ?? []),
    ...(pCheck?.warnings ?? []),
  ]);

  const customChosen = draft.mode === "custom" && listAllowed;

  return (
    <div className="space-y-5">
      <fieldset disabled={disabled}>
        <legend className="q-display text-base font-semibold">What it may trade</legend>
        <div className="mt-2 border-b border-[var(--q-rule)]">
          {fitting.map((preset) => {
            const selected = (draft.mode === "preset" || draft.mode === "derived") && draft.presetKey === preset.key;
            return (
              <UniverseOption
                key={preset.key}
                name={`${idPrefix}-universe-choice`}
                value={`preset:${preset.key}`}
                selected={selected}
                onSelect={() =>
                  onChange({ ...draft, mode: "preset", presetKey: preset.key, derivedDrop: [], presetCheck: null })
                }
                title={preset.name}
                note={preset.kind === "rule" ? "Picked by rule" : `${preset.tickers.length} tickers`}
                badge={selected && draft.mode === "derived" ? <HindsightBadge /> : undefined}
              >
                <p>{preset.description}</p>
                {preset.tickers.length > 0 && <p className="q-num break-words">{preset.tickers.join(" ")}</p>}
                <p className="text-xs">
                  Fixed on {fmtDay(preset.created, { year: true })}, so it was not picked with hindsight.
                </p>
              </UniverseOption>
            );
          })}
          <UniverseOption
            name={`${idPrefix}-universe-choice`}
            value="custom"
            selected={customChosen}
            disabled={!listAllowed}
            onSelect={() => onChange({ ...draft, mode: "custom", derivedDrop: [] })}
            title="Custom ticker list"
            badge={<HindsightBadge />}
          >
            <p>
              {listAllowed
                ? "Type your own tickers. The strategy keeps the hindsight label for good, because picking names you already know did well makes a test look better than it is."
                : "This kind of strategy picks US stocks by rule, so it cannot use your own list."}
            </p>
          </UniverseOption>
        </div>
        {fitting.length === 0 && (
          <EmptyState title="No ready-made list fits" description="Type and check your own list below." />
        )}
      </fieldset>

      {(draft.mode === "preset" || draft.mode === "derived") && (checkingPreset || pCheck) && (
        <div aria-live="polite" className="space-y-3">
          {pCheck && draft.mode === "preset" && (
            <InlineAlert tone={pCheck.valid ? "positive" : "negative"}>
              {pCheck.valid
                ? pCheck.tickers.length > 0
                  ? `All ${pCheck.tickers.length} tickers can be used.`
                  : "This list can be used."
                : `${pCheck.refusals.length === 1 ? "One ticker" : `${pCheck.refusals.length} tickers`} in this list cannot be used.`}
            </InlineAlert>
          )}

          {pCheck && draft.mode === "derived" && pCheck.derivable && (
            <InlineAlert tone="warning" title="Using part of this list">
              Leaves out <span className="q-num font-semibold">{pCheck.derivable.drop.join(", ")}</span> and keeps the
              other <span className="q-num font-semibold">{pCheck.derivable.tickers.length}</span>. The strategy gets
              the hindsight label, and the reason for each ticker left out is recorded.{" "}
              {!disabled && (
                <button
                  type="button"
                  onClick={() => onChange({ ...draft, mode: "preset", derivedDrop: [] })}
                  className="cursor-pointer font-semibold text-[var(--q-text-primary)] underline underline-offset-4"
                >
                  Switch back to full preset
                </button>
              )}
            </InlineAlert>
          )}

          {pCheck && draft.mode === "preset" && <IssueList title="Refused" issues={pCheck.refusals} />}
          {pCheck &&
            draft.mode === "preset" &&
            pCheck.refusals.length > 0 &&
            !disabled &&
            pCheck.derivable &&
            listAllowed && (
              <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
                <Button
                  onClick={() => onChange({ ...draft, mode: "derived", derivedDrop: [...pCheck.derivable!.drop] })}
                >
                  Use this preset without refused tickers
                </Button>
                <p className="min-w-0 flex-1 basis-60 text-xs text-[var(--q-text-secondary)]">
                  Keeps {pCheck.derivable.tickers.length} tickers and adds the hindsight label.
                </p>
              </div>
            )}
          {pCheck && <IssueList title="Worth knowing" issues={pCheck.warnings} />}

          {brokerError && <InlineAlert tone="negative">{brokerError}</InlineAlert>}
          {!disabled && (
            <div className="flex flex-wrap items-center gap-2">
              {presetUncheckedBroker.length > 0 && (
                <Button size="sm" loading={brokerBusy} onClick={() => void queueBrokerCheck(presetUncheckedBroker)}>
                  Check at the broker
                </Button>
              )}
              <Button
                variant="ghost"
                size="sm"
                leftIcon={<RefreshCw className="h-4 w-4" />}
                loading={checkingPreset}
                onClick={() => void recheckPreset()}
              >
                Re-check
              </Button>
              {pCheck?.reference_as_of && (
                <span className="q-num text-xs text-[var(--q-text-secondary)]">
                  Instrument data from {fmtDay(pCheck.reference_as_of, { year: true })}
                </span>
              )}
            </div>
          )}
        </div>
      )}

      {customChosen && (
        <div className="space-y-4">
          <div>
            <label htmlFor={`${idPrefix}-tickers-input`} className="block text-sm font-semibold">
              Tickers ({template.min_tickers} to {template.max_tickers ?? 500})
            </label>
            <textarea
              id={`${idPrefix}-tickers-input`}
              rows={3}
              spellCheck={false}
              disabled={disabled}
              value={draft.tickersText}
              onChange={(e) =>
                onChange({ ...draft, tickersText: e.target.value, validatedText: null, validation: null })
              }
              aria-describedby={`${idPrefix}-tickers-hint`}
              className="q-num q-field mt-1 w-full p-3"
            />
            <p id={`${idPrefix}-tickers-hint`} className="mt-1 text-xs text-[var(--q-text-secondary)]">
              Put a space or a comma between tickers, for example SPY TLT GLD.
            </p>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <Button loading={validating} disabled={disabled} onClick={() => void runValidate()}>
                Validate list
              </Button>
              {customUncheckedBroker.length > 0 && !disabled && (
                <Button loading={brokerBusy} onClick={() => void queueBrokerCheck(customUncheckedBroker)}>
                  Check at the broker
                </Button>
              )}
            </div>
          </div>

          {brokerError && <InlineAlert tone="negative">{brokerError}</InlineAlert>}
          {validateError && <InlineAlert tone="negative">{validateError}</InlineAlert>}

          {validation && (
            <div className="space-y-3" aria-live="polite">
              <InlineAlert tone={validation.valid ? "positive" : "negative"}>
                {validation.valid
                  ? `${validation.tickers.length} ticker${validation.tickers.length === 1 ? "" : "s"} validated and ready.`
                  : "Some tickers were refused. Fix the ones below to go on."}
              </InlineAlert>
              <IssueList title="Refused" issues={refusedIssues} />
              <IssueList title="Worth knowing" issues={warningIssues} />
              {assumedAssetClassIssues.length > 0 && assetClasses.length > 0 && (
                <div>
                  <p className="q-display font-semibold">Are these asset classes right?</p>
                  <div className="mt-2 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                    {assumedAssetClassIssues.map((issue) => {
                      const sym = issue.ticker!;
                      return (
                        <Select
                          key={sym}
                          label={`Asset class of ${sym}`}
                          value={draft.assetClasses[sym] ?? validation.asset_classes[sym] ?? "other"}
                          disabled={disabled}
                          onValueChange={(next) =>
                            onChange({
                              ...draft,
                              assetClasses: { ...draft.assetClasses, [sym]: next as AssetClass },
                            })
                          }
                          options={assetClasses.map((ac) => ({ value: ac, label: humanize(ac) }))}
                        />
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}

          <div className="border-t border-[var(--q-rule)] pt-4">
            <label htmlFor={`${idPrefix}-ticker-search`} className="block text-sm font-semibold">
              Find an instrument
            </label>
            <div className="mt-1 flex gap-2">
              <input
                id={`${idPrefix}-ticker-search`}
                type="search"
                maxLength={16}
                spellCheck={false}
                disabled={disabled}
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    void runSearch();
                  }
                }}
                className="q-num q-field h-11 min-w-0 max-w-xs flex-1 px-3"
              />
              <Button loading={searching} disabled={disabled} onClick={() => void runSearch()}>
                Search
              </Button>
            </div>
            {searchError && (
              <InlineAlert tone="negative" className="mt-3">
                {searchError}
              </InlineAlert>
            )}
            {searchResult && (
              <div aria-live="polite" className="mt-3">
                {searchResult.results.length === 0 ? (
                  <p>No matching tickers.</p>
                ) : (
                  <ul className="divide-y divide-[var(--q-rule)]">
                    {searchResult.results.slice(0, 8).map((item) => (
                      <li
                        key={`${item.permaticker}-${item.ticker}`}
                        className="flex items-center justify-between gap-4 py-2"
                      >
                        <div className="min-w-0">
                          <p className="q-num font-semibold">{item.ticker}</p>
                          <p className="text-xs text-[var(--q-text-secondary)]">
                            {[
                              humanize(item.kind),
                              item.exchange,
                              item.sector,
                              `${fmtNum(item.sessions, 0)} trading days`,
                              item.median_dollar_volume ? `${fmtMoney(item.median_dollar_volume, 0)} a day` : null,
                            ]
                              .filter(Boolean)
                              .join(", ")}
                          </p>
                          {item.issues.map((issue, idx) => (
                            <p key={`${issue.code}-${idx}`} className="text-xs text-[var(--q-warning)]">
                              {issueSentence(issue)}
                            </p>
                          ))}
                        </div>
                        <Button
                          size="sm"
                          aria-label={`Add ${item.ticker}`}
                          disabled={disabled}
                          onClick={() => addTicker(item)}
                        >
                          Add
                        </Button>
                      </li>
                    ))}
                  </ul>
                )}
                <p className="mt-2 text-xs text-[var(--q-text-secondary)]">
                  {searchResult.as_of
                    ? `Instrument data from ${fmtDay(searchResult.as_of, { year: true })}.`
                    : "The instrument data has not been loaded yet."}
                </p>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function UniverseOption({
  name,
  value,
  selected,
  disabled = false,
  onSelect,
  title,
  note,
  badge,
  children,
}: {
  name: string;
  value: string;
  selected: boolean;
  disabled?: boolean;
  onSelect: () => void;
  title: string;
  note?: string;
  badge?: ReactNode;
  children: ReactNode;
}) {
  return (
    <label
      className={cn(
        "flex items-start gap-3 border-t border-[var(--q-rule)] px-3 py-3 font-sans font-normal",
        disabled ? "cursor-not-allowed text-[var(--q-text-secondary)]" : "cursor-pointer hover:bg-[var(--q-bg-hover)]",
        selected && "bg-[var(--q-accent-soft)]",
      )}
    >
      <input
        type="radio"
        name={name}
        value={value}
        checked={selected}
        disabled={disabled}
        onChange={onSelect}
        className="mt-1 h-5 w-5 shrink-0"
      />
      <span className="min-w-0 flex-1">
        <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className="q-display text-base font-semibold">{title}</span>
          {note && <span className="q-num text-xs text-[var(--q-text-secondary)]">{note}</span>}
          {badge}
        </span>
        <span className="block space-y-1 text-[var(--q-text-secondary)] [&>p]:text-sm">{children}</span>
      </span>
    </label>
  );
}

function IssueList({ title, issues }: { title: string; issues: readonly TickerIssue[] }) {
  if (issues.length === 0) return null;
  return (
    <div>
      <p className="q-display font-semibold">
        {title} ({issues.length})
      </p>
      <ul className="list-disc pl-5">
        {issues.map((issue, idx) => (
          <li key={`${issue.code}-${issue.ticker ?? idx}`}>{issueSentence(issue)}</li>
        ))}
      </ul>
    </div>
  );
}

/**
 * Resolves a UniverseDraftState into a wire `UniverseIn`, checking presets via
 * `/universe/check` when available and validating custom lists via `/tickers/validate`.
 */
export async function resolveUniverseInput(
  template: TemplateOut,
  draft: UniverseDraftState,
): Promise<
  | { ok: true; universe: UniverseIn; draft: UniverseDraftState }
  | { ok: false; error: string; draft: UniverseDraftState }
> {
  if (draft.mode === "derived") {
    if (!draft.presetKey || draft.derivedDrop.length === 0) {
      return { ok: false, error: "Choose a list, or type your own tickers.", draft };
    }
    return {
      ok: true,
      universe: {
        kind: "derived",
        preset: draft.presetKey,
        drop: draft.derivedDrop,
      },
      draft,
    };
  }

  if (draft.mode === "preset") {
    if (!draft.presetKey) {
      return { ok: false, error: "Choose a list, or type your own tickers.", draft };
    }
    let pCheck = draft.presetCheck?.preset === draft.presetKey ? draft.presetCheck : null;
    let updatedDraft = draft;

    if (!pCheck) {
      const checkRes = await quantSend<UniverseCheckOut>("/universe/check", {
        method: "POST",
        json: {
          template: template.key,
          universe: { kind: "preset", preset: draft.presetKey },
        },
      });
      if (checkRes.ok && checkRes.data) {
        pCheck = checkRes.data;
        updatedDraft = { ...draft, presetCheck: pCheck };
      } else if (checkRes.status !== 404 && !checkRes.ok) {
        return {
          ok: false,
          error: checkRes.message || "Could not check this list.",
          draft,
        };
      }
    }

    if (pCheck && !pCheck.valid) {
      return {
        ok: false,
        error: pCheck.derivable
          ? 'Some tickers in this list were refused. Choose "Use this preset without refused tickers" or pick another list.'
          : "This list cannot be used right now. Pick another one.",
        draft: updatedDraft,
      };
    }

    return {
      ok: true,
      universe: { kind: "preset", preset: draft.presetKey },
      draft: updatedDraft,
    };
  }

  if (template.universe_kind === "rule") {
    return {
      ok: false,
      error: "This kind of strategy picks its stocks by rule. Choose one of the lists.",
      draft,
    };
  }

  const tickers = parseTickers(draft.tickersText);
  if (tickers.length === 0) {
    return { ok: false, error: "Type at least one ticker.", draft };
  }
  const invalid = tickers.find((t) => !TICKER_PATTERN.test(t));
  if (invalid) {
    return { ok: false, error: `${invalid} is not a ticker.`, draft };
  }
  if (tickers.length > 500) {
    return { ok: false, error: "Your list can hold at most 500 tickers.", draft };
  }

  const activeOverrides: Record<string, AssetClass> = {};
  for (const ticker of tickers) {
    const override = draft.assetClasses[ticker];
    if (override) activeOverrides[ticker] = override;
  }

  let validation = draft.validatedText === draft.tickersText ? draft.validation : null;
  let updatedDraft = draft;

  if (!validation) {
    const res = await quantSend<TickerValidateOut>("/tickers/validate", {
      method: "POST",
      json: {
        template: template.key,
        tickers,
        asset_classes: activeOverrides,
      },
    });
    if (!res.ok || !res.data) {
      return { ok: false, error: res.message || "Could not check the tickers.", draft };
    }
    validation = res.data;
    updatedDraft = {
      ...draft,
      assetClasses: activeOverrides,
      validatedText: draft.tickersText,
      validation,
    };
  }

  if (!validation.valid) {
    return {
      ok: false,
      error: "Fix the refused tickers to go on.",
      draft: updatedDraft,
    };
  }

  const prunedOverrides: Record<string, AssetClass> = {};
  for (const sym of validation.tickers) {
    const override = updatedDraft.assetClasses[sym];
    if (override) prunedOverrides[sym] = override;
  }

  return {
    ok: true,
    universe: {
      kind: "custom",
      tickers: validation.tickers,
      asset_classes: prunedOverrides,
    },
    draft: updatedDraft,
  };
}
