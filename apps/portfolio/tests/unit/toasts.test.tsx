import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

let showToast: typeof import("@/app/toasts").showToast;
const wait = (ms: number) => act(() => vi.advanceTimersByTime(ms));

describe("toasts", () => {
  beforeEach(async () => {
    vi.resetModules();
    const { default: Toasts } = await import("@/app/Toasts");
    ({ showToast } = await import("@/app/toasts"));
    vi.useFakeTimers();
    render(<Toasts />);
  });

  it("slides in, waits, and goes", () => {
    act(() => showToast("Message sent.", "success"));
    const toast = screen.getByRole("status");
    expect(toast).not.toHaveClass("toast-show");
    wait(40);
    expect(toast).toHaveClass("toast-success", "toast-show");
    wait(3200);
    expect(toast).not.toHaveClass("toast-show");
    wait(400);
    expect(toast).not.toBeInTheDocument();
  });

  it("interrupts for an error only", () => {
    act(() => {
      showToast("Saved.");
      showToast("Couldn't copy.", "error");
    });
    expect(screen.getByRole("status")).toHaveTextContent("Saved.");
    expect(screen.getByRole("alert")).toHaveTextContent("Couldn't copy.");
  });

  it("stays while the pointer is on it, and closes on request", () => {
    act(() => showToast("Your draft is still here."));
    const toast = screen.getByRole("status");
    wait(40);
    fireEvent.mouseEnter(toast);
    wait(10_000);
    expect(toast).toHaveClass("toast-show");
    fireEvent.click(screen.getByRole("button", { name: "Dismiss notification" }));
    fireEvent.transitionEnd(toast);
    expect(toast).not.toBeInTheDocument();
  });
});
