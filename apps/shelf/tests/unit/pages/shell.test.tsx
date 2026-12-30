/** The frame the apps share, seen on one of them. */
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { CronPage } from "@/apps/cron/CronPage.tsx";
import { CryptoPage } from "@/apps/crypto/CryptoPage.tsx";
import { address, open } from "./open.tsx";

const tab = (name: string) => screen.getByRole("tab", { name });
const sheet = (name: string) => screen.queryByRole("dialog", { name });

describe("the views", () => {
  it("open by press, by arrow key and by number, and name themselves in the address", async () => {
    const { user } = open(<CronPage />, "/cron");
    await user.click(tab("Pattern"));
    expect(address()).toBe("#regex");
    expect(screen.getByRole("tabpanel", { name: "Pattern" })).toBeVisible();

    await user.keyboard("{ArrowRight}");
    expect(tab("Schedule")).toHaveFocus();
    expect(tab("Schedule")).toHaveAttribute("aria-selected", "true");
    await user.keyboard("{End}");
    expect(address()).toBe("#regex");
    await user.keyboard("1");
    expect(address()).toBe("#cron");
  });

  it("follow the address when it changes under them", () => {
    open(<CronPage />, "/cron#cron");
    window.history.replaceState(null, "", "/cron#regex");
    fireEvent(window, new HashChangeEvent("hashchange"));
    expect(tab("Pattern")).toHaveAttribute("aria-selected", "true");
  });

  it("leave a number typed into a field alone", async () => {
    const { user } = open(<CronPage />, "/cron#cron");
    await user.type(screen.getByRole("textbox", { name: "Cron expression" }), "2");
    expect(tab("Schedule")).toHaveAttribute("aria-selected", "true");
  });
});

describe("the sheets", () => {
  it("open How it works from the button and from the old #about link", async () => {
    const { user } = open(<CryptoPage />, "/crypto#about");
    expect(sheet("How it works")).toBeVisible();
    expect(tab("Everything")).toHaveAttribute("aria-selected", "true");
    await user.click(within(sheet("How it works")!).getByRole("button", { name: "Close" }));
    expect(sheet("How it works")).toBeNull();
    expect(address()).toBe("#encoders");
    await user.click(screen.getByRole("button", { name: "How it works" }));
    expect(address()).toBe("#about");
  });

  it("list the keys on ?", async () => {
    const { user } = open(<CronPage />, "/cron");
    await user.keyboard("?");
    expect(sheet("Keyboard shortcuts")).toBeVisible();
    // Keys do nothing to the page under a sheet.
    await user.keyboard("2");
    expect(address()).toBe("#cron");
  });
});

describe("the single-key shortcuts", () => {
  it("can be turned off, and stay off on the next visit", async () => {
    const { user } = open(<CronPage />, "/cron");
    await user.click(screen.getByRole("button", { name: "Keyboard shortcuts" }));
    const choice = () => screen.getByRole("checkbox", { name: "Use single-key shortcuts" });
    await user.click(choice());
    await user.click(within(sheet("Keyboard shortcuts")!).getByRole("button", { name: "Close" }));
    await user.keyboard("2?");
    expect(address()).toBe("#cron");
    expect(sheet("Keyboard shortcuts")).toBeNull();
    expect(localStorage.getItem("rj-shelf:shortcuts")).toBe('{"areOff":true}');

    await user.click(screen.getByRole("button", { name: "Keyboard shortcuts" }));
    await user.click(choice());
    await user.click(within(sheet("Keyboard shortcuts")!).getByRole("button", { name: "Close" }));
    await user.keyboard("2");
    expect(address()).toBe("#regex");
  });
});

describe("the header", () => {
  it("goes to the main field on /, without typing it", async () => {
    const { user } = open(<CronPage />, "/cron");
    await user.keyboard("/");
    const input = screen.getByRole("textbox", { name: "Cron expression" });
    expect(input).toHaveFocus();
    expect(input).toHaveValue("*/15 9-17 * * 1-5");
  });

  it("lists every app, with this one marked, and closes on Escape", async () => {
    const { user } = open(<CronPage />, "/cron");
    const button = screen.getByRole("button", { name: "Portfolio and other apps" });
    await user.click(button);
    const menu = screen.getByRole("navigation", { name: "Portfolio and other apps" });
    const links = within(menu).getAllByRole("link");
    expect(links.map((link) => link.getAttribute("href"))).toEqual([
      "/",
      "/#apps",
      "/json",
      "/diff",
      "/cron",
      "/crypto",
      "/ucl",
      "/worldcup",
      "/arcade",
    ]);
    expect(within(menu).getByRole("link", { current: "page" })).toHaveTextContent("Cron & Regex Visualizer");
    await user.keyboard("{Escape}");
    expect(button).toHaveFocus();
    expect(menu).not.toBeVisible();
  });

  it("switches the theme and keeps it where the whole site looks", async () => {
    const { user } = open(<CronPage />, "/cron");
    await user.click(screen.getByRole("button", { name: "Switch between light and dark" }));
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(localStorage.getItem("theme")).toBe("dark");
  });

  it("says so when the browser refuses to copy", async () => {
    const { user } = open(<CronPage />, "/cron");
    vi.spyOn(navigator.clipboard, "writeText").mockRejectedValue(new Error("no"));
    document.execCommand = () => false;
    await user.click(screen.getByRole("button", { name: "Copy link" }));
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent(/Copy failed/));
  });

  it("skips to the content without touching the open view", async () => {
    const { user } = open(<CronPage />, "/cron#regex");
    await user.click(screen.getByRole("link", { name: "Skip to main content" }));
    expect(screen.getByRole("main")).toHaveFocus();
    expect(address()).toBe("#regex");
  });
});
