import type { DeploymentOut, DeploymentSummary } from "@/api/types";
import { cn } from "@/lib/cn";

export type WaypointState = "done" | "current" | "blocked" | "pending";
export type LaunchpadStepId = "config" | "prereg" | "research" | "limits" | "lifecycle";

export interface WaypointItem {
  id: LaunchpadStepId;
  code: "DEF" | "PRG" | "TST" | "CAP" | "RUN";
  label: string;
  state: WaypointState;
}

export interface PipelineGuidance {
  waypoints: WaypointItem[];
  recommendedStep: LaunchpadStepId;
  nextAction: string;
  tone: "positive" | "accent" | "warning" | "negative" | "neutral";
}

function WaypointGlyph({ state, compact }: { state: WaypointState; compact?: boolean }) {
  const size = compact ? 10 : 12;
  if (state === "done") {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 12 12"
        aria-hidden="true"
        className="shrink-0 text-[var(--q-positive)]"
      >
        <rect x="2" y="2" width="8" height="8" rx="1.5" fill="currentColor" />
      </svg>
    );
  }
  if (state === "current") {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 12 12"
        aria-hidden="true"
        className="shrink-0 text-[var(--q-warning)]"
      >
        <polygon points="6,1 11,6 6,11 1,6" fill="currentColor" />
      </svg>
    );
  }
  if (state === "blocked") {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 12 12"
        aria-hidden="true"
        className="shrink-0 text-[var(--q-negative)]"
      >
        <polygon points="6,1.5 11,10.5 1,10.5" fill="currentColor" />
      </svg>
    );
  }
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 12 12"
      aria-hidden="true"
      className="shrink-0 text-[var(--q-text-muted)]"
    >
      <circle cx="6" cy="6" r="4" fill="none" stroke="currentColor" strokeWidth="1.5" />
    </svg>
  );
}

const STATE_WORD: Record<WaypointState, string> = {
  done: "complete",
  current: "next",
  blocked: "blocked",
  pending: "pending",
};

/**
 * Chartroom signature element: 5-Point Waypoint Rail (`DEF · PRG · TST · CAP · RUN`).
 * Pairs color with distinct geometric markers (■ done, ◈ current/next, ▲ blocked, ○ pending)
 * so pipeline maturity and bottlenecks are readable in half a second without relying on color alone.
 */
export function WaypointRail({
  waypoints,
  compact = false,
  className,
}: {
  waypoints: readonly WaypointItem[];
  compact?: boolean;
  className?: string;
}) {
  const summaryLabel = waypoints.map((w) => `${w.label}: ${STATE_WORD[w.state]}`).join(", ");

  return (
    <div
      role="img"
      aria-label={`Pipeline progress: ${summaryLabel}`}
      className={cn("inline-flex items-center", compact ? "gap-1" : "gap-1.5", className)}
    >
      {waypoints.map((wp, idx) => {
        const prevDone = idx > 0 && waypoints[idx - 1]?.state === "done";
        const lineTone =
          prevDone && (wp.state === "done" || wp.state === "current")
            ? "bg-[var(--q-positive)]"
            : wp.state === "blocked"
              ? "bg-[var(--q-negative-border)]"
              : "bg-[var(--q-border-default)]";

        return (
          <div key={wp.id} className="flex items-center">
            {idx > 0 && <span aria-hidden="true" className={cn("h-px", compact ? "w-2.5" : "w-4", lineTone)} />}
            <span
              title={`${wp.label} (${STATE_WORD[wp.state]})`}
              className={cn("inline-flex flex-col items-center", compact ? "gap-0" : "gap-1")}
            >
              <WaypointGlyph state={wp.state} compact={compact} />
              {!compact && (
                <span
                  className={cn(
                    "q-num text-[9px] font-semibold tracking-[0.06em] leading-none",
                    wp.state === "done"
                      ? "text-[var(--q-text-secondary)]"
                      : wp.state === "current"
                        ? "text-[var(--q-warning)]"
                        : wp.state === "blocked"
                          ? "text-[var(--q-negative)]"
                          : "text-[var(--q-text-muted)]",
                  )}
                >
                  {wp.code}
                </span>
              )}
            </span>
          </div>
        );
      })}
    </div>
  );
}

