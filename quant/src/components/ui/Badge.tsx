import type { ReactNode } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  CircleDashed,
  Eye,
  Info,
  MinusCircle,
  PauseCircle,
  Send,
  ShieldAlert,
  Sparkles,
  Square,
  XCircle,
} from "lucide-react";
import type { DeploymentStage, Verdict, VerdictState } from "@/api/types";
import { cn } from "@/lib/cn";
import { QUANT_GLOSSARY } from "@/lib/glossary";
import { Tooltip } from "./Tooltip";

export type BadgeTone = "neutral" | "accent" | "positive" | "negative" | "warning" | "info" | "violet";

export interface BadgeProps {
  tone?: BadgeTone;
  icon?: ReactNode;
  title?: string;
  children: ReactNode;
  className?: string;
}

const TONE_CLASSES: Record<BadgeTone, string> = {
  neutral:
    "bg-[var(--q-bg-subtle)] text-[var(--q-text-secondary)] border-[var(--q-border-default)]",
  accent:
    "bg-[var(--q-accent-soft)] text-[var(--q-accent)] border-[var(--q-accent-border)]",
  positive:
    "bg-[var(--q-positive-soft)] text-[var(--q-positive)] border-[var(--q-positive-border)]",
  negative:
    "bg-[var(--q-negative-soft)] text-[var(--q-negative)] border-[var(--q-negative-border)]",
  warning:
    "bg-[var(--q-warning-soft)] text-[var(--q-warning)] border-[var(--q-warning-border)]",
  info: "bg-[var(--q-info-soft)] text-[var(--q-info)] border-[var(--q-info-border)]",
  violet:
    "bg-[var(--q-violet-soft)] text-[var(--q-violet)] border-[var(--q-violet-border)]",
};

export function Badge({ tone = "neutral", icon, title, children, className }: BadgeProps) {
  return (
    <span
      title={title}
      className={cn(
        "inline-flex items-center gap-1.5 rounded-[var(--q-radius-full)] border px-2 py-0.5 text-xs font-medium leading-tight whitespace-nowrap",
        TONE_CLASSES[tone],
        className
      )}
    >
      {icon && (
        <span className="inline-flex shrink-0" aria-hidden="true">
          {icon}
        </span>
      )}
      <span>{children}</span>
    </span>
  );
}

export function StageBadge({ stage }: { stage: DeploymentStage }) {
  switch (stage) {
    case "paper":
      return (
        <Badge tone="positive" icon={<Send className="h-3 w-3" />}>
          Paper
        </Badge>
      );
    case "shadow":
      return (
        <Badge tone="info" icon={<Eye className="h-3 w-3" />}>
          Shadow
        </Badge>
      );
    case "backtested":
      return (
        <Badge tone="accent" icon={<Sparkles className="h-3 w-3" />}>
          Backtested
        </Badge>
      );
    case "paused":
      return (
        <Badge tone="warning" icon={<PauseCircle className="h-3 w-3" />}>
          Paused
        </Badge>
      );
    case "stopped":
      return (
        <Badge tone="neutral" icon={<Square className="h-3 w-3" />}>
          Stopped
        </Badge>
      );
    default:
      return (
        <Badge tone="neutral" icon={<CircleDashed className="h-3 w-3" />}>
          Draft
        </Badge>
      );
  }
}

export function VerdictBadge({
  verdict,
  verdictState,
  verdictNote,
  prefix,
}: {
  verdict: Verdict | null | undefined;
  verdictState?: VerdictState;
  verdictNote?: string | null;
  prefix?: string;
}) {
  const label = (text: string) => (prefix ? `${prefix}: ${text}` : text);
  if (verdict === "validated") {
    return (
      <Badge tone="positive" icon={<CheckCircle2 className="h-3 w-3" />}>
        {label("Validated")}
      </Badge>
    );
  }
  if (verdict === "unvalidated") {
    return (
      <Badge tone="warning" icon={<AlertTriangle className="h-3 w-3" />}>
        {label("Unvalidated")}
      </Badge>
    );
  }
  if (verdict === "rejected") {
    return (
      <Badge tone="negative" icon={<XCircle className="h-3 w-3" />}>
        {label("Rejected")}
      </Badge>
    );
  }
  if (verdictState === "none") {
    return (
      <Badge tone="neutral" icon={<MinusCircle className="h-3 w-3" />} title={verdictNote ?? undefined}>
        {label("No backtest")}
      </Badge>
    );
  }
  if (verdictState === "not_judged") {
    const badge = (
      <Badge tone="neutral" icon={<MinusCircle className="h-3 w-3" />} title={verdictNote ?? undefined}>
        {label("Not judged")}
      </Badge>
    );
    return verdictNote ? <Tooltip content={verdictNote}>{badge}</Tooltip> : badge;
  }
  return (
    <Badge tone="neutral" icon={<CircleDashed className="h-3 w-3" />} title={verdictNote ?? undefined}>
      {label("Pending")}
    </Badge>
  );
}

export function SeverityBadge({ severity }: { severity: "P1" | "P2" | "P3" }) {
  if (severity === "P1") {
    return (
      <Badge tone="negative" icon={<ShieldAlert className="h-3 w-3" />}>
        P1
      </Badge>
    );
  }
  if (severity === "P2") {
    return (
      <Badge tone="warning" icon={<AlertTriangle className="h-3 w-3" />}>
        P2
      </Badge>
    );
  }
  return (
    <Badge tone="info" icon={<Info className="h-3 w-3" />}>
      P3
    </Badge>
  );
}

export function HindsightBadge() {
  return (
    <Tooltip content={QUANT_GLOSSARY.hindsight_selected}>
      <span className="inline-flex">
        <Badge tone="violet" icon={<AlertTriangle className="h-3 w-3" />}>
          Hindsight selected
        </Badge>
      </span>
    </Tooltip>
  );
}
