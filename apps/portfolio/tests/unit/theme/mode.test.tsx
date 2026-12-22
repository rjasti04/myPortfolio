import { act, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { derivePalette, SITE_DEFAULT_KEY } from "@/lib/theme/palette";
import { setMedia } from "../browser";
import { answer, MATRIX, painted, renderPage, resetThemeAroundEachTest, SITE, themeToggle } from "./page";

resetThemeAroundEachTest();

describe("light and dark", () => {
  it("starts light, and moves between the two", async () => {
    const user = await renderPage();
    const button = await themeToggle();
    expect(button).toHaveAccessibleName("Theme: light. Switch to dark.");
    await user.click(button);
    expect(button).toHaveAccessibleName("Theme: dark. Switch to light.");
    expect(button).toHaveAttribute("title", "Theme: dark. Switch to light.");
    expect(button.querySelector("i")).toHaveClass("fa-moon");
    expect(document.body).toHaveClass("dark-theme");
    expect(document.documentElement.style.colorScheme).toBe("dark");
    expect(document.querySelector('meta[name="color-scheme"]')).toHaveAttribute("content", "dark");
    expect(localStorage.getItem("theme")).toBe("dark");
    await user.click(button);
    expect(button).toHaveAccessibleName("Theme: light. Switch to dark.");
    expect(document.body).not.toHaveClass("dark-theme");
  });

  it("follows the system until the visitor chooses", async () => {
    setMedia("darkScheme", true);
    await renderPage();
    expect(await themeToggle()).toHaveAccessibleName("Theme: dark. Switch to light.");
  });

  it("switches what is on screen, whatever another tab has stored since", async () => {
    const user = await renderPage();
    const button = await themeToggle();
    localStorage.setItem("theme", "dark");
    await user.click(button);
    expect(document.body).toHaveClass("dark-theme");
  });

  it("works where the browser stores nothing", async () => {
    const blocked = () => {
      throw new DOMException("blocked", "SecurityError");
    };
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(blocked);
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(blocked);
    const user = await renderPage();
    await user.click(await themeToggle());
    expect(document.body).toHaveClass("dark-theme");
    await user.click(await themeToggle());
    expect(document.body).not.toHaveClass("dark-theme");

    await user.click(screen.getByRole("button", { name: "Customize theme" }));
    await user.click(screen.getByRole("button", { name: "Matrix" }));
    await user.click(screen.getByRole("button", { name: "Apply" }));
    await user.click(await themeToggle());
    expect(painted()).toBe(derivePalette(MATRIX).dark["--accent-fill"]);
    vi.restoreAllMocks();
  });
});

describe("the owner's default", () => {
  it("is painted when it arrives, and kept for the next visit", async () => {
    const fetchTheme = answer(SITE);
    vi.stubGlobal("fetch", fetchTheme);
    await renderPage();
    await waitFor(() => expect(document.body).toHaveClass("dark-theme"));
    const { primary, secondary, accent } = SITE;
    const palette = derivePalette({ primary, secondary, accent });
    expect(painted()).toBe(palette.dark["--accent-fill"]);
    expect(fetchTheme).toHaveBeenLastCalledWith(expect.stringMatching(/\/theme$/), { cache: "no-cache" });
    // The live admin and Hunter pages read this record.
    expect(JSON.parse(localStorage.getItem(SITE_DEFAULT_KEY) ?? "")).toEqual({
      mode: "dark",
      raw: { primary, secondary, accent },
      palette,
      updated_at: "2026-11-01",
    });
  });

  it("does not replace the visitor's own mode and colours", async () => {
    vi.stubGlobal("fetch", answer(SITE));
    localStorage.setItem("theme", "light");
    localStorage.setItem("rj_theme_palette", JSON.stringify(derivePalette(MATRIX)));
    await renderPage();
    await waitFor(() => expect(localStorage.getItem(SITE_DEFAULT_KEY)).not.toBeNull());
    expect(document.body).not.toHaveClass("dark-theme");
    expect(painted()).toBe(derivePalette(MATRIX).light["--accent-fill"]);
  });

  it("goes away when the owner removes it, here or in another tab", async () => {
    localStorage.setItem(SITE_DEFAULT_KEY, JSON.stringify({ mode: "dark", raw: SITE }));
    await renderPage();
    await waitFor(() => expect(localStorage.getItem(SITE_DEFAULT_KEY)).toBeNull());
    await waitFor(() => expect(document.body).not.toHaveClass("dark-theme"));
    expect(painted()).toBe("");

    localStorage.setItem(SITE_DEFAULT_KEY, JSON.stringify({ mode: "dark", raw: SITE }));
    act(() => void window.dispatchEvent(new StorageEvent("storage", { key: SITE_DEFAULT_KEY })));
    expect(document.body).toHaveClass("dark-theme");
    localStorage.clear();
    act(() => void window.dispatchEvent(new StorageEvent("storage", { key: null })));
    expect(document.body).not.toHaveClass("dark-theme");
  });

  it.each([
    ["an error", answer({ detail: "no" }, 500)],
    ["a broken answer", vi.fn(async () => new Response("<html>"))],
    ["no answer", vi.fn(() => Promise.reject(new TypeError("Failed to fetch")))],
    ["a colour that is not hex", answer({ ...SITE, primary: "url(x)" })],
    ["an unknown mode", answer({ ...SITE, mode: "auto" })],
    ["no mode", answer({ ...SITE, mode: undefined })],
    ["a list", answer([])],
  ])("stays as it was after %s", async (_what, fetchTheme) => {
    const stored = JSON.stringify({ mode: "dark", raw: SITE });
    localStorage.setItem(SITE_DEFAULT_KEY, stored);
    vi.stubGlobal("fetch", fetchTheme);
    await renderPage();
    await waitFor(() => expect(fetchTheme).toHaveBeenCalled());
    await act(() => new Promise((resolve) => setTimeout(resolve)));
    expect(localStorage.getItem(SITE_DEFAULT_KEY)).toBe(stored);
    expect(document.body).toHaveClass("dark-theme");
  });

  it("gives up the accent text colour when the visitor turns on more contrast", async () => {
    localStorage.setItem("rj_theme_palette", JSON.stringify(derivePalette(MATRIX)));
    await renderPage();
    await themeToggle();
    expect(painted("--accent-text")).not.toBe("");
    setMedia("highContrast", true);
    expect(painted("--accent-text")).toBe("");
    expect(painted()).not.toBe("");
  });
});
