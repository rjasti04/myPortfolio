import { useEffect, useId, useMemo, useState } from "react";
import { quantSend } from "@/api/client";
import { issueSentence } from "@/api/messages";
import type {
  AssetClass,
  DeploymentOut,
  DeploymentPatchIn,
  DeploymentPreviewOut,
  PresetOut,
  TemplateOut,
  TickerIssue,
} from "@/api/types";
import { ParamsFormFields } from "@/components/quant/ParamsFormFields";
import {
  buildInitialUniverseDraft,
  resolveUniverseInput,
  UniversePicker,
  type UniverseDraftState,
} from "@/components/quant/UniversePicker";
import { Button, Card, CardContent, CardHeader, Facts, Field, InlineAlert, useToast } from "@/components/ui";
import { fmtDate, humanize } from "@/lib/format";
import {
  buildInitialParamValues,
  collectChangedParams,
  sameParamValue,
  validateNumberString,
} from "@/lib/params-schema";

function extractAssetClassOverrides(universe: Record<string, unknown>): Record<string, AssetClass> {
  const raw = universe.asset_classes;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  return raw as Record<string, AssetClass>;
}

function sameRecords(a: Record<string, unknown>, b: Record<string, unknown>): boolean {
  const keysA = Object.keys(a).sort();
  const keysB = Object.keys(b).sort();
  if (keysA.length !== keysB.length) return false;
  return keysA.every((k, i) => k === keysB[i] && sameParamValue(a[k], b[k]));
}

