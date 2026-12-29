import { clsx } from "clsx";
import type { ReactNode } from "react";
import type { Tone } from "@/domain/labels/shell";

/** A short label on something: "New", "Proxy", "Archived". A state is a `Status`. */
export function Tag({ children }: { children: ReactNode }) {
  return (
    <span className="inline-flex items-center rounded-sm border border-line bg-sunken px-1.5 text-xs font-medium whitespace-nowrap text-fg-soft">
      {children}
    </span>
  );
}

const DOTS: Record<Tone, string> = {
  neutral: "border border-edge",
  accent: "bg-accent",
  good: "bg-good",
  warn: "bg-warn",
  bad: "bg-bad-fg",
};

const WORDS: Record<Tone, string> = {
  neutral: "text-fg-soft",
  accent: "text-fg",
  good: "text-fg",
  // Only what needs attention is coloured text, and heavier too.
  warn: "font-semibold text-warn",
  bad: "font-semibold text-bad-fg",
};

/** A state: a dot and its word. The word says it; the colour only repeats it. */
export function Status({ tone, children }: { tone: Tone; children: ReactNode }) {
  return (
    <span className={clsx("inline-flex items-center gap-1.5 whitespace-nowrap", WORDS[tone])}>
      <span aria-hidden className={clsx("size-2 shrink-0 rounded-full", DOTS[tone])} />
      {children}
    </span>
  );
}
