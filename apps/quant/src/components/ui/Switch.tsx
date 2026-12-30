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

export function Switch({ id, checked, onCheckedChange, label, ariaLabel, disabled = false, className }: SwitchProps) {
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
          "relative inline-flex h-7 w-12 shrink-0 cursor-pointer items-center border-2 border-[var(--q-control)] transition-colors",
          "bg-[var(--q-bg-plate)] data-[state=checked]:bg-[var(--q-accent)] ",
          "disabled:cursor-not-allowed disabled:border-dashed disabled:border-[var(--q-text-secondary)]",
        )}
      >
        <RadixSwitch.Thumb className="block h-4 w-4 translate-x-1 bg-[var(--q-text-primary)] transition-transform data-[state=checked]:translate-x-6 data-[state=checked]:bg-[var(--q-on-accent)]" />
      </RadixSwitch.Root>
      {label && (
        <label htmlFor={controlId} className="cursor-pointer select-none text-sm font-medium">
          {label}
        </label>
      )}
    </div>
  );
}
