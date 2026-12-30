import { useId, useMemo } from "react";
import { RotateCcw } from "lucide-react";
import type { TemplateOut } from "@/api/types";
import { Button } from "@/components/ui/Button";
import { Field } from "@/components/ui/Field";
import { Select } from "@/components/ui/Select";
import { Switch } from "@/components/ui/Switch";
import { GlossaryHint } from "@/components/ui/Tooltip";
import { humanize } from "@/lib/format";
import { QUANT_GLOSSARY } from "@/lib/glossary";
import { extractTemplateFields, sameParamValue, type ParamFieldDescriptor } from "@/lib/params-schema";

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
  return field.defaultValue === null || field.defaultValue === undefined ? "" : String(field.defaultValue);
}

function formatBoundsHint(field: ParamFieldDescriptor): string {
  const low = field.min ?? field.above;
  const high = field.max ?? field.below;
  const range =
    low !== null && high !== null
      ? `${low} to ${high}. `
      : low !== null
        ? `${low} or more. `
        : high !== null
          ? `Up to ${high}. `
          : "";
  return `${range}Published: ${String(field.defaultValue ?? "none")}.`;
}

export interface ParamsFormFieldsProps {
  template: TemplateOut;
  values: Record<string, string | boolean>;
  onChange: (key: string, value: string | boolean) => void;
  errors?: Record<string, string>;
  disabled?: boolean;
}

export function ParamsFormFields({ template, values, onChange, errors = {}, disabled = false }: ParamsFormFieldsProps) {
  const prefix = useId();
  const { coreFields, optionalRuleFields } = useMemo(() => extractTemplateFields(template), [template]);

  const allFields = useMemo(() => [...coreFields, ...optionalRuleFields], [coreFields, optionalRuleFields]);

  const changedCount = useMemo(
    () => allFields.filter((f) => isFieldChanged(f, values[f.key])).length,
    [allFields, values],
  );

  const resetAllDefaults = () => {
    for (const field of allFields) {
      if (isFieldChanged(field, values[field.key])) {
        onChange(field.key, defaultFieldInput(field));
      }
    }
  };

  const changeNote = (field: ParamFieldDescriptor) => {
    if (!isFieldChanged(field, values[field.key])) return null;
    return (
      <p className="mt-1 flex flex-wrap items-center gap-x-3 text-xs font-semibold text-[var(--q-warning)]">
        Changed, counts as a new trial
        {!disabled && (
          <button
            type="button"
            aria-label={`Reset ${field.label} to default`}
            onClick={() => onChange(field.key, defaultFieldInput(field))}
            className="inline-flex min-h-6 cursor-pointer items-center gap-1 text-[var(--q-text-primary)] underline underline-offset-4"
          >
            <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
            Reset
          </button>
        )}
      </p>
    );
  };

  return (
    <div className="space-y-6">
      <div>
        <div className="flex flex-wrap items-center gap-x-1">
          <h3 className="text-base">Settings</h3>
          <GlossaryHint term="why trials count" definition={QUANT_GLOSSARY.n_trials} />
          {!disabled && changedCount > 0 && (
            <Button
              variant="ghost"
              size="sm"
              className="ml-auto"
              leftIcon={<RotateCcw className="h-4 w-4" />}
              onClick={resetAllDefaults}
            >
              Reset all {changedCount}
            </Button>
          )}
        </div>
        <p className="max-w-prose text-[var(--q-text-secondary)]">
          These start at their published values. Each new combination counts as a trial, and more trials make the test
          harder to pass.
        </p>

        <div className="mt-4 grid gap-x-6 gap-y-5 sm:grid-cols-2 lg:grid-cols-3">
          {coreFields.map((field) => {
            const raw = values[field.key];
            const inputId = `${prefix}-param-${field.key}`;
            return (
              <div key={field.key}>
                {field.kind === "enum" && field.enumValues ? (
                  <Select
                    id={inputId}
                    label={field.label}
                    value={String(raw ?? field.defaultValue ?? "")}
                    disabled={disabled}
                    onValueChange={(next) => onChange(field.key, next)}
                    options={field.enumValues.map((opt) => ({ value: String(opt), label: humanize(String(opt)) }))}
                  />
                ) : field.kind === "boolean" ? (
                  <>
                    <Switch
                      id={inputId}
                      label={field.label}
                      checked={Boolean(raw ?? field.defaultValue)}
                      disabled={disabled}
                      onCheckedChange={(checked) => onChange(field.key, checked)}
                    />
                    {field.description && (
                      <p className="mt-1 text-xs text-[var(--q-text-secondary)]">{field.description}</p>
                    )}
                  </>
                ) : (
                  <Field
                    id={inputId}
                    name={field.key}
                    label={field.label}
                    hint={formatBoundsHint(field)}
                    error={errors[field.key]}
                    inputMode={field.kind === "integer" ? "numeric" : "decimal"}
                    numeric={field.kind === "integer" || field.kind === "number"}
                    disabled={disabled}
                    value={String(raw ?? "")}
                    onValueChange={(next) => onChange(field.key, next)}
                  />
                )}
                {changeNote(field)}
              </div>
            );
          })}
        </div>
      </div>

      {optionalRuleFields.length > 0 && (
        <fieldset className="border-t border-[var(--q-rule)] pt-4">
          <legend className="sr-only">Extra rules</legend>
          <p className="q-display text-base font-semibold" aria-hidden="true">
            Extra rules
          </p>
          <p className="text-[var(--q-text-secondary)]">Off to begin with. Switching one on counts as a new trial.</p>
          <div className="mt-4 grid gap-x-8 gap-y-5 md:grid-cols-2">
            {optionalRuleFields.map((field) => (
              <div key={field.key}>
                <Switch
                  id={`${prefix}-rule-${field.key}`}
                  label={field.optionalRule?.name ?? field.label}
                  checked={Boolean(values[field.key] ?? field.defaultValue)}
                  disabled={disabled}
                  onCheckedChange={(next) => onChange(field.key, next)}
                />
                <p className="mt-1 text-xs text-[var(--q-text-secondary)]">
                  {field.optionalRule?.summary ?? field.description}
                </p>
                {changeNote(field)}
              </div>
            ))}
          </div>
        </fieldset>
      )}
    </div>
  );
}
