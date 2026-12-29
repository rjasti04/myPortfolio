import { clsx } from "clsx";
import { ChevronDown, Search } from "lucide-react";
import { type FormEvent, useId, useRef } from "react";
import { FIELD } from "./box";
import { Button } from "./Button";

interface SelectProps {
  label: string;
  value: string;
  /** `[value, label]`, as the old page's modules listed them. */
  options: readonly (readonly [string, string])[];
  onChange: (value: string) => void;
  className?: string;
}

/** The browser's own select, drawn in the design: the keyboard and the phone's picker work as always. */
export function Select({ label, value, options, onChange, className }: SelectProps) {
  const id = useId();
  return (
    <div className={clsx("flex min-w-0 flex-col gap-1 sm:flex-row sm:items-center sm:gap-2", className)}>
      <label htmlFor={id} className="shrink-0 text-sm text-fg-soft">
        {label}
      </label>
      <span className="relative min-w-0">
        <select
          id={id}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          className={clsx(FIELD, "appearance-none truncate pr-8")}
        >
          {options.map(([key, text]) => (
            <option key={key} value={key}>
              {text}
            </option>
          ))}
        </select>
        <ChevronDown
          aria-hidden
          size={15}
          className="pointer-events-none absolute top-1/2 right-2.5 -translate-y-1/2 text-fg-soft"
        />
      </span>
    </div>
  );
}

interface SearchProps {
  label: string;
  placeholder?: string;
  defaultValue?: string;
  maxLength?: number;
  /** A value that does not match is refused with the browser's own message. */
  pattern?: string;
  /** On Search or Enter, with the value trimmed. */
  onSearch: (value: string) => void;
  /** On every change, for a field that searches while typing (Logs, after its pause). */
  onInput?: (value: string) => void;
  /** No Search button: the field searches while typing. */
  isLive?: boolean;
  className?: string;
}

/** A search form: a labelled field and its button, as `admin-ui.js`'s `searchField`. */
export function SearchField({
  label,
  placeholder,
  defaultValue = "",
  maxLength = 100,
  pattern,
  onSearch,
  onInput,
  isLive = false,
  className,
}: SearchProps) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const field = input.current;
    if (!field) return;
    if (pattern && field.value && !field.checkValidity()) {
      field.reportValidity();
      return;
    }
    onSearch(field.value.trim());
  };
  return (
    <form role="search" className={clsx("flex min-w-0 items-end gap-2", className)} onSubmit={submit}>
      <label htmlFor={id} className="sr-only">
        {label}
      </label>
      <span className="relative min-w-0 flex-1">
        <Search
          aria-hidden
          size={15}
          className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-fg-soft"
        />
        <input
          ref={input}
          id={id}
          type="search"
          name={id}
          defaultValue={defaultValue}
          maxLength={maxLength}
          pattern={pattern}
          placeholder={placeholder}
          autoComplete="off"
          spellCheck={false}
          onChange={onInput && ((event) => onInput(event.target.value))}
          className={clsx(FIELD, "pl-9")}
        />
      </span>
      {!isLive && <Button type="submit">Search</Button>}
    </form>
  );
}
