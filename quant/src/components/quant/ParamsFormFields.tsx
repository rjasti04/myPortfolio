import { useId, useMemo } from "react";
import { RotateCcw } from "lucide-react";
import type { TemplateOut } from "@/api/types";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Select } from "@/components/ui/Select";
import { Switch } from "@/components/ui/Switch";
import { GlossaryHint } from "@/components/ui/Tooltip";
import { cn } from "@/lib/cn";
import { QUANT_GLOSSARY } from "@/lib/glossary";
import {
  extractTemplateFields,
  sameParamValue,
  type ParamFieldDescriptor,
} from "@/lib/params-schema";

function isFieldChanged(field: ParamFieldDescriptor, raw: string | boolean | undefined): boolean {
  if (field.kind === "boolean") {
    const val = raw === undefined ? Boolean(field.defaultValue) : Boolean(raw);
    return !sameParamValue(val, Boolean(field.defaultValue));
  }
  if (field.kind === "integer" || field.kind === "number") {
    const num = Number(String(raw ?? "").trim());
    if (!Number.isFinite(num)) return true;
    return !sameParamValue(num, field.defaultValue);
  }
  const str = String(raw ?? field.defaultValue ?? "");
  return !sameParamValue(str, String(field.defaultValue ?? ""));
}

function defaultFieldInput(field: ParamFieldDescriptor): string | boolean {
  if (field.kind === "boolean") return Boolean(field.defaultValue);
  return field.defaultValue === null || field.defaultValue === undefined
    ? ""
    : String(field.defaultValue);
}

function formatBoundsHint(field: ParamFieldDescriptor): string {
  const bounds: string[] = [];
  if (field.min !== null) bounds.push(`min ${field.min}`);
  else if (field.above !== null) bounds.push(`> ${field.above}`);
  if (field.max !== null) bounds.push(`max ${field.max}`);
  else if (field.below !== null) bounds.push(`< ${field.below}`);
  const rangePart = bounds.length > 0 ? `${bounds.join(", ")} · ` : "";
  return `${rangePart}Default: ${String(field.defaultValue ?? "—")}`;
}

export interface ParamsFormFieldsProps {
  template: TemplateOut;
  values: Record<string, string | boolean>;
  onChange: (key: string, value: string | boolean) => void;
  errors?: Record<string, string>;
  disabled?: boolean;
}