/** Derive 5-point waypoint state and a plain-English next action from a DeploymentSummary. */
export function derivePipelineFromSummary(summary: DeploymentSummary): PipelineGuidance {
  const hasNewerVersion = summary.active_version !== null && summary.active_version < summary.current_version;
  const hasCapital = summary.allocated_capital !== null && summary.allocated_capital > 0;
  const hasVerdict = summary.latest_verdict !== null;
  const isRejected = summary.latest_verdict === "rejected";
  const isPendingVerdict = summary.verdict_state === "pending";

  if (summary.stage === "stopped") {
    return {
      waypoints: [
        { id: "config", code: "DEF", label: "Define", state: "done" },
        { id: "prereg", code: "PRG", label: "Pre-register", state: hasVerdict ? "done" : "pending" },
        { id: "research", code: "TST", label: "Backtest", state: hasVerdict ? "done" : "pending" },
        { id: "limits", code: "CAP", label: "Limits", state: hasCapital ? "done" : "pending" },
        { id: "lifecycle", code: "RUN", label: "Launch", state: "blocked" },
      ],
      recommendedStep: "lifecycle",
      nextAction: "Stopped permanently",
      tone: "neutral",
    };
  }

  if (summary.stage === "paper" && !hasNewerVersion) {
    return {
      waypoints: [
        { id: "config", code: "DEF", label: "Define", state: "done" },
        { id: "prereg", code: "PRG", label: "Pre-register", state: "done" },
        { id: "research", code: "TST", label: "Backtest", state: "done" },
        { id: "limits", code: "CAP", label: "Limits", state: "done" },
        { id: "lifecycle", code: "RUN", label: "Paper", state: "done" },
      ],
      recommendedStep: "lifecycle",
      nextAction: `Active on paper (v${summary.current_version})`,
      tone: "positive",
    };
  }

  if (hasNewerVersion) {
    return {
      waypoints: [
        { id: "config", code: "DEF", label: "Define", state: "done" },
        { id: "prereg", code: "PRG", label: "Pre-register", state: hasVerdict ? "done" : "current" },
        { id: "research", code: "TST", label: "Backtest", state: hasVerdict ? "done" : "pending" },
        { id: "limits", code: "CAP", label: "Limits", state: hasCapital ? "done" : "current" },
        { id: "lifecycle", code: "RUN", label: "Launch", state: "current" },
      ],
      recommendedStep: hasVerdict ? "lifecycle" : "prereg",
      nextAction: `Finish v${summary.current_version} setup (live on v${summary.active_version})`,
      tone: "warning",
    };
  }

  if (summary.stage === "paused") {
    return {
      waypoints: [
        { id: "config", code: "DEF", label: "Define", state: "done" },
        { id: "prereg", code: "PRG", label: "Pre-register", state: "done" },
        { id: "research", code: "TST", label: "Backtest", state: "done" },
        { id: "limits", code: "CAP", label: "Limits", state: hasCapital ? "done" : "pending" },
        { id: "lifecycle", code: "RUN", label: "Launch", state: "blocked" },
      ],
      recommendedStep: "lifecycle",
      nextAction: "Paused — resume or stop in Launchpad",
      tone: "warning",
    };
  }

  if (summary.stage === "shadow") {
    return {
      waypoints: [
        { id: "config", code: "DEF", label: "Define", state: "done" },
        { id: "prereg", code: "PRG", label: "Pre-register", state: "done" },
        { id: "research", code: "TST", label: "Backtest", state: "done" },
        { id: "limits", code: "CAP", label: "Limits", state: hasCapital ? "done" : "current" },
        { id: "lifecycle", code: "RUN", label: "Launch", state: hasCapital ? "current" : "pending" },
      ],
      recommendedStep: hasCapital ? "lifecycle" : "limits",
      nextAction: hasCapital ? "Shadow running — ready to activate on paper" : "Set dollar limits to promote to paper",
      tone: hasCapital ? "accent" : "warning",
    };
  }

  if (summary.stage === "backtested") {
    if (isPendingVerdict) {
      return {
        waypoints: [
          { id: "config", code: "DEF", label: "Define", state: "done" },
          { id: "prereg", code: "PRG", label: "Pre-register", state: "done" },
          { id: "research", code: "TST", label: "Backtest", state: "current" },
          { id: "limits", code: "CAP", label: "Limits", state: hasCapital ? "done" : "pending" },
          { id: "lifecycle", code: "RUN", label: "Launch", state: "pending" },
        ],
        recommendedStep: "research",
        nextAction: "Waiting on sensitivity grid verdict",
        tone: "accent",
      };
    }
    if (isRejected) {
      return {
        waypoints: [
          { id: "config", code: "DEF", label: "Define", state: "done" },
          { id: "prereg", code: "PRG", label: "Pre-register", state: "done" },
          { id: "research", code: "TST", label: "Backtest", state: "blocked" },
          { id: "limits", code: "CAP", label: "Limits", state: hasCapital ? "done" : "pending" },
          { id: "lifecycle", code: "RUN", label: "Launch", state: "pending" },
        ],
        recommendedStep: "research",
        nextAction: "Verdict rejected — inspect report or revise",
        tone: "negative",
      };
    }
    return {
      waypoints: [
        { id: "config", code: "DEF", label: "Define", state: "done" },
        { id: "prereg", code: "PRG", label: "Pre-register", state: "done" },
        { id: "research", code: "TST", label: "Backtest", state: "done" },
        { id: "limits", code: "CAP", label: "Limits", state: hasCapital ? "done" : "current" },
        { id: "lifecycle", code: "RUN", label: "Launch", state: hasCapital ? "current" : "pending" },
      ],
      recommendedStep: hasCapital ? "lifecycle" : "limits",
      nextAction: hasCapital ? "Ready for shadow or paper launch" : "Set dollar limits or start in shadow",
      tone: hasCapital ? "positive" : "warning",
    };
  }

  // Draft stage
  return {
    waypoints: [
      { id: "config", code: "DEF", label: "Define", state: "done" },
      { id: "prereg", code: "PRG", label: "Pre-register", state: "current" },
      { id: "research", code: "TST", label: "Backtest", state: "pending" },
      { id: "limits", code: "CAP", label: "Limits", state: hasCapital ? "done" : "pending" },
      { id: "lifecycle", code: "RUN", label: "Launch", state: "pending" },
    ],
    recommendedStep: "prereg",
    nextAction: "Pre-register hypothesis to unlock backtesting",
    tone: "warning",
  };
}

