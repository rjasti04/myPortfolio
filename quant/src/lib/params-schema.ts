/**
 * Dynamic parameter JSON Schema helpers and numeric/ticker validators
 * shared between the 4-step Creation Wizard (R16) and Deployment Workspace
 * in-place PATCH editing (R15).
 */

import type { OptionalRuleOut, TemplateOut } from "@/api/types";
import { humanize } from "./format";

export const TICKER_PATTERN = /^[A-Za-z0-9.-]{1,16}$/;

export function parseTickers(text: string): string[] {
  return String(text || "")
    .split(/[\s,;]+/)
    .map((part) => part.trim().toUpperCase())
    .filter(Boolean);
}

export interface JsonSchemaProperty {
  title?: string;
  description?: string;
  type?: string;
  enum?: unknown[];
  const?: unknown;
  anyOf?: Array<{ type?: string; const?: unknown; minimum?: number; maximum?: number; exclusiveMinimum?: number; exclusiveMaximum?: number }>;
  default?: unknown;
  minimum?: number;
  maximum?: number;
  exclusiveMinimum?: number;
  exclusiveMaximum?: number;
}

export interface ParamFieldDescriptor {
  key: string;
  label: string;
  kind: "enum" | "boolean" | "integer" | "number" | "string";
  defaultValue: unknown;
  enumValues: unknown[] | null;
  min: number | null;
  max: number | null;
  above: number | null;
  below: number | null;
  description: string | null;
  optionalRule: OptionalRuleOut | null;
}

export function extractEnumValues(prop: JsonSchemaProperty | undefined): unknown[] | null {
  if (!prop) return null;
  if (Array.isArray(prop.enum)) return prop.enum;
  if ("const" in prop && prop.const !== undefined) return [prop.const];
  if (Array.isArray(prop.anyOf) && prop.anyOf.length > 0 && prop.anyOf.every((p) => "const" in p)) {
    return prop.anyOf.map((p) => p.const);
  }
  return null;
}

function resolveSchemaType(prop: JsonSchemaProperty | undefined): ParamFieldDescriptor["kind"] {
  if (extractEnumValues(prop)) return "enum";
  if (prop?.type === "boolean") return "boolean";
  if (prop?.type === "integer") return "integer";
  if (prop?.type === "number") return "number";
  if (Array.isArray(prop?.anyOf)) {
    const nonNull = prop.anyOf.find((p) => p.type && p.type !== "null");
    if (nonNull?.type === "integer") return "integer";
    if (nonNull?.type === "number") return "number";
    if (nonNull?.type === "boolean") return "boolean";
  }
  return "string";
}

export function sameParamValue(a: unknown, b: unknown): boolean {
  if (typeof a === "number" && typeof b === "number") {
    return Math.abs(a - b) < 1e-12;
  }
  return a === b;
}

export function extractTemplateFields(template: TemplateOut): {
  coreFields: ParamFieldDescriptor[];
  optionalRuleFields: ParamFieldDescriptor[];
} {
  const schema = template.params_schema as { properties?: Record<string, JsonSchemaProperty> };
  const props = schema?.properties ?? {};
  const ruleMap = new Map<string, OptionalRuleOut>(
    (template.optional_rules ?? []).map((rule) => [rule.param, rule])
  );

  const coreFields: ParamFieldDescriptor[] = [];
  const optionalRuleFields: ParamFieldDescriptor[] = [];

  for (const [key, prop] of Object.entries(props)) {
    const rule = ruleMap.get(key) ?? null;
    const defaultValue = key in template.defaults ? template.defaults[key] : (prop.default ?? null);
    const descriptor: ParamFieldDescriptor = {
      key,
      label: prop.title || humanize(key),
      kind: rule ? "boolean" : resolveSchemaType(prop),
      defaultValue,
      enumValues: extractEnumValues(prop),
      min: typeof prop.minimum === "number" ? prop.minimum : null,
      max: typeof prop.maximum === "number" ? prop.maximum : null,
      above: typeof prop.exclusiveMinimum === "number" ? prop.exclusiveMinimum : null,
      below: typeof prop.exclusiveMaximum === "number" ? prop.exclusiveMaximum : null,
      description: prop.description ?? null,
      optionalRule: rule,
    };
    if (rule) {
      optionalRuleFields.push(descriptor);
    } else {
      coreFields.push(descriptor);
    }
  }

  // Ensure any optional rule declared in `optional_rules` appears even if absent from `properties`.
  for (const rule of template.optional_rules ?? []) {
    if (!optionalRuleFields.some((f) => f.key === rule.param)) {
      optionalRuleFields.push({
        key: rule.param,
        label: rule.name,
        kind: "boolean",
        defaultValue: template.defaults[rule.param] ?? false,
        enumValues: null,
        min: null,
        max: null,
        above: null,
        below: null,
        description: rule.summary,
        optionalRule: rule,
      });
    }
  }

  return { coreFields, optionalRuleFields };
}

