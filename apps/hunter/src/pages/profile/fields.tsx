import type { ReactNode } from "react";
import type { Rule } from "@/domain/profile";
import { Field, Select, TextInput } from "@/ui/Field";
import type { ProfileForm, TextField } from "./form";

/** What each part of the form is given: the form as typed, a way to change it, and its problems. */
export interface Editing {
  form: ProfileForm;
  edit: (patch: Partial<ProfileForm>) => void;
  setText: (name: TextField, value: string) => void;
  /** What to say beside a field, by its name, or null. */
  problem: (name: string) => string | null;
}

interface TextProps {
  editing: Editing;
  name: TextField;
  label: string;
  type?: "text" | "email" | "tel" | "time" | "number";
  hint?: ReactNode;
  autoComplete?: string;
  /** For a number. */
  rule?: Rule;
  className?: string;
}

/** A text, number or time field of the form, with what is wrong with it beside it. */
export function TextControl({ editing, name, label, type = "text", hint, autoComplete, rule, className }: TextProps) {
  const isNumber = type === "number";
  return (
    <Field label={label} hint={hint} problem={editing.problem(name)} className={className}>
      {(control) => (
        <TextInput
          {...control}
          type={type}
          name={name}
          autoComplete={autoComplete ?? "off"}
          value={editing.form.text[name]}
          min={isNumber ? rule?.min : undefined}
          max={isNumber ? rule?.max : undefined}
          step={isNumber && typeof rule?.step === "number" ? rule.step : undefined}
          inputMode={isNumber ? "numeric" : undefined}
          onChange={(event) => editing.setText(name, event.target.value)}
        />
      )}
    </Field>
  );
}

interface ChoiceProps {
  editing: Editing;
  name: TextField;
  label: string;
  options: [value: string, text: string][];
  hint?: ReactNode;
  autoComplete?: string;
  className?: string;
}

/** One value from a short list. */
export function ChoiceControl({ editing, name, label, options, hint, autoComplete, className }: ChoiceProps) {
  return (
    <Field label={label} hint={hint} problem={editing.problem(name)} className={className}>
      {(control) => (
        <Select
          {...control}
          name={name}
          autoComplete={autoComplete}
          value={editing.form.text[name]}
          options={options}
          onPick={(value) => editing.setText(name, value)}
        />
      )}
    </Field>
  );
}

/** A heading inside one of the page's parts. */
export const SubHead = ({ id, children }: { id?: string; children: ReactNode }) => (
  <h3 id={id} tabIndex={id ? -1 : undefined} className="font-bold">
    {children}
  </h3>
);
