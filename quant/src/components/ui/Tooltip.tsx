import type { ReactNode } from "react";
import * as RadixTooltip from "@radix-ui/react-tooltip";

export const TooltipProvider = RadixTooltip.Provider;

export function Tooltip({
  content,
  children,
}: {
  content: ReactNode;
  children: ReactNode;
}) {
  return (
    <RadixTooltip.Root delayDuration={250}>
      <RadixTooltip.Trigger asChild>{children}</RadixTooltip.Trigger>
      <RadixTooltip.Portal>
        <RadixTooltip.Content
          sideOffset={6}
          className="z-[var(--q-z-popover)] max-w-xs rounded-[var(--q-radius-sm)] border border-[var(--q-border-default)] bg-[var(--q-bg-elevated)] px-2.5 py-1.5 text-xs text-[var(--q-text-primary)] shadow-[var(--q-shadow-md)]"
        >
          {content}
        </RadixTooltip.Content>
      </RadixTooltip.Portal>
    </RadixTooltip.Root>
  );
}
