import type { ReactNode } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  CircleDashed,
  Eye,
  Info,
  MinusCircle,
  OctagonAlert,
  PauseCircle,
  Send,
  Square,
  XCircle,
} from "lucide-react";
import type { DeploymentStage, Verdict, VerdictState } from "@/api/types";
import { cn } from "@/lib/cn";
import { QUANT_GLOSSARY } from "@/lib/glossary";
import { Tooltip } from "./Tooltip";

export type BadgeTone = "neutral" | "accent" | "positive" | "negative" | "warning";

export interface BadgeProps {
  tone?: BadgeTone;
  icon?: ReactNode;
  title?: string;
  children: ReactNode;
  className?: string;
}

const TONE_CLASSES: Record<BadgeTone, string> = {
  neutral: "bg-[var(--q-bg-hover)] text-[var(--q-text-primary)]",
  accent: "bg-[var(--q-accent-soft)] text-[var(--q-accent)]",
  positive: "bg-[var(--q-positive-soft)] text-[var(--q-positive)]",
  negative: "bg-[var(--q-negative-soft)] text-[var(--q-negative)]",
  warning: "bg-[var(--q-warning-soft)] text-[var(--q-warning)]",
};

export function Badge({ tone = "neutral", icon, title, children, className }: BadgeProps) {
  return (
    <span
      title={title}
      className={cn(
        "q-display inline-flex items-center gap-1.5 whitespace-nowrap px-2 py-0.5 text-xs font-semibold [&_svg]:size-3.5",
        TONE_CLASSES[tone],
        className,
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

const STAGES: Record<DeploymentStage, { label: string; tone: BadgeTone; icon: ReactNode }> = {
  paper: { label: "On paper", tone: "accent", icon: <Send /> },
  shadow: { label: "In shadow", tone: "positive", icon: <Eye /> },
  backtested: { label: "Tested", tone: "neutral", icon: <CheckCircle2 /> },
  paused: { label: "Paused", tone: "warning", icon: <PauseCircle /> },
  stopped: { label: "Stopped", tone: "neutral", icon: <Square /> },
  draft: { label: "Draft", tone: "neutral", icon: <CircleDashed /> },
};

export function StageBadge({ stage }: { stage: DeploymentStage }) {
  const { label, tone, icon } = STAGES[stage] ?? STAGES.draft;
  return (
    <Badge tone={tone} icon={icon}>
      {label}
    </Badge>
  );
}

/** The verdict in one or two words. The server's names are validated, unvalidated and rejected. */
export const VERDICT_WORDS: Record<Verdict, string> = {
  validated: "Passed",
  unvalidated: "Not proven",
  rejected: "Failed",
};

const VERDICTS: Record<Verdict, { tone: BadgeTone; icon: ReactNode }> = {
  validated: { tone: "positive", icon: <CheckCircle2 /> },
  unvalidated: { tone: "warning", icon: <AlertTriangle /> },
  rejected: { tone: "negative", icon: <XCircle /> },
};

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
  if (verdict) {
    return (
      <Badge tone={VERDICTS[verdict].tone} icon={VERDICTS[verdict].icon}>
        {label(VERDICT_WORDS[verdict])}
      </Badge>
    );
  }
  if (verdictState === "none" || verdictState === "not_judged") {
    const badge = (
      <Badge icon={<MinusCircle />} title={verdictNote ?? undefined}>
        {label(verdictState === "none" ? "Not tested" : "No verdict")}
      </Badge>
    );
    return verdictNote ? <Tooltip content={verdictNote}>{badge}</Tooltip> : badge;
  }
  return (
    <Badge icon={<CircleDashed />} title={verdictNote ?? undefined}>
      {label("Verdict pending")}
    </Badge>
  );
}

const SEVERITIES = {
  P1: { tone: "negative", icon: <OctagonAlert />, word: "Act now" },
  P2: { tone: "warning", icon: <AlertTriangle />, word: "Look today" },
  P3: { tone: "accent", icon: <Info />, word: "For information" },
} as const;

export function SeverityBadge({ severity }: { severity: "P1" | "P2" | "P3" }) {
  const { tone, icon, word } = SEVERITIES[severity] ?? SEVERITIES.P3;
  return (
    <Badge tone={tone} icon={icon}>
      {word} ({severity})
    </Badge>
  );
}

export function HindsightBadge() {
  return (
    <Tooltip content={QUANT_GLOSSARY.hindsight_selected}>
      <span className="inline-flex">
        <Badge tone="warning" icon={<AlertTriangle />}>
          Picked with hindsight
        </Badge>
      </span>
    </Tooltip>
  );
}
