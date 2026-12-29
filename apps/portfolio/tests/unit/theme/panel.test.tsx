import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { derivePalette, SITE_DEFAULT_KEY } from "@/lib/theme/palette";
import { MATRIX, painted, renderPage, resetThemeAroundEachTest, SITE, themeToggle } from "./page";

resetThemeAroundEachTest();

describe("the panel", () => {
  const trigger = () => screen.getByRole("button", { name: "Customize theme" });
  const button = (name: string | RegExp) => screen.getByRole("button", { name });
  const status = () => document.getElementById("theme-customizer-status");
  const badge = () => document.getElementById("theme-preview-badge");
  const hexOf = (name: string) => document.getElementById(`hex-${name}`)?.textContent;
  const savedPalette = () => JSON.parse(localStorage.getItem("rj_theme_palette") ?? "null");

  async function openPanel() {
    const user = await renderPage();
    await user.click(trigger());
    return user;
  }

  it("opens with focus inside, and gives it back on Escape and Close", async () => {
    const user = await openPanel();
    expect(trigger()).toHaveAttribute("aria-expanded", "true");
    expect(document.body).toHaveClass("dropdown-open");
    await waitFor(() => expect(button("Close theme customizer")).toHaveFocus());
    await user.keyboard("{Escape}");
    expect(trigger()).toHaveFocus();
    expect(trigger()).toHaveAttribute("aria-expanded", "false");
    expect(document.body).not.toHaveClass("dropdown-open");
    await user.click(trigger());
    await user.click(button("Close theme customizer"));
    expect(trigger()).toHaveFocus();
    expect(document.getElementById("theme-customizer-menu")).toHaveAttribute("aria-hidden", "true");
  });

  it("closes on a click outside, but not when a click removes its own button", async () => {
    localStorage.setItem("rj_theme_library", JSON.stringify([{ id: "a", name: "Sunset", raw: MATRIX }]));
    const user = await openPanel();
    await user.click(button("Delete saved theme Sunset"));
    expect(trigger()).toHaveAttribute("aria-expanded", "true");
    await user.click(document.body);
    expect(trigger()).toHaveAttribute("aria-expanded", "false");
  });

  it("keeps a roll made on the page when it is opened and closed untouched", async () => {
    const user = await renderPage();
    await user.click(button("Randomize colors"));
    await waitFor(() => expect(document.getElementById("home-theme-status")).toHaveTextContent(/^Theme randomized\. /));
    const rolled = painted();
    const lightText = painted("--accent-text");
    expect(rolled).not.toBe("");
    expect(localStorage.getItem("rj_theme_palette")).toBeNull();
    await user.click(await themeToggle());
    expect(painted("--accent-text")).not.toBe(lightText);

    await user.click(trigger());
    const primary = hexOf("primary");
    expect(document.getElementById("home-theme-status")).toHaveTextContent(`Primary ${primary},`);
    expect(badge()).not.toBeVisible();
    await user.click(button("Matrix"));
    expect(badge()).toBeVisible();
    await user.keyboard("{Escape}");
    expect(painted()).toBe(rolled);
    await user.click(trigger());
    expect(hexOf("primary")).toBe(primary);
    await user.click(button("Apply"));
    expect(savedPalette().raw.primary).toBe(primary);
    expect(painted()).toBe(rolled);
  });

  it("shows a preset at once, and keeps it only after Apply", async () => {
    const user = await openPanel();
    await user.click(button("Matrix"));
    expect(painted()).toBe(derivePalette(MATRIX).light["--accent-fill"]);
    await user.keyboard("{Escape}");
    expect(painted()).toBe("");
    expect(savedPalette()).toBeNull();

    await user.click(trigger());
    expect(hexOf("primary")).toBe("#FF4F00");
    await user.click(button("Matrix"));
    await user.click(button("Apply"));
    expect(savedPalette()).toEqual(derivePalette(MATRIX));
    expect(trigger()).toHaveAttribute("aria-expanded", "false");
    expect(painted()).toBe(derivePalette(MATRIX).light["--accent-fill"]);
    expect(screen.getAllByText("Colors applied.")).not.toHaveLength(0);
  });

  it("resets to the stylesheet's colours, or the owner's", async () => {
    localStorage.setItem("rj_theme_palette", JSON.stringify(derivePalette(MATRIX)));
    const user = await openPanel();
    expect(hexOf("primary")).toBe(MATRIX.primary);
    await user.click(button("Reset"));
    expect(savedPalette()).toBeNull();
    expect(painted()).toBe("");
    expect(screen.getAllByText("Colors reset.")).not.toHaveLength(0);

    localStorage.setItem(SITE_DEFAULT_KEY, JSON.stringify({ mode: null, raw: SITE }));
    await user.click(trigger());
    expect(hexOf("primary")).toBe(SITE.primary);
    await user.click(button("Reset"));
    expect(painted()).not.toBe("");
    expect(screen.getAllByText("Colors reset to the site default.")).not.toHaveLength(0);
  });

  it("undoes one change at a time", async () => {
    const user = await openPanel();
    expect(button("Undo last color change")).toBeDisabled();
    await user.click(button("Matrix"));
    await user.click(button("Dracula"));
    await user.click(button("Dracula"));
    await user.click(button("Undo last color change"));
    expect(hexOf("primary")).toBe(MATRIX.primary);
    expect(painted()).toBe(derivePalette(MATRIX).light["--accent-fill"]);
    expect(status()).toHaveTextContent("Undid color change. Primary #03A062, secondary #10B981, highlight #14B8A6.");
    await user.click(button("Undo last color change"));
    expect(hexOf("primary")).toBe("#FF4F00");
    expect(button("Undo last color change")).toBeDisabled();
    expect(badge()).not.toBeVisible();
  });

  it("randomises, and says what it chose", async () => {
    const user = await openPanel();
    const menu = document.getElementById("theme-customizer-menu") as HTMLElement;
    await user.click(within(menu).getByRole("button", { name: "Randomize colors" }));
    expect(hexOf("primary")).not.toBe("#FF4F00");
    expect(status()).toHaveTextContent(`Random colors applied. Primary ${hexOf("primary")},`);
    expect(painted()).not.toBe("");
  });

  describe("one colour", () => {
    const editor = () => screen.queryByRole("dialog", { name: "Primary" });
    const hexField = () => screen.getByRole("textbox", { name: "Hex" });

    it("opens on its colour, with the code selected, and closes back to its button", async () => {
      const user = await openPanel();
      await user.click(button("Primary color"));
      expect(editor()).toBeVisible();
      expect(button("Primary color")).toHaveAttribute("aria-expanded", "true");
      expect(hexField()).toHaveFocus();
      expect(hexField()).toHaveValue("#FF4F00");
      await user.keyboard("{Escape}");
      expect(editor()).toBeNull();
      expect(button("Primary color")).toHaveFocus();
      expect(trigger()).toHaveAttribute("aria-expanded", "true");
      await user.click(button("Primary color"));
      await user.click(screen.getByText("Your colors"));
      expect(editor()).toBeNull();
    });

    it("stays open while a theme's name is dismissed and a saved theme deleted, and closes for a new name", async () => {
      localStorage.setItem("rj_theme_library", JSON.stringify([{ id: "a", name: "Sunset", raw: MATRIX }]));
      const user = await openPanel();
      const save = button("Save");
      await user.click(save);
      await user.click(button("Primary color"));
      await user.click(button("Cancel saving theme"));
      expect(editor()).toBeVisible();
      await user.click(button("Delete saved theme Sunset"));
      expect(editor()).toBeVisible();
      await user.click(save);
      expect(editor()).toBeNull();
    });

    it("takes a typed code, short or long", async () => {
      const user = await openPanel();
      await user.click(button("Primary color"));
      await user.keyboard("#0a9");
      expect(hexOf("primary")).toBe("#00AA99");
      await user.keyboard("f01");
      expect(hexField()).toHaveValue("#0a9f01");
      expect(hexOf("primary")).toBe("#0A9F01");
      await user.keyboard("{Enter}");
      expect(editor()).toBeNull();
      expect(button("Primary color")).toHaveFocus();
      expect(painted()).not.toBe("");
    });

    it("marks a code it cannot read, and goes back to the colour", async () => {
      const user = await openPanel();
      await user.click(button("Primary color"));
      await user.keyboard("zz");
      expect(hexField()).toBeInvalid();
      await user.keyboard("{Enter}");
      expect(editor()).toBeVisible();
      await user.clear(hexField());
      expect(hexField()).toBeValid();
      fireEvent.blur(hexField());
      expect(hexField()).toHaveValue("#FF4F00");
      expect(hexOf("primary")).toBe("#FF4F00");
    });

    it("offers swatches and says whether text in the colour can be read", async () => {
      const user = await openPanel();
      await user.click(button("Primary color"));
      const swatches = document.getElementById("color-popover-swatches") as HTMLElement;
      expect(within(swatches).getAllByRole("button")).toHaveLength(12);
      await user.click(button("#0F172A"));
      expect(hexField()).toHaveValue("#0F172A");
      expect(button("#0F172A")).toHaveClass("is-selected");
      const contrast = document.getElementById("color-contrast-status");
      expect(contrast).toHaveTextContent(/^AA text \d+\.\d:1 · Pass$/);
      expect(contrast).toHaveAttribute("data-contrast", "pass");
      await user.click(button("#84CC16"));
      // Its text shade is moved until it can be read, so a light green passes too.
      expect(contrast).toHaveTextContent(/^AA text (4\.[5-9]|[5-9]\.\d):1 · Pass$/);
      expect(contrast).toHaveAttribute("data-contrast", "pass");
      await user.click(button("Undo last color change"));
      expect(hexField()).toHaveValue("#0F172A");
    });
  });

  describe("saved themes", () => {
    const chip = (name: string) => button(name);

    it("saves under a name, marks an edit, and updates it", async () => {
      const user = await openPanel();
      await user.click(button("Matrix"));
      await user.click(button("Save"));
      expect(screen.getByRole("textbox", { name: "Theme name" })).toHaveFocus();
      await user.keyboard("Sunset{Enter}");
      expect(button("Save")).toHaveFocus();
      expect(status()).toHaveTextContent("Saved theme Sunset.");
      expect(chip("Sunset")).toHaveAttribute("aria-pressed", "true");
      expect(chip("Sunset")).toHaveAttribute("title", "Apply Sunset");

      await user.click(button("Primary color"));
      await user.click(button("#0EA5E9"));
      expect(chip("Sunset")).toHaveClass("is-active", "is-edited");
      expect(chip("Sunset")).toHaveAttribute("title", "Save to update Sunset");

      await user.click(document.getElementById("theme-customizer-save") as HTMLElement);
      expect(screen.getByRole("textbox", { name: "Theme name" })).toHaveValue("Sunset");
      expect(button("Update")).toBeInTheDocument();
      await user.keyboard("{Enter}");
      expect(status()).toHaveTextContent("Updated saved theme Sunset.");
      expect(chip("Sunset")).not.toHaveClass("is-edited");
      const library = JSON.parse(localStorage.getItem("rj_theme_library") ?? "[]");
      expect(library).toEqual([expect.objectContaining({ name: "Sunset", raw: { ...MATRIX, primary: "#0EA5E9" } })]);
      // Saving a theme does not apply it.
      expect(savedPalette()).toBeNull();
    });

    it("offers Update only for a name that is taken", async () => {
      localStorage.setItem("rj_theme_library", JSON.stringify([{ id: "a", name: "Sunset", raw: MATRIX }]));
      const user = await openPanel();
      await user.click(button("Save"));
      const confirm = document.getElementById("theme-save-confirm");
      expect(confirm).toHaveTextContent("Save");
      await user.keyboard("sunset");
      expect(confirm).toHaveTextContent("Update");
      await user.keyboard("s");
      expect(confirm).toHaveTextContent("Save");
      await user.keyboard("{Escape}");
      expect(document.getElementById("theme-save-form")).not.toBeVisible();
      expect(trigger()).toHaveAttribute("aria-expanded", "true");
    });

    it("says why it did not save", async () => {
      const user = await openPanel();
      await user.click(button("Save"));
      await user.keyboard("{Enter}");
      expect(status()).toHaveTextContent("Give the theme a name first.");
      expect(screen.getByRole("textbox", { name: "Theme name" })).toHaveFocus();
    });

    it("loads one, knows it again after a reopening, and lets go of a deleted one", async () => {
      localStorage.setItem("rj_theme_library", JSON.stringify([{ id: "a", name: "Sunset", raw: MATRIX }]));
      const user = await openPanel();
      expect(chip("Sunset")).toHaveAttribute("aria-pressed", "false");
      await user.click(chip("Sunset"));
      expect(status()).toHaveTextContent("Sunset loaded. Press Apply to keep it, or Save to update it after an edit.");
      await user.click(button("Apply"));
      await user.click(trigger());
      expect(chip("Sunset")).toHaveAttribute("aria-pressed", "true");
      expect(status()).toHaveTextContent("");
      await user.click(button("Delete saved theme Sunset"));
      expect(screen.queryByText("Sunset")).toBeNull();
      expect(status()).toHaveTextContent("Deleted saved theme Sunset.");
      expect(hexOf("primary")).toBe(MATRIX.primary);
      expect(localStorage.getItem("rj_theme_library")).toBe("[]");
    });
  });
});
