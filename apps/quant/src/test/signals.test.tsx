import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { MiniLine, Semaphore, SignalChecks, SIGNAL_WORDS, StepTrack } from "@/components/ui";
import { lineFromDeployment, type SignalState } from "@/lib/pipeline";
import { makeDeploymentOut } from "./fixtures";

const STATES = Object.keys(SIGNAL_WORDS) as SignalState[];

/** The arm's outline without its colour: geometry, rotation, stripe, and filled or hollow. */
function shapeOf(state: SignalState): string {
  const { container, unmount } = render(<Semaphore state={state} />);
  const arm = container.querySelector("g")!;
  const shape = JSON.stringify({
    transform: arm.getAttribute("transform"),
    paths: [...arm.querySelectorAll("path")].map((path) => path.getAttribute("d")),
    hollow: arm.querySelector("path")!.classList.contains("fill-none"),
  });
  unmount();
  return shape;
}

describe("Signals (R4)", () => {
  it("draws four states with four different shapes and four different words", () => {
    expect(STATES).toEqual(["clear", "wait", "stop", "idle"]);
    expect(new Set(STATES.map(shapeOf)).size).toBe(4);
    expect(new Set(Object.values(SIGNAL_WORDS)).size).toBe(4);
  });

  it("says the state in words wherever a signal stands", async () => {
    const line = lineFromDeployment(
      makeDeploymentOut({ limits: null, readiness: { shadow: [], activate: ["limits_missing"] } }),
      { isResearchOnly: false },
    );
    const onSelect = vi.fn();
    render(
      <>
        <MiniLine line={line} />
        <StepTrack
          line={line}
          active={line.at}
          onSelect={onSelect}
          notes={{ config: "", prereg: "", research: "", limits: "", lifecycle: "" }}
        />
        <SignalChecks checks={STATES.map((state) => ({ key: state, state, label: `Check ${state}` }))} />
      </>,
    );

    expect(screen.getByRole("img", { name: /Money limits: waiting for you/ })).toBeInTheDocument();

    const steps = within(screen.getByRole("navigation", { name: "Steps to paper" })).getAllByRole("button");
    expect(steps).toHaveLength(5);
    for (const [index, step] of steps.entries()) {
      expect(step).toHaveAccessibleName(new RegExp(`Signal ${SIGNAL_WORDS[line.steps[index]!.signal]}\\.`));
    }
    await userEvent.click(steps[2]!);
    expect(onSelect).toHaveBeenCalledWith("research");

    const checks = screen.getAllByRole("listitem").filter((item) => item.textContent?.includes("Check "));
    expect(
      checks.map((item) => STATES.find((state) => item.textContent?.toLowerCase().includes(SIGNAL_WORDS[state]))),
    ).toEqual(STATES);
  });
});
