import { clsx } from "clsx";
import type { InputHTMLAttributes, Ref, SelectHTMLAttributes } from "react";

const box =
  "min-h-9 w-full min-w-0 rounded-md border border-edge bg-panel text-sm text-ink pointer-coarse:min-h-11 pointer-coarse:text-base placeholder:text-faint aria-[invalid=true]:border-bad";

export function TextInput({
  className,
  ref,
  ...rest
}: InputHTMLAttributes<HTMLInputElement> & { ref?: Ref<HTMLInputElement> }) {
  return <input ref={ref} className={clsx(box, "px-3", className)} {...rest} />;
}

interface SelectProps extends Omit<SelectHTMLAttributes<HTMLSelectElement>, "onChange"> {
  options: [value: string, text: string][];
  onPick: (value: string) => void;
}

/** The browser's own select: it is the one that works with every keyboard and every phone. */
export function Select({ options, onPick, className, ...rest }: SelectProps) {
  return (
    <select className={clsx(box, "px-2.5", className)} onChange={(event) => onPick(event.target.value)} {...rest}>
      {options.map(([value, text]) => (
        <option key={value} value={value}>
          {text}
        </option>
      ))}
    </select>
  );
}
