import { clsx } from "clsx";
import { type ReactNode, useId } from "react";

interface ChoiceGroupProps {
  /** The question the choices answer. It names the group. */
  legend: string;
  /** One of them, or any number. */
  type: "radio" | "checkbox";
  name: string;
  choices: [value: string, text: string][];
  /** The values ticked, in the order of `choices`. */
  picked: string[];
  onPick: (picked: string[]) => void;
  hint?: ReactNode;
  /** What is wrong with it. It is read out, and with the group. */
  problem?: string | null;
  className?: string;
}

/** Radio buttons or check boxes in a fieldset, whose legend is the question and each label a choice. */
export function ChoiceGroup({
  legend,
  type,
  name,
  choices,
  picked,
  onPick,
  hint,
  problem,
  className,
}: ChoiceGroupProps) {
  const id = useId();
  const about = [hint && `${id}-hint`, problem && `${id}-problem`].filter(Boolean).join(" ");

  const pick = (value: string, isOn: boolean) => {
    if (type === "radio") return onPick([value]);
    onPick(choices.map(([choice]) => choice).filter((choice) => (choice === value ? isOn : picked.includes(choice))));
  };

  return (
    <fieldset aria-describedby={about || undefined} className={clsx("min-w-0", className)}>
      <legend className="mb-1 text-sm font-semibold [overflow-wrap:anywhere]">{legend}</legend>
      <div className="flex flex-wrap gap-x-5">
        {choices.map(([value, text], index) => (
          <div key={value} className="flex min-h-9 items-center gap-2 pointer-coarse:min-h-11">
            <input
              id={`${id}-${index}`}
              type={type}
              name={name}
              value={value}
              checked={picked.includes(value)}
              aria-invalid={problem ? true : undefined}
              onChange={(event) => pick(value, event.target.checked)}
              className="size-4 shrink-0 accent-brand"
            />
            <label htmlFor={`${id}-${index}`} className="text-sm [overflow-wrap:anywhere]">
              {text}
            </label>
          </div>
        ))}
      </div>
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
    </fieldset>
  );
}
