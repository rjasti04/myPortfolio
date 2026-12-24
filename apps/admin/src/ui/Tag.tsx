import { clsx } from "clsx";
import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import type { Tone } from "@/domain/labels/shell";

const TONES: Record<Tone, string> = {
  neutral: "border-line bg-sunken text-fg-soft",
  accent: "border-transparent bg-accent-tint text-accent-fg",
  good: "border-transparent bg-good-tint text-good-fg",
  warn: "border-transparent bg-warn-tint text-warn-fg",
  bad: "border-transparent bg-bad-tint text-bad-fg",
};

/** A short label: a role, a status, a permission. Its words say it; the colour only repeats them. */
export function Tag({
  tone = "neutral",
  icon: Icon,
  children,
}: {
  tone?: Tone;
  icon?: LucideIcon;
  children: ReactNode;
}) {
  return (
    <span
      className={clsx(
        "inline-flex items-center gap-1 rounded-sm border px-1.5 py-px text-xs font-medium whitespace-nowrap",
        TONES[tone],
      )}
    >
      {Icon && <Icon aria-hidden size={12} />}
      {children}
    </span>
  );
}
