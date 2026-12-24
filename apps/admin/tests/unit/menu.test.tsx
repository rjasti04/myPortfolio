/**
 * The header's menus arrive with the first hover, focus or press of their button (they are
 * off the first load). A file of its own, so that no earlier test has loaded them: a key
 * pressed before the menu has arrived still opens it, to its first item, as the menu would.
 */
import { describe, expect, it } from "vitest";
import { adminRoutes } from "../answers";
import { heading, open, screen, waitFor } from "./page";

describe("a header menu not loaded yet", () => {
  it("opens from the keyboard to its first item, and gives the focus back on Escape", async () => {
    const { user: person } = await open("/", adminRoutes());
    await heading("Overview");
    const button = () => screen.getByRole("button", { name: "Account menu for owner" });
    expect(button()).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("menu")).toBeNull();

    button().focus();
    await person.keyboard("{Enter}");
    await waitFor(() => expect(screen.getByRole("menuitem", { name: "Hunter" })).toHaveFocus());
    expect(button()).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("menuitem", { name: "Logout" })).toBeVisible();

    await person.keyboard("{Escape}");
    await waitFor(() => expect(button()).toHaveFocus());
    expect(screen.queryByRole("menu")).toBeNull();
  });
});
