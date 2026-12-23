import { clsx } from "clsx";
import type { InputHTMLAttributes, ReactNode, Ref, SelectHTMLAttributes, TextareaHTMLAttributes } from "react";
import { useId } from "react";

const box =
  "min-h-9 w-full min-w-0 rounded-md border border-edge bg-panel text-sm text-ink pointer-coarse:min-h-11 pointer-coarse:text-base placeholder:text-faint aria-[invalid=true]:border-bad";

export function TextInput({
  className,
  ref,
  ...rest
}: InputHTMLAttributes<HTMLInputElement> & { ref?: Ref<HTMLInputElement> }) {
  return <input ref={ref} className={clsx(box, "px-3", className)} {...rest} />;
}

export function TextArea({
  className,
  ref,
  ...rest
}: TextareaHTMLAttributes<HTMLTextAreaElement> & { ref?: Ref<HTMLTextAreaElement> }) {
  return <textarea ref={ref} className={clsx(box, "px-3 py-2 leading-normal", className)} {...rest} />;
}

interface FieldProps {
  label: string;
  hint?: ReactNode;
  /** What is wrong with it. It is read out, and with the control. */
  problem?: string | null;
  className?: string;
  /** Draws the control, with what ties it to the rest. */
  children: (control: { id: string; "aria-describedby"?: string; "aria-invalid"?: true }) => ReactNode;
}

/** A control with its name above it, and below it what helps to fill it in. */
export function Field({ label, hint, problem, className, children }: FieldProps) {
  const id = useId();
  const about = [hint && `${id}-hint`, problem && `${id}-problem`].filter(Boolean).join(" ");
  return (
    <div className={className}>
      <label htmlFor={id} className="mb-1 block text-sm font-semibold">
        {label}
      </label>
      {children({ id, "aria-describedby": about || undefined, "aria-invalid": problem ? true : undefined })}
      {hint && (
        <p id={`${id}-hint`} className="mt-1 text-sm text-soft">
          {hint}
        </p>
      )}
      {problem && (
        <p id={`${id}-problem`} role="alert" className="mt-1 text-sm font-semibold text-bad-text">
          {problem}
        </p>
      )}
    </div>
  );
}

interface SelectProps extends Omit<SelectHTMLAttributes<HTMLSelectElement>, "onChange"> {
  options: [value: string, text: string][];
  onPick: (value: string) => void;
  ref?: Ref<HTMLSelectElement>;
}

/** The browser's own select: it is the one that works with every keyboard and every phone. */
export function Select({ options, onPick, className, ref, ...rest }: SelectProps) {
  return (
    <select
      ref={ref}
      className={clsx(box, "px-2.5", className)}
      onChange={(event) => onPick(event.target.value)}
      {...rest}
    >
      {options.map(([value, text]) => (
        <option key={value} value={value}>
          {text}
        </option>
      ))}
    </select>
  );
}
