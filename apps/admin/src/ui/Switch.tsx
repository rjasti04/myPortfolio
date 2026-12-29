import { clsx } from "clsx";
import { type ReactNode, useId } from "react";

interface SwitchProps {
  label: string;
  /** Before the label: the mark this choice has elsewhere. */
  mark?: ReactNode;
  /** What turning it on gives, under the label. */
  description?: ReactNode;
  isOn: boolean;
  onChange: (isOn: boolean) => void;
  /** Why it cannot be changed. A switch that is off for a reason says the reason. */
  disabledReason?: string;
  /** Cannot be changed, for a reason said once for its whole group (Users' access fieldset). */
  isDisabled?: boolean;
  /** Its `name`, as the form the old page had would send it. */
  name?: string;
}

/** An on/off choice that takes effect with the form it is in, not on its own. */
export function Switch({
  label,
  mark,
  description,
  isOn,
  onChange,
  disabledReason,
  isDisabled: isHeld,
  name,
}: SwitchProps) {
  const id = useId();
  const isDisabled = Boolean(isHeld || disabledReason);
  const described = [description && `${id}-description`, disabledReason && `${id}-reason`].filter(Boolean).join(" ");
  return (
    <div className="flex items-start gap-3 py-2.5">
      {mark}
      <div className="min-w-0 flex-1">
        <label htmlFor={id} className={clsx("font-medium", !isDisabled && "cursor-pointer")}>
          {label}
        </label>
        {description && (
          <p id={`${id}-description`} className="text-sm text-fg-soft">
            {description}
          </p>
        )}
        {disabledReason && (
          <p id={`${id}-reason`} className="text-sm text-fg-soft">
            {disabledReason}
          </p>
        )}
      </div>
      <button
        type="button"
        role="switch"
        id={id}
        name={name}
        aria-checked={isOn}
        aria-describedby={described || undefined}
        disabled={isDisabled}
        onClick={() => onChange(!isOn)}
        className={clsx(
          "relative inline-flex h-6 w-[2.625rem] shrink-0 items-center rounded-md border transition-colors duration-150",
          // The finger's 44 px without a larger switch.
          "pointer-coarse:after:absolute pointer-coarse:after:-inset-2.5 disabled:cursor-not-allowed disabled:opacity-55",
          isOn ? "border-accent bg-accent" : "border-edge bg-sunken",
        )}
      >
        <span
          aria-hidden
          className={clsx(
            "size-4 rounded-sm transition-transform duration-150 forced-colors:bg-[ButtonText]",
            isOn ? "translate-x-[1.3125rem] bg-on-accent" : "translate-x-[0.1875rem] bg-edge",
          )}
        />
      </button>
    </div>
  );
}
