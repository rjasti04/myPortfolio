import { createContext, useContext, type ReactNode } from "react";
import * as RadixTooltip from "@radix-ui/react-tooltip";
import { HelpCircle } from "lucide-react";

const HasTooltipProviderContext = createContext(false);

export function TooltipProvider({
  children,
  delayDuration = 220,
}: {
  children: ReactNode;
  delayDuration?: number;
}) {
  return (
    <HasTooltipProviderContext.Provider value={true}>
      <RadixTooltip.Provider delayDuration={delayDuration}>{children}</RadixTooltip.Provider>
    </HasTooltipProviderContext.Provider>
  );
}

export function Tooltip({
  content,
  side = "top",
  enabled = true,
  children,
}: {
  content: ReactNode;
  side?: "top" | "right" | "bottom" | "left";
  enabled?: boolean;
  children: ReactNode;
}) {
  const hasProvider = useContext(HasTooltipProviderContext);
  const inner = (
    <RadixTooltip.Root delayDuration={220} open={enabled ? undefined : false}>
      <RadixTooltip.Trigger asChild>{children}</RadixTooltip.Trigger>
      {enabled && (
        <RadixTooltip.Portal>
          <RadixTooltip.Content
            side={side}
            sideOffset={6}
            className="z-[var(--q-z-popover)] max-w-xs rounded-[var(--q-radius-sm)] border border-[var(--q-border-default)] bg-[var(--q-bg-elevated)] px-2.5 py-1.5 text-xs leading-relaxed text-[var(--q-text-primary)] shadow-[var(--q-shadow-md)]"
          >
            {content}
          </RadixTooltip.Content>
        </RadixTooltip.Portal>
      )}
    </RadixTooltip.Root>
  );

  if (hasProvider) return inner;
  return <RadixTooltip.Provider delayDuration={220}>{inner}</RadixTooltip.Provider>;
}

/**
 * Accessible inline glossary trigger button placed beside a quantitative term
 * (never nested inside another interactive control).
 */
export function GlossaryHint({
  term,
  definition,
}: {
  term: string;
  definition: string;
}) {
  return (
    <Tooltip content={definition}>
      <button
        type="button"
        aria-label={`Explain ${term}`}
        className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full text-[var(--q-text-muted)] transition-colors hover:text-[var(--q-accent)] cursor-pointer"
      >
        <HelpCircle className="h-3 w-3" aria-hidden="true" />
      </button>
    </Tooltip>
  );
}