/** Step 1: name, settings and tickers. Everything but the name makes a new version. */
export function ConfigEditor({
  deployment,
  template,
  presets,
  assetClasses,
  onUpdated,
  onDirtyChange,
}: {
  deployment: DeploymentOut;
  template: TemplateOut;
  presets: PresetOut[];
  assetClasses: AssetClass[];
  onUpdated: (updated: DeploymentOut) => void;
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const idPrefix = useId();
  const { notify } = useToast();
  const isStopped = deployment.stage === "stopped";
  const ver = deployment.current_version;

  const [name, setName] = useState(deployment.name);
  const [offlineTrialsText, setOfflineTrialsText] = useState(String(ver.offline_trials));
  const [paramValues, setParamValues] = useState<Record<string, string | boolean>>(() =>
    buildInitialParamValues(template, ver.params),
  );
  const [universeDraft, setUniverseDraft] = useState<UniverseDraftState>(() =>
    buildInitialUniverseDraft(template, presets, {
      kind: deployment.universe_kind,
      preset: deployment.universe_preset,
      tickers: ver.tickers,
      assetClasses: extractAssetClassOverrides(ver.universe),
    }),
  );
  const [paramErrors, setParamErrors] = useState<Record<string, string>>({});
  const [preview, setPreview] = useState<DeploymentPreviewOut | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [warnings, setWarnings] = useState<TickerIssue[]>([]);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setName(deployment.name);
    setOfflineTrialsText(String(deployment.current_version.offline_trials));
    setParamValues(buildInitialParamValues(template, deployment.current_version.params));
    setUniverseDraft(
      buildInitialUniverseDraft(template, presets, {
        kind: deployment.universe_kind,
        preset: deployment.universe_preset,
        tickers: deployment.current_version.tickers,
        assetClasses: extractAssetClassOverrides(deployment.current_version.universe),
      }),
    );
    setParamErrors({});
    setPreview(null);
  }, [
    deployment.id,
    deployment.name,
    deployment.universe_kind,
    deployment.universe_preset,
    deployment.current_version,
    template,
    presets,
  ]);

  const currentChangedFromDefaults = useMemo(() => {
    const baseline: Record<string, unknown> = {};
    for (const key of ver.changed_from_default) {
      if (key in ver.params) baseline[key] = ver.params[key];
    }
    return baseline;
  }, [ver.changed_from_default, ver.params]);

  const draftPreview = useMemo(() => {
    const nameChanged = name.trim() !== deployment.name;
    const trialsParsed = Number(offlineTrialsText.trim());
    const trialsChanged = Number.isInteger(trialsParsed) && trialsParsed !== ver.offline_trials;

    const { changed } = collectChangedParams(template, paramValues);
    const paramsChanged = !sameRecords(changed, currentChangedFromDefaults);

    const storedTickers = ver.tickers.join(" ");
    const storedOverrides = extractAssetClassOverrides(ver.universe);
    const universeChanged =
      universeDraft.mode === "derived" ||
      universeDraft.mode !== deployment.universe_kind ||
      (universeDraft.mode === "preset" && universeDraft.presetKey !== deployment.universe_preset) ||
      (universeDraft.mode === "custom" &&
        (universeDraft.tickersText
          .trim()
          .toUpperCase()
          .replace(/[\s,;]+/g, " ") !== storedTickers ||
          !sameRecords(universeDraft.assetClasses, storedOverrides)));

    const createsNewVersion = paramsChanged || universeChanged || trialsChanged;
    const hasAnyChange = nameChanged || createsNewVersion;
    return {
      changed,
      nameChanged,
      paramsChanged,
      universeChanged,
      trialsChanged,
      createsNewVersion,
      hasAnyChange,
    };
  }, [
    currentChangedFromDefaults,
    deployment.name,
    deployment.universe_kind,
    deployment.universe_preset,
    name,
    offlineTrialsText,
    paramValues,
    template,
    universeDraft,
    ver.offline_trials,
    ver.tickers,
    ver.universe,
  ]);

  useEffect(() => {
    onDirtyChange?.(draftPreview.hasAnyChange);
  }, [draftPreview.hasAnyChange, onDirtyChange]);

  // Preview duplicate configurations when parameter/preset edits would mint v+1 (R10).
  useEffect(() => {
    if (isStopped || !draftPreview.createsNewVersion) {
      setPreview(null);
      return;
    }
    if (universeDraft.mode === "custom" && !universeDraft.validation?.valid) {
      setPreview(null);
      return;
    }
    const previewUniverse =
      universeDraft.mode === "preset" && universeDraft.presetKey
        ? { kind: "preset" as const, preset: universeDraft.presetKey }
        : universeDraft.mode === "derived" && universeDraft.presetKey && universeDraft.derivedDrop.length > 0
          ? {
              kind: "derived" as const,
              preset: universeDraft.presetKey,
              drop: universeDraft.derivedDrop,
            }
          : universeDraft.mode === "custom" && universeDraft.validation?.valid
            ? {
                kind: "custom" as const,
                tickers: universeDraft.validation.tickers,
                asset_classes: universeDraft.assetClasses,
              }
            : null;
    if (!previewUniverse) return;

    let cancelled = false;
    const timer = window.setTimeout(async () => {
      const trialsParsed = Number(offlineTrialsText.trim());
      const res = await quantSend<DeploymentPreviewOut>("/deployments/preview", {
        method: "POST",
        json: {
          name: name.trim() || deployment.name,
          template: template.key,
          params: draftPreview.changed,
          universe: previewUniverse,
          offline_trials: Number.isInteger(trialsParsed) ? trialsParsed : ver.offline_trials,
        },
      });
      if (!cancelled && res.ok && res.data) {
        setPreview(res.data);
      }
    }, 350);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [
    deployment.name,
    draftPreview.changed,
    draftPreview.createsNewVersion,
    isStopped,
    name,
    offlineTrialsText,
    template.key,
    universeDraft,
    ver.offline_trials,
  ]);

  const savePatch = async () => {
    setSaveError(null);
    setParamErrors({});
    setWarnings([]);

    const cleanName = name.trim();
    if (!cleanName || cleanName.length > 80) {
      setSaveError("The strategy name needs 1 to 80 characters.");
      return;
    }

    const trialsRes = validateNumberString(offlineTrialsText, {
      label: "Trials you ran elsewhere",
      integer: true,
      min: 0,
      max: 100_000,
    });
    if (trialsRes.error || trialsRes.value === null) {
      setSaveError(trialsRes.error || "Trials you ran elsewhere is not a valid number.");
      return;
    }

    const { changed, errors } = collectChangedParams(template, paramValues);
    if (Object.keys(errors).length > 0) {
      setParamErrors(errors);
      setSaveError("Fix the marked settings before you save.");
      return;
    }

    const patch: DeploymentPatchIn = {};
    if (cleanName !== deployment.name) {
      patch.name = cleanName;
    }
    if (!sameRecords(changed, currentChangedFromDefaults)) {
      patch.params = changed;
    }
    if (trialsRes.value !== ver.offline_trials) {
      patch.offline_trials = trialsRes.value;
    }

    let nextDraft = universeDraft;
    if (draftPreview.universeChanged) {
      const resolved = await resolveUniverseInput(template, universeDraft);
      nextDraft = resolved.draft;
      setUniverseDraft(nextDraft);
      if (!resolved.ok) {
        setSaveError(resolved.error);
        return;
      }
      patch.universe = resolved.universe;
    }

    if (Object.keys(patch).length === 0) {
      setSaveError("There is nothing to save.");
      return;
    }

    setSaving(true);
    const res = await quantSend<DeploymentOut>(`/deployments/${encodeURIComponent(deployment.id)}`, {
      method: "PATCH",
      json: patch,
    });
    setSaving(false);

    if (!res.ok || !res.data) {
      setSaveError(res.message || "Could not save the strategy.");
      if (res.issues.length > 0) setWarnings(res.issues);
      return;
    }

    setWarnings(res.data.warnings ?? []);
    onDirtyChange?.(false);
    onUpdated(res.data);
    notify({
      title:
        res.data.current_version.version > ver.version
          ? `Saved as version ${res.data.current_version.version}`
          : "Name saved",
      description:
        res.data.current_version.version > ver.version
          ? "Next, write down what you expect of it."
          : `It is now called ${res.data.name}.`,
      tone: "positive",
    });
  };

  const provenance = ver.universe_provenance;
  const provPreset = provenance && typeof provenance.preset === "string" ? provenance.preset : null;
  const provDropped =
    provenance && Array.isArray(provenance.dropped)
      ? (provenance.dropped as Array<{ ticker?: string; rule?: string; code?: string }>)
      : [];

  const next = ver.version + 1;
  return (
    <div className="space-y-5">
      <Card>
        <CardHeader
          title={isStopped ? "Its settings" : "Name and settings"}
          description={
            isStopped
              ? "This strategy is stopped for good, so nothing here can change."
              : `A new name is saved in place. Any other change makes version ${next}, which needs its own hypothesis and test.`
          }
        />
        <CardContent className="space-y-6">
          <div className="grid gap-x-6 gap-y-5 sm:grid-cols-2">
            <Field
              id={`${idPrefix}-dep-name`}
              label="Strategy name"
              maxLength={80}
              disabled={isStopped}
              value={name}
              onValueChange={setName}
            />
            <Field
              id={`${idPrefix}-offline-trials`}
              label="Trials you ran elsewhere"
              hint="Versions you tried outside this app. They make the test stricter."
              inputMode="numeric"
              numeric
              disabled={isStopped}
              value={offlineTrialsText}
              onValueChange={setOfflineTrialsText}
            />
          </div>

          <ParamsFormFields
            template={template}
            values={paramValues}
            onChange={(key, value) => setParamValues((prev) => ({ ...prev, [key]: value }))}
            errors={paramErrors}
            disabled={isStopped}
          />

          <div className="border-t border-[var(--q-rule)] pt-4">
            <UniversePicker
              template={template}
              presets={presets}
              assetClasses={assetClasses}
              draft={universeDraft}
              onChange={setUniverseDraft}
              disabled={isStopped}
            />
          </div>

          {!isStopped && (
            <div className="space-y-3">
              {draftPreview.hasAnyChange && (
                <InlineAlert tone={draftPreview.createsNewVersion ? "warning" : "info"}>
                  {draftPreview.createsNewVersion
                    ? `Saving makes version ${next}. You then write its hypothesis and test it. Version ${ver.version} stays as it is.`
                    : `Only the name changes. Version ${ver.version} keeps its hypothesis and test.`}
                </InlineAlert>
              )}
              {preview && preview.duplicates.length > 0 && (
                <InlineAlert tone="warning" title="You already have these exact settings">
                  They are the same as {preview.duplicates.map((d) => `${d.name}, version ${d.version}`).join("; ")}.
                </InlineAlert>
              )}
              {saveError && <InlineAlert tone="negative">{saveError}</InlineAlert>}
              {warnings.length > 0 && (
                <InlineAlert tone="warning" title="About the tickers">
                  <ul className="list-disc pl-5">
                    {warnings.map((w, idx) => (
                      <li key={`${w.code}-${w.ticker ?? idx}`}>{issueSentence(w)}</li>
                    ))}
                  </ul>
                </InlineAlert>
              )}
              <Button
                variant="primary"
                disabled={!draftPreview.hasAnyChange}
                loading={saving}
                onClick={() => void savePatch()}
              >
                {!draftPreview.hasAnyChange
                  ? "Nothing to save yet"
                  : draftPreview.createsNewVersion
                    ? `Save as version ${next}`
                    : "Save the new name"}
              </Button>
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader title={`Version ${ver.version} as saved`} meta={fmtDate(ver.created_at)} />
        <CardContent className="space-y-4 pt-3">
          <Facts
            className="sm:grid-cols-3"
            items={[
              {
                label: "Settings changed",
                value: ver.changed_from_default.length > 0 ? ver.changed_from_default.map(humanize).join(", ") : "None",
              },
              {
                label: "Extra rules on",
                value:
                  ver.enabled_optional_rules.length > 0 ? ver.enabled_optional_rules.map(humanize).join(", ") : "None",
              },
              {
                label: "Tickers from",
                value:
                  deployment.universe_kind === "preset"
                    ? humanize(deployment.universe_preset)
                    : provPreset
                      ? `Part of ${humanize(provPreset)}`
                      : "Your own list",
              },
            ]}
          />
          {provDropped.length > 0 && (
            <p>
              Left out:{" "}
              {provDropped
                .map((d) => (d.ticker ? `${d.ticker} (${humanize(d.rule ?? d.code).toLowerCase()})` : null))
                .filter(Boolean)
                .join(", ")}
            </p>
          )}
          {ver.tickers.length > 0 && <p className="q-num break-words">{ver.tickers.join(" ")}</p>}
          <p className="q-num text-xs break-all text-[var(--q-text-secondary)]">Settings hash {ver.config_hash}</p>
        </CardContent>
      </Card>
    </div>
  );
}
