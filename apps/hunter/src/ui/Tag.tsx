import { clsx } from "clsx";
import type { ReactNode } from "react";

const TONES = {
  plain: "border-line text-soft",
  good: "border-brand-tint bg-brand-tint text-brand-text",
  you: "border-blaze-tint bg-blaze-tint text-blaze-text",
  bad: "border-bad-tint bg-bad-tint text-bad-text",
};

/** A word or two about the thing next to it. */
export const Tag = ({ tone = "plain", children }: { tone?: keyof typeof TONES; children: ReactNode }) => (
  <span
    className={clsx(
      "inline-block rounded border px-1.5 text-xs leading-5 font-semibold [overflow-wrap:anywhere]",
      TONES[tone],
    )}
  >
    {children}
  </span>
);
