import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import ExperienceSection from "@/sections/experience/ExperienceSection";
import { goToHash } from "../browser";

const groups = () => [...document.querySelectorAll("details")];
const open = () => groups().filter((group) => group.open).length;
const toggle = () => screen.getByRole("button", { name: /all$/ });

function openSection(hash = "#resume") {
  window.history.replaceState(null, "", `/${hash}`);
  render(<ExperienceSection />);
  return userEvent.setup();
}

describe("the experience groups", () => {
  it("starts with the first one open", () => {
    openSection();
    expect(groups()).toHaveLength(7);
    expect(groups().map((group) => group.open)).toEqual([true, false, false, false, false, false, false]);
  });

  it("opens and closes them all, and says which it will do", async () => {
    const user = openSection();
    expect(toggle()).toHaveAccessibleName("Expand all");
    expect(toggle()).toHaveAttribute("aria-expanded", "false");
    await user.click(toggle());
    expect(open()).toBe(7);
    expect(toggle()).toHaveAccessibleName("Collapse all");
    expect(toggle()).toHaveAttribute("title", "Collapse all");
    expect(toggle()).toHaveAttribute("aria-expanded", "true");
    await user.click(toggle());
    expect(open()).toBe(0);
  });

  it("keeps the button right when a group is opened or closed by itself", async () => {
    const user = openSection();
    await user.click(toggle());
    await act(async () => {
      (groups()[3] as HTMLDetailsElement).open = false;
      groups()[3]?.dispatchEvent(new Event("toggle"));
    });
    expect(open()).toBe(6);
    expect(toggle()).toHaveAccessibleName("Expand all");
  });

  it("puts the button in the row of résumé links, after them", () => {
    openSection();
    expect(document.querySelector(".section-actions")?.lastElementChild).toBe(toggle());
  });

  it("opens the group an address names", () => {
    openSection("#exp-devops-infrastructure");
    expect(document.getElementById("exp-devops-infrastructure")).toHaveAttribute("open");
    goToHash("#exp-backend-middleware");
    expect(document.getElementById("exp-backend-middleware")).toHaveAttribute("open");
    expect(open()).toBe(3);
  });

  it("opens the group the command palette focuses", () => {
    openSection();
    const [, second] = groups() as HTMLDetailsElement[];
    act(() => {
      (second as HTMLElement).tabIndex = -1;
      second?.focus();
    });
    expect(second).toHaveAttribute("open");
  });
});
