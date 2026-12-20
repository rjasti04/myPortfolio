import { useId } from "react";
import * as RadixSwitch from "@radix-ui/react-switch";
import { cn } from "@/lib/cn";

export interface SwitchProps {
  id?: string;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  label?: string;
  ariaLabel?: string;
  disabled?: boolean;
  className?: string;
}

export function Switch({
  id,
  checked,
  onCheckedChange,
  label,
  ariaLabel,
  disabled = false,
  className,
}: SwitchProps) {
  const autoId = useId();
  const controlId = id ?? autoId;

  return (
    <div className={cn("inline-flex items-center gap-2.5", className)}>
      <RadixSwitch.Root
        id={controlId}
        aria-label={!label ? ariaLabel : undefined}
        checked={checked}
        onCheckedChange={onCheckedChange}
        disabled={disabled}
        className={cn(
          "relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full border border-[var(--q-border-default)] transition-colors",
          "bg-[var(--q-bg-inset)] data-[state=checked]:bg-[var(--q-accent-fill)] data-[state=checked]:border-transparent",
          "disabled:opacity-50 disabled:cursor-not-allowed"
        )}
      >
        <RadixSwitch.Thumb className="block h-3.5 w-3.5 translate-x-0.5 rounded-full bg-[var(--q-text-primary)] transition-transform data-[state=checked]:translate-x-[18px] data-[state=checked]:bg-[var(--q-on-accent)]" />
      </RadixSwitch.Root>
      {label && (
        <label
          htmlFor={controlId}
          className="text-sm text-[var(--q-text-primary)] cursor-pointer select-none"
        >
          {label}
        </label>
      )}
    </div>
  );
}
