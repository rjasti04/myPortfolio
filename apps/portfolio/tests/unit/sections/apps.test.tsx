import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { APP_FILTERS, APPS } from "@/content/apps";
import AppsSection from "@/sections/apps/AppsSection";
import { goToHash } from "../browser";

const shown = () => screen.getAllByRole("link", { name: /^Open/ }).length;
const chip = (name: RegExp) => screen.getByRole("button", { name });
const inCategory = (id: string) => APPS.filter(({ category }) => category === id).length;

function openShelf(hash = "#apps") {
  window.history.replaceState(null, "", `/${hash}`);
  render(<AppsSection />);
  return userEvent.setup();
}

describe("the app filter", () => {
  it("covers every app, with the right counts", () => {
    openShelf();
    expect(APP_FILTERS.reduce((sum, { id }) => sum + inCategory(id), 0)).toBe(APPS.length);
    for (const { id, label } of APP_FILTERS) {
      expect(chip(new RegExp(`^${label}`))).toHaveTextContent(`${label}${inCategory(id)}`);
    }
    expect(chip(/^All/)).toHaveAttribute("aria-pressed", "true");
    expect(shown()).toBe(APPS.length);
  });

  it("shows one category, says so, and names it in the address without adding history", async () => {
    const user = openShelf();
    const entries = window.history.length;
    await user.click(chip(/^Dev tools/));
    expect(shown()).toBe(inCategory("dev-tools"));
    expect(chip(/^Dev tools/)).toHaveAttribute("aria-pressed", "true");
    expect(chip(/^All/)).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByRole("status")).toHaveTextContent("Showing 3 apps in Dev tools.");
    expect(window.location.hash).toBe("#apps/dev-tools");

    await user.click(chip(/^Games/));
    expect(screen.getByRole("status")).toHaveTextContent("Showing 1 app in Games.");
    expect(window.history.length).toBe(entries);
  });

  it("clears when the chosen one is pressed again", async () => {
    const user = openShelf();
    await user.click(chip(/^Security/));
    await user.click(chip(/^Security/));
    expect(shown()).toBe(APPS.length);
    expect(screen.getByRole("status")).toHaveTextContent("Showing all 7 apps.");
    expect(window.location.hash).toBe("#apps");
  });

  it("opens at the category an address names, and follows the address", () => {
    openShelf("#apps/football");
    expect(shown()).toBe(inCategory("football"));
    goToHash("#apps/games");
    expect(shown()).toBe(inCategory("games"));
    goToHash("#about");
    expect(shown()).toBe(APPS.length);
  });

  it.each(["#apps/renamed", "#apps/", "#apps/all", "#about/games"])("shows everything for %s", (hash) => {
    openShelf(hash);
    expect(shown()).toBe(APPS.length);
  });

  it("takes a filtered tile out of the layout, and leaves its other classes alone", async () => {
    const user = openShelf();
    const tile = screen.getByRole("link", { name: /Arcade/ });
    // What the reveal adds once the tile has been seen.
    tile.classList.add("active");
    await user.click(chip(/^Security/));
    expect(tile).toHaveClass("reveal", "active", "is-filtered-out");
    expect(tile).toHaveAttribute("hidden");
    await user.click(chip(/^All/));
    expect(tile).toHaveClass("reveal", "active");
    expect(tile).not.toHaveClass("is-filtered-out");
  });
});
