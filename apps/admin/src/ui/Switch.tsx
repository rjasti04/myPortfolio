import { clsx } from "clsx";
import { type ReactNode, useId } from "react";

interface SwitchProps {
  label: string;
  /** What turning it on gives, under the label. */
  description?: ReactNode;
  isOn: boolean;
  onChange: (isOn: boolean) => void;
  /** Why it cannot be changed. A switch that is off for a reason says the reason. */
  disabledReason?: string;
  /** Cannot be changed, for a reason said once for its whole group (Users' access fieldset). */
  isDisabled?: boolean;
  /** Its `name`, as the form the live page had would send it. */
  name?: string;
}

/** An on/off choice that takes effect with the form it is in, not on its own. */
export function Switch({ label, description, isOn, onChange, disabledReason, isDisabled: isHeld, name }: SwitchProps) {
  const id = useId();
  const isDisabled = Boolean(isHeld || disabledReason);
  const described = [description && `${id}-description`, disabledReason && `${id}-reason`].filter(Boolean).join(" ");
  return (
    <div className="flex items-start gap-3 py-2">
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
          "relative mt-0.5 inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition-colors",
          "pointer-coarse:mt-0 pointer-coarse:h-7 pointer-coarse:w-12 disabled:cursor-not-allowed disabled:opacity-55",
          isOn ? "border-accent bg-accent" : "border-edge bg-sunken",
        )}
      >
        <span
          aria-hidden
          className={clsx(
            "inline-block size-3.5 rounded-full shadow-raise transition-transform pointer-coarse:size-5",
            isOn ? "translate-x-[1.125rem] bg-on-accent pointer-coarse:translate-x-6" : "translate-x-0.5 bg-fg-faint",
          )}
        />
      </button>
      <div className="min-w-0">
        <label htmlFor={id} className={clsx("text-sm font-medium", !isDisabled && "cursor-pointer")}>
          {label}
        </label>
        {description && (
          <p id={`${id}-description`} className="text-xs text-fg-soft">
            {description}
          </p>
        )}
        {disabledReason && (
          <p id={`${id}-reason`} className="text-xs text-fg-faint">
            {disabledReason}
          </p>
        )}
      </div>
    </div>
  );
}
