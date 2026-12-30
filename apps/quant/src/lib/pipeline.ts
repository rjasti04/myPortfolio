/**
 * Where a strategy stands on its way to paper, in words.
 *
 * A strategy passes five signals in order. This module works out the state of each one,
 * which signal the strategy is standing at, and the one instruction that clears it. It has
 * no JSX: `components/ui/Signals.tsx` draws the result.
 */

import type { DeploymentOut, DeploymentSummary } from "@/api/types";

/**
 * - `clear`: passed, go on
 * - `wait`: waiting for the person reading it
 * - `stop`: something failed, or a person stopped it
 * - `idle`: not reached yet, or in the worker's hands
 */
export type SignalState = "clear" | "wait" | "stop" | "idle";
export type StepId = "config" | "prereg" | "research" | "limits" | "lifecycle";

export const STEP_LABELS: Record<StepId, string> = {
  config: "Set up",
  prereg: "Write it down",
  research: "Test",
  limits: "Money limits",
  lifecycle: "Start",
};

export const STEP_IDS = Object.keys(STEP_LABELS) as StepId[];

export interface LineStep {
  id: StepId;
  label: string;
  signal: SignalState;
}

export interface LineState {
  steps: readonly LineStep[];
  /** The signal the strategy is standing at. */
  at: StepId;
  /** True when nothing moves until the person reading this acts. */
  needsYou: boolean;
  /** One full sentence. Never cut it short on screen. */
  instruction: string;
  /** Button text for the step that clears the signal. */
  action: string;
}

interface Viewer {
  isResearchOnly?: boolean;
}

function line(
  signals: readonly [SignalState, SignalState, SignalState, SignalState],
  rest: Omit<LineState, "steps">,
): LineState {
  const all: readonly SignalState[] = ["clear", ...signals];
  return {
    steps: STEP_IDS.map((id, index) => ({ id, label: STEP_LABELS[id], signal: all[index] ?? "idle" })),
    ...rest,
  };
}

/**
 * The column a strategy stands in on the board, 0 (Set up) to 4 (on paper). A signal guards
 * the way into its own step, so a strategy waits in the column before it.
 */
export function lineColumn(state: LineState): number {
  if (state.steps.every((step) => step.signal === "clear")) return STEP_IDS.length - 1;
  return Math.max(0, STEP_IDS.indexOf(state.at) - 1);
}

/** Path to the strategy page, opened at the step that needs work. */
export function strategyHref(id: string, step?: StepId): string {
  const base = `/deployments/${encodeURIComponent(id)}`;
  return step ? `${base}?step=${step}` : base;
}

