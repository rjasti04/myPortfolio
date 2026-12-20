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
    <div className={cn("flex flex-col gap-1", className)}>
      {label && (
        <label
          htmlFor={controlId}
          className="text-xs font-medium text-[var(--q-text-secondary)]"
        >
          {label}
        </label>
      )}
      <RadixSelect.Root value={value} onValueChange={onValueChange} disabled={disabled}>
        <RadixSelect.Trigger
          id={controlId}
          aria-label={!label ? ariaLabel || placeholder : undefined}
          className={cn(
            "inline-flex h-9 w-full items-center justify-between gap-2 rounded-[var(--q-radius-sm)] border border-[var(--q-border-default)]",
            "bg-[var(--q-bg-inset)] px-3 text-sm text-[var(--q-text-primary)] cursor-pointer",
            "hover:border-[var(--q-border-strong)] disabled:opacity-50 disabled:cursor-not-allowed"
          )}
        >
          <RadixSelect.Value placeholder={placeholder} />
          <RadixSelect.Icon>
            <ChevronDown className="h-4 w-4 text-[var(--q-text-muted)]" aria-hidden="true" />
          </RadixSelect.Icon>
        </RadixSelect.Trigger>
        <RadixSelect.Portal>
          <RadixSelect.Content
            position="popper"
            sideOffset={4}
            className="z-[var(--q-z-popover)] max-h-64 min-w-[var(--radix-select-trigger-width)] overflow-hidden rounded-[var(--q-radius-md)] border border-[var(--q-border-default)] bg-[var(--q-bg-elevated)] shadow-[var(--q-shadow-md)]"
          >
            <RadixSelect.Viewport className="p-1">
              {options.map((opt) => (
                <RadixSelect.Item
                  key={opt.value}
                  value={opt.value}
                  className={cn(
                    "relative flex cursor-pointer select-none items-center rounded-[var(--q-radius-xs)] py-1.5 pl-8 pr-3 text-sm text-[var(--q-text-primary)] outline-none",
                    "data-[highlighted]:bg-[var(--q-bg-subtle)]"
                  )}
                >
                  <span className="absolute left-2 inline-flex h-4 w-4 items-center justify-center text-[var(--q-accent)]">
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