/** Exact truthful 5-point waypoint state from a full DeploymentOut record. */
export function derivePipelineFromDeployment(
  dep: DeploymentOut,
  options?: { isResearchOnly?: boolean },
): PipelineGuidance {
  const isResearchOnly = Boolean(options?.isResearchOnly);
  const hasPrereg = Boolean(dep.current_version.preregistration);
  const bt = dep.latest_backtest;
  const hasCurrentBacktest = Boolean(
    bt && bt.status === "succeeded" && bt.deployment_version_id === dep.current_version.id,
  );
  const isVerdictPending =
    hasCurrentBacktest &&
    (bt?.sensitivity_status === "pending" ||
      bt?.sensitivity_status === "in_progress" ||
      dep.readiness.activate.includes("validation_pending"));
  const isRejected = hasCurrentBacktest && bt?.verdict === "rejected";
  const hasLimits = Boolean(dep.limits && dep.limits.allocated_capital > 0);
  const hasCapitalBlocker =
    dep.readiness.activate.includes("limits_missing") ||
    dep.readiness.activate.includes("capital_unavailable") ||
    dep.readiness.activate.includes("global_limits_missing");
  const isRunningCurrentPaper = dep.stage === "paper" && dep.active_version === dep.current_version.version;
  const isRunningCurrentShadow = dep.stage === "shadow" && dep.active_version === dep.current_version.version;
  const hasUndeployedVersion = dep.active_version !== null && dep.active_version < dep.current_version.version;

  if (dep.stage === "stopped") {
    return {
      waypoints: [
        { id: "config", code: "DEF", label: "Define", state: "done" },
        { id: "prereg", code: "PRG", label: "Pre-register", state: hasPrereg ? "done" : "pending" },
        { id: "research", code: "TST", label: "Backtest", state: hasCurrentBacktest ? "done" : "pending" },
        { id: "limits", code: "CAP", label: "Limits", state: hasLimits ? "done" : "pending" },
        { id: "lifecycle", code: "RUN", label: "Launch", state: "blocked" },
      ],
      recommendedStep: "lifecycle",
      nextAction: "Stopped permanently — archived and read-only.",
      tone: "neutral",
    };
  }

  const prgState: WaypointState = hasPrereg ? "done" : "current";
  const tstState: WaypointState = !hasPrereg
    ? "pending"
    : !hasCurrentBacktest || isVerdictPending
      ? "current"
      : isRejected
        ? "blocked"
        : "done";

  const capState: WaypointState = isRunningCurrentPaper
    ? "done"
    : isResearchOnly
      ? hasLimits
        ? "done"
        : "pending"
      : !hasCurrentBacktest
        ? hasLimits
          ? "done"
          : "pending"
        : hasCapitalBlocker
          ? hasLimits
            ? "blocked"
            : "current"
          : "done";

  const runState: WaypointState = isRunningCurrentPaper
    ? "done"
    : dep.stage === "paused"
      ? "blocked"
      : isRunningCurrentShadow && isResearchOnly
        ? "done"
        : hasUndeployedVersion
          ? hasCurrentBacktest
            ? "current"
            : "pending"
          : !hasCurrentBacktest
            ? "pending"
            : dep.readiness.activate.length === 0 || (isResearchOnly && dep.readiness.shadow.length === 0)
              ? "current"
              : dep.readiness.activate.includes("kill_switch_engaged") ||
                  dep.readiness.activate.includes("paper_trading_disabled") ||
                  dep.readiness.activate.includes("max_active_deployments")
                ? "blocked"
                : "pending";

  const waypoints: WaypointItem[] = [
    { id: "config", code: "DEF", label: "Define", state: "done" },
    { id: "prereg", code: "PRG", label: "Pre-register", state: prgState },
    { id: "research", code: "TST", label: "Backtest", state: tstState },
    { id: "limits", code: "CAP", label: "Limits", state: capState },
    { id: "lifecycle", code: "RUN", label: "Launch", state: runState },
  ];

  if (!hasPrereg) {
    return {
      waypoints,
      recommendedStep: "prereg",
      nextAction: `Pre-register v${dep.current_version.version} to lock your hypothesis and unlock backtesting.`,
      tone: "warning",
    };
  }

  if (!hasCurrentBacktest) {
    return {
      waypoints,
      recommendedStep: "research",
      nextAction: `Run a backtest of v${dep.current_version.version} on a passed data snapshot.`,
      tone: "accent",
    };
  }

  if (isVerdictPending) {
    return {
      waypoints,
      recommendedStep: "research",
      nextAction: "Sensitivity grid is running — wait for the verdict before activating on paper.",
      tone: "accent",
    };
  }

  if (isRunningCurrentPaper) {
    return {
      waypoints,
      recommendedStep: "lifecycle",
      nextAction: `Running v${dep.current_version.version} on simulated paper.`,
      tone: "positive",
    };
  }

  if (dep.stage === "paused") {
    return {
      waypoints,
      recommendedStep: "lifecycle",
      nextAction: isResearchOnly
        ? "Paused — site owner manages resume or stop (ADR-037)."
        : "Paused — resume on paper/shadow or stop permanently.",
      tone: "warning",
    };
  }

  if (isResearchOnly) {
    if (isRunningCurrentShadow) {
      return {
        waypoints,
        recommendedStep: "lifecycle",
        nextAction: `Running v${dep.current_version.version} in shadow. Paper activation stays with the site owner.`,
        tone: "positive",
      };
    }
    return {
      waypoints,
      recommendedStep: "lifecycle",
      nextAction: "Ready to start in shadow (live data, zero broker orders).",
      tone: "accent",
    };
  }

  if (hasCapitalBlocker) {
    return {
      waypoints,
      recommendedStep: "limits",
      nextAction: dep.readiness.activate.includes("global_limits_missing")
        ? "Set account-wide limits on Risk & Limits, then set this strategy's dollar caps."
        : "Set this strategy's dollar caps (or start in shadow now without caps).",
      tone: "warning",
    };
  }

  if (dep.readiness.activate.includes("kill_switch_engaged")) {
    return {
      waypoints,
      recommendedStep: "lifecycle",
      nextAction: "Kill switch is engaged — release it on Overview before activating on paper.",
      tone: "negative",
    };
  }

  if (isRejected) {
    return {
      waypoints,
      recommendedStep: "lifecycle",
      nextAction: "Backtest verdict is Rejected — revise parameters or provide a written override to activate.",
      tone: "negative",
    };
  }

  if (hasUndeployedVersion) {
    return {
      waypoints,
      recommendedStep: "lifecycle",
      nextAction: `v${dep.current_version.version} is ready — activate to replace live v${dep.active_version}.`,
      tone: "positive",
    };
  }

  if (dep.readiness.activate.length === 0) {
    return {
      waypoints,
      recommendedStep: "lifecycle",
      nextAction: isRunningCurrentShadow
        ? "Running in shadow — ready to promote to simulated paper (Step-Up)."
        : "All gates cleared — start in shadow or activate on simulated paper.",
      tone: "positive",
    };
  }

  return {
    waypoints,
    recommendedStep: "lifecycle",
    nextAction: "Review remaining blockers on Launch & Manage.",
    tone: "warning",
  };
}