export function ParamsFormFields({
  template,
  values,
  onChange,
  errors = {},
  disabled = false,
}: ParamsFormFieldsProps) {
  const prefix = useId();
  const { coreFields, optionalRuleFields } = useMemo(
    () => extractTemplateFields(template),
    [template]
  );

  const allFields = useMemo(
    () => [...coreFields, ...optionalRuleFields],
    [coreFields, optionalRuleFields]
  );

  const changedCount = useMemo(
    () => allFields.filter((f) => isFieldChanged(f, values[f.key])).length,
    [allFields, values]
  );

  const resetAllDefaults = () => {
    for (const field of allFields) {
      if (isFieldChanged(field, values[field.key])) {
        onChange(field.key, defaultFieldInput(field));
      }
    }
  };

  return (
    <div className="space-y-5">
      <div className="space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <h3 className="text-sm font-semibold text-[var(--q-text-primary)]">
              Strategy parameters
            </h3>
            <GlossaryHint term="multi-trial Sharpe deflation" definition={QUANT_GLOSSARY.n_trials} />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-xs text-[var(--q-text-muted)]">
              Published defaults pre-filled. Tweaked configurations add to the trial count for
              Deflated Sharpe.
            </p>
            {!disabled && changedCount > 0 && (
              <Button
                variant="ghost"
                size="sm"
                leftIcon={<RotateCcw className="h-3 w-3" />}
                onClick={resetAllDefaults}
              >
                Reset all ({changedCount})
              </Button>
            )}
          </div>
        </div>

        <div className="grid gap-3.5 sm:grid-cols-2 lg:grid-cols-3">
          {coreFields.map((field) => {
            const raw = values[field.key];
            const changed = isFieldChanged(field, raw);
            const error = errors[field.key];
            const inputId = `${prefix}-param-${field.key}`;

            return (
              <div
                key={field.key}
                className={cn(
                  "rounded-[var(--q-radius-md)] border p-3 transition-colors",
                  changed
                    ? "border-[var(--q-warning-border)] bg-[var(--q-warning-soft)]"
                    : "border-[var(--q-border-subtle)] bg-[var(--q-bg-surface)]"
                )}
              >
                {field.kind === "enum" && field.enumValues ? (
                  <Select
                    id={inputId}
                    label={field.label}
                    value={String(raw ?? field.defaultValue ?? "")}
                    disabled={disabled}
                    onValueChange={(next) => onChange(field.key, next)}
                    options={field.enumValues.map((opt) => ({
                      value: String(opt),
                      label: String(opt),
                    }))}
                  />
                ) : field.kind === "boolean" ? (
                  <div className="space-y-1.5">
                    <Switch
                      id={inputId}
                      label={field.label}
                      checked={Boolean(raw ?? field.defaultValue)}
                      disabled={disabled}
                      onCheckedChange={(checked) => onChange(field.key, checked)}
                    />
                    {field.description && (
                      <p className="text-xs text-[var(--q-text-muted)]">{field.description}</p>
                    )}
                  </div>
                ) : (
                  <div className="space-y-1">
                    <label
                      htmlFor={inputId}
                      className="block text-xs font-medium text-[var(--q-text-secondary)]"
                    >
                      {field.label}
                    </label>
                    <input
                      id={inputId}
                      name={field.key}
                      type="text"
                      inputMode={field.kind === "integer" ? "numeric" : "decimal"}
                      disabled={disabled}
                      value={String(raw ?? "")}
                      onChange={(e) => onChange(field.key, e.target.value)}
                      aria-invalid={error ? "true" : undefined}
                      className={cn(
                        "h-9 w-full rounded-[var(--q-radius-sm)] border bg-[var(--q-bg-inset)] px-2.5 text-sm text-[var(--q-text-primary)] disabled:opacity-50",
                        (field.kind === "integer" || field.kind === "number") && "q-num",
                        error
                          ? "border-[var(--q-negative)]"
                          : "border-[var(--q-border-default)]"
                      )}
                    />
                    <p className="q-num text-[11px] text-[var(--q-text-muted)]">
                      {formatBoundsHint(field)}
                    </p>
                  </div>
                )}

                {(changed || error) && (
                  <div className="mt-2 flex flex-wrap items-center justify-between gap-1.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      {changed && (
                        <Badge tone="warning">
                          Changed (default {String(field.defaultValue ?? "—")})
                        </Badge>
                      )}
                      {error && (
                        <p role="alert" className="text-xs text-[var(--q-negative)]">
                          {error}
                        </p>
                      )}
                    </div>
                    {changed && !disabled && (
                      <button
                        type="button"
                        aria-label={`Reset ${field.label} to default`}
                        onClick={() => onChange(field.key, defaultFieldInput(field))}
                        className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--q-accent)] hover:underline cursor-pointer"
                      >
                        <RotateCcw className="h-3 w-3" aria-hidden="true" />
                        <span>Reset</span>
                      </button>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {optionalRuleFields.length > 0 && (
        <fieldset className="space-y-2.5 rounded-[var(--q-radius-md)] border border-[var(--q-border-subtle)] bg-[var(--q-bg-surface)] p-4">
          <legend className="px-1 text-xs font-semibold uppercase tracking-[0.04em] text-[var(--q-text-secondary)]">
            Optional rules (off by default)
          </legend>
          <div className="grid gap-3 md:grid-cols-2">
            {optionalRuleFields.map((field) => {
              const rule = field.optionalRule;
              const checked = Boolean(values[field.key] ?? field.defaultValue);
              const changed = checked !== Boolean(field.defaultValue);
              const inputId = `${prefix}-rule-${field.key}`;
              return (
                <div
                  key={field.key}
                  className={cn(
                    "rounded-[var(--q-radius-sm)] border p-3",
                    changed
                      ? "border-[var(--q-warning-border)] bg-[var(--q-warning-soft)]"
                      : "border-[var(--q-border-subtle)] bg-[var(--q-bg-inset)]"
                  )}
                >
                  <div className="flex items-start justify-between gap-2">
                    <Switch
                      id={inputId}
                      label={rule ? `${rule.id} · ${rule.name}` : field.label}
                      checked={checked}
                      disabled={disabled}
                      onCheckedChange={(next) => onChange(field.key, next)}
                    />
                    {changed && <Badge tone="warning">Counts as trial</Badge>}
                  </div>
                  <p className="mt-1.5 text-xs text-[var(--q-text-secondary)]">
                    {rule?.summary ?? field.description} Turning this on counts as a distinct trial.
                  </p>
                </div>
              );
            })}
          </div>
        </fieldset>
      )}
    </div>
  );
}
