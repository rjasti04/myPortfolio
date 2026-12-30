import { useId } from "react";
import * as RadixSelect from "@radix-ui/react-select";
import { Check, ChevronDown } from "lucide-react";
import { cn } from "@/lib/cn";

export interface SelectOption {
  value: string;
  label: string;
}

export interface SelectProps {
  id?: string;
  label?: string;
  ariaLabel?: string;
  value: string;
  onValueChange: (value: string) => void;
  options: SelectOption[];
  placeholder?: string;
  disabled?: boolean;
  className?: string;
}

export function Select({
  id,
  label,
  ariaLabel,
  value,
  onValueChange,
  options,
  placeholder = "Select…",
  disabled = false,
  className,
}: SelectProps) {
  const autoId = useId();
  const controlId = id ?? autoId;

  return (
    <div className={cn("flex min-w-0 flex-col gap-1", className)}>
      {label && (
        <label htmlFor={controlId} className="text-sm font-semibold">
          {label}
        </label>
      )}
      <RadixSelect.Root value={value} onValueChange={onValueChange} disabled={disabled}>
        <RadixSelect.Trigger
          id={controlId}
          aria-label={!label ? ariaLabel || placeholder : undefined}
          className={cn(
            "q-field inline-flex min-h-11 w-full cursor-pointer items-center justify-between gap-2 px-3 py-1.5 text-left text-sm font-medium",
            "disabled:cursor-not-allowed",
          )}
        >
          <RadixSelect.Value placeholder={placeholder} />
          <RadixSelect.Icon>
            <ChevronDown className="h-4 w-4 shrink-0" aria-hidden="true" />
          </RadixSelect.Icon>
        </RadixSelect.Trigger>
        <RadixSelect.Portal>
          <RadixSelect.Content
            position="popper"
            sideOffset={4}
            className="z-[var(--q-z-popover)] max-h-64 min-w-[var(--radix-select-trigger-width)] overflow-hidden border-2 border-[var(--q-control)] bg-[var(--q-bg-plate)] shadow-[var(--q-shadow-float)]"
          >
            <RadixSelect.Viewport className="p-1">
              {options.map((opt) => (
                <RadixSelect.Item
                  key={opt.value}
                  value={opt.value}
                  className={cn(
                    "relative flex cursor-pointer select-none items-center py-2 pl-8 pr-3 text-sm text-[var(--q-text-primary)] outline-none",
                    "data-[highlighted]:bg-[var(--q-bg-hover)]",
                  )}
                >
                  <span className="absolute left-2 inline-flex h-4 w-4 items-center justify-center ">
                    <RadixSelect.ItemIndicator>
                      <Check className="h-3.5 w-3.5" aria-hidden="true" />
                    </RadixSelect.ItemIndicator>
                  </span>
                  <RadixSelect.ItemText>{opt.label}</RadixSelect.ItemText>
                </RadixSelect.Item>
              ))}
            </RadixSelect.Viewport>
          </RadixSelect.Content>
        </RadixSelect.Portal>
      </RadixSelect.Root>
    </div>
  );
}
