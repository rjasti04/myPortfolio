import { useId, useMemo, useState } from "react";
import { CheckCircle2, Plus, Search } from "lucide-react";
import { quantSend } from "@/api/client";
import { issueSentence } from "@/api/messages";
import type {
  AssetClass,
  PresetOut,
  TemplateOut,
  TickerOut,
  TickerSearchOut,
  TickerValidateOut,
  UniverseIn,
} from "@/api/types";
import { Badge, HindsightBadge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Select } from "@/components/ui/Select";
import { EmptyState, InlineAlert } from "@/components/ui/States";
import { cn } from "@/lib/cn";
import { fmtMoney, fmtNum, humanize } from "@/lib/format";
import { parseTickers, TICKER_PATTERN } from "@/lib/params-schema";

export interface UniverseDraftState {
  mode: "preset" | "custom";
  presetKey: string;
  tickersText: string;
  assetClasses: Record<string, AssetClass>;
  validatedText: string | null;
  validation: TickerValidateOut | null;
}

export function buildInitialUniverseDraft(
  template: TemplateOut,
  presets: PresetOut[],
  existing?: {
    kind: "preset" | "custom";
    preset?: string | null;
    tickers?: string[];
    assetClasses?: Record<string, AssetClass>;
  }
): UniverseDraftState {
  const fitting = presets.filter((p) => p.templates.includes(template.key));
  const listAllowed = template.universe_kind !== "rule";

  if (existing?.kind === "custom" && listAllowed) {
    return {
      mode: "custom",
      presetKey: fitting[0]?.key ?? "",
      tickersText: (existing.tickers ?? []).join(" "),
      assetClasses: { ...(existing.assetClasses ?? {}) },
      validatedText: null,
      validation: null,
    };
  }

  const presetKey =
    existing?.kind === "preset" && existing.preset
      ? existing.preset
      : (fitting[0]?.key ?? "");

  return {
    mode: fitting.length > 0 || !listAllowed ? "preset" : "custom",
    presetKey,
    tickersText: "",
    assetClasses: {},
    validatedText: null,
    validation: null,
  };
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
  const fitting = useMemo(
    () => presets.filter((preset) => preset.templates.includes(template.key)),
    [presets, template.key]
  );
  const listAllowed = template.universe_kind !== "rule";

  const [searchQuery, setSearchQuery] = useState("");
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [searchResult, setSearchResult] = useState<TickerSearchOut | null>(null);

  const [validating, setValidating] = useState(false);
  const [validateError, setValidateError] = useState<string | null>(null);

  const runSearch = async () => {
    const q = searchQuery.trim();
    if (!TICKER_PATTERN.test(q)) {
      setSearchError("Search using 1 to 16 letters, digits, dots, or hyphens.");
      return;
    }
    setSearchError(null);
    setSearching(true);
    const res = await quantSend<TickerSearchOut>(
      `/tickers/search?q=${encodeURIComponent(q)}&template=${encodeURIComponent(template.key)}`
    );
    setSearching(false);
    if (!res.ok || !res.data) {
      setSearchError(res.message || "Could not search instruments.");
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
      tickersText: existing.join(" "),
      validatedText: null,
      validation: null,
    });
  };

  const runValidate = async () => {
    const tickers = parseTickers(draft.tickersText);
    if (tickers.length === 0) {
      setValidateError("Enter at least one ticker to validate.");
      return;
    }
    const invalid = tickers.find((t) => !TICKER_PATTERN.test(t));
    if (invalid) {
      setValidateError(
        `${invalid} is not a valid ticker symbol (letters, digits, dots, or hyphens, up to 16 chars).`
      );
      return;
    }
    if (tickers.length > 500) {
      setValidateError("A custom universe holds at most 500 tickers.");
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
      setValidateError(res.message || "Could not validate tickers.");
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
  const assumedAssetClassIssues =
    validation?.issues.filter((i) => i.code === "asset_class_assumed" && i.ticker) ?? [];

  return (
    <div className="space-y-4">
      <fieldset className="space-y-2.5" disabled={disabled}>
        <legend className="text-xs font-semibold uppercase tracking-[0.05em] text-[var(--q-text-muted)]">
          Choose universe source
        </legend>

        <div className="grid gap-2.5 md:grid-cols-2">
          {fitting.map((preset) => {
            const selected = draft.mode === "preset" && draft.presetKey === preset.key;
            return (
              <label
                key={preset.key}
                className={cn(
                  "flex cursor-pointer items-start gap-3 rounded-[var(--q-radius-md)] border p-3.5 transition-colors",
                  selected
                    ? "border-[var(--q-accent)] bg-[var(--q-accent-soft)]"
                    : "border-[var(--q-border-subtle)] bg-[var(--q-bg-surface)] hover:border-[var(--q-border-strong)]"
                )}
              >
                <input
                  type="radio"
                  name={`${idPrefix}-universe-choice`}
                  value={`preset:${preset.key}`}
                  checked={selected}
                  onChange={() =>
                    onChange({
                      ...draft,
                      mode: "preset",
                      presetKey: preset.key,
                    })
                  }
                  className="mt-1 accent-[var(--q-accent-fill)]"
                />
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-semibold text-[var(--q-text-primary)]">
                      {preset.name}
                    </span>
                    <Badge tone="neutral">
                      {preset.kind === "rule" ? "Rule" : `${preset.tickers.length} tickers`}
                    </Badge>
                  </div>
                  <p className="text-xs text-[var(--q-text-secondary)]">{preset.description}</p>
                  {preset.tickers.length > 0 && (
                    <p className="q-num break-words text-[11px] text-[var(--q-text-muted)]">
                      {preset.tickers.join(" ")}
                    </p>
                  )}
                  <p className="text-[11px] text-[var(--q-text-muted)]">
                    Frozen on {preset.created}; not chosen with hindsight.
                  </p>
                </div>
              </label>
            );
          })}

          <label
            className={cn(
              "flex items-start gap-3 rounded-[var(--q-radius-md)] border p-3.5 transition-colors",
              !listAllowed ? "cursor-not-allowed opacity-60" : "cursor-pointer",
              draft.mode === "custom" && listAllowed
                ? "border-[var(--q-accent)] bg-[var(--q-accent-soft)]"
                : "border-[var(--q-border-subtle)] bg-[var(--q-bg-surface)] hover:border-[var(--q-border-strong)]"
            )}
          >
            <input
              type="radio"
              name={`${idPrefix}-universe-choice`}
              value="custom"
              disabled={!listAllowed || disabled}
              checked={draft.mode === "custom" && listAllowed}
              onChange={() =>
                onChange({
                  ...draft,
                  mode: "custom",
                })
              }
              className="mt-1 accent-[var(--q-accent-fill)]"
            />
            <div className="min-w-0 flex-1 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-semibold text-[var(--q-text-primary)]">
                  Custom ticker list
                </span>
                <HindsightBadge />
              </div>
              <p className="text-xs text-[var(--q-text-secondary)]">
                {listAllowed
                  ? "Any custom list is permanently labelled hindsight-selected because picking names you already know performed well flatters backtests."
                  : "This template builds its universe by rule from US common stocks, so custom lists are not allowed."}
              </p>
            </div>
          </label>
        </div>

        {fitting.length === 0 && (
          <EmptyState
            title="No preset fits this template"
            description="Provide and validate a custom ticker list below."
          />
        )}
      </fieldset>

      {draft.mode === "custom" && listAllowed && (
        <div className="space-y-4 rounded-[var(--q-radius-md)] border border-[var(--q-border-default)] bg-[var(--q-bg-surface)] p-4">
          <div className="space-y-1">
            <label
              htmlFor={`${idPrefix}-tickers-input`}
              className="block text-xs font-medium text-[var(--q-text-secondary)]"
            >
              Tickers ({template.min_tickers} to {template.max_tickers ?? 500})
            </label>
            <textarea
              id={`${idPrefix}-tickers-input`}
              rows={3}
              spellCheck={false}
              disabled={disabled}
              value={draft.tickersText}
              onChange={(e) =>
                onChange({
                  ...draft,
                  tickersText: e.target.value,
                  validatedText: null,
                  validation: null,
                })
              }
              placeholder="SPY QQQ TLT GLD DBC"
              className="q-num w-full rounded-[var(--q-radius-sm)] border border-[var(--q-border-default)] bg-[var(--q-bg-inset)] p-2.5 text-sm text-[var(--q-text-primary)] placeholder:text-[var(--q-text-muted)]"
            />
            <p className="text-[11px] text-[var(--q-text-muted)]">
              Separate symbols with spaces or commas. Maximum 500 tickers.
            </p>
          </div>

          <div className="flex flex-wrap items-end gap-2">
            <div className="min-w-[200px] flex-1 space-y-1">
              <label
                htmlFor={`${idPrefix}-ticker-search`}
                className="block text-xs font-medium text-[var(--q-text-secondary)]"
              >
                Find an instrument
              </label>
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
                placeholder="Search symbol (e.g. SPY, QQQ, TLT)…"
                className="q-num h-9 w-full rounded-[var(--q-radius-sm)] border border-[var(--q-border-default)] bg-[var(--q-bg-inset)] px-3 text-sm text-[var(--q-text-primary)]"
              />
            </div>
            <Button
              variant="outline"
              leftIcon={<Search className="h-3.5 w-3.5" />}
              loading={searching}
              disabled={disabled}
              onClick={() => void runSearch()}
            >
              Search
            </Button>
            <Button
              variant="secondary"
              leftIcon={<CheckCircle2 className="h-3.5 w-3.5" />}
              loading={validating}
              disabled={disabled}
              onClick={() => void runValidate()}
            >
              Validate list
            </Button>
          </div>

          {searchError && <InlineAlert tone="negative">{searchError}</InlineAlert>}

          {searchResult && (
            <div
              aria-live="polite"
              className="space-y-2 rounded-[var(--q-radius-sm)] border border-[var(--q-border-subtle)] bg-[var(--q-bg-inset)] p-3"
            >
              <p className="text-[11px] text-[var(--q-text-muted)]">
                {searchResult.as_of
                  ? `Instrument reference as of ${searchResult.as_of}.`
                  : "Instrument reference has not been refreshed yet."}
              </p>
              {searchResult.results.length === 0 ? (
                <p className="text-xs text-[var(--q-text-secondary)]">No matching tickers.</p>
              ) : (
                <ul className="divide-y divide-[var(--q-border-subtle)]">
                  {searchResult.results.slice(0, 8).map((item) => (
                    <li
                      key={`${item.permaticker}-${item.ticker}`}
                      className="flex flex-wrap items-center justify-between gap-2 py-2 first:pt-0 last:pb-0"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="q-num text-sm font-semibold text-[var(--q-text-primary)]">
                            {item.ticker}
                          </span>
                          <span className="text-xs text-[var(--q-text-secondary)]">
                            {[
                              humanize(item.kind),
                              item.exchange,
                              item.sector,
                              `${fmtNum(item.sessions, 0)} sessions`,
                              item.median_dollar_volume
                                ? `${fmtMoney(item.median_dollar_volume, 0)}/day`
                                : null,
                            ]
                              .filter(Boolean)
                              .join(" · ")}
                          </span>
                        </div>
                        {item.issues.length > 0 && (
                          <ul className="mt-1 space-y-0.5 text-[11px] text-[var(--q-warning)]">
                            {item.issues.map((issue, idx) => (
                              <li key={`${issue.code}-${idx}`}>{issueSentence(issue)}</li>
                            ))}
                          </ul>
                        )}
                      </div>
                      <Button
                        variant="outline"
                        size="sm"
                        leftIcon={<Plus className="h-3.5 w-3.5" />}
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
            </div>
          )}

          {validateError && <InlineAlert tone="negative">{validateError}</InlineAlert>}

          {validation && (
            <div className="space-y-3" aria-live="polite">
              <InlineAlert tone={validation.valid ? "positive" : "negative"}>
                {validation.valid
                  ? `${validation.tickers.length} ticker${validation.tickers.length === 1 ? "" : "s"} validated and ready.`
                  : "Some tickers were refused. Resolve the issues below before continuing."}
              </InlineAlert>

              {refusedIssues.length > 0 && (
                <div className="space-y-1">
                  <p className="text-xs font-semibold text-[var(--q-negative)]">
                    Refused ({refusedIssues.length})
                  </p>
                  <ul className="list-disc space-y-0.5 pl-4 text-xs text-[var(--q-text-secondary)]">
                    {refusedIssues.map((issue, idx) => (
                      <li key={`${issue.code}-${issue.ticker ?? idx}`}>{issueSentence(issue)}</li>
                    ))}
                  </ul>
                </div>
              )}

              {warningIssues.length > 0 && (
                <div className="space-y-1">
                  <p className="text-xs font-semibold text-[var(--q-warning)]">
                    Warnings ({warningIssues.length})
                  </p>
                  <ul className="list-disc space-y-0.5 pl-4 text-xs text-[var(--q-text-secondary)]">
                    {warningIssues.map((issue, idx) => (
                      <li key={`${issue.code}-${issue.ticker ?? idx}`}>{issueSentence(issue)}</li>
                    ))}
                  </ul>
                </div>
              )}

              {assumedAssetClassIssues.length > 0 && assetClasses.length > 0 && (
                <div className="space-y-2 rounded-[var(--q-radius-sm)] border border-[var(--q-border-subtle)] bg-[var(--q-bg-inset)] p-3">
                  <p className="text-xs font-semibold text-[var(--q-text-primary)]">
                    Confirm assumed asset classes
                  </p>
                  <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                    {assumedAssetClassIssues.map((issue) => {
                      const sym = issue.ticker!;
                      const currentClass =
                        draft.assetClasses[sym] ?? validation.asset_classes[sym] ?? "other";
                      return (
                        <Select
                          key={sym}
                          label={`Asset class of ${sym}`}
                          value={currentClass}
                          disabled={disabled}
                          onValueChange={(next) =>
                            onChange({
                              ...draft,
                              assetClasses: {
                                ...draft.assetClasses,
                                [sym]: next as AssetClass,
                              },
                            })
                          }
                          options={assetClasses.map((ac) => ({
                            value: ac,
                            label: humanize(ac),
                          }))}
                        />
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * Resolves a UniverseDraftState into a wire `UniverseIn`, validating custom lists
 * against `/tickers/validate` if not yet validated for the current text.
 */
export async function resolveUniverseInput(
  template: TemplateOut,
  draft: UniverseDraftState
): Promise<
  | { ok: true; universe: UniverseIn; draft: UniverseDraftState }
  | { ok: false; error: string; draft: UniverseDraftState }
> {
  if (draft.mode === "preset") {
    if (!draft.presetKey) {
      return { ok: false, error: "Choose a preset or a custom ticker list.", draft };
    }
    return {
      ok: true,
      universe: { kind: "preset", preset: draft.presetKey },
      draft,
    };
  }

  if (template.universe_kind === "rule") {
    return {
      ok: false,
      error: "This template builds its universe by rule; choose a fitting preset.",
      draft,
    };
  }

  const tickers = parseTickers(draft.tickersText);
  if (tickers.length === 0) {
    return { ok: false, error: "Enter at least one ticker.", draft };
  }
  const invalid = tickers.find((t) => !TICKER_PATTERN.test(t));
  if (invalid) {
    return { ok: false, error: `${invalid} is not a valid ticker symbol.`, draft };
  }
  if (tickers.length > 500) {
    return { ok: false, error: "A custom universe holds at most 500 tickers.", draft };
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
      return { ok: false, error: res.message || "Ticker validation failed.", draft };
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
      error: "Fix the refused tickers before continuing.",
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