/** The line as far as a list row can tell. The strategy page has the exact version. */
export function lineFromSummary(summary: DeploymentSummary, viewer: Viewer = {}): LineState {
  const research = Boolean(viewer.isResearchOnly);
  const { current_version: current, active_version: active, stage } = summary;
  const money: SignalState = (summary.allocated_capital ?? 0) > 0 ? "clear" : "idle";
  const judged = summary.latest_verdict !== null;

  if (stage === "stopped") {
    const tested: SignalState = judged ? "clear" : "idle";
    return line([tested, tested, money, "stop"], {
      at: "lifecycle",
      needsYou: false,
      instruction: "Stopped for good. Its record is kept.",
      action: "Open the record",
    });
  }

  if (active !== null && active < current) {
    if (judged && summary.latest_verdict !== "rejected") {
      return line(["clear", "clear", money, "wait"], {
        at: "lifecycle",
        needsYou: !research,
        instruction: research
          ? `Version ${current} is tested. The site owner can start it to replace version ${active}.`
          : `Version ${current} is tested. Start it to replace version ${active}, which is still running.`,
        action: `Open version ${current}`,
      });
    }
    if (judged) {
      return line(["clear", "stop", money, "idle"], {
        at: "research",
        needsYou: true,
        instruction: `Version ${current} failed its test. Version ${active} is still running.`,
        action: "Read why it failed",
      });
    }
    if (summary.verdict_state === "pending") {
      return line(["clear", "idle", money, "idle"], {
        at: "research",
        needsYou: false,
        instruction: `The worker is testing version ${current}. Version ${active} is still running.`,
        action: "See progress",
      });
    }
    return line(["wait", "idle", money, "idle"], {
      at: "prereg",
      needsYou: true,
      instruction: `Version ${current} is not finished. Version ${active} keeps running until you start the new one.`,
      action: `Finish version ${current}`,
    });
  }

  if (stage === "paper") {
    return line(["clear", "clear", "clear", "clear"], {
      at: "lifecycle",
      needsYou: false,
      instruction: `Version ${current} is running on paper.`,
      action: "Open",
    });
  }

  if (stage === "paused") {
    return line(["clear", "clear", money, "stop"], {
      at: "lifecycle",
      needsYou: !research,
      instruction: research
        ? "Paused. The site owner can resume it or stop it for good."
        : "Paused, so it places no orders. Resume it or stop it for good.",
      action: research ? "Open" : "Open the start step",
    });
  }

  if (stage === "shadow") {
    const funded = money === "clear";
    return line(["clear", "clear", money, "idle"], {
      at: "lifecycle",
      needsYou: false,
      instruction: research
        ? "Running in shadow, so no orders are sent. The site owner can move it to paper."
        : funded
          ? "Running in shadow, so no orders are sent. Start it on paper when you are ready."
          : "Running in shadow, so no orders are sent. Set money limits to move it to paper.",
      action: "Open",
    });
  }

  if (stage === "backtested") {
    if (summary.verdict_state === "pending") {
      return line(["clear", "idle", money, "idle"], {
        at: "research",
        needsYou: false,
        instruction: "The worker is still testing it. Nothing to do until the verdict arrives.",
        action: "See progress",
      });
    }
    if (summary.latest_verdict === "rejected") {
      return line(["clear", "stop", money, "idle"], {
        at: "research",
        needsYou: true,
        instruction: "It failed its test. Read why, then change it or drop it.",
        action: "Read why it failed",
      });
    }
    if (research) {
      return line(["clear", "clear", money, "wait"], {
        at: "lifecycle",
        needsYou: true,
        instruction: "Tested. Start it in shadow to watch it on live data with no orders sent.",
        action: "Open the start step",
      });
    }
    if (money === "clear") {
      return line(["clear", "clear", "clear", "wait"], {
        at: "lifecycle",
        needsYou: true,
        instruction: "Tested and funded. Start it in shadow or on paper.",
        action: "Open the start step",
      });
    }
    return line(["clear", "clear", "wait", "idle"], {
      at: "limits",
      needsYou: true,
      instruction: "Tested. Set its money limits before it can run on paper. Shadow needs no limits.",
      action: "Set money limits",
    });
  }

  // Draft. A run of this version can only exist once its hypothesis is locked.
  if (summary.verdict_state === "pending") {
    return line(["clear", "idle", money, "idle"], {
      at: "research",
      needsYou: false,
      instruction: "The worker is running its first test. Nothing to do until it finishes.",
      action: "See progress",
    });
  }
  if (summary.verdict_state === "not_judged") {
    return line(["clear", "wait", money, "idle"], {
      at: "research",
      needsYou: true,
      instruction: "Its last test gave no verdict. Open the test step to run it again.",
      action: "Open the test step",
    });
  }
  return line(["wait", "idle", money, "idle"], {
    at: "prereg",
    needsYou: true,
    instruction: "Write down what you expect, then run its first test.",
    action: "Continue setup",
  });
}