export interface NumberRule {
  label: string;
  required?: boolean;
  integer?: boolean;
  min?: number | null;
  max?: number | null;
  above?: number | null;
  below?: number | null;
  decimals?: number | null;
}

export function validateNumberString(
  raw: string,
  rule: NumberRule
): { value: number | null; error: string | null } {
  const trimmed = raw.trim();
  if (!trimmed) {
    if (rule.required === false) return { value: null, error: null };
    return { value: null, error: `${rule.label} is required.` };
  }
  const num = Number(trimmed);
  if (!Number.isFinite(num)) {
    return { value: null, error: `${rule.label} must be a valid number.` };
  }
  if (rule.integer && !Number.isInteger(num)) {
    return { value: null, error: `${rule.label} must be a whole number.` };
  }
  if (rule.min !== undefined && rule.min !== null && num < rule.min) {
    return { value: null, error: `${rule.label} must be at least ${rule.min}.` };
  }
  if (rule.above !== undefined && rule.above !== null && num <= rule.above) {
    return { value: null, error: `${rule.label} must be above ${rule.above}.` };
  }
  if (rule.max !== undefined && rule.max !== null && num > rule.max) {
    return { value: null, error: `${rule.label} must be at most ${rule.max}.` };
  }
  if (rule.below !== undefined && rule.below !== null && num >= rule.below) {
    return { value: null, error: `${rule.label} must be below ${rule.below}.` };
  }
  if (rule.decimals !== undefined && rule.decimals !== null) {
    const parts = trimmed.split(".");
    if (parts[1] && parts[1].length > rule.decimals) {
      return {
        value: null,
        error: `${rule.label} allows at most ${rule.decimals} decimal places.`,
      };
    }
  }
  return { value: num, error: null };
}

/**
 * Validates all schema fields from raw form string/boolean state and returns
 * only the keys that differ from template defaults (matching backend contract).
 */
export function collectChangedParams(
  template: TemplateOut,
  rawValues: Record<string, string | boolean>
): { changed: Record<string, unknown>; errors: Record<string, string> } {
  const { coreFields, optionalRuleFields } = extractTemplateFields(template);
  const changed: Record<string, unknown> = {};
  const errors: Record<string, string> = {};

  for (const field of [...coreFields, ...optionalRuleFields]) {
    const raw = rawValues[field.key];
    let parsed: unknown = field.defaultValue;

    if (field.kind === "boolean") {
      parsed = raw === undefined ? Boolean(field.defaultValue) : Boolean(raw);
    } else if (field.kind === "enum") {
      const str = String(raw ?? field.defaultValue ?? "");
      parsed = field.enumValues?.find((opt) => String(opt) === str) ?? str;
    } else if (field.kind === "integer" || field.kind === "number") {
      const res = validateNumberString(String(raw ?? field.defaultValue ?? ""), {
        label: field.label,
        required: true,
        integer: field.kind === "integer",
        min: field.min,
        max: field.max,
        above: field.above,
        below: field.below,
      });
      if (res.error) {
        errors[field.key] = res.error;
        continue;
      }
      parsed = res.value;
    } else {
      parsed = String(raw ?? field.defaultValue ?? "");
    }

    if (!sameParamValue(parsed, field.defaultValue)) {
      changed[field.key] = parsed;
    }
  }

  return { changed, errors };
}

export function buildInitialParamValues(
  template: TemplateOut,
  currentParams?: Record<string, unknown>
): Record<string, string | boolean> {
  const { coreFields, optionalRuleFields } = extractTemplateFields(template);
  const out: Record<string, string | boolean> = {};
  for (const field of [...coreFields, ...optionalRuleFields]) {
    const val =
      currentParams && field.key in currentParams
        ? currentParams[field.key]
        : field.defaultValue;
    if (field.kind === "boolean") {
      out[field.key] = val === true;
    } else {
      out[field.key] = val === null || val === undefined ? "" : String(val);
    }
  }
  return out;
}
