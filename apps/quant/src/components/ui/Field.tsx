import { useId, type InputHTMLAttributes, type ReactNode } from "react";
import { cn } from "@/lib/cn";

export interface FieldProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "onChange" | "value"> {
  label: string;
  value: string;
  onValueChange: (value: string) => void;
  hint?: ReactNode;
  error?: string;
  /** Sits beside the label, such as a glossary button. */
  aside?: ReactNode;
  /** Right-aligned tabular figures. */
  numeric?: boolean;
}

/** One labelled text input. The help line and the error are both tied to it for screen readers. */
export function Field({
  id,
  label,
  value,
  onValueChange,
  hint,
  error,
  aside,
  numeric = false,
  className,
  ...input
}: FieldProps) {
  const autoId = useId();
  const controlId = id ?? autoId;
  const described = [hint && `${controlId}-hint`, error && `${controlId}-error`].filter(Boolean).join(" ");
  return (
    <div className={cn("min-w-0", className)}>
      <div className="flex items-center gap-1">
        <label htmlFor={controlId} className="text-sm font-semibold">
          {label}
        </label>
        {aside}
      </div>
      <input
        id={controlId}
        type="text"
        value={value}
        onChange={(event) => onValueChange(event.target.value)}
        aria-describedby={described || undefined}
        aria-invalid={error ? "true" : undefined}
        className={cn("q-field mt-1 h-11 w-full px-3", numeric && "q-num")}
        {...input}
      />
      {hint && (
        <p id={`${controlId}-hint`} className="mt-1 text-xs text-[var(--q-text-secondary)]">
          {hint}
        </p>
      )}
      {error && (
        <p id={`${controlId}-error`} role="alert" className="mt-1 text-xs text-[var(--q-negative)]">
          {error}
        </p>
      )}
    </div>
  );
}