/** The exact line for one strategy, from its full record. */
export function lineFromDeployment(dep: DeploymentOut, viewer: Viewer = {}): LineState {
  const research = Boolean(viewer.isResearchOnly);
  const version = dep.current_version.version;
  const blockers = dep.readiness.activate;
  const written = Boolean(dep.current_version.preregistration);
  const run = dep.latest_backtest;
  const tested = Boolean(run && run.status === "succeeded" && run.deployment_version_id === dep.current_version.id);
  const judging =
    tested &&
    (run?.sensitivity_status === "pending" ||
      run?.sensitivity_status === "in_progress" ||
      blockers.includes("validation_pending"));
  const failed = tested && run?.verdict === "rejected";
  const funded = Boolean(dep.limits && dep.limits.allocated_capital > 0);
  const moneyBlocked = (["limits_missing", "capital_unavailable", "global_limits_missing"] as const).some((code) =>
    blockers.includes(code),
  );
  const accountBlocked = (["kill_switch_engaged", "paper_trading_disabled", "max_active_deployments"] as const).some(
    (code) => blockers.includes(code),
  );
  const live = dep.active_version === version;
  const onPaper = dep.stage === "paper" && live;
  const inShadow = dep.stage === "shadow" && live;
  const replacing = dep.active_version !== null && dep.active_version < version;

  if (dep.stage === "stopped") {
    return line([written ? "clear" : "idle", tested ? "clear" : "idle", funded ? "clear" : "idle", "stop"], {
      at: "lifecycle",
      needsYou: false,
      instruction: "Stopped for good. Its record is kept and cannot be changed.",
      action: "Open the record",
    });
  }

  const testSignal: SignalState = !written || judging ? "idle" : !tested ? "wait" : failed ? "stop" : "clear";
  const moneySignal: SignalState =
    onPaper || (funded && !moneyBlocked)
      ? "clear"
      : research || !tested
        ? funded
          ? "clear"
          : "idle"
        : !moneyBlocked
          ? "clear"
          : funded
            ? "stop"
            : "wait";
  const canStart = blockers.length === 0 || (research && dep.readiness.shadow.length === 0);
  const startSignal: SignalState =
    onPaper || (inShadow && research)
      ? "clear"
      : dep.stage === "paused"
        ? "stop"
        : !tested || judging
          ? "idle"
          : replacing || canStart
            ? "wait"
            : accountBlocked
              ? "stop"
              : "idle";
  const signals = [written ? "clear" : "wait", testSignal, moneySignal, startSignal] as const;

  if (!written) {
    return line(signals, {
      at: "prereg",
      needsYou: true,
      instruction: `Write down what you expect of version ${version}. That unlocks its first test.`,
      action: "Write the hypothesis",
    });
  }
  if (!tested) {
    return line(signals, {
      at: "research",
      needsYou: true,
      instruction: `Test version ${version} on past data.`,
      action: "Open the test step",
    });
  }
  if (judging) {
    return line(signals, {
      at: "research",
      needsYou: false,
      instruction: "The worker is still testing it. The verdict comes before it can run on paper.",
      action: "See progress",
    });
  }
  if (onPaper) {
    return line(signals, {
      at: "lifecycle",
      needsYou: false,
      instruction: `Version ${version} is running on paper.`,
      action: "Open",
    });
  }
  if (dep.stage === "paused") {
    return line(signals, {
      at: "lifecycle",
      needsYou: !research,
      instruction: research
        ? "Paused. The site owner can resume it or stop it for good."
        : "Paused, so it places no orders. Resume it or stop it for good.",
      action: "Open the start step",
    });
  }
  if (research) {
    return line(signals, {
      at: "lifecycle",
      needsYou: !inShadow,
      instruction: inShadow
        ? `Version ${version} is running in shadow. The site owner can move it to paper.`
        : "Ready to run in shadow: live data, no orders sent.",
      action: inShadow ? "Open" : "Open the start step",
    });
  }
  if (moneyBlocked) {
    return line(signals, {
      at: "limits",
      needsYou: true,
      instruction: blockers.includes("global_limits_missing")
        ? "Set the account's limits on the Limits page, then set this strategy's."
        : blockers.includes("capital_unavailable")
          ? "The account has too little money free for this strategy. Lower its limit or free some up."
          : "Set its money limits before it can run on paper. Shadow needs no limits.",
      action: "Set money limits",
    });
  }
  if (blockers.includes("kill_switch_engaged")) {
    return line(signals, {
      at: "lifecycle",
      needsYou: true,
      instruction: "All trading is stopped. Allow trading again on Overview before you start this on paper.",
      action: "Open the start step",
    });
  }
  if (failed) {
    return line(signals, {
      at: "lifecycle",
      needsYou: true,
      instruction: "It failed its test. Change it, or write down why you want to run it anyway.",
      action: "Open the start step",
    });
  }
  if (replacing) {
    return line(signals, {
      at: "lifecycle",
      needsYou: true,
      instruction: `Version ${version} is ready. Start it to replace version ${dep.active_version}, which is still running.`,
      action: "Open the start step",
    });
  }
  if (blockers.length === 0) {
    return line(signals, {
      at: "lifecycle",
      needsYou: !inShadow,
      instruction: inShadow
        ? "Running in shadow. Start it on paper when you are ready."
        : "Every signal is clear. Start it in shadow or on paper.",
      action: "Open the start step",
    });
  }
  return line(signals, {
    at: "lifecycle",
    needsYou: true,
    instruction: "It is ready, but the account is not. The start step lists what is in the way.",
    action: "Open the start step",
  });
}
